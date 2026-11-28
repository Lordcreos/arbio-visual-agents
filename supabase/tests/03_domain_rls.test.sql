-- Domain access rules (WP-B2): AC02 (a guest never reads or writes another
-- guest's data), AC03 (staff read their organization only and write nothing
-- directly) and AC17 (guests get the public projection, never internal notes).
--
-- Depends on supabase/seed.sql (run after `supabase db reset`): organization A
-- is the seeded Arbio tenant and auditor_a is the seeded auditor. It does NOT
-- depend on the domain seed and passes with or without it. Everything inserted
-- here is rolled back.
--
--   org A (Arbio):  guest_a1, guest_a2 (fixtures), auditor_a (seed)
--   org B:          guest_b, auditor_b (fixtures)
--   unprofiled:     authenticated user without a profile
begin;
create extension if not exists pgtap with schema extensions;

\set org_a '''00000000-0000-4000-a000-000000000001'''
\set org_b '''00000000-0000-4000-a000-0000000000b0'''
\set guest_a1 '''00000000-0000-4000-c000-0000000000a1'''
\set guest_a2 '''00000000-0000-4000-c000-0000000000a2'''
\set guest_b '''00000000-0000-4000-c000-0000000000b1'''
\set auditor_a '''00000000-0000-4000-b000-000000000002'''
\set auditor_b '''00000000-0000-4000-c000-0000000000b2'''
\set unprofiled '''00000000-0000-4000-c000-0000000000d1'''

-- Every domain table.
\set domain_tables 'array[''property_nodes'',''units'',''reservations'',''staff_members'',''service_jobs'',''knowledge_documents'',''conversations'',''messages'',''call_sessions'',''guest_intakes'',''cases'',''guest_case_states'',''tasks'',''task_dependencies'',''agent_runs'',''delegations'',''triage_jobs'',''triage_decisions'',''service_requests'',''evidence'',''human_tasks'',''conversation_controls'',''approval_requests'',''review_decisions'',''compensations'',''payment_records'',''refund_requests'',''action_events'',''outbox_messages'',''idempotency_keys'']::text[]'
-- Tables no guest may read directly at all (guests read public_* views for safe columns).
\set staff_only_tables 'array[''property_nodes'',''units'',''reservations'',''staff_members'',''service_jobs'',''knowledge_documents'',''messages'',''call_sessions'',''guest_intakes'',''cases'',''tasks'',''task_dependencies'',''agent_runs'',''delegations'',''triage_jobs'',''triage_decisions'',''service_requests'',''evidence'',''human_tasks'',''conversation_controls'',''approval_requests'',''review_decisions'',''compensations'',''payment_records'',''refund_requests'',''action_events'',''outbox_messages'',''idempotency_keys'']::text[]'

select plan(487);

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

insert into public.organizations (id, slug, name)
values (:org_b, 'other-tenant', 'Other Tenant');

insert into auth.users (id, email, aud, role) values
  (:guest_a1,   'guest.a1@example.com',   'authenticated', 'authenticated'),
  (:guest_a2,   'guest.a2@example.com',   'authenticated', 'authenticated'),
  (:guest_b,    'guest.b@example.com',    'authenticated', 'authenticated'),
  (:auditor_b,  'auditor.b@example.com',  'authenticated', 'authenticated'),
  (:unprofiled, 'unprofiled@example.com', 'authenticated', 'authenticated');

insert into public.profiles (id, org_id, role, display_name) values
  (:guest_a1,  :org_a, 'guest',   'Guest A1'),
  (:guest_a2,  :org_a, 'guest',   'Guest A2'),
  (:guest_b,   :org_b, 'guest',   'Guest B'),
  (:auditor_b, :org_b, 'auditor', 'Auditor B');

insert into public.property_nodes (organization_id, external_ref, layer, pms_id, name) values
  (:org_a, 'cty-test-a', 'city', 'TA', 'Test City A'),
  (:org_b, 'cty-test-b', 'city', 'TB', 'Test City B');

insert into public.units
  (id, organization_id, external_ref, pms_id, parent_pms_id, listing_ref, name, max_occupancy, technical, wifi, operational_notes)
values
  ('00000000-0000-4000-d000-000000000101', :org_a, 'unt-test-a', 'TA.1', 'TA', 'LST-TA', 'Test Flat A', 2,
   '{}', '{"ssid":"a","password":"INTERNAL-wifi-secret"}', 'INTERNAL unit note'),
  ('00000000-0000-4000-d000-000000000102', :org_b, 'unt-test-b', 'TB.1', 'TB', 'LST-TB', 'Test Flat B', 2,
   '{}', null, null);

insert into public.reservations
  (id, organization_id, external_ref, unit_id, customer_user_id, channel_name, listing_name,
   lifecycle_state, payment_state, arrival_date, departure_date,
   total_price_minor, total_price_currency, total_paid_minor, total_paid_currency, guest)
values
  ('00000000-0000-4000-d000-000000000201', :org_a, 'rsv-test-a1', '00000000-0000-4000-d000-000000000101', :guest_a1,
   'direct', 'Test Flat A', 'during_stay', 'paid', '2026-11-25', '2026-11-29', 10000, 'EUR', 10000, 'EUR', '{"fullName":"Guest A1"}'),
  ('00000000-0000-4000-d000-000000000202', :org_a, 'rsv-test-a2', '00000000-0000-4000-d000-000000000101', :guest_a2,
   'direct', 'Test Flat A', 'confirmed', 'paid', '2026-12-01', '2026-12-03', 10000, 'EUR', 10000, 'EUR', '{"fullName":"Guest A2"}'),
  ('00000000-0000-4000-d000-000000000203', :org_a, 'rsv-test-a3', '00000000-0000-4000-d000-000000000101', null,
   'direct', 'Test Flat A', 'confirmed', 'paid', '2026-12-05', '2026-12-07', 10000, 'EUR', 10000, 'EUR', '{"fullName":"Unlinked"}'),
  ('00000000-0000-4000-d000-000000000204', :org_b, 'rsv-test-b1', '00000000-0000-4000-d000-000000000102', :guest_b,
   'direct', 'Test Flat B', 'during_stay', 'paid', '2026-11-25', '2026-11-29', 10000, 'EUR', 10000, 'EUR', '{"fullName":"Guest B"}');

insert into public.staff_members (organization_id, external_ref, type, name) values
  (:org_a, 'staff-test-a', 'Team', 'test_team_a'),
  (:org_b, 'staff-test-b', 'Team', 'test_team_b');

insert into public.service_jobs (organization_id, external_ref, unit_id, name, department, status) values
  (:org_a, 'job-test-a', '00000000-0000-4000-d000-000000000101', 'Clean', 'housekeeping', 'finished'),
  (:org_b, 'job-test-b', '00000000-0000-4000-d000-000000000102', 'Clean', 'housekeeping', 'finished');

insert into public.knowledge_documents (organization_id, kind, doc_id, version, body) values
  (:org_a, 'playbook', 'test_playbook', 999, '{"internal":true}'),
  (:org_b, 'playbook', 'test_playbook', 999, '{"internal":true}');

insert into public.conversations (id, organization_id, customer_user_id, reservation_id, started_on, language) values
  ('00000000-0000-4000-d000-000000000301', :org_a, :guest_a1, '00000000-0000-4000-d000-000000000201', 'chat', 'en'),
  ('00000000-0000-4000-d000-000000000302', :org_a, :guest_a2, '00000000-0000-4000-d000-000000000202', 'chat', 'en'),
  ('00000000-0000-4000-d000-000000000304', :org_b, :guest_b,  '00000000-0000-4000-d000-000000000204', 'chat', 'en');

insert into public.conversation_controls (conversation_id, organization_id, handback_summary) values
  ('00000000-0000-4000-d000-000000000301', :org_a, 'INTERNAL handback note'),
  ('00000000-0000-4000-d000-000000000304', :org_b, null);

insert into public.guest_intakes
  (id, organization_id, customer_user_id, reservation_id, summary, preferred_language, client_request_id)
values
  ('00000000-0000-4000-d000-000000000401', :org_a, :guest_a1, '00000000-0000-4000-d000-000000000201', '{}', 'en', 'req-test-a1-0001'),
  ('00000000-0000-4000-d000-000000000404', :org_b, :guest_b,  '00000000-0000-4000-d000-000000000204', '{}', 'en', 'req-test-b1-0001');

insert into public.cases
  (id, organization_id, conversation_id, reservation_id, category, case_type, priority, triage_mode,
   operational_status, commercial_status, waiting_reason, waiting_on)
values
  ('00000000-0000-4000-d000-000000000501', :org_a, '00000000-0000-4000-d000-000000000301', '00000000-0000-4000-d000-000000000201',
   'apartment_equipment', 'hot_water_outage', 'high', 'autonomous', 'waiting_provider', 'proposed',
   'INTERNAL waiting reason', 'INTERNAL vendor'),
  ('00000000-0000-4000-d000-000000000502', :org_a, '00000000-0000-4000-d000-000000000302', '00000000-0000-4000-d000-000000000202',
   'wifi', null, 'medium', null, 'new', 'not_assessed', null, null),
  ('00000000-0000-4000-d000-000000000504', :org_b, '00000000-0000-4000-d000-000000000304', '00000000-0000-4000-d000-000000000204',
   'cleaning', null, 'medium', 'human_escalation', 'waiting_human', 'not_assessed', 'INTERNAL waiting reason B', null);

insert into public.messages
  (id, organization_id, conversation_id, case_id, author_type, agent_id, author_user_id, channel, visibility, body)
values
  ('00000000-0000-4000-d000-000000000601', :org_a, '00000000-0000-4000-d000-000000000301', '00000000-0000-4000-d000-000000000501',
   'guest', null, :guest_a1, 'chat', 'public', 'No hot water'),
  ('00000000-0000-4000-d000-000000000602', :org_a, '00000000-0000-4000-d000-000000000301', '00000000-0000-4000-d000-000000000501',
   'agent', 'concierge', null, 'chat', 'public', 'I am looking into it'),
  ('00000000-0000-4000-d000-000000000603', :org_a, '00000000-0000-4000-d000-000000000301', '00000000-0000-4000-d000-000000000501',
   'agent', 'operations', null, 'chat', 'internal', 'INTERNAL specialist result'),
  ('00000000-0000-4000-d000-000000000604', :org_a, '00000000-0000-4000-d000-000000000301', '00000000-0000-4000-d000-000000000501',
   'auditor', null, :auditor_a, 'chat', 'internal', 'INTERNAL auditor note'),
  ('00000000-0000-4000-d000-000000000605', :org_a, '00000000-0000-4000-d000-000000000302', '00000000-0000-4000-d000-000000000502',
   'guest', null, :guest_a2, 'chat', 'public', 'Wifi is down'),
  ('00000000-0000-4000-d000-000000000606', :org_b, '00000000-0000-4000-d000-000000000304', '00000000-0000-4000-d000-000000000504',
   'guest', null, :guest_b, 'chat', 'public', 'Flat is dirty');

insert into public.call_sessions (organization_id, conversation_id, status, provider) values
  (:org_a, '00000000-0000-4000-d000-000000000301', 'ended', 'test'),
  (:org_b, '00000000-0000-4000-d000-000000000304', 'ended', 'test');

insert into public.tasks (id, organization_id, case_id, kind, assigned_agent, title) values
  ('00000000-0000-4000-d000-000000000701', :org_a, '00000000-0000-4000-d000-000000000501', 'operational', 'operations', 'Find the cause'),
  ('00000000-0000-4000-d000-000000000702', :org_a, '00000000-0000-4000-d000-000000000501', 'verification', 'verifier', 'Verify'),
  ('00000000-0000-4000-d000-000000000704', :org_b, '00000000-0000-4000-d000-000000000504', 'human', null, 'Call the guest'),
  ('00000000-0000-4000-d000-000000000705', :org_b, '00000000-0000-4000-d000-000000000504', 'verification', 'verifier', 'Verify');

insert into public.task_dependencies (organization_id, task_id, depends_on_task_id) values
  (:org_a, '00000000-0000-4000-d000-000000000702', '00000000-0000-4000-d000-000000000701'),
  (:org_b, '00000000-0000-4000-d000-000000000705', '00000000-0000-4000-d000-000000000704');

insert into public.agent_runs (id, organization_id, case_id, task_id, agent_id, summary) values
  ('00000000-0000-4000-d000-000000000801', :org_a, '00000000-0000-4000-d000-000000000501', '00000000-0000-4000-d000-000000000701', 'operations', 'INTERNAL run summary'),
  ('00000000-0000-4000-d000-000000000804', :org_b, '00000000-0000-4000-d000-000000000504', '00000000-0000-4000-d000-000000000705', 'verifier', 'INTERNAL run summary');

insert into public.delegations (organization_id, case_id, task_id, from_agent, to_agent, from_run_id, brief) values
  (:org_a, '00000000-0000-4000-d000-000000000501', '00000000-0000-4000-d000-000000000702', 'operations', 'verifier', '00000000-0000-4000-d000-000000000801', 'INTERNAL brief'),
  (:org_b, '00000000-0000-4000-d000-000000000504', '00000000-0000-4000-d000-000000000704', 'verifier', 'concierge', '00000000-0000-4000-d000-000000000804', 'INTERNAL brief');

insert into public.triage_jobs (organization_id, case_id, trigger) values
  (:org_a, '00000000-0000-4000-d000-000000000501', 'intake_submitted'),
  (:org_b, '00000000-0000-4000-d000-000000000504', 'first_message');

insert into public.triage_decisions
  (organization_id, case_id, trigger, decision, reason, confidence, decided_by, started_at, decided_at, latency_ms, case_version)
values
  (:org_a, '00000000-0000-4000-d000-000000000501', 'intake_submitted', 'autonomous', 'INTERNAL triage reason', 0.9, 'rules', now(), now(), 12, 1),
  (:org_b, '00000000-0000-4000-d000-000000000504', 'first_message', 'human_escalation', 'INTERNAL triage reason', 1, 'timeout_failsafe', now(), now(), 60000, 1);

insert into public.service_requests (organization_id, case_id, task_id, kind, provider_ref, description) values
  (:org_a, '00000000-0000-4000-d000-000000000501', '00000000-0000-4000-d000-000000000701', 'maintenance', 'staff-test-a', 'INTERNAL description'),
  (:org_b, '00000000-0000-4000-d000-000000000504', '00000000-0000-4000-d000-000000000704', 'housekeeping', 'staff-test-b', 'INTERNAL description');

insert into public.evidence (id, organization_id, case_id, kind, source, summary, guest_visible) values
  ('00000000-0000-4000-d000-000000000901', :org_a, '00000000-0000-4000-d000-000000000501', 'operator_report',
   jsonb_build_object('type', 'human', 'userId', :auditor_a), 'Shared with the guest', true),
  ('00000000-0000-4000-d000-000000000902', :org_a, '00000000-0000-4000-d000-000000000501', 'operator_report',
   jsonb_build_object('type', 'human', 'userId', :auditor_a), 'INTERNAL evidence', false),
  ('00000000-0000-4000-d000-000000000903', :org_a, '00000000-0000-4000-d000-000000000502', 'operator_report',
   jsonb_build_object('type', 'human', 'userId', :auditor_a), 'Shared with guest A2', true),
  ('00000000-0000-4000-d000-000000000904', :org_b, '00000000-0000-4000-d000-000000000504', 'operator_report',
   jsonb_build_object('type', 'integration', 'provider', 'test'), 'Shared with guest B', true);

insert into public.human_tasks (organization_id, case_id, reason, queue) values
  (:org_a, '00000000-0000-4000-d000-000000000501', 'INTERNAL escalation reason', 'guest_experience'),
  (:org_b, '00000000-0000-4000-d000-000000000504', 'INTERNAL escalation reason', 'guest_experience');

insert into public.approval_requests
  (id, organization_id, case_id, requested_by_agent, action, params, summary, proposal_hash)
values
  ('00000000-0000-4000-d000-000000000a01', :org_a, '00000000-0000-4000-d000-000000000501', 'compensation', 'request_refund', '{}', 'INTERNAL proposal', 'hash-0123456789abcdef'),
  ('00000000-0000-4000-d000-000000000a04', :org_b, '00000000-0000-4000-d000-000000000504', 'compensation', 'issue_coupon', '{}', 'INTERNAL proposal', 'hash-0123456789abcdef');

insert into public.review_decisions (organization_id, request_id, auditor_user_id, decision, proposal_version, correlation_id) values
  (:org_a, '00000000-0000-4000-d000-000000000a01', :auditor_a, 'approve', 1, 'corr-test-a'),
  (:org_b, '00000000-0000-4000-d000-000000000a04', :auditor_b, 'approve', 1, 'corr-test-b');

insert into public.compensations
  (id, organization_id, case_id, reservation_id, holder_user_id, kind, value_minor, value_currency,
   policy_id, policy_version, rule_id, status, uniqueness_key, code, proposed_by, blocked_reason)
values
  ('00000000-0000-4000-d000-000000000b01', :org_a, '00000000-0000-4000-d000-000000000501', '00000000-0000-4000-d000-000000000201', :guest_a1,
   'coupon', 2000, 'EUR', 'test_policy', 1, 'R1', 'issued', 'case-a1:coupon', 'CODE-A1', 'compensation', null),
  ('00000000-0000-4000-d000-000000000b02', :org_a, '00000000-0000-4000-d000-000000000501', '00000000-0000-4000-d000-000000000201', :guest_a1,
   'discount', 5000, 'EUR', 'test_policy', 1, 'R2', 'proposed', 'case-a1:discount', null, 'compensation', 'INTERNAL blocked reason'),
  ('00000000-0000-4000-d000-000000000b03', :org_a, '00000000-0000-4000-d000-000000000502', '00000000-0000-4000-d000-000000000202', :guest_a2,
   'coupon', 2000, 'EUR', 'test_policy', 1, 'R1', 'issued', 'case-a2:coupon', 'CODE-A2', 'compensation', null),
  ('00000000-0000-4000-d000-000000000b04', :org_b, '00000000-0000-4000-d000-000000000504', '00000000-0000-4000-d000-000000000204', :guest_b,
   'coupon', 2000, 'EUR', 'test_policy', 1, 'R1', 'issued', 'case-b1:coupon', 'CODE-B1', 'compensation', null);

insert into public.payment_records
  (id, organization_id, reservation_id, kind, amount_minor, amount_currency, provider_ref, instrument_masked, status, occurred_at, simulation)
values
  ('00000000-0000-4000-d000-000000000c01', :org_a, '00000000-0000-4000-d000-000000000201', 'capture', 10000, 'EUR', 'sim_pay_a1', '**** 4242', 'succeeded', now(),
   '{"simulated":true,"kind":"payment_provider","label":"Test provider"}'),
  ('00000000-0000-4000-d000-000000000c02', :org_a, '00000000-0000-4000-d000-000000000202', 'capture', 10000, 'EUR', 'sim_pay_a2', '**** 4242', 'succeeded', now(),
   '{"simulated":true,"kind":"payment_provider","label":"Test provider"}'),
  ('00000000-0000-4000-d000-000000000c04', :org_b, '00000000-0000-4000-d000-000000000204', 'capture', 10000, 'EUR', 'sim_pay_b1', '**** 4242', 'succeeded', now(),
   '{"simulated":true,"kind":"payment_provider","label":"Test provider"}');

insert into public.refund_requests
  (id, organization_id, case_id, reservation_id, payment_record_id, amount_minor, amount_currency, status, uniqueness_key, simulation)
values
  ('00000000-0000-4000-d000-000000000d01', :org_a, '00000000-0000-4000-d000-000000000501', '00000000-0000-4000-d000-000000000201', '00000000-0000-4000-d000-000000000c01',
   2500, 'EUR', 'pending_approval', 'case-a1:refund', '{"simulated":true,"kind":"payment_provider","label":"Test provider"}'),
  ('00000000-0000-4000-d000-000000000d02', :org_a, '00000000-0000-4000-d000-000000000501', '00000000-0000-4000-d000-000000000201', '00000000-0000-4000-d000-000000000c01',
   9900, 'EUR', 'proposed', 'case-a1:refund-internal', '{"simulated":true,"kind":"payment_provider","label":"Test provider"}'),
  ('00000000-0000-4000-d000-000000000d03', :org_a, '00000000-0000-4000-d000-000000000502', '00000000-0000-4000-d000-000000000202', '00000000-0000-4000-d000-000000000c02',
   2500, 'EUR', 'pending_approval', 'case-a2:refund', '{"simulated":true,"kind":"payment_provider","label":"Test provider"}'),
  ('00000000-0000-4000-d000-000000000d04', :org_b, '00000000-0000-4000-d000-000000000504', '00000000-0000-4000-d000-000000000204', '00000000-0000-4000-d000-000000000c04',
   2500, 'EUR', 'pending_approval', 'case-b1:refund', '{"simulated":true,"kind":"payment_provider","label":"Test provider"}');

insert into public.action_events (organization_id, case_id, actor, type, payload) values
  (:org_a, '00000000-0000-4000-d000-000000000501', '{"type":"system","component":"test"}', 'case.created', '{"note":"INTERNAL payload"}'),
  (:org_b, '00000000-0000-4000-d000-000000000504', '{"type":"system","component":"test"}', 'case.created', '{"note":"INTERNAL payload"}');

insert into public.outbox_messages (organization_id, case_id, destination, dedupe_key, payload) values
  (:org_a, '00000000-0000-4000-d000-000000000501', 'guest_chat', 'test-a', '{}'),
  (:org_b, '00000000-0000-4000-d000-000000000504', 'guest_chat', 'test-b', '{}');

insert into public.idempotency_keys (organization_id, key, tool, request_hash, result) values
  (:org_a, 'idem-test-a', 'request_refund', 'h', '{"note":"INTERNAL tool output"}'),
  (:org_b, 'idem-test-b', 'request_refund', 'h', '{"note":"INTERNAL tool output"}');

-- Helper: act as an authenticated user (claims are transaction-local).
-- Always called as the test owner, before switching role.
create function pg_temp.act_as(uid uuid)
returns void language sql as $$
  select set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', uid::text, 'role', 'authenticated')::text,
    true
  );
$$;

-- The fixtures give every domain table rows in BOTH organizations, so the
-- "reads nothing" assertions below are never vacuous.
select is(
  (select count(*)::int from public.organizations where id in (:org_a, :org_b)),
  2,
  'fixtures: both organizations exist'
);
select is(
  (xpath('/row/n/text()', query_to_xml(format(
     'select count(distinct organization_id) as n from public.%I where organization_id in (%L, %L)',
     t, '00000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-0000000000b0'), false, true, '')))[1]::text::int,
  2,
  format('fixtures: %s has rows in both organizations', t)
)
from unnest(:domain_tables) as t;

-- ---------------------------------------------------------------------------
-- anon: no access at all
-- ---------------------------------------------------------------------------
set local role anon;
select throws_ok(format('select 1 from public.%I', t), '42501', null, format('anon cannot read %s', t))
from unnest(:domain_tables) as t;
select throws_ok('select 1 from public.public_cases', '42501', null, 'anon cannot read public_cases');
reset role;

-- ---------------------------------------------------------------------------
-- guest_a1: own data, public projection only (AC02, AC17)
-- ---------------------------------------------------------------------------
select pg_temp.act_as(:guest_a1);
set local role authenticated;

select is_empty(format('select 1 from public.%I', t), format('guest reads nothing from %s', t))
from unnest(:staff_only_tables) as t;

select results_eq(
  'select id from public.public_reservations',
  $$ values ('00000000-0000-4000-d000-000000000201'::uuid) $$,
  'guest sees only the reservation linked to their account via public_reservations'
);
select is_empty(
  $$ select 1 from public.public_reservations where id = '00000000-0000-4000-d000-000000000202' $$,
  'guest cannot read another guest''s reservation by id'
);
select is_empty(
  $$ select 1 from public.public_reservations where id = '00000000-0000-4000-d000-000000000203' $$,
  'guest cannot read unlinked reservations'
);
select results_eq(
  'select id from public.conversations',
  $$ values ('00000000-0000-4000-d000-000000000301'::uuid) $$,
  'guest sees only their own conversation'
);
select results_eq(
  'select id from public.public_messages order by seq',
  $$ values ('00000000-0000-4000-d000-000000000601'::uuid), ('00000000-0000-4000-d000-000000000602'::uuid) $$,
  'guest sees only public messages of their own conversation via public_messages'
);
select is_empty(
  $$ select 1 from public.public_messages where id in ('00000000-0000-4000-d000-000000000603', '00000000-0000-4000-d000-000000000604') $$,
  'guest never reads internal messages (notes, specialist results)'
);
select is_empty(
  $$ select 1 from public.public_messages where id = '00000000-0000-4000-d000-000000000605' $$,
  'guest cannot read another guest''s public message by id'
);
select results_eq(
  'select id from public.guest_case_states',
  $$ values ('00000000-0000-4000-d000-000000000501'::uuid) $$,
  'guest sees only the projection of their own case'
);
select results_eq(
  'select id, reference is not null, triage_state, handled_by, operational_status from public.public_cases',
  $$ values ('00000000-0000-4000-d000-000000000501'::uuid, true, 'decided', 'assistant', 'waiting_provider') $$,
  'public_cases exposes the guest-safe projection of the guest''s own case'
);
select is_empty(
  $$ select 1 from public.public_cases p where to_jsonb(p)::text like '%INTERNAL%' $$,
  'public_cases carries no internal text'
);
select is_empty(
  $$ select 1 from public.guest_case_states g where to_jsonb(g)::text like '%INTERNAL%' $$,
  'guest_case_states carries no internal text'
);
select results_eq(
  'select id from public.public_compensations',
  $$ values ('00000000-0000-4000-d000-000000000b01'::uuid) $$,
  'guest sees only their own issued compensation via public_compensations (not proposals, not other guests)'
);
select results_eq(
  'select id from public.public_refunds',
  $$ values ('00000000-0000-4000-d000-000000000d01'::uuid) $$,
  'guest sees only refunds of their own reservation that left the internal proposal stage via public_refunds'
);
select results_eq(
  'select id from public.public_evidence',
  $$ values ('00000000-0000-4000-d000-000000000901'::uuid) $$,
  'guest sees only evidence shared with them on their own case via public_evidence'
);

select throws_ok(format('insert into public.%I default values', t), '42501', null, format('guest cannot insert into %s', t))
from unnest(:domain_tables) as t;
select throws_ok(format('update public.%I set organization_id = organization_id', t), '42501', null, format('guest cannot update %s', t))
from unnest(:domain_tables) as t;
select throws_ok(format('delete from public.%I', t), '42501', null, format('guest cannot delete from %s', t))
from unnest(:domain_tables) as t;
select throws_ok(
  $$ update public.reservations set customer_user_id = '00000000-0000-4000-c000-0000000000a1' where id = '00000000-0000-4000-d000-000000000202' $$,
  '42501', null,
  'guest cannot link another guest''s reservation to their account'
);
select throws_ok(
  $$ insert into public.messages (organization_id, conversation_id, author_type, agent_id, channel, visibility, body)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-d000-000000000301', 'agent', 'concierge', 'chat', 'public', 'forged') $$,
  '42501', null,
  'guest cannot forge an agent message'
);
select throws_ok(
  $$ update public.public_cases set operational_status = 'resolved' $$,
  '42501', null,
  'guest cannot write through the public_cases view'
);
select throws_ok(
  $$ select nextval('public.case_reference_seq') $$,
  '42501', null,
  'guest cannot advance the case reference sequence'
);
reset role;

-- guest_a2 sees their own rows, not guest_a1's --------------------------------
select pg_temp.act_as(:guest_a2);
set local role authenticated;
select results_eq(
  'select id from public.public_reservations',
  $$ values ('00000000-0000-4000-d000-000000000202'::uuid) $$,
  'second guest of the same organization sees only their reservation'
);
select results_eq(
  'select id from public.public_messages',
  $$ values ('00000000-0000-4000-d000-000000000605'::uuid) $$,
  'second guest sees only their own public message'
);
select results_eq(
  'select id from public.public_cases',
  $$ values ('00000000-0000-4000-d000-000000000502'::uuid) $$,
  'second guest sees only their own case projection'
);
select results_eq(
  'select triage_state, handled_by from public.public_cases',
  $$ values ('pending', null::text) $$,
  'an untriaged case is projected as pending with no handler'
);
select results_eq(
  'select id from public.public_compensations',
  $$ values ('00000000-0000-4000-d000-000000000b03'::uuid) $$,
  'second guest sees only their own compensation'
);
select results_eq(
  'select id from public.public_refunds',
  $$ values ('00000000-0000-4000-d000-000000000d03'::uuid) $$,
  'second guest sees only their own refund'
);
select results_eq(
  'select id from public.public_evidence',
  $$ values ('00000000-0000-4000-d000-000000000903'::uuid) $$,
  'second guest sees only evidence shared on their own case'
);
reset role;

-- ---------------------------------------------------------------------------
-- auditor_a: reads organization A only, writes nothing directly (AC03)
-- ---------------------------------------------------------------------------
select pg_temp.act_as(:auditor_a);
set local role authenticated;

select isnt_empty(format('select 1 from public.%I', t), format('auditor reads %s of their organization', t))
from unnest(:domain_tables) as t;
select is_empty(
  format('select 1 from public.%I where organization_id <> %L', t, '00000000-0000-4000-a000-000000000001'),
  format('auditor reads no %s row of another organization', t)
)
from unnest(:domain_tables) as t;
select is(
  (select count(*)::int from public.messages where conversation_id = '00000000-0000-4000-d000-000000000301'),
  4,
  'auditor reads public and internal messages of a conversation'
);
select is(
  (select waiting_reason from public.cases where id = '00000000-0000-4000-d000-000000000501'),
  'INTERNAL waiting reason',
  'auditor reads internal case columns'
);
select is(
  (select count(*)::int from public.compensations where case_id = '00000000-0000-4000-d000-000000000501'),
  2,
  'auditor reads proposed and issued compensations'
);

select throws_ok(format('insert into public.%I default values', t), '42501', null, format('auditor cannot insert into %s directly', t))
from unnest(:domain_tables) as t;
select throws_ok(format('update public.%I set organization_id = organization_id', t), '42501', null, format('auditor cannot update %s directly', t))
from unnest(:domain_tables) as t;
select throws_ok(format('delete from public.%I', t), '42501', null, format('auditor cannot delete from %s directly', t))
from unnest(:domain_tables) as t;
select throws_ok(
  $$ update public.approval_requests set status = 'approved' where id = '00000000-0000-4000-d000-000000000a01' $$,
  '42501', null,
  'auditor cannot approve by writing the table: decisions go through the API'
);
select throws_ok(
  $$ update public.compensations set status = 'issued', code = 'FORGED' where id = '00000000-0000-4000-d000-000000000b02' $$,
  '42501', null,
  'auditor cannot issue a compensation by writing the table'
);
reset role;

-- ---------------------------------------------------------------------------
-- auditor_b: another organization reads nothing of organization A
-- ---------------------------------------------------------------------------
select pg_temp.act_as(:auditor_b);
set local role authenticated;
select is_empty(
  format('select 1 from public.%I where organization_id = %L', t, '00000000-0000-4000-a000-000000000001'),
  format('auditor of another organization reads no %s row of organization A', t)
)
from unnest(:domain_tables) as t;
select is_empty(
  $$ select 1 from public.public_cases where organization_id = '00000000-0000-4000-a000-000000000001' $$,
  'auditor of another organization reads no organization A case projection'
);
select isnt_empty(
  'select 1 from public.cases',
  'auditor of organization B still reads organization B cases'
);
reset role;

-- guest_b: isolated from organization A ----------------------------------------
select pg_temp.act_as(:guest_b);
set local role authenticated;
select is_empty(
  format('select 1 from public.%I where organization_id = %L', t, '00000000-0000-4000-a000-000000000001'),
  format('guest of another organization reads no %s row of organization A', t)
)
from unnest(:domain_tables) as t;
select results_eq(
  'select id from public.public_reservations',
  $$ values ('00000000-0000-4000-d000-000000000204'::uuid) $$,
  'guest of organization B sees only their own reservation'
);
reset role;

-- ---------------------------------------------------------------------------
-- Fail closed: authenticated without a profile, and without claims
-- ---------------------------------------------------------------------------
select pg_temp.act_as(:unprofiled);
set local role authenticated;
select is_empty(format('select 1 from public.%I', t), format('authenticated user without a profile reads nothing from %s', t))
from unnest(:domain_tables) as t;
select is_empty('select 1 from public.public_cases', 'authenticated user without a profile reads no case projection');
reset role;

select set_config('request.jwt.claims', '', true);
set local role authenticated;
select is_empty(format('select 1 from public.%I', t), format('authenticated session without claims reads nothing from %s', t))
from unnest(:domain_tables) as t;
reset role;

-- ---------------------------------------------------------------------------
-- service role (server) can write the domain
-- ---------------------------------------------------------------------------
set local role service_role;
select lives_ok(
  $$ insert into public.cases (organization_id, conversation_id, reservation_id, category)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-d000-000000000301', '00000000-0000-4000-d000-000000000201', 'noise') $$,
  'service role can create a case (reference sequence and projection trigger included)'
);
select lives_ok(
  $$ insert into public.messages (organization_id, conversation_id, author_type, agent_id, channel, visibility, body)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-d000-000000000301', 'agent', 'concierge', 'chat', 'public', 'Update') $$,
  'service role can publish a message (seq trigger included)'
);
select lives_ok(
  $$ insert into public.action_events (organization_id, actor, type)
     values ('00000000-0000-4000-a000-000000000001', '{"type":"system","component":"test"}', 'case.triaged') $$,
  'service role can append an event (seq trigger included)'
);
reset role;

select * from finish();
rollback;
