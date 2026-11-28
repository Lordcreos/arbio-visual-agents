-- Domain invariants enforced by the database itself (WP-B2), whatever the
-- writer does: organization scoping of references, message / event sequencing
-- (AC13), one triage decision per case with its clock (AC29), append-only
-- history, single-effect uniqueness keys (AC09) and honest states (AC07, AC11).
--
-- Depends on supabase/seed.sql (run after `supabase db reset`) for the Arbio
-- organization and the seeded auditor. Everything inserted here is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

\set org_a '''00000000-0000-4000-a000-000000000001'''
\set org_b '''00000000-0000-4000-a000-0000000000b0'''
\set guest_a '''00000000-0000-4000-c000-0000000000a1'''
\set guest_b '''00000000-0000-4000-c000-0000000000b1'''
\set auditor_a '''00000000-0000-4000-b000-000000000002'''

select plan(43);

-- Fixtures --------------------------------------------------------------------
insert into public.organizations (id, slug, name)
values (:org_b, 'other-tenant', 'Other Tenant');

insert into auth.users (id, email, aud, role) values
  (:guest_a, 'guest.a1@example.com', 'authenticated', 'authenticated'),
  (:guest_b, 'guest.b@example.com',  'authenticated', 'authenticated');

insert into public.profiles (id, org_id, role, display_name) values
  (:guest_a, :org_a, 'guest', 'Guest A'),
  (:guest_b, :org_b, 'guest', 'Guest B');

insert into public.units (id, organization_id, external_ref, pms_id, listing_ref, name, max_occupancy, technical) values
  ('00000000-0000-4000-e000-000000000101', :org_a, 'unt-int-a', 'IA.1', 'LST-IA', 'Flat A', 2, '{}'),
  ('00000000-0000-4000-e000-000000000102', :org_b, 'unt-int-b', 'IB.1', 'LST-IB', 'Flat B', 2, '{}');

insert into public.reservations
  (id, organization_id, external_ref, unit_id, customer_user_id, channel_name, listing_name,
   lifecycle_state, payment_state, arrival_date, departure_date,
   total_price_minor, total_price_currency, total_paid_minor, total_paid_currency, guest)
values
  ('00000000-0000-4000-e000-000000000201', :org_a, 'rsv-int-a', '00000000-0000-4000-e000-000000000101', :guest_a,
   'direct', 'Flat A', 'during_stay', 'paid', '2026-11-25', '2026-11-29', 10000, 'EUR', 10000, 'EUR', '{}'),
  ('00000000-0000-4000-e000-000000000202', :org_a, 'rsv-int-a2', '00000000-0000-4000-e000-000000000101', :guest_a,
   'direct', 'Flat A', 'confirmed', 'paid', '2026-12-01', '2026-12-03', 10000, 'EUR', 10000, 'EUR', '{}'),
  ('00000000-0000-4000-e000-000000000204', :org_b, 'rsv-int-b', '00000000-0000-4000-e000-000000000102', :guest_b,
   'direct', 'Flat B', 'during_stay', 'paid', '2026-11-25', '2026-11-29', 10000, 'EUR', 10000, 'EUR', '{}');

insert into public.conversations (id, organization_id, customer_user_id, reservation_id, started_on, language) values
  ('00000000-0000-4000-e000-000000000301', :org_a, :guest_a, '00000000-0000-4000-e000-000000000201', 'chat', 'en'),
  ('00000000-0000-4000-e000-000000000302', :org_a, :guest_a, '00000000-0000-4000-e000-000000000202', 'voice', 'en'),
  ('00000000-0000-4000-e000-000000000304', :org_b, :guest_b, '00000000-0000-4000-e000-000000000204', 'chat', 'en');

insert into public.cases (id, organization_id, conversation_id, reservation_id, category) values
  ('00000000-0000-4000-e000-000000000501', :org_a, '00000000-0000-4000-e000-000000000301', '00000000-0000-4000-e000-000000000201', 'apartment_equipment'),
  ('00000000-0000-4000-e000-000000000502', :org_a, '00000000-0000-4000-e000-000000000302', '00000000-0000-4000-e000-000000000202', 'wifi');

insert into public.tasks (id, organization_id, case_id, kind, assigned_agent, title) values
  ('00000000-0000-4000-e000-000000000701', :org_a, '00000000-0000-4000-e000-000000000501', 'operational', 'operations', 'Find the cause');

insert into public.payment_records
  (id, organization_id, reservation_id, kind, amount_minor, amount_currency, provider_ref, instrument_masked, status, occurred_at, simulation)
values
  ('00000000-0000-4000-e000-000000000c01', :org_a, '00000000-0000-4000-e000-000000000201', 'capture', 10000, 'EUR', 'sim_pay_int', '**** 4242', 'succeeded', now(),
   '{"simulated":true,"kind":"payment_provider","label":"Test provider"}');

insert into public.approval_requests (id, organization_id, case_id, requested_by_agent, action, params, summary, proposal_hash) values
  ('00000000-0000-4000-e000-000000000a01', :org_a, '00000000-0000-4000-e000-000000000501', 'compensation', 'request_refund', '{}', 'Refund', 'hash-0123456789abcdef');

-- Organization scoping of references -------------------------------------------
select throws_ok(
  $$ insert into public.cases (organization_id, conversation_id, reservation_id, category)
     values ('00000000-0000-4000-a000-0000000000b0', '00000000-0000-4000-e000-000000000301', '00000000-0000-4000-e000-000000000204', 'wifi') $$,
  '23503', null,
  'a case cannot reference a conversation of another organization'
);
select throws_ok(
  $$ update public.reservations set customer_user_id = '00000000-0000-4000-c000-0000000000b1'
     where id = '00000000-0000-4000-e000-000000000201' $$,
  '23503', null,
  'a reservation cannot be linked to a user of another organization'
);
select throws_ok(
  $$ insert into public.messages (organization_id, conversation_id, author_type, author_user_id, channel, visibility, body)
     values ('00000000-0000-4000-a000-0000000000b0', '00000000-0000-4000-e000-000000000301', 'guest', '00000000-0000-4000-c000-0000000000b1', 'chat', 'public', 'x') $$,
  '23503', null,
  'a message cannot be written into a conversation of another organization'
);
select throws_ok(
  $$ insert into public.conversations (organization_id, customer_user_id, reservation_id, started_on, language)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-c000-0000000000a1', '00000000-0000-4000-e000-000000000201', 'voice', 'en') $$,
  '23505', null,
  'chat and voice share one conversation per guest and reservation'
);

-- Message sequencing (AC13) ----------------------------------------------------
insert into public.messages (organization_id, conversation_id, author_type, author_user_id, channel, visibility, body, client_message_id)
values (:org_a, '00000000-0000-4000-e000-000000000301', 'guest', :guest_a, 'chat', 'public', 'one', 'client-0001');
insert into public.messages (organization_id, conversation_id, author_type, agent_id, channel, visibility, body, seq)
values (:org_a, '00000000-0000-4000-e000-000000000301', 'agent', 'concierge', 'chat', 'public', 'two', 999);
insert into public.messages (organization_id, conversation_id, author_type, agent_id, channel, visibility, body)
values (:org_a, '00000000-0000-4000-e000-000000000301', 'agent', 'operations', 'chat', 'internal', 'three');
insert into public.messages (organization_id, conversation_id, author_type, author_user_id, channel, visibility, body)
values (:org_a, '00000000-0000-4000-e000-000000000302', 'guest', :guest_a, 'voice', 'public', 'other conversation');

select results_eq(
  $$ select body, seq from public.messages where conversation_id = '00000000-0000-4000-e000-000000000301' order by seq $$,
  $$ values ('one', 1::bigint), ('two', 2::bigint), ('three', 3::bigint) $$,
  'message seq is assigned by the database, gapless per conversation, ignoring caller-supplied values'
);
select is(
  (select seq from public.messages where conversation_id = '00000000-0000-4000-e000-000000000302'),
  1::bigint,
  'message seq is counted per conversation'
);
select throws_ok(
  $$ insert into public.messages (organization_id, conversation_id, author_type, author_user_id, channel, visibility, body, client_message_id)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e000-000000000301', 'guest', '00000000-0000-4000-c000-0000000000a1', 'chat', 'public', 'retry', 'client-0001') $$,
  '23505', null,
  'a retried client message id cannot create a second message'
);
select throws_ok(
  $$ insert into public.messages (organization_id, conversation_id, author_type, agent_id, channel, visibility, body)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e000-000000000301', 'agent', 'operations', 'chat', 'public', 'hi guest') $$,
  '23514', null,
  'only the Concierge can author a public agent message'
);
select throws_ok(
  $$ insert into public.messages (organization_id, conversation_id, author_type, channel, visibility, body)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e000-000000000301', 'guest', 'chat', 'public', 'anonymous') $$,
  '23514', null,
  'a guest message must be attributed to a user'
);

-- Cases: reference, version, projection ------------------------------------------
select matches(
  (select reference from public.cases where id = '00000000-0000-4000-e000-000000000501'),
  '^ARB-[0-9]{4,}$',
  'case reference is generated as ARB-####'
);
select isnt(
  (select reference from public.cases where id = '00000000-0000-4000-e000-000000000501'),
  (select reference from public.cases where id = '00000000-0000-4000-e000-000000000502'),
  'case references are unique'
);
select results_eq(
  $$ select triage_state, handled_by, version from public.guest_case_states where id = '00000000-0000-4000-e000-000000000501' $$,
  $$ values ('pending', null::text, 0) $$,
  'creating a case creates its guest projection'
);
update public.cases
   set triage_mode = 'auditor_approval', operational_status = 'awaiting_review', control_mode = 'human',
       waiting_reason = 'INTERNAL', version = version + 1
 where id = '00000000-0000-4000-e000-000000000501';
select results_eq(
  $$ select triage_state, handled_by, operational_status, control_mode, version
     from public.guest_case_states where id = '00000000-0000-4000-e000-000000000501' $$,
  $$ values ('decided', 'assistant_with_staff_review', 'awaiting_review', 'human', 1) $$,
  'the guest projection follows the case in the same transaction'
);
select throws_ok(
  $$ update public.cases set version = 0 where id = '00000000-0000-4000-e000-000000000501' $$,
  '23001', null,
  'case version cannot decrease'
);
select throws_ok(
  $$ update public.cases set reservation_id = '00000000-0000-4000-e000-000000000202' where id = '00000000-0000-4000-e000-000000000501' $$,
  '23001', null,
  'the reservation of a case is immutable'
);
select hasnt_column('public', 'guest_case_states', 'waiting_reason', 'the guest projection has no waiting_reason column');
select hasnt_column('public', 'public_cases', 'waiting_reason', 'public_cases has no waiting_reason column');
select hasnt_column('public', 'public_cases', 'priority', 'public_cases has no priority column');
select hasnt_column('public', 'public_cases', 'case_type', 'public_cases has no case_type column');
select hasnt_column('public', 'public_cases', 'commercial_status', 'public_cases has no commercial_status column');

-- Triage fast path (AC29) ----------------------------------------------------------
insert into public.triage_jobs (organization_id, case_id, trigger)
values (:org_a, '00000000-0000-4000-e000-000000000501', 'intake_submitted');

select is(
  (select deadline_at - started_at from public.triage_jobs where case_id = '00000000-0000-4000-e000-000000000501'),
  interval '60 seconds',
  'a triage job gets a 60 second deadline by default'
);
select throws_ok(
  $$ insert into public.triage_jobs (organization_id, case_id, trigger, started_at, deadline_at)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e000-000000000502', 'first_message', now(), now() + interval '5 minutes') $$,
  '23514', null,
  'a triage deadline can never exceed 60 seconds'
);
select throws_ok(
  $$ insert into public.triage_jobs (organization_id, case_id, trigger)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e000-000000000501', 'first_message') $$,
  '23505', null,
  'a case has a single triage job (a double trigger reuses it)'
);
select throws_ok(
  $$ insert into public.triage_decisions
       (organization_id, case_id, trigger, decision, reason, confidence, decided_by, started_at, latency_ms, case_version)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e000-000000000501', 'intake_submitted',
             'autonomous', 'late', 0, 'timeout_failsafe', now(), 60000, 1) $$,
  '23514', null,
  'the timeout failsafe can only decide human_escalation'
);
select is_empty(
  $$ select 1 from public.triage_jobs where case_id = '00000000-0000-4000-e000-000000000501' and decided_at is not null $$,
  'a triage job stays undecided until a decision is stored'
);
insert into public.triage_decisions
  (organization_id, case_id, trigger, decision, reason, confidence, decided_by, started_at, latency_ms, case_version)
values (:org_a, '00000000-0000-4000-e000-000000000501', 'intake_submitted', 'human_escalation', 'deadline', 0, 'timeout_failsafe', now(), 60000, 1);
select isnt_empty(
  $$ select 1 from public.triage_jobs where case_id = '00000000-0000-4000-e000-000000000501' and decided_at is not null $$,
  'storing the decision closes the triage job'
);
select throws_ok(
  $$ insert into public.triage_decisions
       (organization_id, case_id, trigger, decision, reason, confidence, decided_by, started_at, latency_ms, case_version)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e000-000000000501', 'intake_submitted',
             'autonomous', 'late model answer', 0.9, 'model', now(), 61000, 1) $$,
  '23505', null,
  'a case has exactly one triage decision: the first one wins'
);
select throws_ok(
  $$ update public.triage_decisions set decision = 'autonomous', decided_by = 'model' $$,
  '23001', null,
  'triage decisions are append-only'
);

-- Action events (AC13) --------------------------------------------------------------
insert into public.action_events (id, organization_id, case_id, actor, type, payload) values
  ('00000000-0000-4000-e000-000000000e01', :org_a, '00000000-0000-4000-e000-000000000501', '{"type":"system","component":"triage"}', 'intake.submitted', '{}');
insert into public.action_events (id, organization_id, case_id, actor, type, payload) values
  ('00000000-0000-4000-e000-000000000e02', :org_a, '00000000-0000-4000-e000-000000000501', '{"type":"system","component":"triage"}', 'case.triaged', '{"latencyMs":60000}');

select ok(
  (select seq from public.action_events where id = '00000000-0000-4000-e000-000000000e02')
    > (select seq from public.action_events where id = '00000000-0000-4000-e000-000000000e01'),
  'event seq increases in insertion order'
);
select throws_ok(
  $$ update public.action_events set payload = '{}' $$,
  '23001', null,
  'action events cannot be rewritten'
);
select throws_ok(
  $$ delete from public.action_events $$,
  '23001', null,
  'action events cannot be deleted'
);
select throws_ok(
  $$ insert into public.action_events (organization_id, actor, type)
     values ('00000000-0000-4000-a000-000000000001', '{"type":"system","component":"x"}', 'ticket.magically_fixed') $$,
  '23514', null,
  'unknown event types are rejected'
);
select throws_ok(
  $$ insert into public.action_events (organization_id, actor, type)
     values ('00000000-0000-4000-a000-000000000001', '{}', 'case.created') $$,
  '23514', null,
  'an event must name its actor'
);

-- Review decisions --------------------------------------------------------------------
select throws_ok(
  $$ insert into public.review_decisions (organization_id, request_id, auditor_user_id, decision, proposal_version, correlation_id)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e000-000000000a01', '00000000-0000-4000-b000-000000000002', 'reject', 1, 'corr-1') $$,
  '23514', null,
  'rejecting, requesting changes or escalating requires a reason'
);
insert into public.review_decisions (organization_id, request_id, auditor_user_id, decision, reason, proposal_version, correlation_id)
values (:org_a, '00000000-0000-4000-e000-000000000a01', :auditor_a, 'request_changes', 'Amount is wrong', 1, 'corr-2');
select throws_ok(
  $$ update public.review_decisions set decision = 'approve' $$,
  '23001', null,
  'review decisions are append-only'
);

-- Single effect per incident (AC09) and honest states (AC07, AC11) -----------------------
insert into public.compensations
  (organization_id, case_id, reservation_id, holder_user_id, kind, value_minor, value_currency,
   policy_id, policy_version, rule_id, uniqueness_key, proposed_by)
values (:org_a, '00000000-0000-4000-e000-000000000501', '00000000-0000-4000-e000-000000000201', :guest_a,
        'coupon', 2000, 'EUR', 'test_policy', 1, 'R1', 'case-int:coupon', 'compensation');
select throws_ok(
  $$ insert into public.compensations
       (organization_id, case_id, reservation_id, holder_user_id, kind, value_minor, value_currency,
        policy_id, policy_version, rule_id, uniqueness_key, proposed_by)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e000-000000000501', '00000000-0000-4000-e000-000000000201',
             '00000000-0000-4000-c000-0000000000a1', 'coupon', 2000, 'EUR', 'test_policy', 1, 'R1', 'case-int:coupon', 'compensation') $$,
  '23505', null,
  'a retry cannot create a second compensation for the same incident and benefit'
);
select throws_ok(
  $$ update public.compensations set status = 'issued' where uniqueness_key = 'case-int:coupon' $$,
  '23514', null,
  'a compensation cannot be issued without a code'
);
insert into public.refund_requests
  (organization_id, case_id, reservation_id, payment_record_id, amount_minor, amount_currency, uniqueness_key, simulation)
values (:org_a, '00000000-0000-4000-e000-000000000501', '00000000-0000-4000-e000-000000000201', '00000000-0000-4000-e000-000000000c01',
        2500, 'EUR', 'case-int:refund', '{"simulated":true,"kind":"payment_provider","label":"Test provider"}');
select throws_ok(
  $$ insert into public.refund_requests
       (organization_id, case_id, reservation_id, payment_record_id, amount_minor, amount_currency, uniqueness_key, simulation)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e000-000000000501', '00000000-0000-4000-e000-000000000201',
             '00000000-0000-4000-e000-000000000c01', 2500, 'EUR', 'case-int:refund', '{"simulated":true,"kind":"payment_provider","label":"Test provider"}') $$,
  '23505', null,
  'two clicks cannot create two refunds'
);
select throws_ok(
  $$ update public.refund_requests set status = 'requested' where uniqueness_key = 'case-int:refund' $$,
  '23514', null,
  'a refund cannot reach the provider without an approval request'
);
select throws_ok(
  $$ insert into public.payment_records
       (organization_id, reservation_id, kind, amount_minor, amount_currency, provider_ref, instrument_masked, status, occurred_at, simulation)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e000-000000000201', 'capture', 1, 'EUR', 'real_pay', '**** 4242', 'succeeded', now(), '{}') $$,
  '23514', null,
  'a payment record must carry the simulated-provider marker'
);
select throws_ok(
  $$ insert into public.evidence (organization_id, case_id, kind, source, summary)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e000-000000000501', 'operator_report',
             '{"type":"agent","agentId":"operations"}', 'The technician fixed it') $$,
  '23514', null,
  'text written by an agent is not accepted as evidence'
);
select throws_ok(
  $$ insert into public.service_requests (organization_id, case_id, task_id, kind, provider_ref, description, scheduled_for)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e000-000000000501', '00000000-0000-4000-e000-000000000701',
             'maintenance', 'team', 'Boiler', now() + interval '2 hours') $$,
  '23514', null,
  'a service time cannot be recorded without an acceptance'
);
insert into public.idempotency_keys (organization_id, key, tool, request_hash)
values (:org_a, 'idem-int-0001', 'issue_coupon', 'h1');
select throws_ok(
  $$ insert into public.idempotency_keys (organization_id, key, tool, request_hash)
     values ('00000000-0000-4000-a000-000000000001', 'idem-int-0001', 'issue_coupon', 'h2') $$,
  '23505', null,
  'an idempotency key is stored once per organization'
);

select * from finish();
rollback;
