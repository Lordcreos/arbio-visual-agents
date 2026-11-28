-- Domain schema, part 3/4 (WP-B2): auditor review, compensation, payments,
-- refunds, the append-only event log, the outbox and tool idempotency.
--
-- Shapes mirror packages/contracts/src/{review,compensation,events,tools}.ts in
-- snake_case. Same conventions as part 1/4. Privileges, RLS and Realtime are
-- set in part 4/4.

-- ---------------------------------------------------------------------------
-- Auditor review (PRD §24)
-- ---------------------------------------------------------------------------

create table public.approval_requests (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete restrict,
  case_id             uuid not null,
  task_id             uuid,
  run_id              uuid,
  requested_by_agent  text not null
    check (requested_by_agent in ('concierge', 'operations', 'compensation', 'verifier')),
  action              text not null
    check (action in ('issue_coupon', 'request_refund', 'resolve_case', 'request_service', 'other')),
  -- Exact parameters that will be executed if approved.
  params              jsonb not null check (jsonb_typeof(params) = 'object'),
  summary             text not null check (length(summary) between 1 and 500),
  -- sha256 of the canonical params: an approval binds to hash + version (AC25).
  proposal_hash       text not null check (length(proposal_hash) >= 16),
  proposal_version    integer not null default 1 check (proposal_version >= 1),
  policy_id           text,
  policy_version      integer check (policy_version > 0),
  evidence_ids        uuid[] not null default '{}',
  verifier_result     jsonb check (verifier_result is null or jsonb_typeof(verifier_result) = 'object'),
  status              text not null default 'pending'
    check (status in (
      'pending', 'approved', 'changes_requested', 'rejected', 'escalated', 'expired', 'cancelled'
    )),
  created_at          timestamptz not null default now(),
  decided_at          timestamptz,
  constraint approval_requests_id_org_key unique (id, organization_id),
  constraint approval_requests_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id),
  constraint approval_requests_task_fkey
    foreign key (task_id, organization_id)
    references public.tasks (id, organization_id),
  constraint approval_requests_run_fkey
    foreign key (run_id, organization_id)
    references public.agent_runs (id, organization_id)
);

comment on table public.approval_requests is
  'Exact proposals waiting for an auditor decision. The server re-validates hash, version, policy and limits before executing an approval.';

create index approval_requests_case_idx
  on public.approval_requests (case_id, organization_id);
create index approval_requests_task_idx
  on public.approval_requests (task_id, organization_id);
create index approval_requests_run_idx
  on public.approval_requests (run_id, organization_id);
-- "Requires your decision" inbox.
create index approval_requests_pending_idx
  on public.approval_requests (organization_id, created_at)
  where status = 'pending';

create table public.review_decisions (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete restrict,
  request_id        uuid not null,
  -- Auth identity of the human who decided. Never an agent, never inferred.
  auditor_user_id   uuid not null,
  decision          text not null check (decision in ('approve', 'request_changes', 'reject', 'escalate')),
  reason            text check (length(reason) <= 1000),
  proposal_version  integer not null check (proposal_version >= 1),
  correlation_id    text not null check (length(correlation_id) > 0),
  created_at        timestamptz not null default now(),
  constraint review_decisions_id_org_key unique (id, organization_id),
  -- Everything except an approval carries a reason.
  constraint review_decisions_reason_required_check
    check (decision = 'approve' or coalesce(length(btrim(reason)), 0) > 0),
  constraint review_decisions_request_fkey
    foreign key (request_id, organization_id)
    references public.approval_requests (id, organization_id),
  constraint review_decisions_auditor_fkey
    foreign key (auditor_user_id, organization_id)
    references public.profiles (id, org_id)
);

comment on table public.review_decisions is
  'Append-only history of human decisions on approval requests.';

create index review_decisions_request_idx
  on public.review_decisions (request_id, organization_id);
create index review_decisions_auditor_idx
  on public.review_decisions (auditor_user_id, organization_id);

create trigger review_decisions_append_only
  before update or delete on public.review_decisions
  for each row execute function private.reject_mutation();

-- ---------------------------------------------------------------------------
-- Compensation (coupon / discount)
-- ---------------------------------------------------------------------------

create table public.compensations (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null references public.organizations (id) on delete restrict,
  case_id              uuid not null,
  reservation_id       uuid not null,
  -- Holder = the guest account of the reservation.
  holder_user_id       uuid not null,
  kind                 text not null check (kind in ('coupon', 'discount')),
  value_minor          bigint not null check (value_minor >= 0),
  value_currency       text not null check (value_currency ~ '^[A-Z]{3}$'),
  policy_id            text not null check (length(policy_id) > 0),
  policy_version       integer not null check (policy_version > 0),
  rule_id              text not null check (length(rule_id) > 0),
  -- issued is not delivered is not redeemed (PRD §11).
  status               text not null default 'proposed'
    check (status in (
      'proposed', 'pending_approval', 'approved', 'issued', 'delivered',
      'redeemed', 'expired', 'rejected', 'cancelled'
    )),
  uniqueness_key       text not null check (length(uniqueness_key) > 0),
  code                 text,
  expires_at           timestamptz,
  proposed_by          text not null check (proposed_by in ('concierge', 'operations', 'compensation', 'verifier')),
  approval_request_id  uuid,
  blocked_reason       text,
  -- SimulatedMarker: the demo policy is a labelled test policy.
  simulation           jsonb check (simulation is null or coalesce(simulation ->> 'simulated', '') = 'true'),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint compensations_id_org_key unique (id, organization_id),
  -- One benefit per incident, across retries and channels (AC09).
  constraint compensations_uniqueness_key unique (organization_id, uniqueness_key),
  constraint compensations_code_key unique (organization_id, code),
  -- A code exists exactly from the moment the benefit is issued.
  constraint compensations_code_when_issued_check
    check ((status in ('issued', 'delivered', 'redeemed', 'expired')) = (code is not null)),
  constraint compensations_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id),
  constraint compensations_reservation_fkey
    foreign key (reservation_id, organization_id)
    references public.reservations (id, organization_id),
  constraint compensations_holder_fkey
    foreign key (holder_user_id, organization_id)
    references public.profiles (id, org_id),
  constraint compensations_approval_fkey
    foreign key (approval_request_id, organization_id)
    references public.approval_requests (id, organization_id)
);

comment on table public.compensations is
  'Coupons and discounts. Guests read only their own benefits once issued; proposals, rejections and blocked reasons stay internal.';

create index compensations_case_idx
  on public.compensations (case_id, organization_id);
create index compensations_reservation_idx
  on public.compensations (reservation_id, organization_id);
create index compensations_holder_idx
  on public.compensations (holder_user_id, organization_id);
create index compensations_approval_idx
  on public.compensations (approval_request_id, organization_id);

-- ---------------------------------------------------------------------------
-- Payments and refunds (labelled simulated provider, PRD §18)
-- ---------------------------------------------------------------------------

create table public.payment_records (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete restrict,
  reservation_id     uuid not null,
  -- capture = money taken; authorization = pending hold, NOT a second charge (AC27).
  kind               text not null check (kind in ('capture', 'authorization', 'refund')),
  amount_minor       bigint not null check (amount_minor >= 0),
  amount_currency    text not null check (amount_currency ~ '^[A-Z]{3}$'),
  provider_ref       text not null check (length(provider_ref) > 0),
  -- Masked instrument only, never a full PAN.
  instrument_masked  text not null check (instrument_masked ~ '^[•*]{4} [0-9]{4}$'),
  status             text not null check (status in ('succeeded', 'pending', 'voided', 'failed')),
  occurred_at        timestamptz not null,
  -- Always simulated in this product: there is no real payment integration.
  simulation         jsonb not null check (coalesce(simulation ->> 'simulated', '') = 'true'),
  created_at         timestamptz not null default now(),
  constraint payment_records_id_org_key unique (id, organization_id),
  constraint payment_records_provider_ref_key unique (organization_id, provider_ref),
  constraint payment_records_reservation_fkey
    foreign key (reservation_id, organization_id)
    references public.reservations (id, organization_id)
);

comment on table public.payment_records is
  'Payment ledger of the labelled simulated provider. Staff-only; guests see refunds through refund_requests.';

create index payment_records_reservation_idx
  on public.payment_records (reservation_id, organization_id);

create table public.refund_requests (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null references public.organizations (id) on delete restrict,
  case_id              uuid not null,
  reservation_id       uuid not null,
  payment_record_id    uuid not null,
  amount_minor         bigint not null check (amount_minor >= 0),
  amount_currency      text not null check (amount_currency ~ '^[A-Z]{3}$'),
  -- requested is never "money returned".
  status               text not null default 'proposed'
    check (status in (
      'proposed', 'pending_approval', 'requested', 'provider_accepted',
      'completed', 'failed', 'rejected', 'cancelled'
    )),
  approval_request_id  uuid,
  provider_refund_ref  text,
  uniqueness_key       text not null check (length(uniqueness_key) > 0),
  simulation           jsonb not null check (coalesce(simulation ->> 'simulated', '') = 'true'),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint refund_requests_id_org_key unique (id, organization_id),
  -- Two clicks or two approvals never create two refunds (AC09, AC24).
  constraint refund_requests_uniqueness_key unique (organization_id, uniqueness_key),
  -- Refunds always need a human approval: nothing reaches the provider without one.
  constraint refund_requests_approval_before_provider_check
    check (
      status not in ('requested', 'provider_accepted', 'completed')
      or approval_request_id is not null
    ),
  constraint refund_requests_provider_ref_check
    check (status not in ('provider_accepted', 'completed') or provider_refund_ref is not null),
  constraint refund_requests_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id),
  constraint refund_requests_reservation_fkey
    foreign key (reservation_id, organization_id)
    references public.reservations (id, organization_id),
  constraint refund_requests_payment_fkey
    foreign key (payment_record_id, organization_id)
    references public.payment_records (id, organization_id),
  constraint refund_requests_approval_fkey
    foreign key (approval_request_id, organization_id)
    references public.approval_requests (id, organization_id)
);

create index refund_requests_case_idx
  on public.refund_requests (case_id, organization_id);
create index refund_requests_reservation_idx
  on public.refund_requests (reservation_id, organization_id);
create index refund_requests_payment_idx
  on public.refund_requests (payment_record_id, organization_id);
create index refund_requests_approval_idx
  on public.refund_requests (approval_request_id, organization_id);

-- ---------------------------------------------------------------------------
-- Action events (append-only audit log and resume cursor, AC13)
-- ---------------------------------------------------------------------------

create sequence public.action_events_seq as bigint;

revoke all on sequence public.action_events_seq from public, anon, authenticated;

create table public.action_events (
  id               uuid primary key default gen_random_uuid(),
  -- Resume cursor. Assigned by trigger under a per-organization lock.
  seq              bigint not null,
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  conversation_id  uuid,
  case_id          uuid,
  task_id          uuid,
  run_id           uuid,
  parent_run_id    uuid,
  -- EventActor: agent | user | system | provider.
  actor            jsonb not null
    check (coalesce(actor ->> 'type', '') in ('agent', 'user', 'system', 'provider')),
  type             text not null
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
      'call.started', 'call.ended'
    )),
  target_ref       text,
  tool             text,
  status           text not null default 'ok'
    check (status in ('ok', 'pending', 'waiting', 'blocked', 'failed', 'conflict')),
  -- Guest-safe {key, params}; null = not guest-visible. The table itself is staff-only.
  public_summary   jsonb check (public_summary is null or jsonb_typeof(public_summary) = 'object'),
  -- INTERNAL payload (shape per type in contracts EVENT_PAYLOADS).
  payload          jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  case_version     integer check (case_version >= 0),
  created_at       timestamptz not null default now(),
  constraint action_events_seq_key unique (seq),
  constraint action_events_conversation_fkey
    foreign key (conversation_id, organization_id)
    references public.conversations (id, organization_id),
  constraint action_events_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id),
  constraint action_events_task_fkey
    foreign key (task_id, organization_id)
    references public.tasks (id, organization_id),
  constraint action_events_run_fkey
    foreign key (run_id, organization_id)
    references public.agent_runs (id, organization_id),
  constraint action_events_parent_run_fkey
    foreign key (parent_run_id, organization_id)
    references public.agent_runs (id, organization_id)
);

alter sequence public.action_events_seq owned by public.action_events.seq;

comment on table public.action_events is
  'Append-only log of auditable actions, written in the same transaction as the domain change. Staff-only: guests never receive the internal stream.';

-- Cursor reads: events of an organization (or a case) after seq N.
create index action_events_org_seq_idx
  on public.action_events (organization_id, seq);
create index action_events_case_idx
  on public.action_events (case_id, organization_id, seq);
create index action_events_conversation_idx
  on public.action_events (conversation_id, organization_id);
create index action_events_task_idx
  on public.action_events (task_id, organization_id);
create index action_events_run_idx
  on public.action_events (run_id, organization_id);
create index action_events_parent_run_idx
  on public.action_events (parent_run_id, organization_id);

-- Assigns seq while holding a transaction-scoped advisory lock per
-- organization. Writers of the same organization serialize from their first
-- event until commit, so seq order equals commit order: a reader that resumes
-- "after seq N" can never skip an event that commits late with a lower seq
-- (AC13). Writers should emit events at the end of their transaction to keep
-- the lock short.
create function private.assign_action_event_seq()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('action_events:' || new.organization_id::text, 0)
  );
  new.seq := nextval('public.action_events_seq');
  return new;
end;
$$;

revoke all on function private.assign_action_event_seq() from public, anon, authenticated;

create trigger action_events_assign_seq
  before insert on public.action_events
  for each row execute function private.assign_action_event_seq();

create trigger action_events_append_only
  before update or delete on public.action_events
  for each row execute function private.reject_mutation();

-- ---------------------------------------------------------------------------
-- Outbox (external deliveries: guest chat/voice, simulated providers)
-- ---------------------------------------------------------------------------

create table public.outbox_messages (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  case_id          uuid,
  -- guest_chat | guest_voice | maintenance_provider | payment_provider | ...
  destination      text not null check (length(destination) > 0),
  dedupe_key       text not null check (length(dedupe_key) > 0),
  payload          jsonb not null check (jsonb_typeof(payload) = 'object'),
  -- No "delivered" before the acknowledgement; without one the state is "unknown".
  status           text not null default 'pending'
    check (status in ('pending', 'in_flight', 'delivered', 'unknown', 'failed', 'dropped')),
  attempts         integer not null default 0 check (attempts >= 0),
  -- Takeover drops pending agent publications whose control version is stale (AC16).
  control_version  integer check (control_version >= 0),
  next_attempt_at  timestamptz,
  last_error       text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint outbox_messages_id_org_key unique (id, organization_id),
  constraint outbox_messages_dedupe_key unique (organization_id, dedupe_key),
  constraint outbox_messages_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id)
);

create index outbox_messages_case_idx
  on public.outbox_messages (case_id, organization_id);
-- Dispatcher scan.
create index outbox_messages_due_idx
  on public.outbox_messages (next_attempt_at)
  where status in ('pending', 'in_flight');

create trigger outbox_messages_set_updated_at
  before update on public.outbox_messages
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------
-- Tool idempotency (AC09)
-- ---------------------------------------------------------------------------

create table public.idempotency_keys (
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  key              text not null check (length(key) between 8 and 200),
  tool             text not null check (length(tool) > 0),
  -- Same key + same hash = replay of the stored result; same key + other hash = invalid.
  request_hash     text not null check (length(request_hash) > 0),
  result           jsonb,
  created_at       timestamptz not null default now(),
  constraint idempotency_keys_pkey primary key (organization_id, key)
);

comment on table public.idempotency_keys is
  'One row per executed tool call, committed with its effect and events in a single transaction.';

-- ---------------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------------

create trigger compensations_set_updated_at
  before update on public.compensations
  for each row execute function private.set_updated_at();
create trigger refund_requests_set_updated_at
  before update on public.refund_requests
  for each row execute function private.set_updated_at();
