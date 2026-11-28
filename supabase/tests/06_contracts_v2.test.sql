-- Contracts v2 schema & RLS tests (PRD §27, BUILD_PLAN §7):
--   1. Canonical `public.agent_id` domain accepts all 7 agents and rejects
--      unknown ids across every agent column.
--   2. Re-triage on `triage_jobs` / `triage_decisions`: all 9 triggers,
--      `unique(case_id, sequence)`, sequence-scoped job closing trigger,
--      deadline checks, and optional v2 label / SLA fields.
--   3. Expanded CHECK constraints: `service_requests.kind`, `tasks.kind`,
--      `approval_requests.action`, `action_events.type` (+16 v2 events),
--      `knowledge_documents.kind`.
--   4. New tables (`signals`, `followup_timers`, `case_seen`, `case_links`) and
--      optional v2 columns on `cases`, `human_tasks`, `messages`, plus
--      staff-only SELECT RLS (zero guest access, per-auditor `case_seen`).
--   5. Pending timer partial indexes exist.
--
-- Depends on supabase/seed.sql (run after `supabase db reset`). Rolled back.
begin;
create extension if not exists pgtap with schema extensions;

\set org_a '''00000000-0000-4000-a000-000000000001'''
\set org_b '''00000000-0000-4000-a000-0000000000b0'''
\set guest_a   '''00000000-0000-4000-e200-0000000000a1'''
\set auditor_a '''00000000-0000-4000-b000-000000000002'''
\set auditor_a2 '''00000000-0000-4000-e200-0000000000a2'''
\set admin_a   '''00000000-0000-4000-e200-0000000000a3'''
\set guest_b   '''00000000-0000-4000-e200-0000000000b1'''
\set auditor_b '''00000000-0000-4000-e200-0000000000b2'''
\set unprofiled '''00000000-0000-4000-e200-0000000000d1'''

\set v2_tables 'array[''signals'',''followup_timers'',''case_seen'',''case_links'']::text[]'

select plan(91);

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

insert into public.organizations (id, slug, name)
values (:org_b, 'v2-other-tenant', 'V2 Other Tenant');

insert into auth.users (id, email, aud, role) values
  (:guest_a,    'v2.guest.a@example.com',    'authenticated', 'authenticated'),
  (:auditor_a2, 'v2.auditor.a2@example.com', 'authenticated', 'authenticated'),
  (:admin_a,    'v2.admin.a@example.com',    'authenticated', 'authenticated'),
  (:guest_b,    'v2.guest.b@example.com',    'authenticated', 'authenticated'),
  (:auditor_b,  'v2.auditor.b@example.com',  'authenticated', 'authenticated'),
  (:unprofiled, 'v2.unprof@example.com',     'authenticated', 'authenticated');

insert into public.profiles (id, org_id, role, display_name) values
  (:guest_a,    :org_a, 'guest',   'V2 Guest A'),
  (:auditor_a2, :org_a, 'auditor', 'V2 Auditor A2'),
  (:admin_a,    :org_a, 'admin',   'V2 Admin A'),
  (:guest_b,    :org_b, 'guest',   'V2 Guest B'),
  (:auditor_b,  :org_b, 'auditor', 'V2 Auditor B');

insert into public.units (id, organization_id, external_ref, pms_id, listing_ref, name, max_occupancy, technical) values
  ('00000000-0000-4000-e200-000000000101', :org_a, 'unt-v2-a', 'V2A.1', 'LST-V2A', 'V2 Flat A', 2, '{}'),
  ('00000000-0000-4000-e200-000000000102', :org_b, 'unt-v2-b', 'V2B.1', 'LST-V2B', 'V2 Flat B', 2, '{}');

insert into public.reservations
  (id, organization_id, external_ref, unit_id, customer_user_id, channel_name, listing_name,
   lifecycle_state, payment_state, arrival_date, departure_date,
   total_price_minor, total_price_currency, total_paid_minor, total_paid_currency, guest)
values
  ('00000000-0000-4000-e200-000000000201', :org_a, 'rsv-v2-a1', '00000000-0000-4000-e200-000000000101', :guest_a,
   'direct', 'V2 Flat A', 'during_stay', 'paid', '2026-11-25', '2026-11-29', 10000, 'EUR', 10000, 'EUR', '{"fullName":"V2 Guest A"}'),
  ('00000000-0000-4000-e200-000000000202', :org_b, 'rsv-v2-b1', '00000000-0000-4000-e200-000000000102', :guest_b,
   'direct', 'V2 Flat B', 'during_stay', 'paid', '2026-11-25', '2026-11-29', 10000, 'EUR', 10000, 'EUR', '{"fullName":"V2 Guest B"}');

insert into public.conversations (id, organization_id, customer_user_id, reservation_id, started_on, language) values
  ('00000000-0000-4000-e200-000000000301', :org_a, :guest_a, '00000000-0000-4000-e200-000000000201', 'chat', 'en'),
  ('00000000-0000-4000-e200-000000000302', :org_b, :guest_b, '00000000-0000-4000-e200-000000000202', 'chat', 'en');

insert into public.signals
  (id, organization_id, source, channel, dedupe_key, text, language, payload, reservation_id, status, produced_by_agent, detector)
values
  ('00000000-0000-4000-e200-000000000401', :org_a, 'device', null, 'sig-v2-a1-lock-001',
   'Battery low on smart lock', 'en', '{"batteryPercent":8}', '00000000-0000-4000-e200-000000000201',
   'case_opened', 'sentinel', 'lock_battery_low_before_arrival'),
  ('00000000-0000-4000-e200-000000000402', :org_a, 'guest_message', 'guest_app', 'sig-v2-a1-msg-002',
   'Also the door will not open now', 'en', '{}', '00000000-0000-4000-e200-000000000201',
   'case_linked', null, null),
  ('00000000-0000-4000-e200-000000000403', :org_b, 'email', 'email', 'sig-v2-b1-mail-001',
   'Building heating notice', 'de', '{}', '00000000-0000-4000-e200-000000000202',
   'case_opened', 'sentinel', 'unread_notice_affects_stay');

insert into public.cases
  (id, organization_id, conversation_id, reservation_id, category, origin, opened_by_signal_id,
   sla_started_at, first_reply_deadline_at, first_reply_at, handling_deadline_at, handled_at, handling_class)
values
  ('00000000-0000-4000-e200-000000000501', :org_a, '00000000-0000-4000-e200-000000000301', '00000000-0000-4000-e200-000000000201',
   'access_checkin', 'proactive', '00000000-0000-4000-e200-000000000401',
   now(), now() + interval '60 seconds', now() + interval '15 seconds',
   now() + interval '300 seconds', now() + interval '120 seconds', 'B_handled_fix_pending'),
  ('00000000-0000-4000-e200-000000000502', :org_a, '00000000-0000-4000-e200-000000000301', '00000000-0000-4000-e200-000000000201',
   'booking_schedule', 'guest', null,
   now(), now() + interval '60 seconds', null, now() + interval '300 seconds', null, null),
  ('00000000-0000-4000-e200-000000000504', :org_b, '00000000-0000-4000-e200-000000000302', '00000000-0000-4000-e200-000000000202',
   'apartment_equipment', 'proactive', '00000000-0000-4000-e200-000000000403',
   now(), now() + interval '60 seconds', null, now() + interval '300 seconds', null, null);

-- ---------------------------------------------------------------------------
-- 1. 7-agent domain (`public.agent_id`) across every agent column (14 checks)
-- ---------------------------------------------------------------------------

select lives_ok(
  $$ insert into public.tasks (id, organization_id, case_id, kind, assigned_agent, title) values
       ('00000000-0000-4000-e200-000000000701', '00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', 'triage', 'triage', 'Triage signal'),
       ('00000000-0000-4000-e200-000000000702', '00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', 'stay', 'stays', 'Check turnover'),
       ('00000000-0000-4000-e200-000000000703', '00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', 'operational', 'sentinel', 'Sentinel follow-up') $$,
  'tasks accepts triage, stays (with kind=stay) and sentinel'
);
select throws_ok(
  $$ insert into public.tasks (organization_id, case_id, kind, assigned_agent, title)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', 'stay', 'ghost_agent', 'Bad') $$,
  '23514', null,
  'tasks.assigned_agent rejects unknown agent id'
);

select lives_ok(
  $$ insert into public.agent_runs (id, organization_id, case_id, task_id, agent_id) values
       ('00000000-0000-4000-e200-000000000801', '00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-000000000701', 'triage'),
       ('00000000-0000-4000-e200-000000000802', '00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-000000000702', 'stays'),
       ('00000000-0000-4000-e200-000000000803', '00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-000000000703', 'sentinel') $$,
  'agent_runs accepts triage, stays and sentinel'
);
select throws_ok(
  $$ insert into public.agent_runs (organization_id, case_id, agent_id)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', 'unknown') $$,
  '23514', null,
  'agent_runs.agent_id rejects unknown agent id'
);

select lives_ok(
  $$ insert into public.delegations (organization_id, case_id, task_id, from_agent, to_agent, from_run_id, brief)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-000000000702',
             'triage', 'stays', '00000000-0000-4000-e200-000000000801', 'Check late checkout window') $$,
  'delegations accepts triage -> stays'
);
select throws_ok(
  $$ insert into public.delegations (organization_id, case_id, task_id, from_agent, to_agent, from_run_id, brief)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-000000000702',
             'stays', 'unknown', '00000000-0000-4000-e200-000000000802', 'Bad') $$,
  '23514', null,
  'delegations.to_agent rejects unknown agent id'
);

select lives_ok(
  $$ insert into public.messages (organization_id, conversation_id, case_id, author_type, agent_id, channel, visibility, body, origin, signal_id) values
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000301', '00000000-0000-4000-e200-000000000501',
        'agent', 'stays', 'chat', 'internal', 'Turnover clear until 13:00', 'model', '00000000-0000-4000-e200-000000000401'),
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000301', '00000000-0000-4000-e200-000000000501',
        'agent', 'concierge', 'chat', 'public', 'We are looking into your lock now.', 'template', '00000000-0000-4000-e200-000000000402') $$,
  'messages accepts stays internal message, origin=template, and signal_id'
);
select throws_ok(
  $$ insert into public.messages (organization_id, conversation_id, case_id, author_type, agent_id, channel, visibility, body)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000301', '00000000-0000-4000-e200-000000000501',
             'agent', 'stays', 'chat', 'public', 'Only concierge may speak publicly') $$,
  '23514', null,
  'non-concierge v2 agent still cannot publish public messages'
);

select lives_ok(
  $$ insert into public.human_tasks (organization_id, case_id, reason, queue, created_by_agent, decision_card)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501',
             'Relocation needs confirmation', 'guest_experience', 'stays',
             '{"decision":"Approve relocation to Loft 31?","facts":[],"options":[],"recommendedOptionId":null,"decideBy":null,"guestToldMessageId":null}') $$,
  'human_tasks accepts created_by_agent=stays and decision_card jsonb'
);
select throws_ok(
  $$ insert into public.human_tasks (organization_id, case_id, reason, queue, decision_card)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501',
             'Bad card', 'guest_experience', '[]'::jsonb) $$,
  '23514', null,
  'human_tasks.decision_card rejects non-object jsonb'
);

select lives_ok(
  $$ insert into public.approval_requests (organization_id, case_id, requested_by_agent, action, params, summary, proposal_hash)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501',
             'stays', 'apply_stay_change', '{}', 'Apply late checkout', 'hash-v2-stay-0123456789') $$,
  'approval_requests accepts requested_by_agent=stays and action=apply_stay_change'
);
select lives_ok(
  $$ insert into public.compensations
       (organization_id, case_id, reservation_id, holder_user_id, kind, value_minor, value_currency,
        policy_id, policy_version, rule_id, uniqueness_key, proposed_by)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501',
             '00000000-0000-4000-e200-000000000201', '00000000-0000-4000-e200-0000000000a1',
             'coupon', 1500, 'EUR', 'test_policy', 1, 'R1', 'v2-comp-stays', 'stays') $$,
  'compensations.proposed_by accepts new v2 agent ids'
);
select throws_ok(
  $$ insert into public.signals (organization_id, source, dedupe_key, produced_by_agent)
     values ('00000000-0000-4000-a000-000000000001', 'device', 'sig-v2-bad-agent-001', 'not_an_agent') $$,
  '23514', null,
  'signals.produced_by_agent rejects unknown agent id'
);
select throws_ok(
  $$ insert into public.followup_timers (organization_id, case_id, kind, due_at, owner, note, created_by_agent)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501',
             'guest_update', now() + interval '30 minutes', '{"type":"agent","agentId":"concierge"}', 'Ping', 'bad_agent') $$,
  '23514', null,
  'followup_timers.created_by_agent rejects unknown agent id'
);

-- ---------------------------------------------------------------------------
-- 2. Re-triage (`triage_jobs`, `triage_decisions`, 9 triggers, sequence) (12 checks)
-- ---------------------------------------------------------------------------

select lives_ok(
  $$ insert into public.triage_jobs (id, organization_id, case_id, trigger, sequence, signal_id, started_at, decision_deadline_at, deadline_at)
     values ('00000000-0000-4000-e200-000000000601', '00000000-0000-4000-a000-000000000001',
             '00000000-0000-4000-e200-000000000501', 'device_event', 1, '00000000-0000-4000-e200-000000000401',
             now(), now() + interval '20 seconds', now() + interval '60 seconds') $$,
  'triage_jobs accepts v2 trigger=device_event, sequence=1, signal_id and 20s decision_deadline_at'
);
select lives_ok(
  $$ insert into public.triage_jobs (id, organization_id, case_id, trigger, sequence, signal_id, started_at, decision_deadline_at, deadline_at)
     values ('00000000-0000-4000-e200-000000000602', '00000000-0000-4000-a000-000000000001',
             '00000000-0000-4000-e200-000000000501', 'followup_message', 2, '00000000-0000-4000-e200-000000000402',
             now(), now() + interval '20 seconds', now() + interval '60 seconds') $$,
  'triage_jobs accepts re-triage sequence=2 on the same case'
);
select throws_ok(
  $$ insert into public.triage_jobs (organization_id, case_id, trigger, sequence)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', 'system_timer', 2) $$,
  '23505', null,
  'triage_jobs rejects duplicate (case_id, sequence)'
);
select throws_ok(
  $$ insert into public.triage_jobs (organization_id, case_id, trigger, sequence, started_at, decision_deadline_at, deadline_at)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000502', 'channel_message', 1,
             now(), now() + interval '65 seconds', now() + interval '60 seconds') $$,
  '23514', null,
  'triage_jobs rejects decision_deadline_at after deadline_at'
);
select throws_ok(
  $$ insert into public.triage_jobs (organization_id, case_id, trigger, sequence)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000502', 'invalid_trigger', 1) $$,
  '23514', null,
  'triage_jobs rejects unknown trigger'
);

-- Verify all remaining v2 triggers are accepted on triage_jobs (email_received, calendar_event, partner_update, system_timer, channel_message)
select lives_ok(
  $$ insert into public.triage_jobs (organization_id, case_id, trigger, sequence) values
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000502', 'channel_message', 1),
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000502', 'email_received', 2),
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000502', 'calendar_event', 3),
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000502', 'partner_update', 4),
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000502', 'system_timer', 5) $$,
  'triage_jobs accepts all remaining v2 trigger values'
);

select lives_ok(
  $$ insert into public.triage_decisions
       (id, organization_id, case_id, trigger, sequence, signal_id, decision, reason, confidence,
        decided_by, started_at, decided_at, latency_ms, case_version, label_source, category,
        subcategory, language, expected_handling_class, decision_budget_missed)
     values
       ('00000000-0000-4000-e200-000000000651', '00000000-0000-4000-a000-000000000001',
        '00000000-0000-4000-e200-000000000501', 'device_event', 1, '00000000-0000-4000-e200-000000000401',
        'autonomous', 'Low battery proactive rule', 0.95, 'rules', now(), now(), 40, 1,
        'keywords', 'access_checkin', 'smart_lock', 'en', 'B_handled_fix_pending', false) $$,
  'triage_decisions accepts sequence=1 with all v2 label/SLA columns'
);
select is(
  (select decided_at is not null from public.triage_jobs where id = '00000000-0000-4000-e200-000000000601'),
  true,
  'sequence=1 triage_decision closes sequence=1 triage_job'
);
select is(
  (select decided_at is null from public.triage_jobs where id = '00000000-0000-4000-e200-000000000602'),
  true,
  'sequence=1 triage_decision leaves sequence=2 triage_job open'
);
select lives_ok(
  $$ insert into public.triage_decisions
       (id, organization_id, case_id, trigger, sequence, supersedes_triage_id, signal_id, decision,
        reason, confidence, decided_by, started_at, decided_at, latency_ms, case_version,
        label_source, category, language, expected_handling_class, decision_budget_missed)
     values
       ('00000000-0000-4000-e200-000000000652', '00000000-0000-4000-a000-000000000001',
        '00000000-0000-4000-e200-000000000501', 'followup_message', 2,
        '00000000-0000-4000-e200-000000000651', '00000000-0000-4000-e200-000000000402',
        'human_escalation', 'Guest locked out now', 0.98, 'model', now(), now(), 2200, 2,
        'model', 'access_checkin', 'en', 'C_needs_person', false) $$,
  'triage_decisions accepts re-triage sequence=2 superseding sequence=1'
);
select is(
  (select decided_at is not null from public.triage_jobs where id = '00000000-0000-4000-e200-000000000602'),
  true,
  'sequence=2 triage_decision closes sequence=2 triage_job'
);
select throws_ok(
  $$ insert into public.triage_decisions
       (organization_id, case_id, trigger, sequence, decision, reason, confidence, decided_by, started_at, latency_ms, case_version)
     values
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', 'followup_message', 2,
        'autonomous', 'Duplicate', 0.9, 'rules', now(), 10, 2) $$,
  '23505', null,
  'triage_decisions rejects duplicate (case_id, sequence)'
);

-- ---------------------------------------------------------------------------
-- 3. Expanded CHECKs: service_requests.kind, approval_requests.action,
--    action_events.type (+16), knowledge_documents.kind (8 checks)
-- ---------------------------------------------------------------------------

select lives_ok(
  $$ insert into public.service_requests (organization_id, case_id, task_id, kind, provider_ref, description) values
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-000000000702', 'building_management', 'hv', 'Common heating'),
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-000000000702', 'cleaning_partner', 'cp', 'Move clean'),
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-000000000702', 'locksmith', 'ls', 'Smart lock'),
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-000000000702', 'pest_control', 'pc', 'Inspection'),
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-000000000702', 'central_ops_hold', 'co', 'Hold Loft 31') $$,
  'service_requests accepts all 5 new v2 kinds'
);
select throws_ok(
  $$ insert into public.service_requests (organization_id, case_id, task_id, kind, provider_ref, description)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-000000000702', 'invalid_kind', 'x', 'Bad') $$,
  '23514', null,
  'service_requests rejects unknown kind'
);

select lives_ok(
  $$ insert into public.approval_requests (organization_id, case_id, requested_by_agent, action, params, summary, proposal_hash) values
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', 'stays', 'hold_unit', '{}', 'Hold unit', 'hash-v2-hold-0123456789'),
       ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', 'stays', 'set_access_window', '{}', 'Extend code', 'hash-v2-acc-01234567890') $$,
  'approval_requests accepts hold_unit and set_access_window'
);
select throws_ok(
  $$ insert into public.approval_requests (organization_id, case_id, requested_by_agent, action, params, summary, proposal_hash)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', 'stays', 'invalid_action', '{}', 'Bad', 'hash-v2-bad-01234567890') $$,
  '23514', null,
  'approval_requests rejects unknown action'
);

select lives_ok(
  $$ insert into public.action_events (organization_id, case_id, actor, type, payload)
     select '00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501',
            '{"type":"system","component":"v2-test"}'::jsonb, ev, '{}'::jsonb
     from unnest(array[
       'signal.received', 'case.signal_linked', 'case.retriaged',
       'case.first_reply_sent', 'case.first_reply_deadline_missed',
       'case.handled', 'case.handling_deadline_missed',
       'run.timed_out',
       'followup.scheduled', 'followup.due', 'followup.cancelled',
       'stay_change.proposed', 'stay_change.applied',
       'unit.hold_requested', 'fact.updated', 'kb.conflict_flagged'
     ]) as ev $$,
  'action_events accepts all 16 new v2 event types'
);
select throws_ok(
  $$ insert into public.action_events (organization_id, actor, type)
     values ('00000000-0000-4000-a000-000000000001', '{"type":"system","component":"v2-test"}', 'not.a.real.event') $$,
  '23514', null,
  'action_events still rejects unknown event types'
);

select lives_ok(
  $$ insert into public.knowledge_documents (organization_id, kind, doc_id, version, body)
     values ('00000000-0000-4000-a000-000000000001', 'first_reply_templates', 'first_reply_templates', 999, '{"version":1,"fallbackLanguage":"en","templates":[]}') $$,
  'knowledge_documents accepts kind=first_reply_templates'
);
select throws_ok(
  $$ insert into public.cases (organization_id, conversation_id, reservation_id, category, handling_class)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000301', '00000000-0000-4000-e200-000000000201', 'wifi', 'Z_invalid') $$,
  '23514', null,
  'cases.handling_class rejects invalid class'
);

-- ---------------------------------------------------------------------------
-- 4. New table integrity: signals, followup_timers, case_seen, case_links (9 checks)
-- ---------------------------------------------------------------------------

select throws_ok(
  $$ insert into public.signals (organization_id, source, dedupe_key)
     values ('00000000-0000-4000-a000-000000000001', 'device', 'sig-v2-a1-lock-001') $$,
  '23505', null,
  'signals enforces unique (organization_id, source, dedupe_key)'
);
select throws_ok(
  $$ insert into public.signals (organization_id, source, dedupe_key, case_id)
     values ('00000000-0000-4000-a000-0000000000b0', 'device', 'sig-v2-cross-org-001', '00000000-0000-4000-e200-000000000501') $$,
  '23503', null,
  'signals cannot reference a case of another organization'
);

insert into public.followup_timers
  (id, organization_id, case_id, kind, due_at, owner, note, status, created_by_agent)
values
  ('00000000-0000-4000-e200-000000000901', :org_a, '00000000-0000-4000-e200-000000000501',
   'provider_check', now() + interval '30 minutes', '{"type":"agent","agentId":"operations"}', 'Check locksmith ETA', 'scheduled', 'operations'),
  ('00000000-0000-4000-e200-000000000902', :org_b, '00000000-0000-4000-e200-000000000504',
   'guest_update', now() + interval '30 minutes', '{"type":"queue","queue":"guest_experience"}', 'Update guest B', 'scheduled', 'concierge');

select throws_ok(
  $$ insert into public.followup_timers (organization_id, case_id, kind, due_at, owner, note, status)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501',
             'promise', now(), '{"type":"queue","queue":"ops"}', 'No fired_at', 'fired') $$,
  '23514', null,
  'followup_timers with status=fired requires fired_at'
);
select throws_ok(
  $$ insert into public.followup_timers (organization_id, case_id, kind, due_at, owner, note)
     values ('00000000-0000-4000-a000-0000000000b0', '00000000-0000-4000-e200-000000000501',
             'promise', now(), '{"type":"queue","queue":"ops"}', 'Cross org') $$,
  '23503', null,
  'followup_timers cannot reference a case of another organization'
);

insert into public.case_seen (organization_id, case_id, auditor_user_id, seen_case_version, seen_event_seq) values
  (:org_a, '00000000-0000-4000-e200-000000000501', :auditor_a,  1, 10),
  (:org_a, '00000000-0000-4000-e200-000000000501', :auditor_a2, 2, 12),
  (:org_b, '00000000-0000-4000-e200-000000000504', :auditor_b,  1, 5);

select throws_ok(
  $$ insert into public.case_seen (organization_id, case_id, auditor_user_id, seen_case_version, seen_event_seq)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-0000000000b2', 1, 1) $$,
  '23503', null,
  'case_seen cannot link an auditor from another organization'
);

insert into public.case_links (organization_id, case_id, related_case_id, relation) values
  (:org_a, '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-000000000502', 'same_reservation');

-- Add a second org B case so org B also has a case_links row for non-vacuous isolation tests.
insert into public.cases (id, organization_id, conversation_id, reservation_id, category)
values ('00000000-0000-4000-e200-000000000505', :org_b, '00000000-0000-4000-e200-000000000302', '00000000-0000-4000-e200-000000000202', 'noise');
insert into public.case_links (organization_id, case_id, related_case_id, relation)
values (:org_b, '00000000-0000-4000-e200-000000000504', '00000000-0000-4000-e200-000000000505', 'same_unit');

select throws_ok(
  $$ insert into public.case_links (organization_id, case_id, related_case_id, relation)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-000000000501', 'caused_by') $$,
  '23514', null,
  'case_links rejects self-link'
);
select throws_ok(
  $$ insert into public.case_links (organization_id, case_id, related_case_id, relation)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000501', '00000000-0000-4000-e200-000000000504', 'same_building') $$,
  '23503', null,
  'case_links rejects cross-organization link'
);
select throws_ok(
  $$ insert into public.messages (organization_id, conversation_id, author_type, agent_id, channel, visibility, body, signal_id)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000301',
             'agent', 'operations', 'chat', 'internal', 'Cross org signal', '00000000-0000-4000-e200-000000000403') $$,
  '23503', null,
  'messages.signal_id rejects a signal of another organization'
);
select throws_ok(
  $$ insert into public.cases (organization_id, conversation_id, reservation_id, category, opened_by_signal_id)
     values ('00000000-0000-4000-a000-000000000001', '00000000-0000-4000-e200-000000000301',
             '00000000-0000-4000-e200-000000000201', 'wifi', '00000000-0000-4000-e200-000000000403') $$,
  '23503', null,
  'cases.opened_by_signal_id rejects a signal of another organization'
);

-- ---------------------------------------------------------------------------
-- 5. RLS on the four new tables (43 checks)
-- ---------------------------------------------------------------------------

create function pg_temp.act_as(uid uuid)
returns void language sql as $$
  select set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', uid::text, 'role', 'authenticated')::text,
    true
  );
$$;

-- anon: permission denied (4 checks)
set local role anon;
select throws_ok(format('select 1 from public.%I', t), '42501', null, format('anon cannot read %s', t))
from unnest(:v2_tables) as t;
reset role;

-- guest: 0 rows and no writes (12 checks)
select pg_temp.act_as(:guest_a);
set local role authenticated;
select is_empty(format('select 1 from public.%I', t), format('guest reads 0 rows from %s', t))
from unnest(:v2_tables) as t;
select throws_ok(format('insert into public.%I default values', t), '42501', null, format('guest cannot insert into %s', t))
from unnest(:v2_tables) as t;
select throws_ok(format('delete from public.%I', t), '42501', null, format('guest cannot delete from %s', t))
from unnest(:v2_tables) as t;
reset role;

-- auditor_a: reads org A only; reads ONLY OWN case_seen markers; cannot write (13 checks)
select pg_temp.act_as(:auditor_a);
set local role authenticated;
select isnt_empty(format('select 1 from public.%I', t), format('auditor A reads org A %s', t))
from unnest(:v2_tables) as t;
select is_empty(
  format($$ select 1 from public.%I where organization_id <> %L $$, t, '00000000-0000-4000-a000-000000000001'),
  format('auditor A reads no org B rows from %s', t)
)
from unnest(:v2_tables) as t;
select results_eq(
  'select auditor_user_id, seen_case_version from public.case_seen',
  $$ values ('00000000-0000-4000-b000-000000000002'::uuid, 1) $$,
  'auditor A sees only their own case_seen marker (not auditor A2''s)'
);
select throws_ok(format('delete from public.%I', t), '42501', null, format('auditor cannot write directly to %s', t))
from unnest(:v2_tables) as t;
reset role;

-- admin_a: sees all org A case_seen markers and no org B markers (2 checks)
select pg_temp.act_as(:admin_a);
set local role authenticated;
select is(
  (select count(*)::int from public.case_seen),
  2,
  'admin A sees all org A case_seen markers'
);
select is_empty(
  $$ select 1 from public.case_seen where organization_id <> '00000000-0000-4000-a000-000000000001' $$,
  'admin A sees no org B case_seen markers'
);
reset role;

-- auditor_b: isolated from org A on all 4 new tables (4 checks)
select pg_temp.act_as(:auditor_b);
set local role authenticated;
select is_empty(
  format($$ select 1 from public.%I where organization_id = %L $$, t, '00000000-0000-4000-a000-000000000001'),
  format('auditor B reads no org A rows from %s', t)
)
from unnest(:v2_tables) as t;
reset role;

-- fail closed: unprofiled & empty claims (8 checks)
select pg_temp.act_as(:unprofiled);
set local role authenticated;
select is_empty(format('select 1 from public.%I', t), format('unprofiled user reads 0 rows from %s', t))
from unnest(:v2_tables) as t;
reset role;

select set_config('request.jwt.claims', '', true);
set local role authenticated;
select is_empty(format('select 1 from public.%I', t), format('empty-claims session reads 0 rows from %s', t))
from unnest(:v2_tables) as t;
reset role;

-- ---------------------------------------------------------------------------
-- 6. Pending timer partial indexes exist (5 checks)
-- ---------------------------------------------------------------------------

select ok(
  exists (
    select 1 from pg_indexes
    where schemaname = 'public' and tablename = tbl and indexname = idx
  ),
  format('pending timer index %s exists on public.%s', idx, tbl)
)
from (values
  ('triage_jobs',     'triage_jobs_undecided_deadline_idx'),
  ('triage_jobs',     'triage_jobs_undecided_decision_deadline_idx'),
  ('cases',           'cases_pending_first_reply_deadline_idx'),
  ('cases',           'cases_pending_handling_deadline_idx'),
  ('followup_timers', 'followup_timers_scheduled_due_idx')
) as expected(tbl, idx);

select * from finish();
rollback;
