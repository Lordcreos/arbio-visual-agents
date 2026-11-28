-- Domain schema, part 2/4 (WP-B2): conversations, guest intake, cases, tasks,
-- agent runs, triage fast path, service requests, evidence, human tasks and
-- conversation control.
--
-- Shapes mirror packages/contracts/src/{conversation,intake,case,agents,triage,
-- review}.ts in snake_case. Same conventions as part 1/4. Privileges, RLS and
-- Realtime are set in part 4/4.

-- ---------------------------------------------------------------------------
-- Shared trigger functions
-- ---------------------------------------------------------------------------

-- Append-only tables (action_events, review_decisions, triage_decisions):
-- nobody, including the service role, rewrites or deletes history.
create function private.reject_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is append-only: % is not allowed', tg_table_name, tg_op
    using errcode = 'restrict_violation';
end;
$$;

revoke all on function private.reject_mutation() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Conversations and messages
-- ---------------------------------------------------------------------------

create table public.conversations (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete restrict,
  customer_user_id  uuid not null,
  reservation_id    uuid not null,
  started_on        text not null check (started_on in ('chat', 'voice')),
  language          text not null check (language ~ '^[a-z]{2}$'),
  -- Last seq handed to a message of this conversation (see assign_message_seq).
  last_message_seq  bigint not null default 0 check (last_message_seq >= 0),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint conversations_id_org_key unique (id, organization_id),
  -- Chat and voice share ONE conversation per guest and reservation, so a
  -- channel switch or a retry can never open a second one (AC14, AC23).
  constraint conversations_reservation_customer_key unique (reservation_id, customer_user_id),
  constraint conversations_customer_fkey
    foreign key (customer_user_id, organization_id)
    references public.profiles (id, org_id),
  constraint conversations_reservation_fkey
    foreign key (reservation_id, organization_id)
    references public.reservations (id, organization_id)
);

comment on table public.conversations is
  'One conversation per guest and reservation, shared by chat and voice. May hold several cases.';

create index conversations_customer_idx
  on public.conversations (customer_user_id, organization_id);
create index conversations_reservation_idx
  on public.conversations (reservation_id, organization_id);

create table public.messages (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete restrict,
  conversation_id    uuid not null,
  case_id            uuid,
  author_type        text not null check (author_type in ('guest', 'agent', 'auditor', 'system')),
  agent_id           text check (agent_id in ('concierge', 'operations', 'compensation', 'verifier')),
  author_user_id     uuid,
  channel            text not null check (channel in ('chat', 'voice')),
  visibility         text not null check (visibility in ('public', 'internal')),
  body               text not null check (length(body) between 1 and 8000),
  client_message_id  text,
  delivery_status    text not null default 'pending'
    check (delivery_status in ('pending', 'sent', 'unknown', 'failed')),
  -- Monotonic and gapless per conversation; assigned by trigger, never by the caller.
  seq                bigint not null,
  created_at         timestamptz not null default now(),
  constraint messages_id_org_key unique (id, organization_id),
  constraint messages_conversation_seq_key unique (conversation_id, seq),
  constraint messages_conversation_fkey
    foreign key (conversation_id, organization_id)
    references public.conversations (id, organization_id),
  constraint messages_author_user_fkey
    foreign key (author_user_id, organization_id)
    references public.profiles (id, org_id),
  -- agent_id is set exactly for agent messages.
  constraint messages_agent_author_check
    check ((author_type = 'agent') = (agent_id is not null)),
  -- Guest and auditor messages are attributed to an authenticated user.
  constraint messages_human_author_check
    check (author_type not in ('guest', 'auditor') or author_user_id is not null),
  -- Only the Concierge speaks to the guest (PRD §4).
  constraint messages_public_agent_is_concierge_check
    check (not (author_type = 'agent' and visibility = 'public' and agent_id <> 'concierge')),
  -- Whatever the guest writes is part of the guest-visible thread.
  constraint messages_guest_is_public_check
    check (author_type <> 'guest' or visibility = 'public')
);

comment on table public.messages is
  'Conversation messages. visibility=internal rows (notes, specialist results) are never readable by guests.';

-- Retries of the same guest/auditor message reuse the row instead of duplicating it.
create unique index messages_client_message_key
  on public.messages (conversation_id, client_message_id)
  where client_message_id is not null;
create index messages_conversation_org_idx
  on public.messages (conversation_id, organization_id);
create index messages_case_idx
  on public.messages (case_id, organization_id);
create index messages_author_user_idx
  on public.messages (author_user_id, organization_id);

-- Assigns messages.seq under the conversation row lock: concurrent writers
-- serialize per conversation, so seq order equals commit order and a client
-- that resumes "after seq N" never misses a message (AC13).
create function private.assign_message_seq()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.conversations
     set last_message_seq = last_message_seq + 1
   where id = new.conversation_id
     and organization_id = new.organization_id
  returning last_message_seq into new.seq;

  if not found then
    raise exception 'conversation % does not exist in organization %',
      new.conversation_id, new.organization_id
      using errcode = 'foreign_key_violation';
  end if;

  return new;
end;
$$;

revoke all on function private.assign_message_seq() from public, anon, authenticated;

create trigger messages_assign_seq
  before insert on public.messages
  for each row execute function private.assign_message_seq();

create table public.call_sessions (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  conversation_id  uuid not null,
  status           text not null check (status in ('connecting', 'active', 'muted', 'ended', 'failed')),
  provider         text not null check (length(provider) > 0),
  started_at       timestamptz not null default now(),
  ended_at         timestamptz,
  end_reason       text check (end_reason in ('hangup', 'error', 'takeover', 'timeout')),
  constraint call_sessions_id_org_key unique (id, organization_id),
  constraint call_sessions_conversation_fkey
    foreign key (conversation_id, organization_id)
    references public.conversations (id, organization_id)
);

comment on table public.call_sessions is
  'Browser voice calls. Confirmed transcript segments are stored as messages with channel=voice in the same conversation.';

create index call_sessions_conversation_idx
  on public.call_sessions (conversation_id, organization_id);

-- ---------------------------------------------------------------------------
-- Guest intake (guided entry, PRD §23)
-- ---------------------------------------------------------------------------

create table public.guest_intakes (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete restrict,
  customer_user_id    uuid not null,
  reservation_id      uuid not null,
  status              text not null default 'draft' check (status in ('draft', 'submitted')),
  -- ConfirmedSummary: guest STATEMENTS (unverified), never verified facts.
  summary             jsonb not null check (jsonb_typeof(summary) = 'object'),
  reported_urgency    text not null default 'normal' check (reported_urgency in ('normal', 'urgent')),
  preferred_language  text not null check (preferred_language ~ '^[a-z]{2}$'),
  channel             text check (channel in ('chat', 'voice')),
  intake_version      integer not null default 1 check (intake_version >= 1),
  source              text not null default 'guest_form' check (source = 'guest_form'),
  client_request_id   text not null check (length(client_request_id) between 8 and 200),
  conversation_id     uuid,
  case_id             uuid,
  submitted_at        timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint guest_intakes_id_org_key unique (id, organization_id),
  -- Double click / reconnect with the same clientRequestId resolves to one intake (AC23).
  constraint guest_intakes_client_request_key unique (customer_user_id, client_request_id),
  constraint guest_intakes_submitted_check
    check ((status = 'submitted') = (submitted_at is not null)),
  constraint guest_intakes_customer_fkey
    foreign key (customer_user_id, organization_id)
    references public.profiles (id, org_id),
  constraint guest_intakes_reservation_fkey
    foreign key (reservation_id, organization_id)
    references public.reservations (id, organization_id),
  constraint guest_intakes_conversation_fkey
    foreign key (conversation_id, organization_id)
    references public.conversations (id, organization_id)
  -- guest_intakes_case_fkey is added after public.cases exists.
);

comment on table public.guest_intakes is
  'Guided-entry drafts and submissions. A draft creates no case and runs no tool.';

create index guest_intakes_customer_idx
  on public.guest_intakes (customer_user_id, organization_id);
create index guest_intakes_reservation_idx
  on public.guest_intakes (reservation_id, organization_id);
create index guest_intakes_conversation_idx
  on public.guest_intakes (conversation_id, organization_id);
create index guest_intakes_case_idx
  on public.guest_intakes (case_id, organization_id);

-- ---------------------------------------------------------------------------
-- Cases (tickets)
-- ---------------------------------------------------------------------------

create sequence public.case_reference_seq as bigint start with 1001;

revoke all on sequence public.case_reference_seq from public, anon, authenticated;

create table public.cases (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete restrict,
  -- Human reference shown to guest and auditor: ARB-1001, ARB-1002, ...
  reference           text not null
    default ('ARB-' || lpad(nextval('public.case_reference_seq')::text, 4, '0'))
    check (reference ~ '^ARB-[0-9]{4,}$'),
  conversation_id     uuid not null,
  reservation_id      uuid not null,
  intake_id           uuid,
  category            text not null
    check (category in (
      'apartment_equipment', 'cleaning', 'payments', 'access_checkin',
      'wifi', 'booking_schedule', 'noise', 'other'
    )),
  subcategory         text check (subcategory ~ '^[a-z0-9]+(_[a-z0-9]+)*$'),
  case_type           text check (case_type ~ '^[a-z0-9]+(_[a-z0-9]+)*$'),
  playbook_id         text check (playbook_id ~ '^[a-z0-9]+(_[a-z0-9]+)*$'),
  playbook_version    integer check (playbook_version > 0),
  priority            text not null default 'medium' check (priority in ('urgent', 'high', 'medium', 'low')),
  -- Set by the triage fast path together with triage_decisions (AC29).
  triage_mode         text check (triage_mode in ('autonomous', 'auditor_approval', 'human_escalation')),
  -- Operational (repair) and commercial (compensation) branches are independent (PRD §11).
  operational_status  text not null default 'new'
    check (operational_status in (
      'new', 'reviewing', 'in_progress', 'waiting_provider', 'waiting_customer',
      'awaiting_review', 'waiting_human', 'verifying', 'resolved', 'reopened'
    )),
  commercial_status   text not null default 'not_assessed'
    check (commercial_status in (
      'not_assessed', 'assessing', 'not_eligible', 'proposed', 'pending_approval',
      'approved', 'executed', 'rejected', 'cancelled'
    )),
  control_mode        text not null default 'agents' check (control_mode in ('agents', 'human')),
  -- INTERNAL free text: why the case waits and on whom.
  waiting_reason      text check (length(waiting_reason) <= 300),
  waiting_on          text check (length(waiting_on) <= 120),
  -- Optimistic concurrency: the server increments it on every case mutation.
  version             integer not null default 0 check (version >= 0),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  resolved_at         timestamptz,
  constraint cases_id_org_key unique (id, organization_id),
  constraint cases_reference_key unique (reference),
  constraint cases_conversation_fkey
    foreign key (conversation_id, organization_id)
    references public.conversations (id, organization_id),
  constraint cases_reservation_fkey
    foreign key (reservation_id, organization_id)
    references public.reservations (id, organization_id),
  constraint cases_intake_fkey
    foreign key (intake_id, organization_id)
    references public.guest_intakes (id, organization_id)
);

comment on table public.cases is
  'Tickets. Staff-only table: guests read the trigger-maintained projection public.guest_case_states (view public.public_cases), which carries no internal column.';

create index cases_conversation_idx
  on public.cases (conversation_id, organization_id);
create index cases_reservation_idx
  on public.cases (reservation_id, organization_id);
create index cases_intake_idx
  on public.cases (intake_id, organization_id);
-- Auditor board: cases of an organization, newest activity first.
create index cases_org_updated_idx
  on public.cases (organization_id, updated_at desc);

alter table public.guest_intakes
  add constraint guest_intakes_case_fkey
  foreign key (case_id, organization_id)
  references public.cases (id, organization_id);

alter table public.messages
  add constraint messages_case_fkey
  foreign key (case_id, organization_id)
  references public.cases (id, organization_id);

-- Identity of a case is immutable and its version never goes backwards.
create function private.guard_case_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.organization_id is distinct from old.organization_id
     or new.reference is distinct from old.reference
     or new.conversation_id is distinct from old.conversation_id
     or new.reservation_id is distinct from old.reservation_id then
    raise exception 'organization, reference, conversation and reservation of a case are immutable'
      using errcode = 'restrict_violation';
  end if;

  if new.version < old.version then
    raise exception 'case version cannot decrease (% -> %)', old.version, new.version
      using errcode = 'restrict_violation';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

revoke all on function private.guard_case_update() from public, anon, authenticated;

create trigger cases_guard_update
  before update on public.cases
  for each row execute function private.guard_case_update();

-- Guest-facing projection of a case (AC17). Guests have no access to
-- public.cases; this table holds only columns that are safe for the guest who
-- owns the conversation. It is written exclusively by the trigger below, in the
-- same transaction as the case change, and is part of the Realtime publication
-- so the guest UI is notified without ever receiving an internal column.
create table public.guest_case_states (
  id                  uuid primary key,
  organization_id     uuid not null references public.organizations (id) on delete restrict,
  customer_user_id    uuid not null,
  conversation_id     uuid not null,
  reservation_id      uuid not null,
  reference           text not null,
  category            text not null,
  subcategory         text,
  operational_status  text not null,
  control_mode        text not null,
  -- Who handles the case, never why or how confident (PublicTriage).
  triage_state        text not null check (triage_state in ('pending', 'decided')),
  handled_by          text check (handled_by in ('assistant', 'assistant_with_staff_review', 'staff_team')),
  version             integer not null,
  created_at          timestamptz not null,
  updated_at          timestamptz not null,
  resolved_at         timestamptz,
  constraint guest_case_states_case_fkey
    foreign key (id, organization_id)
    references public.cases (id, organization_id)
    on delete cascade,
  constraint guest_case_states_customer_fkey
    foreign key (customer_user_id, organization_id)
    references public.profiles (id, org_id),
  constraint guest_case_states_triage_check
    check ((triage_state = 'decided') = (handled_by is not null))
);

comment on table public.guest_case_states is
  'Public projection of cases for the owning guest. Maintained only by trigger cases_sync_guest_state; no waiting reasons, priority, case type, playbook or commercial status.';

create index guest_case_states_case_org_idx
  on public.guest_case_states (id, organization_id);
create index guest_case_states_customer_idx
  on public.guest_case_states (customer_user_id, organization_id);

create function private.sync_guest_case_state()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  insert into public.guest_case_states as g (
    id, organization_id, customer_user_id, conversation_id, reservation_id,
    reference, category, subcategory, operational_status, control_mode,
    triage_state, handled_by, version, created_at, updated_at, resolved_at
  )
  select
    new.id, new.organization_id, c.customer_user_id, new.conversation_id, new.reservation_id,
    new.reference, new.category, new.subcategory, new.operational_status, new.control_mode,
    case when new.triage_mode is null then 'pending' else 'decided' end,
    case new.triage_mode
      when 'autonomous' then 'assistant'
      when 'auditor_approval' then 'assistant_with_staff_review'
      when 'human_escalation' then 'staff_team'
    end,
    new.version, new.created_at, new.updated_at, new.resolved_at
  from public.conversations c
  where c.id = new.conversation_id
    and c.organization_id = new.organization_id
  on conflict (id) do update set
    category           = excluded.category,
    subcategory        = excluded.subcategory,
    operational_status = excluded.operational_status,
    control_mode       = excluded.control_mode,
    triage_state       = excluded.triage_state,
    handled_by         = excluded.handled_by,
    version            = excluded.version,
    updated_at         = excluded.updated_at,
    resolved_at        = excluded.resolved_at;

  return null;
end;
$$;

revoke all on function private.sync_guest_case_state() from public, anon, authenticated;

create trigger cases_sync_guest_state
  after insert or update on public.cases
  for each row execute function private.sync_guest_case_state();

-- ---------------------------------------------------------------------------
-- Tasks, runs and delegations (durable work queue of the four agents)
-- ---------------------------------------------------------------------------

create table public.tasks (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete restrict,
  case_id           uuid not null,
  kind              text not null
    check (kind in ('triage', 'operational', 'commercial', 'verification', 'communication', 'human')),
  assigned_agent    text check (assigned_agent in ('concierge', 'operations', 'compensation', 'verifier')),
  assigned_user_id  uuid,
  assigned_queue    text,
  status            text not null default 'pending'
    check (status in ('pending', 'in_progress', 'waiting', 'blocked', 'done', 'failed', 'cancelled')),
  title             text not null check (length(title) between 1 and 200),
  waiting_reason    text check (length(waiting_reason) <= 300),
  attempts          integer not null default 0 check (attempts >= 0),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint tasks_id_org_key unique (id, organization_id),
  -- A task belongs to an agent or to a human, never to both.
  constraint tasks_single_assignee_check
    check (num_nonnulls(assigned_agent, assigned_user_id) <= 1),
  constraint tasks_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id),
  constraint tasks_assigned_user_fkey
    foreign key (assigned_user_id, organization_id)
    references public.profiles (id, org_id)
);

comment on table public.tasks is
  'Persistent tasks of a case. The worker leases agent tasks through agent_runs; the model call is never the queue.';

create index tasks_case_idx
  on public.tasks (case_id, organization_id);
create index tasks_assigned_user_idx
  on public.tasks (assigned_user_id, organization_id);
-- Worker pick-up: oldest pending agent task first.
create index tasks_pending_agent_idx
  on public.tasks (created_at)
  where status = 'pending' and assigned_agent is not null;

create table public.task_dependencies (
  organization_id     uuid not null references public.organizations (id) on delete restrict,
  task_id             uuid not null,
  depends_on_task_id  uuid not null,
  created_at          timestamptz not null default now(),
  constraint task_dependencies_pkey primary key (task_id, depends_on_task_id),
  constraint task_dependencies_not_self_check check (task_id <> depends_on_task_id),
  constraint task_dependencies_task_fkey
    foreign key (task_id, organization_id)
    references public.tasks (id, organization_id),
  constraint task_dependencies_depends_on_fkey
    foreign key (depends_on_task_id, organization_id)
    references public.tasks (id, organization_id)
);

create index task_dependencies_task_idx
  on public.task_dependencies (task_id, organization_id);
create index task_dependencies_depends_on_idx
  on public.task_dependencies (depends_on_task_id, organization_id);

create table public.agent_runs (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete restrict,
  case_id           uuid not null,
  task_id           uuid,
  agent_id          text not null check (agent_id in ('concierge', 'operations', 'compensation', 'verifier')),
  parent_run_id     uuid,
  status            text not null default 'queued'
    check (status in ('queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled')),
  -- MAX_RUN_ATTEMPTS = 3 (two retries).
  attempt           integer not null default 1 check (attempt between 1 and 3),
  model             text,
  -- Public one-line summary. Private reasoning is never stored.
  summary           text,
  error_code        text,
  lease_owner       text,
  lease_expires_at  timestamptz,
  input_tokens      integer check (input_tokens >= 0),
  output_tokens     integer check (output_tokens >= 0),
  started_at        timestamptz,
  finished_at       timestamptz,
  created_at        timestamptz not null default now(),
  constraint agent_runs_id_org_key unique (id, organization_id),
  constraint agent_runs_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id),
  constraint agent_runs_task_fkey
    foreign key (task_id, organization_id)
    references public.tasks (id, organization_id),
  constraint agent_runs_parent_fkey
    foreign key (parent_run_id, organization_id)
    references public.agent_runs (id, organization_id)
);

comment on table public.agent_runs is
  'One row per agent invocation on a task, with lease and attempt accounting for restart-safe execution.';

create index agent_runs_case_idx
  on public.agent_runs (case_id, organization_id);
create index agent_runs_task_idx
  on public.agent_runs (task_id, organization_id);
create index agent_runs_parent_idx
  on public.agent_runs (parent_run_id, organization_id);
-- Lease recovery after a worker restart.
create index agent_runs_active_lease_idx
  on public.agent_runs (lease_expires_at)
  where status in ('queued', 'running', 'waiting');

create table public.delegations (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  case_id          uuid not null,
  task_id          uuid not null,
  from_agent       text not null check (from_agent in ('concierge', 'operations', 'compensation', 'verifier')),
  to_agent         text not null check (to_agent in ('concierge', 'operations', 'compensation', 'verifier')),
  from_run_id      uuid not null,
  brief            text not null check (length(brief) between 1 and 2000),
  created_at       timestamptz not null default now(),
  constraint delegations_id_org_key unique (id, organization_id),
  constraint delegations_distinct_agents_check check (from_agent <> to_agent),
  constraint delegations_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id),
  constraint delegations_task_fkey
    foreign key (task_id, organization_id)
    references public.tasks (id, organization_id),
  constraint delegations_from_run_fkey
    foreign key (from_run_id, organization_id)
    references public.agent_runs (id, organization_id)
);

create index delegations_case_idx
  on public.delegations (case_id, organization_id);
create index delegations_task_idx
  on public.delegations (task_id, organization_id);
create index delegations_from_run_idx
  on public.delegations (from_run_id, organization_id);

-- ---------------------------------------------------------------------------
-- Triage fast path (AC29: one decision per case within 60 s)
-- ---------------------------------------------------------------------------

create table public.triage_jobs (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  case_id          uuid not null,
  trigger          text not null check (trigger in ('intake_submitted', 'first_message')),
  started_at       timestamptz not null default now(),
  -- TRIAGE_DEADLINE_MS = 60000. The failsafe escalates to a human once this passes.
  deadline_at      timestamptz not null default (now() + interval '60 seconds'),
  -- Set by trigger when the triage decision of the case is inserted.
  decided_at       timestamptz,
  created_at       timestamptz not null default now(),
  constraint triage_jobs_id_org_key unique (id, organization_id),
  -- One triage per case: a double trigger reuses the job.
  constraint triage_jobs_case_key unique (case_id),
  constraint triage_jobs_deadline_check
    check (deadline_at > started_at and deadline_at <= started_at + interval '60 seconds'),
  constraint triage_jobs_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id)
);

comment on table public.triage_jobs is
  'Triage clock of a case. Rows with decided_at is null and deadline_at <= now() are picked by the timeout failsafe (human_escalation).';

create index triage_jobs_case_org_idx
  on public.triage_jobs (case_id, organization_id);
-- Failsafe scan: undecided jobs ordered by deadline.
create index triage_jobs_undecided_deadline_idx
  on public.triage_jobs (deadline_at)
  where decided_at is null;

create table public.triage_decisions (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete restrict,
  case_id           uuid not null,
  trigger           text not null check (trigger in ('intake_submitted', 'first_message')),
  decision          text not null check (decision in ('autonomous', 'auditor_approval', 'human_escalation')),
  -- INTERNAL: the guest only ever sees who handles the case.
  reason            text not null check (length(reason) between 1 and 500),
  case_type         text check (case_type ~ '^[a-z0-9]+(_[a-z0-9]+)*$'),
  matched_rule_ids  text[] not null default '{}',
  confidence        numeric(4, 3) not null check (confidence between 0 and 1),
  decided_by        text not null check (decided_by in ('rules', 'model', 'timeout_failsafe')),
  started_at        timestamptz not null,
  decided_at        timestamptz not null default now(),
  latency_ms        integer not null check (latency_ms >= 0),
  deadline_missed   boolean not null default false,
  case_version      integer not null check (case_version >= 0),
  created_at        timestamptz not null default now(),
  constraint triage_decisions_id_org_key unique (id, organization_id),
  -- The first decision wins; a late model answer or a second failsafe cannot add another.
  constraint triage_decisions_case_key unique (case_id),
  constraint triage_decisions_failsafe_escalates_check
    check (decided_by <> 'timeout_failsafe' or decision = 'human_escalation'),
  constraint triage_decisions_times_check check (decided_at >= started_at),
  constraint triage_decisions_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id)
);

comment on table public.triage_decisions is
  'Exactly one append-only triage decision per case, with its latency. Staff-only.';

create index triage_decisions_case_org_idx
  on public.triage_decisions (case_id, organization_id);

create function private.mark_triage_job_decided()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.triage_jobs
     set decided_at = new.decided_at
   where case_id = new.case_id
     and decided_at is null;
  return null;
end;
$$;

revoke all on function private.mark_triage_job_decided() from public, anon, authenticated;

create trigger triage_decisions_mark_job
  after insert on public.triage_decisions
  for each row execute function private.mark_triage_job_decided();

create trigger triage_decisions_append_only
  before update or delete on public.triage_decisions
  for each row execute function private.reject_mutation();

-- ---------------------------------------------------------------------------
-- Service requests (maintenance / cleaning) and evidence
-- ---------------------------------------------------------------------------

create table public.service_requests (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  case_id          uuid not null,
  task_id          uuid not null,
  kind             text not null check (kind in ('maintenance', 'housekeeping', 'it_support', 'other')),
  -- requested is NOT "technician confirmed" (AC07).
  status           text not null default 'requested'
    check (status in ('requested', 'accepted', 'scheduled', 'completed', 'failed', 'cancelled')),
  -- staff_members.external_ref chosen by routing (team or person).
  provider_ref     text not null check (length(provider_ref) > 0),
  description      text not null check (length(description) <= 1000),
  scheduled_for    timestamptz,
  accepted_at      timestamptz,
  -- SimulatedMarker when the provider is the labelled simulated maintenance provider.
  simulation       jsonb check (simulation is null or coalesce(simulation ->> 'simulated', '') = 'true'),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint service_requests_id_org_key unique (id, organization_id),
  -- A time can only be announced after a recorded acceptance.
  constraint service_requests_schedule_needs_acceptance_check
    check (scheduled_for is null or accepted_at is not null),
  constraint service_requests_accepted_status_check
    check (status not in ('accepted', 'scheduled') or accepted_at is not null),
  constraint service_requests_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id),
  constraint service_requests_task_fkey
    foreign key (task_id, organization_id)
    references public.tasks (id, organization_id)
);

create index service_requests_case_idx
  on public.service_requests (case_id, organization_id);
create index service_requests_task_idx
  on public.service_requests (task_id, organization_id);

create table public.evidence (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  case_id          uuid not null,
  task_id          uuid,
  kind             text not null
    check (kind in (
      'provider_acceptance', 'operator_report', 'guest_confirmation',
      'payment_record', 'photo', 'verification'
    )),
  -- EvidenceSource. There is deliberately no "agent" source: text written by
  -- an agent is never evidence of an external or physical result (PRD §11, AC11).
  source           jsonb not null
    check (
      (source ->> 'type') is not null
      and source ->> 'type' in ('human', 'guest', 'integration', 'simulated_provider', 'verifier')
    ),
  summary          text not null check (length(summary) <= 500),
  storage_path     text,
  data             jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  -- Only rows explicitly shared by the server are readable by the guest.
  guest_visible    boolean not null default false,
  recorded_at      timestamptz not null default now(),
  constraint evidence_id_org_key unique (id, organization_id),
  constraint evidence_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id),
  constraint evidence_task_fkey
    foreign key (task_id, organization_id)
    references public.tasks (id, organization_id)
);

create index evidence_case_idx
  on public.evidence (case_id, organization_id);
create index evidence_task_idx
  on public.evidence (task_id, organization_id);

-- ---------------------------------------------------------------------------
-- Human escalation and conversation control (takeover)
-- ---------------------------------------------------------------------------

create table public.human_tasks (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete restrict,
  case_id             uuid not null,
  reason              text not null check (length(reason) between 1 and 500),
  queue               text not null check (length(queue) > 0),
  assignee_user_id    uuid,
  status              text not null default 'open' check (status in ('open', 'assigned', 'done', 'cancelled')),
  created_by_user_id  uuid,
  created_by_agent    text check (created_by_agent in ('concierge', 'operations', 'compensation', 'verifier')),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint human_tasks_id_org_key unique (id, organization_id),
  constraint human_tasks_single_creator_check
    check (num_nonnulls(created_by_user_id, created_by_agent) <= 1),
  constraint human_tasks_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id),
  constraint human_tasks_assignee_fkey
    foreign key (assignee_user_id, organization_id)
    references public.profiles (id, org_id),
  constraint human_tasks_created_by_user_fkey
    foreign key (created_by_user_id, organization_id)
    references public.profiles (id, org_id)
);

comment on table public.human_tasks is
  'Escalations to people. An open human task is not proof that anyone accepted the work.';

create index human_tasks_case_idx
  on public.human_tasks (case_id, organization_id);
create index human_tasks_assignee_idx
  on public.human_tasks (assignee_user_id, organization_id);
create index human_tasks_created_by_user_idx
  on public.human_tasks (created_by_user_id, organization_id);

create table public.conversation_controls (
  conversation_id   uuid primary key,
  organization_id   uuid not null references public.organizations (id) on delete restrict,
  mode              text not null default 'agents' check (mode in ('agents', 'human')),
  owner_user_id     uuid,
  -- Incremented on every take/release; agent publications carrying an older value are dropped (AC16).
  control_version   integer not null default 0 check (control_version >= 0),
  lease_expires_at  timestamptz,
  -- INTERNAL note left by the auditor when handing back.
  handback_summary  text check (length(handback_summary) <= 2000),
  updated_at        timestamptz not null default now(),
  -- Human control always has an identified owner; agent control has none.
  constraint conversation_controls_owner_check
    check ((mode = 'human') = (owner_user_id is not null)),
  constraint conversation_controls_conversation_fkey
    foreign key (conversation_id, organization_id)
    references public.conversations (id, organization_id),
  constraint conversation_controls_owner_fkey
    foreign key (owner_user_id, organization_id)
    references public.profiles (id, org_id)
);

create index conversation_controls_conversation_org_idx
  on public.conversation_controls (conversation_id, organization_id);
create index conversation_controls_owner_idx
  on public.conversation_controls (owner_user_id, organization_id);

-- ---------------------------------------------------------------------------
-- updated_at triggers (cases handles its own in guard_case_update)
-- ---------------------------------------------------------------------------

create trigger conversations_set_updated_at
  before update on public.conversations
  for each row execute function private.set_updated_at();
create trigger guest_intakes_set_updated_at
  before update on public.guest_intakes
  for each row execute function private.set_updated_at();
create trigger tasks_set_updated_at
  before update on public.tasks
  for each row execute function private.set_updated_at();
create trigger service_requests_set_updated_at
  before update on public.service_requests
  for each row execute function private.set_updated_at();
create trigger human_tasks_set_updated_at
  before update on public.human_tasks
  for each row execute function private.set_updated_at();
create trigger conversation_controls_set_updated_at
  before update on public.conversation_controls
  for each row execute function private.set_updated_at();
