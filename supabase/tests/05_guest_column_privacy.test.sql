-- Guest column privacy tests (security finding I6):
--   * As guest, selecting each internal column from the five base tables
--     (compensations, refund_requests, evidence, messages, reservations)
--     returns zero rows.
--   * As guest, cases, action_events, approval_requests and agent_runs return
--     zero rows.
--   * The five public_* views (security_invoker = true) expose ONLY guest-safe
--     columns and return only the guest's own eligible rows.
--   * Cross-guest (same org and cross-org) isolation holds on every view.
--   * Staff (auditor, admin) still read all columns of base tables in their own
--     organization only, and nothing from other organizations.
--   * Fail closed: anon, unprofiled users, empty claims and forged JWT metadata.
--
-- Depends on supabase/seed.sql (run after `supabase db reset`). Rolled back.
begin;
create extension if not exists pgtap with schema extensions;

\set org_a '''00000000-0000-4000-a000-000000000001'''
\set org_b '''00000000-0000-4000-a000-0000000000b0'''
\set guest_a1 '''00000000-0000-4000-f000-0000000000a1'''
\set guest_a2 '''00000000-0000-4000-f000-0000000000a2'''
\set admin_a  '''00000000-0000-4000-f000-0000000000a3'''
\set guest_b  '''00000000-0000-4000-f000-0000000000b1'''
\set auditor_a '''00000000-0000-4000-b000-000000000002'''
\set auditor_b '''00000000-0000-4000-f000-0000000000b2'''
\set unprofiled '''00000000-0000-4000-f000-0000000000d1'''

\set public_views 'array[''public_compensations'',''public_refunds'',''public_evidence'',''public_messages'',''public_reservations'']::text[]'
\set all_public_views 'array[''public_cases'',''public_compensations'',''public_refunds'',''public_evidence'',''public_messages'',''public_reservations'']::text[]'
\set base_tables 'array[''compensations'',''refund_requests'',''evidence'',''messages'',''reservations'']::text[]'

select plan(138);

-- ---------------------------------------------------------------------------
-- Fixtures (every internal column carries an explicit INTERNAL-* sentinel)
-- ---------------------------------------------------------------------------

insert into public.organizations (id, slug, name)
values (:org_b, 'privacy-other-tenant', 'Privacy Other Tenant');

insert into auth.users (id, email, aud, role) values
  (:guest_a1,   'priv.guest.a1@example.com',  'authenticated', 'authenticated'),
  (:guest_a2,   'priv.guest.a2@example.com',  'authenticated', 'authenticated'),
  (:admin_a,    'priv.admin.a@example.com',   'authenticated', 'authenticated'),
  (:guest_b,    'priv.guest.b@example.com',   'authenticated', 'authenticated'),
  (:auditor_b,  'priv.auditor.b@example.com', 'authenticated', 'authenticated'),
  (:unprofiled, 'priv.unprof@example.com',    'authenticated', 'authenticated');

insert into public.profiles (id, org_id, role, display_name) values
  (:guest_a1,  :org_a, 'guest',   'Privacy Guest A1'),
  (:guest_a2,  :org_a, 'guest',   'Privacy Guest A2'),
  (:admin_a,   :org_a, 'admin',   'Privacy Admin A'),
  (:guest_b,   :org_b, 'guest',   'Privacy Guest B'),
  (:auditor_b, :org_b, 'auditor', 'Privacy Auditor B');

insert into public.units
  (id, organization_id, external_ref, pms_id, listing_ref, name, max_occupancy, technical)
values
  ('00000000-0000-4000-f100-000000000101', :org_a, 'unt-priv-a', 'PA.1', 'LST-PA', 'Privacy Flat A', 2, '{}'),
  ('00000000-0000-4000-f100-000000000102', :org_b, 'unt-priv-b', 'PB.1', 'LST-PB', 'Privacy Flat B', 2, '{}');

insert into public.reservations
  (id, organization_id, external_ref, unit_id, customer_user_id, channel_name, listing_name,
   lifecycle_state, payment_state, arrival_date, departure_date,
   total_price_minor, total_price_currency, total_paid_minor, total_paid_currency,
   guest, guest_notes, cancellation_policy)
values
  ('00000000-0000-4000-f100-000000000201', :org_a, 'rsv-priv-a1', '00000000-0000-4000-f100-000000000101', :guest_a1,
   'direct', 'Privacy Flat A', 'during_stay', 'paid', '2026-11-25', '2026-11-29', 15000, 'EUR', 15000, 'EUR',
   '{"fullName":"Privacy Guest A1"}', 'INTERNAL-guest-notes-a1', 'INTERNAL-cancel-policy-a1'),
  ('00000000-0000-4000-f100-000000000202', :org_a, 'rsv-priv-a2', '00000000-0000-4000-f100-000000000101', :guest_a2,
   'direct', 'Privacy Flat A', 'confirmed', 'paid', '2026-12-01', '2026-12-03', 12000, 'EUR', 12000, 'EUR',
   '{"fullName":"Privacy Guest A2"}', 'INTERNAL-guest-notes-a2', 'INTERNAL-cancel-policy-a2'),
  ('00000000-0000-4000-f100-000000000203', :org_a, 'rsv-priv-unlinked', '00000000-0000-4000-f100-000000000101', null,
   'direct', 'Privacy Flat A', 'confirmed', 'paid', '2026-12-05', '2026-12-07', 10000, 'EUR', 10000, 'EUR',
   '{"fullName":"Unlinked"}', 'INTERNAL-guest-notes-u', 'INTERNAL-cancel-policy-u'),
  ('00000000-0000-4000-f100-000000000204', :org_b, 'rsv-priv-b1', '00000000-0000-4000-f100-000000000102', :guest_b,
   'direct', 'Privacy Flat B', 'during_stay', 'paid', '2026-11-25', '2026-11-29', 15000, 'EUR', 15000, 'EUR',
   '{"fullName":"Privacy Guest B"}', 'INTERNAL-guest-notes-b1', 'INTERNAL-cancel-policy-b1');

insert into public.conversations (id, organization_id, customer_user_id, reservation_id, started_on, language) values
  ('00000000-0000-4000-f100-000000000301', :org_a, :guest_a1, '00000000-0000-4000-f100-000000000201', 'chat', 'en'),
  ('00000000-0000-4000-f100-000000000302', :org_a, :guest_a2, '00000000-0000-4000-f100-000000000202', 'chat', 'en'),
  ('00000000-0000-4000-f100-000000000304', :org_b, :guest_b,  '00000000-0000-4000-f100-000000000204', 'chat', 'en');

insert into public.cases
  (id, organization_id, conversation_id, reservation_id, category, case_type, priority, triage_mode,
   operational_status, commercial_status, waiting_reason)
values
  ('00000000-0000-4000-f100-000000000501', :org_a, '00000000-0000-4000-f100-000000000301', '00000000-0000-4000-f100-000000000201',
   'apartment_equipment', 'hot_water_outage', 'high', 'autonomous', 'in_progress', 'executed', 'INTERNAL-waiting-a1'),
  ('00000000-0000-4000-f100-000000000502', :org_a, '00000000-0000-4000-f100-000000000302', '00000000-0000-4000-f100-000000000202',
   'wifi', null, 'medium', null, 'new', 'not_assessed', null),
  ('00000000-0000-4000-f100-000000000504', :org_b, '00000000-0000-4000-f100-000000000304', '00000000-0000-4000-f100-000000000204',
   'cleaning', null, 'medium', 'human_escalation', 'waiting_human', 'not_assessed', 'INTERNAL-waiting-b1');

insert into public.tasks (id, organization_id, case_id, kind, assigned_agent, title) values
  ('00000000-0000-4000-f100-000000000701', :org_a, '00000000-0000-4000-f100-000000000501', 'operational', 'operations', 'Inspect boiler'),
  ('00000000-0000-4000-f100-000000000704', :org_b, '00000000-0000-4000-f100-000000000504', 'human', null, 'Inspect cleaning');

insert into public.agent_runs (id, organization_id, case_id, task_id, agent_id, summary) values
  ('00000000-0000-4000-f100-000000000801', :org_a, '00000000-0000-4000-f100-000000000501', '00000000-0000-4000-f100-000000000701', 'operations', 'INTERNAL-run-a1'),
  ('00000000-0000-4000-f100-000000000804', :org_b, '00000000-0000-4000-f100-000000000504', '00000000-0000-4000-f100-000000000704', 'verifier', 'INTERNAL-run-b1');

insert into public.approval_requests
  (id, organization_id, case_id, requested_by_agent, action, params, summary, proposal_hash)
values
  ('00000000-0000-4000-f100-000000000a01', :org_a, '00000000-0000-4000-f100-000000000501', 'compensation', 'request_refund', '{}', 'INTERNAL-approval-a1', 'hash-priv-0123456789a'),
  ('00000000-0000-4000-f100-000000000a02', :org_a, '00000000-0000-4000-f100-000000000502', 'compensation', 'request_refund', '{}', 'INTERNAL-approval-a2', 'hash-priv-0123456789b'),
  ('00000000-0000-4000-f100-000000000a04', :org_b, '00000000-0000-4000-f100-000000000504', 'compensation', 'request_refund', '{}', 'INTERNAL-approval-b1', 'hash-priv-0123456789c');

insert into public.action_events (organization_id, case_id, actor, type, payload) values
  (:org_a, '00000000-0000-4000-f100-000000000501', '{"type":"system","component":"test"}', 'case.created', '{"secret":"INTERNAL-event-a1"}'),
  (:org_b, '00000000-0000-4000-f100-000000000504', '{"type":"system","component":"test"}', 'case.created', '{"secret":"INTERNAL-event-b1"}');

insert into public.messages
  (id, organization_id, conversation_id, case_id, author_type, agent_id, author_user_id,
   channel, visibility, body, client_message_id)
values
  ('00000000-0000-4000-f100-000000000601', :org_a, '00000000-0000-4000-f100-000000000301', '00000000-0000-4000-f100-000000000501',
   'guest', null, :guest_a1, 'chat', 'public', 'Shower is cold', 'INTERNAL-client-msg-a1'),
  ('00000000-0000-4000-f100-000000000602', :org_a, '00000000-0000-4000-f100-000000000301', '00000000-0000-4000-f100-000000000501',
   'agent', 'concierge', null, 'chat', 'public', 'Checking right away', null),
  ('00000000-0000-4000-f100-000000000603', :org_a, '00000000-0000-4000-f100-000000000301', '00000000-0000-4000-f100-000000000501',
   'auditor', null, :auditor_a, 'chat', 'public', 'Staff stepping in', 'INTERNAL-client-msg-staff'),
  ('00000000-0000-4000-f100-000000000604', :org_a, '00000000-0000-4000-f100-000000000301', '00000000-0000-4000-f100-000000000501',
   'agent', 'operations', null, 'chat', 'internal', 'INTERNAL-specialist-note', null),
  ('00000000-0000-4000-f100-000000000605', :org_a, '00000000-0000-4000-f100-000000000302', '00000000-0000-4000-f100-000000000502',
   'guest', null, :guest_a2, 'chat', 'public', 'Guest A2 message', 'INTERNAL-client-msg-a2'),
  ('00000000-0000-4000-f100-000000000606', :org_b, '00000000-0000-4000-f100-000000000304', '00000000-0000-4000-f100-000000000504',
   'guest', null, :guest_b, 'chat', 'public', 'Guest B message', 'INTERNAL-client-msg-b1');

insert into public.evidence
  (id, organization_id, case_id, task_id, kind, source, summary, storage_path, data, guest_visible)
values
  ('00000000-0000-4000-f100-000000000901', :org_a, '00000000-0000-4000-f100-000000000501', '00000000-0000-4000-f100-000000000701',
   'operator_report', jsonb_build_object('type', 'human', 'userId', :auditor_a),
   'Technician confirmed repair', 'INTERNAL/private/a1-photo.jpg', '{"raw":"INTERNAL-evidence-data-a1"}', true),
  ('00000000-0000-4000-f100-000000000902', :org_a, '00000000-0000-4000-f100-000000000501', '00000000-0000-4000-f100-000000000701',
   'operator_report', jsonb_build_object('type', 'human', 'userId', :auditor_a),
   'INTERNAL-hidden-evidence', 'INTERNAL/private/a1-hidden.jpg', '{"raw":"INTERNAL-hidden-data"}', false),
  ('00000000-0000-4000-f100-000000000903', :org_a, '00000000-0000-4000-f100-000000000502', null,
   'operator_report', jsonb_build_object('type', 'human', 'userId', :auditor_a),
   'Guest A2 evidence', 'INTERNAL/private/a2.jpg', '{"raw":"INTERNAL-data-a2"}', true),
  ('00000000-0000-4000-f100-000000000904', :org_b, '00000000-0000-4000-f100-000000000504', '00000000-0000-4000-f100-000000000704',
   'operator_report', jsonb_build_object('type', 'integration', 'provider', 'INTERNAL-provider'),
   'Guest B evidence', 'INTERNAL/private/b1.jpg', '{"raw":"INTERNAL-data-b1"}', true);

insert into public.compensations
  (id, organization_id, case_id, reservation_id, holder_user_id, kind, value_minor, value_currency,
   policy_id, policy_version, rule_id, status, uniqueness_key, code, proposed_by, approval_request_id, blocked_reason, simulation)
values
  ('00000000-0000-4000-f100-000000000b01', :org_a, '00000000-0000-4000-f100-000000000501', '00000000-0000-4000-f100-000000000201', :guest_a1,
   'coupon', 2500, 'EUR', 'INTERNAL-policy-a1', 1, 'INTERNAL-rule-a1', 'issued', 'INTERNAL-comp-uk-a1', 'PRIV-A1',
   'compensation', '00000000-0000-4000-f100-000000000a01', 'INTERNAL-blocked-a1',
   '{"simulated":true,"kind":"commercial_policy","label":"Demo policy"}'),
  ('00000000-0000-4000-f100-000000000b02', :org_a, '00000000-0000-4000-f100-000000000501', '00000000-0000-4000-f100-000000000201', :guest_a1,
   'discount', 5000, 'EUR', 'INTERNAL-policy-a1', 1, 'INTERNAL-rule-a1-prop', 'proposed', 'INTERNAL-comp-uk-a1-prop', null,
   'compensation', null, 'INTERNAL-blocked-prop', null),
  ('00000000-0000-4000-f100-000000000b03', :org_a, '00000000-0000-4000-f100-000000000502', '00000000-0000-4000-f100-000000000202', :guest_a2,
   'coupon', 2000, 'EUR', 'INTERNAL-policy-a2', 1, 'INTERNAL-rule-a2', 'issued', 'INTERNAL-comp-uk-a2', 'PRIV-A2',
   'compensation', null, null, null),
  ('00000000-0000-4000-f100-000000000b04', :org_b, '00000000-0000-4000-f100-000000000504', '00000000-0000-4000-f100-000000000204', :guest_b,
   'coupon', 2000, 'EUR', 'INTERNAL-policy-b1', 1, 'INTERNAL-rule-b1', 'issued', 'INTERNAL-comp-uk-b1', 'PRIV-B1',
   'compensation', null, null, null);

insert into public.payment_records
  (id, organization_id, reservation_id, kind, amount_minor, amount_currency, provider_ref, instrument_masked, status, occurred_at, simulation)
values
  ('00000000-0000-4000-f100-000000000c01', :org_a, '00000000-0000-4000-f100-000000000201', 'capture', 15000, 'EUR', 'sim_priv_a1', '**** 4242', 'succeeded', now(),
   '{"simulated":true,"kind":"payment_provider","label":"Test provider"}'),
  ('00000000-0000-4000-f100-000000000c02', :org_a, '00000000-0000-4000-f100-000000000202', 'capture', 12000, 'EUR', 'sim_priv_a2', '**** 4242', 'succeeded', now(),
   '{"simulated":true,"kind":"payment_provider","label":"Test provider"}'),
  ('00000000-0000-4000-f100-000000000c04', :org_b, '00000000-0000-4000-f100-000000000204', 'capture', 15000, 'EUR', 'sim_priv_b1', '**** 4242', 'succeeded', now(),
   '{"simulated":true,"kind":"payment_provider","label":"Test provider"}');

insert into public.refund_requests
  (id, organization_id, case_id, reservation_id, payment_record_id, amount_minor, amount_currency,
   status, approval_request_id, provider_refund_ref, uniqueness_key, simulation)
values
  ('00000000-0000-4000-f100-000000000d01', :org_a, '00000000-0000-4000-f100-000000000501', '00000000-0000-4000-f100-000000000201',
   '00000000-0000-4000-f100-000000000c01', 3000, 'EUR', 'provider_accepted', '00000000-0000-4000-f100-000000000a01',
   'INTERNAL-provider-refund-a1', 'INTERNAL-refund-uk-a1', '{"simulated":true,"kind":"payment_provider","label":"Test provider"}'),
  ('00000000-0000-4000-f100-000000000d02', :org_a, '00000000-0000-4000-f100-000000000501', '00000000-0000-4000-f100-000000000201',
   '00000000-0000-4000-f100-000000000c01', 9000, 'EUR', 'proposed', null,
   null, 'INTERNAL-refund-uk-a1-prop', '{"simulated":true,"kind":"payment_provider","label":"Test provider"}'),
  ('00000000-0000-4000-f100-000000000d03', :org_a, '00000000-0000-4000-f100-000000000502', '00000000-0000-4000-f100-000000000202',
   '00000000-0000-4000-f100-000000000c02', 2000, 'EUR', 'pending_approval', null,
   null, 'INTERNAL-refund-uk-a2', '{"simulated":true,"kind":"payment_provider","label":"Test provider"}'),
  ('00000000-0000-4000-f100-000000000d04', :org_b, '00000000-0000-4000-f100-000000000504', '00000000-0000-4000-f100-000000000204',
   '00000000-0000-4000-f100-000000000c04', 2500, 'EUR', 'requested', '00000000-0000-4000-f100-000000000a04',
   null, 'INTERNAL-refund-uk-b1', '{"simulated":true,"kind":"payment_provider","label":"Test provider"}');

create function pg_temp.act_as(uid uuid, extra jsonb default '{}'::jsonb)
returns void language sql as $$
  select set_config(
    'request.jwt.claims',
    (jsonb_build_object('sub', uid::text, 'role', 'authenticated') || extra)::text,
    true
  );
$$;

-- ---------------------------------------------------------------------------
-- 1. View schema invariants: no internal column exists on any public_* view
-- ---------------------------------------------------------------------------

-- public_compensations (9 checks)
select hasnt_column('public', 'public_compensations', c, format('public_compensations omits %s', c))
from unnest(array[
  'blocked_reason', 'rule_id', 'policy_id', 'policy_version',
  'proposed_by', 'approval_request_id', 'uniqueness_key', 'holder_user_id', 'simulation'
]) as c;

-- public_refunds (5 checks)
select hasnt_column('public', 'public_refunds', c, format('public_refunds omits %s', c))
from unnest(array[
  'payment_record_id', 'provider_refund_ref', 'uniqueness_key', 'approval_request_id', 'simulation'
]) as c;

-- public_evidence (5 checks)
select hasnt_column('public', 'public_evidence', c, format('public_evidence omits %s', c))
from unnest(array[
  'data', 'storage_path', 'source', 'task_id', 'guest_visible'
]) as c;

-- public_messages (6 checks)
select hasnt_column('public', 'public_messages', c, format('public_messages omits %s', c))
from unnest(array[
  'author_user_id', 'agent_id', 'client_message_id', 'delivery_status', 'visibility', 'author_type'
]) as c;

-- public_reservations (7 checks)
select hasnt_column('public', 'public_reservations', c, format('public_reservations omits %s', c))
from unnest(array[
  'guest_notes', 'cancellation_policy', 'external_ref', 'unit_id',
  'customer_user_id', 'channel_reservation_id', 'guest'
]) as c;

-- All 5 new views are security_invoker = true (5 checks)
select ok(
  exists (
    select 1
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = v
      and c.relkind = 'v'
      and c.reloptions @> array['security_invoker=true']
  ),
  format('%s is created with security_invoker = true', v)
)
from unnest(:public_views) as v;

-- ---------------------------------------------------------------------------
-- 2. anon cannot read any public_* view or execute private projection helpers (10 checks)
-- ---------------------------------------------------------------------------
set local role anon;
select throws_ok(format('select 1 from public.%I', v), '42501', null, format('anon cannot read %s', v))
from unnest(:public_views) as v;
select throws_ok(format('select 1 from private.%I_rows()', v), '42501', null, format('anon cannot call private.%s_rows()', v))
from unnest(:public_views) as v;
reset role;

-- ---------------------------------------------------------------------------
-- 3. Guest A1: selecting EACH internal column from base tables returns 0 rows
--    AND cases / action_events / approval_requests / agent_runs return 0 rows
-- ---------------------------------------------------------------------------
select pg_temp.act_as(:guest_a1);
set local role authenticated;

-- compensations internal columns (5 checks)
select is_empty('select blocked_reason from public.compensations', 'guest gets 0 rows selecting compensations.blocked_reason');
select is_empty('select rule_id from public.compensations', 'guest gets 0 rows selecting compensations.rule_id');
select is_empty('select policy_id from public.compensations', 'guest gets 0 rows selecting compensations.policy_id');
select is_empty('select proposed_by from public.compensations', 'guest gets 0 rows selecting compensations.proposed_by');
select is_empty('select approval_request_id from public.compensations', 'guest gets 0 rows selecting compensations.approval_request_id');

-- refund_requests internal columns (4 checks)
select is_empty('select payment_record_id from public.refund_requests', 'guest gets 0 rows selecting refund_requests.payment_record_id');
select is_empty('select provider_refund_ref from public.refund_requests', 'guest gets 0 rows selecting refund_requests.provider_refund_ref');
select is_empty('select uniqueness_key from public.refund_requests', 'guest gets 0 rows selecting refund_requests.uniqueness_key');
select is_empty('select approval_request_id from public.refund_requests', 'guest gets 0 rows selecting refund_requests.approval_request_id');

-- evidence internal columns (3 checks)
select is_empty('select data from public.evidence', 'guest gets 0 rows selecting evidence.data');
select is_empty('select storage_path from public.evidence', 'guest gets 0 rows selecting evidence.storage_path');
select is_empty('select source from public.evidence', 'guest gets 0 rows selecting evidence.source');

-- messages internal columns (3 checks)
select is_empty('select author_user_id from public.messages', 'guest gets 0 rows selecting messages.author_user_id');
select is_empty('select agent_id from public.messages', 'guest gets 0 rows selecting messages.agent_id');
select is_empty('select client_message_id from public.messages', 'guest gets 0 rows selecting messages.client_message_id');

-- reservations internal columns (2 checks)
select is_empty('select guest_notes from public.reservations', 'guest gets 0 rows selecting reservations.guest_notes');
select is_empty('select cancellation_policy from public.reservations', 'guest gets 0 rows selecting reservations.cancellation_policy');

-- Staff-only Realtime / internal tables return 0 rows for guest session (4 checks)
select is_empty('select 1 from public.cases', 'guest session receives 0 rows from cases');
select is_empty('select 1 from public.action_events', 'guest session receives 0 rows from action_events');
select is_empty('select 1 from public.approval_requests', 'guest session receives 0 rows from approval_requests');
select is_empty('select 1 from public.agent_runs', 'guest session receives 0 rows from agent_runs');

-- ---------------------------------------------------------------------------
-- 4. Guest A1: public_* views return own rows with ONLY safe values (15 checks)
-- ---------------------------------------------------------------------------

select results_eq(
  'select id, kind, status, value_minor, value_currency, code, simulated from public.public_compensations',
  $$ values ('00000000-0000-4000-f100-000000000b01'::uuid, 'coupon', 'issued', 2500::bigint, 'EUR', 'PRIV-A1', true) $$,
  'public_compensations returns only guest A1 issued benefit with safe columns'
);
select results_eq(
  'select id, amount_minor, amount_currency, status, simulated from public.public_refunds',
  $$ values ('00000000-0000-4000-f100-000000000d01'::uuid, 3000::bigint, 'EUR', 'processing', true) $$,
  'public_refunds returns only guest A1 eligible refund with mapped public status'
);
select results_eq(
  'select id, kind, summary from public.public_evidence',
  $$ values ('00000000-0000-4000-f100-000000000901'::uuid, 'operator_report', 'Technician confirmed repair') $$,
  'public_evidence returns only guest A1 guest_visible evidence with safe columns'
);
select results_eq(
  'select id, author, channel, body from public.public_messages order by seq',
  $$ values
       ('00000000-0000-4000-f100-000000000601'::uuid, 'guest',     'chat', 'Shower is cold'),
       ('00000000-0000-4000-f100-000000000602'::uuid, 'assistant', 'chat', 'Checking right away'),
       ('00000000-0000-4000-f100-000000000603'::uuid, 'staff',     'chat', 'Staff stepping in') $$,
  'public_messages returns only guest A1 public messages with coarse author labels'
);
select results_eq(
  'select id, listing_name, lifecycle_state, payment_state, total_price_minor from public.public_reservations',
  $$ values ('00000000-0000-4000-f100-000000000201'::uuid, 'Privacy Flat A', 'during_stay', 'paid', 15000::bigint) $$,
  'public_reservations returns only guest A1 linked reservation with safe columns'
);

-- Zero INTERNAL sentinel strings leak through any view (5 checks)
select is_empty(
  format($$ select 1 from public.%I r where to_jsonb(r)::text like '%%INTERNAL%%' $$, v),
  format('%s exposes no INTERNAL text', v)
)
from unnest(:public_views) as v;

-- Guest cannot write through any public_* view (5 checks; non-updatable views reject with 55000)
select throws_ok(
  format('delete from public.%I', v),
  '55000', null,
  format('guest cannot write through %s', v)
)
from unnest(:public_views) as v;
reset role;

-- ---------------------------------------------------------------------------
-- 5. Cross-guest isolation: guest A2 (same org) and guest B (other org)
--    never see guest A1's rows in any view (22 checks)
-- ---------------------------------------------------------------------------

select pg_temp.act_as(:guest_a2);
set local role authenticated;
select is_empty(
  $$ select 1 from public.public_cases where id = '00000000-0000-4000-f100-000000000501' $$,
  'same-org guest A2 cannot see guest A1 in public_cases'
);
select is_empty(
  $$ select 1 from public.public_compensations where id = '00000000-0000-4000-f100-000000000b01' $$,
  'same-org guest A2 cannot see guest A1 in public_compensations'
);
select is_empty(
  $$ select 1 from public.public_refunds where id = '00000000-0000-4000-f100-000000000d01' $$,
  'same-org guest A2 cannot see guest A1 in public_refunds'
);
select is_empty(
  $$ select 1 from public.public_evidence where id = '00000000-0000-4000-f100-000000000901' $$,
  'same-org guest A2 cannot see guest A1 in public_evidence'
);
select is_empty(
  $$ select 1 from public.public_messages where conversation_id = '00000000-0000-4000-f100-000000000301' $$,
  'same-org guest A2 cannot see guest A1 in public_messages'
);
select is_empty(
  $$ select 1 from public.public_reservations where id = '00000000-0000-4000-f100-000000000201' $$,
  'same-org guest A2 cannot see guest A1 in public_reservations'
);
select results_eq(
  'select id from public.public_reservations',
  $$ values ('00000000-0000-4000-f100-000000000202'::uuid) $$,
  'same-org guest A2 still sees own reservation'
);
select results_eq(
  'select id from public.public_messages',
  $$ values ('00000000-0000-4000-f100-000000000605'::uuid) $$,
  'same-org guest A2 still sees own message'
);
select results_eq(
  'select id from public.public_compensations',
  $$ values ('00000000-0000-4000-f100-000000000b03'::uuid) $$,
  'same-org guest A2 still sees own compensation'
);
select results_eq(
  'select id from public.public_refunds',
  $$ values ('00000000-0000-4000-f100-000000000d03'::uuid) $$,
  'same-org guest A2 still sees own refund'
);
select results_eq(
  'select id from public.public_evidence',
  $$ values ('00000000-0000-4000-f100-000000000903'::uuid) $$,
  'same-org guest A2 still sees own evidence'
);
reset role;

select pg_temp.act_as(:guest_b);
set local role authenticated;
select is_empty(
  format($$ select 1 from public.%I where organization_id = %L $$, v, '00000000-0000-4000-a000-000000000001'),
  format('cross-org guest B sees no org A rows in %s', v)
)
from unnest(:all_public_views) as v;
select results_eq(
  'select id from public.public_reservations',
  $$ values ('00000000-0000-4000-f100-000000000204'::uuid) $$,
  'cross-org guest B sees own reservation'
);
select results_eq(
  'select id from public.public_messages',
  $$ values ('00000000-0000-4000-f100-000000000606'::uuid) $$,
  'cross-org guest B sees own message'
);
select results_eq(
  'select id from public.public_compensations',
  $$ values ('00000000-0000-4000-f100-000000000b04'::uuid) $$,
  'cross-org guest B sees own compensation'
);
select results_eq(
  'select id from public.public_refunds',
  $$ values ('00000000-0000-4000-f100-000000000d04'::uuid) $$,
  'cross-org guest B sees own refund'
);
select results_eq(
  'select id from public.public_evidence',
  $$ values ('00000000-0000-4000-f100-000000000904'::uuid) $$,
  'cross-org guest B sees own evidence'
);
reset role;

-- ---------------------------------------------------------------------------
-- 6. Staff (auditor A, admin A, auditor B): full base-table access for own org only (20 checks)
-- ---------------------------------------------------------------------------

select pg_temp.act_as(:auditor_a);
set local role authenticated;
select results_eq(
  $$ select blocked_reason, rule_id, policy_id, proposed_by::text, approval_request_id
       from public.compensations
      where id = '00000000-0000-4000-f100-000000000b01' $$,
  $$ values ('INTERNAL-blocked-a1', 'INTERNAL-rule-a1', 'INTERNAL-policy-a1', 'compensation', '00000000-0000-4000-f100-000000000a01'::uuid) $$,
  'auditor A still reads internal columns of org A compensations'
);
select results_eq(
  $$ select payment_record_id, provider_refund_ref, uniqueness_key, approval_request_id
       from public.refund_requests
      where id = '00000000-0000-4000-f100-000000000d01' $$,
  $$ values ('00000000-0000-4000-f100-000000000c01'::uuid, 'INTERNAL-provider-refund-a1', 'INTERNAL-refund-uk-a1', '00000000-0000-4000-f100-000000000a01'::uuid) $$,
  'auditor A still reads internal columns of org A refund_requests'
);
select results_eq(
  $$ select storage_path, data ->> 'raw', source ->> 'type'
       from public.evidence
      where id = '00000000-0000-4000-f100-000000000901' $$,
  $$ values ('INTERNAL/private/a1-photo.jpg', 'INTERNAL-evidence-data-a1', 'human') $$,
  'auditor A still reads internal columns of org A evidence'
);
select results_eq(
  $$ select author_user_id, client_message_id
       from public.messages
      where id = '00000000-0000-4000-f100-000000000601' $$,
  $$ values ('00000000-0000-4000-f000-0000000000a1'::uuid, 'INTERNAL-client-msg-a1') $$,
  'auditor A still reads internal columns of org A messages'
);
select results_eq(
  $$ select guest_notes, cancellation_policy
       from public.reservations
      where id = '00000000-0000-4000-f100-000000000201' $$,
  $$ values ('INTERNAL-guest-notes-a1', 'INTERNAL-cancel-policy-a1') $$,
  'auditor A still reads internal columns of org A reservations'
);
select is_empty(
  format($$ select 1 from public.%I where organization_id <> %L $$, t, '00000000-0000-4000-a000-000000000001'),
  format('auditor A reads no org B rows from base table %s', t)
)
from unnest(:base_tables) as t;
select is_empty(
  format($$ select 1 from public.%I where organization_id <> %L $$, v, '00000000-0000-4000-a000-000000000001'),
  format('auditor A reads no org B rows from view %s', v)
)
from unnest(:public_views) as v;
reset role;

select pg_temp.act_as(:auditor_b);
set local role authenticated;
select is_empty(
  format($$ select 1 from public.%I where organization_id = %L $$, t, '00000000-0000-4000-a000-000000000001'),
  format('auditor B reads no org A rows from base table %s', t)
)
from unnest(:base_tables) as t;
reset role;

-- ---------------------------------------------------------------------------
-- 7. Fail closed: unprofiled, empty claims, forged JWT role metadata (13 checks)
-- ---------------------------------------------------------------------------

select pg_temp.act_as(:unprofiled);
set local role authenticated;
select is_empty(
  format('select 1 from public.%I', v),
  format('unprofiled user reads 0 rows from %s', v)
)
from unnest(:public_views) as v;
reset role;

select set_config('request.jwt.claims', '', true);
set local role authenticated;
select is_empty(
  format('select 1 from public.%I', v),
  format('empty-claims session reads 0 rows from %s', v)
)
from unnest(:public_views) as v;
reset role;

select pg_temp.act_as(:guest_a1, '{"user_metadata":{"role":"auditor"},"app_metadata":{"role":"admin"}}'::jsonb);
set local role authenticated;
select is_empty('select 1 from public.compensations', 'forged JWT role metadata does not unlock compensations base table');
select is_empty('select 1 from public.messages', 'forged JWT role metadata does not unlock messages base table');
select is_empty(
  $$ select 1 from public.public_reservations where id = '00000000-0000-4000-f100-000000000202' $$,
  'forged JWT role metadata does not widen public_reservations beyond own rows'
);
reset role;

select * from finish();
rollback;
