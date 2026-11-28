-- Guest column privacy (security finding I6): close PostgREST / Realtime
-- column leaks on domain tables that contain internal columns.
--
-- Problem:
--   PostgreSQL RLS is row-level only and guests share the `authenticated` role
--   with staff (`auditor` / `admin`), so table-wide SELECT on base tables
--   allowed guests to read internal columns of their own rows:
--     * compensations   (blocked_reason, rule_id, policy_id, proposed_by, approval_request_id, ...)
--     * refund_requests (payment_record_id, provider_refund_ref, uniqueness_key, approval_request_id)
--     * evidence        (data, storage_path, source, task_id)
--     * messages        (author_user_id, agent_id, client_message_id, delivery_status)
--     * reservations    (guest_notes, cancellation_policy, external_ref, ...)
--
-- Fix:
--   1. Restrict SELECT policies on those five base tables to staff roles
--      (`auditor`, `admin`) of the same organization only. Guests now receive
--      zero rows from the base tables (and zero Realtime events on `messages`).
--   2. Expose five `security_invoker = true` views in `public` carrying ONLY
--      guest-safe columns aligned with `packages/contracts/src/projection.ts`:
--        - public.public_compensations
--        - public.public_refunds
--        - public.public_evidence
--        - public.public_messages
--        - public.public_reservations
--      Each view reads from a `STABLE SECURITY DEFINER` helper in the
--      unexposed `private` schema (with `set search_path = ''`) that enforces
--      both organization scoping and guest ownership / visibility filtering.

-- ---------------------------------------------------------------------------
-- 1. Restrict the five base tables to staff roles (auditor / admin) only
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array[
    'compensations', 'refund_requests', 'evidence', 'messages', 'reservations'
  ]
  loop
    execute format('drop policy %I on public.%I', t || '_select_authorized', t);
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

comment on table public.compensations is
  'Coupons and discounts. Staff-only base table (contains policy/rule/approval/blocked_reason); guests read public.public_compensations.';
comment on table public.refund_requests is
  'Refund requests. Staff-only base table (contains payment_record_id/provider_refund_ref/uniqueness_key/approval_request_id); guests read public.public_refunds.';
comment on table public.evidence is
  'Evidence records. Staff-only base table (contains source/storage_path/data); guests read public.public_evidence.';
comment on table public.messages is
  'Conversation messages. Staff-only base table (contains author_user_id/agent_id/client_message_id and internal rows); guests read public.public_messages or the API.';
comment on table public.reservations is
  'Reservations imported from the Arbio dataset. Staff-only base table (contains guest_notes/cancellation_policy); guests read public.public_reservations.';

-- ---------------------------------------------------------------------------
-- 2. Private projection functions (non-exposed schema, fixed empty search_path)
--    Each enforces:
--      * same organization via private.current_user_org_id() (fails closed if
--        no profile or no JWT claims)
--      * staff (auditor/admin) see own org's projected rows; guests see ONLY
--        their own rows passing the guest-visibility cut
--      * ONLY guest-safe columns leave the function
-- ---------------------------------------------------------------------------

create function private.public_compensations_rows()
returns table (
  id              uuid,
  organization_id uuid,
  case_id         uuid,
  reservation_id  uuid,
  kind            text,
  status          text,
  value_minor     bigint,
  value_currency  text,
  code            text,
  expires_at      timestamptz,
  simulated       boolean,
  created_at      timestamptz,
  updated_at      timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    c.id,
    c.organization_id,
    c.case_id,
    c.reservation_id,
    c.kind,
    c.status,
    c.value_minor,
    c.value_currency,
    c.code,
    c.expires_at,
    (c.simulation is not null) as simulated,
    c.created_at,
    c.updated_at
  from public.compensations c
  where c.status in ('issued', 'delivered', 'redeemed', 'expired')
    and c.organization_id = (select private.current_user_org_id())
    and (
      (select private.current_user_role()) in ('auditor', 'admin')
      or c.holder_user_id = (select auth.uid())
    );
$$;

create function private.public_refunds_rows()
returns table (
  id              uuid,
  organization_id uuid,
  case_id         uuid,
  reservation_id  uuid,
  amount_minor    bigint,
  amount_currency text,
  status          text,
  simulated       boolean,
  created_at      timestamptz,
  updated_at      timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    r.id,
    r.organization_id,
    r.case_id,
    r.reservation_id,
    r.amount_minor,
    r.amount_currency,
    case r.status
      when 'pending_approval' then 'under_review'
      when 'requested' then 'requested'
      when 'provider_accepted' then 'processing'
      when 'completed' then 'completed'
      when 'failed' then 'declined'
      when 'rejected' then 'declined'
    end as status,
    (r.simulation is not null) as simulated,
    r.created_at,
    r.updated_at
  from public.refund_requests r
  where r.status not in ('proposed', 'cancelled')
    and r.organization_id = (select private.current_user_org_id())
    and (
      (select private.current_user_role()) in ('auditor', 'admin')
      or exists (
        select 1
        from public.reservations res
        where res.id = r.reservation_id
          and res.organization_id = r.organization_id
          and res.customer_user_id = (select auth.uid())
      )
    );
$$;

create function private.public_evidence_rows()
returns table (
  id              uuid,
  organization_id uuid,
  case_id         uuid,
  kind            text,
  summary         text,
  recorded_at     timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    e.id,
    e.organization_id,
    e.case_id,
    e.kind,
    e.summary,
    e.recorded_at
  from public.evidence e
  where e.guest_visible = true
    and e.organization_id = (select private.current_user_org_id())
    and (
      (select private.current_user_role()) in ('auditor', 'admin')
      or exists (
        select 1
        from public.guest_case_states g
        where g.id = e.case_id
          and g.organization_id = e.organization_id
          and g.customer_user_id = (select auth.uid())
      )
    );
$$;

create function private.public_messages_rows()
returns table (
  id              uuid,
  organization_id uuid,
  conversation_id uuid,
  case_id         uuid,
  author          text,
  channel         text,
  body            text,
  seq             bigint,
  created_at      timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    m.id,
    m.organization_id,
    m.conversation_id,
    m.case_id,
    case m.author_type
      when 'guest' then 'guest'
      when 'agent' then 'assistant'
      when 'auditor' then 'staff'
      else 'system'
    end as author,
    m.channel,
    m.body,
    m.seq,
    m.created_at
  from public.messages m
  where m.visibility = 'public'
    and m.organization_id = (select private.current_user_org_id())
    and (
      (select private.current_user_role()) in ('auditor', 'admin')
      or exists (
        select 1
        from public.conversations c
        where c.id = m.conversation_id
          and c.organization_id = m.organization_id
          and c.customer_user_id = (select auth.uid())
      )
    );
$$;

create function private.public_reservations_rows()
returns table (
  id                   uuid,
  organization_id      uuid,
  listing_name         text,
  lifecycle_state      text,
  payment_state        text,
  arrival_date         date,
  departure_date       date,
  check_in_time        time,
  check_out_time       time,
  total_price_minor    bigint,
  total_price_currency text,
  total_paid_minor     bigint,
  total_paid_currency  text,
  channel_name         text,
  created_at           timestamptz,
  updated_at           timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    r.id,
    r.organization_id,
    r.listing_name,
    r.lifecycle_state,
    r.payment_state,
    r.arrival_date,
    r.departure_date,
    r.check_in_time,
    r.check_out_time,
    r.total_price_minor,
    r.total_price_currency,
    r.total_paid_minor,
    r.total_paid_currency,
    r.channel_name,
    r.created_at,
    r.updated_at
  from public.reservations r
  where r.organization_id = (select private.current_user_org_id())
    and (
      (select private.current_user_role()) in ('auditor', 'admin')
      or r.customer_user_id = (select auth.uid())
    );
$$;

revoke all on function private.public_compensations_rows() from public, anon, authenticated;
revoke all on function private.public_refunds_rows() from public, anon, authenticated;
revoke all on function private.public_evidence_rows() from public, anon, authenticated;
revoke all on function private.public_messages_rows() from public, anon, authenticated;
revoke all on function private.public_reservations_rows() from public, anon, authenticated;

grant execute on function private.public_compensations_rows() to authenticated, service_role;
grant execute on function private.public_refunds_rows() to authenticated, service_role;
grant execute on function private.public_evidence_rows() to authenticated, service_role;
grant execute on function private.public_messages_rows() to authenticated, service_role;
grant execute on function private.public_reservations_rows() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Guest-safe projection views (security_invoker = true, matching public_cases)
-- ---------------------------------------------------------------------------

create view public.public_compensations
with (security_invoker = true)
as
select
  id,
  organization_id,
  case_id,
  reservation_id,
  kind,
  status,
  value_minor,
  value_currency,
  code,
  expires_at,
  simulated,
  created_at,
  updated_at
from private.public_compensations_rows();

comment on view public.public_compensations is
  'Guest-safe compensation projection (AC17). Exposes only issued+ benefits without policy_id, rule_id, proposed_by, approval_request_id, uniqueness_key or blocked_reason.';

create view public.public_refunds
with (security_invoker = true)
as
select
  id,
  organization_id,
  case_id,
  reservation_id,
  amount_minor,
  amount_currency,
  status,
  simulated,
  created_at,
  updated_at
from private.public_refunds_rows();

comment on view public.public_refunds is
  'Guest-safe refund projection (AC17). Excludes internal proposals/cancellations and omits payment_record_id, provider_refund_ref, uniqueness_key and approval_request_id.';

create view public.public_evidence
with (security_invoker = true)
as
select
  id,
  organization_id,
  case_id,
  kind,
  summary,
  recorded_at
from private.public_evidence_rows();

comment on view public.public_evidence is
  'Guest-safe evidence projection (AC17). Exposes only guest_visible rows without source, storage_path, data or task_id.';

create view public.public_messages
with (security_invoker = true)
as
select
  id,
  organization_id,
  conversation_id,
  case_id,
  author,
  channel,
  body,
  seq,
  created_at
from private.public_messages_rows();

comment on view public.public_messages is
  'Guest-safe message projection (AC17). Exposes only visibility=public messages with coarse author label; omits author_user_id, agent_id, client_message_id and delivery_status.';

create view public.public_reservations
with (security_invoker = true)
as
select
  id,
  organization_id,
  listing_name,
  lifecycle_state,
  payment_state,
  arrival_date,
  departure_date,
  check_in_time,
  check_out_time,
  total_price_minor,
  total_price_currency,
  total_paid_minor,
  total_paid_currency,
  channel_name,
  created_at,
  updated_at
from private.public_reservations_rows();

comment on view public.public_reservations is
  'Guest-safe reservation projection (AC17). Exposes own reservation summary without guest_notes, cancellation_policy or internal references.';

do $$
declare
  v text;
begin
  foreach v in array array[
    'public_compensations',
    'public_refunds',
    'public_evidence',
    'public_messages',
    'public_reservations'
  ]
  loop
    execute format('revoke all on public.%I from public, anon, authenticated', v);
    execute format('grant select on public.%I to authenticated, service_role', v);
  end loop;
end;
$$;
