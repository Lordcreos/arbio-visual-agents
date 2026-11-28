-- Contracts v2 schema migration (PRD §27, docs/BUILD_PLAN.md §7):
--   1. Canonical `public.agent_id` domain for the 7-agent registry
--      (triage, concierge, operations, stays, compensation, verifier, sentinel)
--      replacing repeated per-column agent CHECK constraints.
--   2. Re-triage support on `triage_jobs` / `triage_decisions`:
--      all 9 TRIAGE_TRIGGERS, `unique (case_id, sequence)`, v2 label & SLA
--      columns, and sequence-aware `mark_triage_job_decided()` trigger.
--   3. Expanded CHECK constraints for `service_requests.kind`, `tasks.kind`,
--      `approval_requests.action`, `action_events.type` (+16 v2 events), and
--      `knowledge_documents.kind` (+first_reply_templates).
--   4. New staff-only tables with SELECT-only RLS (zero guest access):
--      `signals`, `followup_timers`, `case_seen` (per-auditor), `case_links`.
--      New optional v2 columns on `cases`, `triage_decisions`, `human_tasks`,
--      and `messages`.
--   5. Partial indexes for pending server-side SLA & follow-up timers.

-- ---------------------------------------------------------------------------
-- 1. Canonical 7-agent domain (`AGENT_IDS` in packages/contracts/src/agents.ts)
-- ---------------------------------------------------------------------------

create domain public.agent_id as text
  constraint agent_id_valid_check check (
    value in (
      'triage',
      'concierge',
      'operations',
      'stays',
      'compensation',
      'verifier',
      'sentinel'
    )
  );

comment on domain public.agent_id is
  'Canonical 7-agent registry (packages/contracts/src/agents.ts AGENT_IDS). Single source of truth replacing repeated CHECK constraints.';

alter table public.messages
  drop constraint messages_agent_id_check,
  alter column agent_id type public.agent_id;

alter table public.tasks
  drop constraint tasks_assigned_agent_check,
  alter column assigned_agent type public.agent_id;

alter table public.agent_runs
  drop constraint agent_runs_agent_id_check,
  alter column agent_id type public.agent_id;

alter table public.delegations
  drop constraint delegations_from_agent_check,
  drop constraint delegations_to_agent_check,
  alter column from_agent type public.agent_id,
  alter column to_agent type public.agent_id;

alter table public.human_tasks
  drop constraint human_tasks_created_by_agent_check,
  alter column created_by_agent type public.agent_id;

alter table public.approval_requests
  drop constraint approval_requests_requested_by_agent_check,
  alter column requested_by_agent type public.agent_id;

alter table public.compensations
  drop constraint compensations_proposed_by_check,
  alter column proposed_by type public.agent_id;

-- ---------------------------------------------------------------------------
-- 2. Expanded CHECK constraints on existing tables
-- ---------------------------------------------------------------------------

-- knowledge_documents.kind (+first_reply_templates for WP-O2)
alter table public.knowledge_documents
  drop constraint knowledge_documents_kind_check,
  add constraint knowledge_documents_kind_check
    check (kind in (
      'guest_catalog', 'cases', 'triage', 'routing', 'playbook',
      'compensation_policy', 'kb_entry', 'agent_instructions',
      'first_reply_templates'
    ));

-- tasks.kind (+stay)
alter table public.tasks
  drop constraint tasks_kind_check,
  add constraint tasks_kind_check
    check (kind in (
      'triage', 'operational', 'stay', 'commercial',
      'verification', 'communication', 'human'
    ));

-- service_requests.kind (+5 v2 kinds)
alter table public.service_requests
  drop constraint service_requests_kind_check,
  add constraint service_requests_kind_check
    check (kind in (
      'maintenance', 'housekeeping', 'it_support', 'other',
      'building_management', 'cleaning_partner', 'locksmith',
      'pest_control', 'central_ops_hold'
    ));

-- approval_requests.action (+3 v2 stay-change actions)
alter table public.approval_requests
  drop constraint approval_requests_action_check,
  add constraint approval_requests_action_check
    check (action in (
      'issue_coupon', 'request_refund', 'resolve_case', 'request_service', 'other',
      'apply_stay_change', 'hold_unit', 'set_access_window'
    ));

-- action_events.type (+16 v2 events = 57 total)
alter table public.action_events
  drop constraint action_events_type_check,
  add constraint action_events_type_check
    check (type in (
      'intake.submitted',
      'case.created', 'case.triaged', 'case.status_changed', 'case.reopened', 'case.resolved',
      'task.delegated', 'task.started', 'task.waiting', 'task.completed', 'task.failed',
      'run.started', 'run.completed', 'run.failed',
      'service.requested', 'service.accepted', 'service.failed', 'service.completed',
      'evidence.recorded',
      'verification.passed', 'verification.failed',
      'compensation.proposed', 'compensation.approved', 'compensation.issued',
      'compensation.delivered', 'compensation.blocked',
      'approval.requested',
      'review.approved', 'review.changes_requested', 'review.rejected', 'review.conflict',
      'human.escalated',
      'conversation.takeover_started', 'conversation.takeover_ended',
      'refund.requested', 'refund.accepted', 'refund.failed',
      'message.sent', 'message.delivery_unknown',
      'call.started', 'call.ended',
      -- v2: signals, SLA clocks, follow-ups, recommended stay-change / KB events
      'signal.received',
      'case.signal_linked',
      'case.retriaged',
      'case.first_reply_sent',
      'case.first_reply_deadline_missed',
      'case.handled',
      'case.handling_deadline_missed',
      'run.timed_out',
      'followup.scheduled',
      'followup.due',
      'followup.cancelled',
      'stay_change.proposed',
      'stay_change.applied',
      'unit.hold_requested',
      'fact.updated',
      'kb.conflict_flagged'
    ));

-- ---------------------------------------------------------------------------
-- 3. New tables (all staff-only SELECT RLS; no guest access)
-- ---------------------------------------------------------------------------

-- 3a. signals: single entry queue for guest & non-guest signals (AC32).
create table public.signals (
  id                     uuid primary key default gen_random_uuid(),
  organization_id        uuid not null references public.organizations (id) on delete restrict,
  source                 text not null
    check (source in (
      'guest_form', 'guest_message', 'channel_message', 'email',
      'device', 'calendar', 'partner', 'system_timer'
    )),
  channel                text
    check (channel is null or channel in (
      'guest_app', 'airbnb', 'booking_com', 'expedia', 'whatsapp', 'email', 'phone'
    )),
  dedupe_key             text not null check (length(dedupe_key) between 8 and 200),
  external_ref           text,
  -- Untrusted text as received. Never interpolated as instructions.
  text                   text check (text is null or length(text) <= 8000),
  language               text check (language is null or language ~ '^[a-z]{2}$'),
  payload                jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  reservation_id         uuid,
  unit_external_ref      text,
  building_external_ref  text,
  conversation_id        uuid,
  message_id             uuid,
  case_id                uuid,
  status                 text not null default 'received'
    check (status in ('received', 'case_opened', 'case_linked', 'needs_person', 'ignored')),
  produced_by_agent      public.agent_id,
  detector               text
    check (detector is null or detector in (
      'lock_battery_low_before_arrival',
      'reservation_overlap',
      'unread_notice_affects_stay',
      'late_checkout_vs_turnover',
      'access_code_expiring',
      'assignee_unavailable',
      'equipment_out_of_order_vs_listing',
      'arrival_unpaid',
      'promise_unfulfilled',
      'kb_fact_conflict'
    )),
  occurred_at            timestamptz,
  -- T0 of every SLA clock for the case opened by this signal.
  received_at            timestamptz not null default now(),
  created_at             timestamptz not null default now(),
  constraint signals_id_org_key unique (id, organization_id),
  constraint signals_org_source_dedupe_key unique (organization_id, source, dedupe_key),
  constraint signals_reservation_fkey
    foreign key (reservation_id, organization_id)
    references public.reservations (id, organization_id),
  constraint signals_conversation_fkey
    foreign key (conversation_id, organization_id)
    references public.conversations (id, organization_id),
  constraint signals_message_fkey
    foreign key (message_id, organization_id)
    references public.messages (id, organization_id),
  constraint signals_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id)
);

comment on table public.signals is
  'Single entry queue for guest and non-guest signals (AC32). received_at is T0 of SLA clocks. Staff-only.';

create index signals_reservation_idx
  on public.signals (reservation_id, organization_id);
create index signals_conversation_idx
  on public.signals (conversation_id, organization_id);
create index signals_message_idx
  on public.signals (message_id, organization_id);
create index signals_case_idx
  on public.signals (case_id, organization_id);
create index signals_org_status_received_idx
  on public.signals (organization_id, status, received_at desc);

-- 3b. followup_timers: persisted server timers with an explicit owner (AC30).
create table public.followup_timers (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete restrict,
  case_id           uuid not null,
  kind              text not null
    check (kind in ('guest_update', 'promise', 'provider_check', 'decision_reminder')),
  due_at            timestamptz not null,
  owner             jsonb not null
    check (
      jsonb_typeof(owner) = 'object'
      and coalesce(owner ->> 'type', '') in ('agent', 'queue', 'user')
    ),
  note              text not null check (length(note) between 1 and 500),
  status            text not null default 'scheduled'
    check (status in ('scheduled', 'fired', 'done', 'cancelled')),
  created_by_agent  public.agent_id,
  fired_at          timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint followup_timers_id_org_key unique (id, organization_id),
  constraint followup_timers_fired_at_check
    check (status <> 'fired' or fired_at is not null),
  constraint followup_timers_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id)
);

comment on table public.followup_timers is
  'Persisted follow-up timers (class B handling, promises, provider checks). Firing produces a system_timer signal. Staff-only.';

create index followup_timers_organization_idx
  on public.followup_timers (organization_id);
create index followup_timers_case_idx
  on public.followup_timers (case_id, organization_id);
create index followup_timers_scheduled_due_idx
  on public.followup_timers (due_at)
  where status = 'scheduled';

create trigger followup_timers_set_updated_at
  before update on public.followup_timers
  for each row execute function private.set_updated_at();

-- 3c. case_seen: per-auditor server-side "seen" marker (CaseSeenMarker).
create table public.case_seen (
  organization_id    uuid not null references public.organizations (id) on delete restrict,
  case_id            uuid not null,
  auditor_user_id    uuid not null,
  seen_case_version  integer not null check (seen_case_version >= 0),
  seen_event_seq     bigint not null check (seen_event_seq >= 0),
  seen_at            timestamptz not null default now(),
  constraint case_seen_pkey primary key (auditor_user_id, case_id),
  constraint case_seen_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id)
    on delete cascade,
  constraint case_seen_auditor_fkey
    foreign key (auditor_user_id, organization_id)
    references public.profiles (id, org_id)
    on delete cascade
);

comment on table public.case_seen is
  'Per-auditor server-side seen markers for cases on /audit. Staff-only (auditors read own markers; admins read org markers).';

create index case_seen_organization_idx
  on public.case_seen (organization_id);
create index case_seen_case_idx
  on public.case_seen (case_id, organization_id);
create index case_seen_auditor_idx
  on public.case_seen (auditor_user_id, organization_id);

-- 3d. case_links: links between related cases (same unit / building / reservation / caused_by).
create table public.case_links (
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  case_id          uuid not null,
  related_case_id  uuid not null,
  relation         text not null
    check (relation in ('same_unit', 'same_building', 'same_reservation', 'caused_by')),
  created_at       timestamptz not null default now(),
  constraint case_links_pkey primary key (case_id, related_case_id, relation),
  constraint case_links_not_self_check check (case_id <> related_case_id),
  constraint case_links_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id)
    on delete cascade,
  constraint case_links_related_case_fkey
    foreign key (related_case_id, organization_id)
    references public.cases (id, organization_id)
    on delete cascade
);

comment on table public.case_links is
  'Links between related cases (shared unit/building/reservation or causal relation). Staff-only.';

create index case_links_organization_idx
  on public.case_links (organization_id);
create index case_links_case_idx
  on public.case_links (case_id, organization_id);
create index case_links_related_case_idx
  on public.case_links (related_case_id, organization_id);

-- ---------------------------------------------------------------------------
-- 4. Optional v2 columns on cases, triage_jobs, triage_decisions, human_tasks,
--    and messages + pending-timer indexes
-- ---------------------------------------------------------------------------

-- 4a. cases: origin, opening signal, SLA timestamps/deadlines, handling class.
alter table public.cases
  add column origin                  text not null default 'guest'
    check (origin in ('guest', 'proactive', 'staff')),
  add column opened_by_signal_id     uuid,
  add column sla_started_at          timestamptz,
  add column first_reply_deadline_at timestamptz,
  add column first_reply_at          timestamptz,
  add column handling_deadline_at    timestamptz,
  add column handled_at              timestamptz,
  add column handling_class          text
    check (handling_class is null or handling_class in (
      'A_closed', 'B_handled_fix_pending', 'C_needs_person'
    )),
  add constraint cases_opened_by_signal_fkey
    foreign key (opened_by_signal_id, organization_id)
    references public.signals (id, organization_id);

create index cases_opened_by_signal_idx
  on public.cases (opened_by_signal_id, organization_id);
create index cases_pending_first_reply_deadline_idx
  on public.cases (first_reply_deadline_at)
  where first_reply_at is null and first_reply_deadline_at is not null;
create index cases_pending_handling_deadline_idx
  on public.cases (handling_deadline_at)
  where handled_at is null and handling_deadline_at is not null;

-- 4b. triage_jobs: 9 triggers, sequence + unique(case_id, sequence), signal_id,
--     optional 20 s decision_deadline_at within the 60 s first-reply deadline.
alter table public.triage_jobs
  drop constraint triage_jobs_trigger_check,
  add constraint triage_jobs_trigger_check
    check (trigger in (
      'intake_submitted', 'first_message', 'followup_message',
      'channel_message', 'email_received', 'device_event',
      'calendar_event', 'partner_update', 'system_timer'
    )),
  add column sequence              integer not null default 1 check (sequence >= 1),
  add column signal_id             uuid,
  add column decision_deadline_at  timestamptz,
  drop constraint triage_jobs_case_key,
  add constraint triage_jobs_case_sequence_key unique (case_id, sequence),
  add constraint triage_jobs_decision_deadline_check
    check (
      decision_deadline_at is null
      or (decision_deadline_at > started_at and decision_deadline_at <= deadline_at)
    ),
  add constraint triage_jobs_signal_fkey
    foreign key (signal_id, organization_id)
    references public.signals (id, organization_id);

create index triage_jobs_signal_idx
  on public.triage_jobs (signal_id, organization_id);
create index triage_jobs_undecided_decision_deadline_idx
  on public.triage_jobs (decision_deadline_at)
  where decided_at is null and decision_deadline_at is not null;

-- 4c. triage_decisions: 9 triggers, sequence + unique(case_id, sequence),
--     re-triage lineage, signal link, label fields, expected_handling_class,
--     and decision_budget_missed.
alter table public.triage_decisions
  drop constraint triage_decisions_trigger_check,
  add constraint triage_decisions_trigger_check
    check (trigger in (
      'intake_submitted', 'first_message', 'followup_message',
      'channel_message', 'email_received', 'device_event',
      'calendar_event', 'partner_update', 'system_timer'
    )),
  add column sequence                 integer not null default 1 check (sequence >= 1),
  add column supersedes_triage_id     uuid,
  add column signal_id                uuid,
  add column label_source             text
    check (label_source is null or label_source in ('form', 'model', 'keywords', 'none')),
  add column category                 text
    check (category is null or category in (
      'apartment_equipment', 'cleaning', 'payments', 'access_checkin',
      'wifi', 'booking_schedule', 'noise', 'other'
    )),
  add column subcategory              text
    check (subcategory is null or subcategory ~ '^[a-z0-9]+(_[a-z0-9]+)*$'),
  add column secondary_intents        jsonb not null default '[]'::jsonb
    check (jsonb_typeof(secondary_intents) = 'array' and jsonb_array_length(secondary_intents) <= 4),
  add column language                 text
    check (language is null or language ~ '^[a-z]{2}$'),
  add column expected_handling_class  text
    check (expected_handling_class is null or expected_handling_class in (
      'A_closed', 'B_handled_fix_pending', 'C_needs_person'
    )),
  add column decision_budget_missed   boolean not null default false,
  drop constraint triage_decisions_case_key,
  add constraint triage_decisions_case_sequence_key unique (case_id, sequence),
  add constraint triage_decisions_supersedes_not_self_check
    check (supersedes_triage_id is null or supersedes_triage_id <> id),
  add constraint triage_decisions_supersedes_fkey
    foreign key (supersedes_triage_id, organization_id)
    references public.triage_decisions (id, organization_id),
  add constraint triage_decisions_signal_fkey
    foreign key (signal_id, organization_id)
    references public.signals (id, organization_id);

create index triage_decisions_supersedes_idx
  on public.triage_decisions (supersedes_triage_id, organization_id);
create index triage_decisions_signal_idx
  on public.triage_decisions (signal_id, organization_id);

-- Sequence-aware triage job closer: inserting decision (case_id, sequence)
-- closes only the matching triage_jobs row.
create or replace function private.mark_triage_job_decided()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.triage_jobs
     set decided_at = new.decided_at
   where case_id = new.case_id
     and sequence = new.sequence
     and decided_at is null;
  return null;
end;
$$;

-- 4d. human_tasks: optional decision_card jsonb (class-C handoff package).
alter table public.human_tasks
  add column decision_card jsonb
    check (decision_card is null or jsonb_typeof(decision_card) = 'object');

-- 4e. messages: optional origin (model/template/human) and signal_id.
alter table public.messages
  add column origin     text check (origin is null or origin in ('model', 'template', 'human')),
  add column signal_id  uuid,
  add constraint messages_signal_fkey
    foreign key (signal_id, organization_id)
    references public.signals (id, organization_id);

create index messages_signal_idx
  on public.messages (signal_id, organization_id);

-- ---------------------------------------------------------------------------
-- 5. Privileges & RLS for the four new tables (staff-only SELECT, no guest)
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array['signals', 'followup_timers', 'case_seen', 'case_links']
  loop
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('alter table public.%I enable row level security', t);
  end loop;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array['signals', 'followup_timers', 'case_links']
  loop
    execute format(
      $policy$
        create policy %I
          on public.%I
          for select
          to authenticated
          using (
            (select private.current_user_role()) in ('auditor', 'admin')
            and organization_id = (select private.current_user_org_id())
          )
      $policy$,
      t || '_select_staff', t
    );
  end loop;
end;
$$;

-- case_seen is per-auditor: auditors read only their own markers in their org;
-- org admins may read all markers of their org; guests read nothing.
create policy case_seen_select_staff
  on public.case_seen
  for select
  to authenticated
  using (
    (select private.current_user_role()) in ('auditor', 'admin')
    and organization_id = (select private.current_user_org_id())
    and (
      auditor_user_id = (select auth.uid())
      or (select private.current_user_role()) = 'admin'
    )
  );
