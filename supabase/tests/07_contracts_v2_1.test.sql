-- Contracts v2.1 schema & constraint tests:
--   1. `knowledge_documents.kind` accepts all 12 `KNOWLEDGE_DOCUMENT_KINDS`
--      (including `agent_definition`, `service_standards`, `service_rubric`, `first_reply_templates`)
--      and rejects unknown kinds.
--   2. `property_nodes.timezone` accepts valid IANA timezones (including multi-segment & UTC) and null,
--      and rejects invalid timezone strings.
--   3. `units.timezone` & `units.country` accept valid values / null and reject invalid values.
--   4. `organizations.case_reference_prefix`, `default_timezone`, `default_country` enforce their
--      contract formats.
--   5. `action_events.type` accepts v2.1 guest status action events (`guest.human_requested`,
--      `guest.resolution_feedback`).
--   6. Staff-only RLS on `knowledge_documents`, `property_nodes`, `units` remains enforced
--      (guests read 0 rows; staff read own org only).
--
-- Depends on supabase/seed.sql (run after `supabase db reset`). Rolled back.
begin;
create extension if not exists pgtap with schema extensions;

\set org_a     '''00000000-0000-4000-a000-000000000001'''
\set org_b     '''00000000-0000-4000-a000-0000000000b9'''
\set guest_a   '''00000000-0000-4000-e210-0000000000a1'''
\set auditor_a '''00000000-0000-4000-b000-000000000002'''

select plan(25);

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

insert into public.organizations (id, slug, name, case_reference_prefix, default_timezone, default_country)
values (:org_b, 'v21-tenant', 'V21 Test Tenant', 'SOL', 'Europe/Madrid', 'ES');

insert into auth.users (id, email, aud, role)
values (:guest_a, 'v21.guest.a@example.com', 'authenticated', 'authenticated');

insert into public.profiles (id, org_id, role, display_name)
values (:guest_a, :org_a, 'guest', 'V21 Guest A');

-- ---------------------------------------------------------------------------
-- 1. `knowledge_documents.kind` accepts all 12 KNOWLEDGE_DOCUMENT_KINDS (5 checks)
-- ---------------------------------------------------------------------------

select lives_ok(
  $$ insert into public.knowledge_documents (organization_id, kind, doc_id, version, body)
     select '00000000-0000-4000-a000-000000000001', k, 'v21_test_' || k, 999, '{}'::jsonb
     from unnest(array[
       'guest_catalog', 'cases', 'triage', 'routing', 'playbook',
       'compensation_policy', 'kb_entry', 'agent_instructions',
       'first_reply_templates', 'agent_definition', 'service_standards', 'service_rubric'
     ]) as k $$,
  'knowledge_documents accepts all 12 KNOWLEDGE_DOCUMENT_KINDS'
);

select lives_ok(
  $$ insert into public.knowledge_documents (organization_id, kind, doc_id, version, body)
     values ('00000000-0000-4000-a000-0000000000b9', 'service_standards', 'service_standards', 1, '{"version":1}') $$,
  'knowledge_documents accepts service_standards in a second organization'
);

select lives_ok(
  $$ insert into public.knowledge_documents (organization_id, kind, doc_id, version, body)
     values ('00000000-0000-4000-a000-0000000000b9', 'service_rubric', 'service_rubric', 1, '{"version":1}') $$,
  'knowledge_documents accepts service_rubric'
);

select lives_ok(
  $$ insert into public.knowledge_documents (organization_id, kind, doc_id, version, body)
     values ('00000000-0000-4000-a000-0000000000b9', 'agent_definition', 'concierge', 1, '{"id":"concierge"}') $$,
  'knowledge_documents accepts agent_definition'
);

select throws_ok(
  $$ insert into public.knowledge_documents (organization_id, kind, doc_id, version, body)
     values ('00000000-0000-4000-a000-000000000001', 'unknown_kind', 'bad', 1, '{}') $$,
  '23514', null,
  'knowledge_documents rejects unknown kind'
);

-- ---------------------------------------------------------------------------
-- 2. `property_nodes.timezone` & `country` (5 checks)
-- ---------------------------------------------------------------------------

select lives_ok(
  $$ insert into public.property_nodes
       (organization_id, external_ref, layer, pms_id, name, city, country, timezone)
     values
       ('00000000-0000-4000-a000-000000000001', 'cty-v21-ber', 'city', '9901', 'Berlin Test', 'Berlin', 'DE', 'Europe/Berlin'),
       ('00000000-0000-4000-a000-000000000001', 'cty-v21-bue', 'city', '9902', 'Buenos Aires', 'Buenos Aires', 'AR', 'America/Argentina/Buenos_Aires'),
       ('00000000-0000-4000-a000-000000000001', 'cty-v21-utc', 'city', '9903', 'UTC City', null, null, 'UTC'),
       ('00000000-0000-4000-a000-000000000001', 'cty-v21-nul', 'city', '9904', 'Null TZ City', null, 'PT', null) $$,
  'property_nodes accepts valid IANA timezones (2-part, 3-part, UTC, null) and 2-char country'
);

select throws_ok(
  $$ insert into public.property_nodes
       (organization_id, external_ref, layer, pms_id, name, timezone)
     values ('00000000-0000-4000-a000-000000000001', 'cty-v21-bad1', 'city', '9910', 'Bad TZ', 'not a timezone') $$,
  '23514', null,
  'property_nodes.timezone rejects invalid timezone string with spaces'
);

select throws_ok(
  $$ insert into public.property_nodes
       (organization_id, external_ref, layer, pms_id, name, timezone)
     values ('00000000-0000-4000-a000-000000000001', 'cty-v21-bad2', 'city', '9911', 'Empty TZ', '') $$,
  '23514', null,
  'property_nodes.timezone rejects empty string'
);

select throws_ok(
  $$ insert into public.property_nodes
       (organization_id, external_ref, layer, pms_id, name, country)
     values ('00000000-0000-4000-a000-000000000001', 'cty-v21-badc', 'city', '9912', 'Bad Country', 'DEU') $$,
  '23514', null,
  'property_nodes.country rejects 3-letter country code'
);

select is(
  (select timezone from public.property_nodes where external_ref = 'cty-v21-ber'),
  'Europe/Berlin',
  'property_nodes.timezone persists exact IANA identifier'
);

-- ---------------------------------------------------------------------------
-- 3. `units.timezone` & `units.country` (4 checks)
-- ---------------------------------------------------------------------------

select lives_ok(
  $$ insert into public.units
       (organization_id, external_ref, pms_id, parent_pms_id, listing_ref, name, max_occupancy, technical, timezone, country)
     values
       ('00000000-0000-4000-a000-000000000001', 'unt-v21-1', '9901.1', '9901', 'LST-9901', 'Flat V21', 2, '{}', 'Europe/Vienna', 'AT'),
       ('00000000-0000-4000-a000-000000000001', 'unt-v21-2', '9901.2', '9901', 'LST-9902', 'Flat V21 Null', 2, '{}', null, null) $$,
  'units accepts valid timezone/country and nulls'
);

select throws_ok(
  $$ insert into public.units
       (organization_id, external_ref, pms_id, listing_ref, name, max_occupancy, technical, timezone)
     values ('00000000-0000-4000-a000-000000000001', 'unt-v21-badtz', '9901.3', 'LST-9903', 'Bad TZ', 2, '{}', 'Berlin') $$,
  '23514', null,
  'units.timezone rejects bare city name'
);

select throws_ok(
  $$ insert into public.units
       (organization_id, external_ref, pms_id, listing_ref, name, max_occupancy, technical, country)
     values ('00000000-0000-4000-a000-000000000001', 'unt-v21-badc', '9901.4', 'LST-9904', 'Bad Country', 2, '{}', 'de') $$,
  '23514', null,
  'units.country rejects lowercase country code'
);

select is(
  (select country from public.units where external_ref = 'unt-v21-1'),
  'AT',
  'units.country persists ISO-3166-1 alpha-2 code'
);

-- ---------------------------------------------------------------------------
-- 4. `organizations` v2.1 tenant defaults (4 checks)
-- ---------------------------------------------------------------------------

select is(
  (select case_reference_prefix || '|' || default_timezone || '|' || default_country
   from public.organizations where id = :org_b),
  'SOL|Europe/Madrid|ES',
  'organizations persists v2.1 case_reference_prefix, default_timezone, and default_country'
);

select throws_ok(
  $$ insert into public.organizations (slug, name, case_reference_prefix)
     values ('v21-bad-prefix', 'Bad Prefix', 'ab1') $$,
  '23514', null,
  'organizations.case_reference_prefix rejects lowercase/digits'
);

select throws_ok(
  $$ insert into public.organizations (slug, name, default_timezone)
     values ('v21-bad-tz', 'Bad TZ Org', 'CET') $$,
  '23514', null,
  'organizations.default_timezone rejects non-IANA abbreviation'
);

select throws_ok(
  $$ insert into public.organizations (slug, name, default_country)
     values ('v21-bad-country', 'Bad Country Org', 'ESP') $$,
  '23514', null,
  'organizations.default_country rejects non-alpha-2 code'
);

-- ---------------------------------------------------------------------------
-- 5. `action_events.type` accepts v2.1 guest status action events (2 checks)
-- ---------------------------------------------------------------------------

select lives_ok(
  $$ insert into public.action_events (organization_id, actor, type)
     values
       ('00000000-0000-4000-a000-000000000001', '{"type":"system","component":"v21-test"}', 'guest.human_requested'),
       ('00000000-0000-4000-a000-000000000001', '{"type":"system","component":"v21-test"}', 'guest.resolution_feedback') $$,
  'action_events accepts v2.1 guest.human_requested and guest.resolution_feedback'
);

select throws_ok(
  $$ insert into public.action_events (organization_id, actor, type)
     values ('00000000-0000-4000-a000-000000000001', '{"type":"system","component":"v21-test"}', 'guest.not_real') $$,
  '23514', null,
  'action_events still rejects unknown guest event types'
);

-- ---------------------------------------------------------------------------
-- 6. RLS sanity on modified tables (5 checks)
-- ---------------------------------------------------------------------------

create function pg_temp.act_as(uid uuid)
returns void language sql as $$
  select set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', uid::text, 'role', 'authenticated')::text,
    true
  );
$$;

select pg_temp.act_as(:guest_a);
set local role authenticated;
select is_empty('select 1 from public.knowledge_documents', 'guest reads 0 rows from knowledge_documents');
select is_empty('select 1 from public.property_nodes', 'guest reads 0 rows from property_nodes');
select is_empty('select 1 from public.units', 'guest reads 0 rows from units');
reset role;

select pg_temp.act_as(:auditor_a);
set local role authenticated;
select is_empty(
  $$ select 1 from public.knowledge_documents where organization_id = '00000000-0000-4000-a000-0000000000b9' $$,
  'auditor A cannot read org B v2.1 knowledge_documents'
);
select isnt_empty(
  $$ select 1 from public.property_nodes where external_ref = 'cty-v21-ber' and timezone = 'Europe/Berlin' $$,
  'auditor A reads own org property_nodes with timezone'
);
reset role;

select * from finish();
rollback;
