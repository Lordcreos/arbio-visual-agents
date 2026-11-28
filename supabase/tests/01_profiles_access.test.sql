-- Access rules for organizations / profiles.
-- Depends on supabase/seed.sql: run after `supabase db reset` (the seeded Arbio
-- organization, guest and auditor are part of the fixtures).
-- Fixtures (rolled back): org A = seeded Arbio, org B = another tenant.
--   guest_a   seeded guest (org A)        auditor_a seeded auditor (org A)
--   guest_a2  extra guest (org A)         admin_a   extra admin (org A)
--   guest_b / auditor_b (org B)
begin;
create extension if not exists pgtap with schema extensions;

select plan(42);

-- Fixtures --------------------------------------------------------------------
insert into public.organizations (id, slug, name)
values ('00000000-0000-4000-a000-0000000000b0', 'other-tenant', 'Other Tenant');

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-4000-c000-0000000000a2', 'guest.a2@example.com',  'authenticated', 'authenticated'),
  ('00000000-0000-4000-c000-0000000000a3', 'admin.a@example.com',   'authenticated', 'authenticated'),
  ('00000000-0000-4000-c000-0000000000b1', 'guest.b@example.com',   'authenticated', 'authenticated'),
  ('00000000-0000-4000-c000-0000000000b2', 'auditor.b@example.com', 'authenticated', 'authenticated');

insert into public.profiles (id, org_id, role, display_name) values
  ('00000000-0000-4000-c000-0000000000a2', '00000000-0000-4000-a000-000000000001', 'guest',   'Guest A2'),
  ('00000000-0000-4000-c000-0000000000a3', '00000000-0000-4000-a000-000000000001', 'admin',   'Admin A'),
  ('00000000-0000-4000-c000-0000000000b1', '00000000-0000-4000-a000-0000000000b0', 'guest',   'Guest B'),
  ('00000000-0000-4000-c000-0000000000b2', '00000000-0000-4000-a000-0000000000b0', 'auditor', 'Auditor B');

-- Helper: act as an authenticated user (claims are transaction-local).
create function pg_temp.act_as(uid uuid, extra jsonb default '{}'::jsonb)
returns void language sql as $$
  select set_config(
    'request.jwt.claims',
    (jsonb_build_object('sub', uid::text, 'role', 'authenticated') || extra)::text,
    true
  );
$$;

-- anon ------------------------------------------------------------------------
set local role anon;
select throws_ok(
  'select * from public.profiles',
  '42501', null,
  'anon cannot read profiles'
);
select throws_ok(
  'select * from public.organizations',
  '42501', null,
  'anon cannot read organizations'
);
select throws_ok(
  'select private.current_user_role()',
  '42501', null,
  'anon cannot call private.current_user_role'
);
select throws_ok(
  'select private.current_user_org_id()',
  '42501', null,
  'anon cannot call private.current_user_org_id'
);
reset role;

-- guest (org A) ---------------------------------------------------------------
select pg_temp.act_as('00000000-0000-4000-b000-000000000001');
set local role authenticated;

select results_eq(
  'select id from public.profiles',
  $$ values ('00000000-0000-4000-b000-000000000001'::uuid) $$,
  'guest sees only own profile'
);
select is_empty(
  $$ select 1 from public.profiles where id = '00000000-0000-4000-c000-0000000000a2' $$,
  'guest cannot read another guest of the same org'
);
select is_empty(
  $$ select 1 from public.profiles where id = '00000000-0000-4000-b000-000000000002' $$,
  'guest cannot read the auditor profile of the same org'
);
select is_empty(
  $$ select 1 from public.profiles where org_id = '00000000-0000-4000-a000-0000000000b0' $$,
  'guest cannot read profiles of another org'
);
select results_eq(
  'select slug from public.organizations',
  $$ values ('arbio') $$,
  'guest sees only own organization'
);
select is(private.current_user_role(), 'guest'::public.app_role, 'helper resolves guest role from profiles');

select throws_ok(
  $$ update public.profiles set role = 'auditor' where id = '00000000-0000-4000-b000-000000000001' $$,
  '42501', null,
  'guest cannot escalate own role'
);
select throws_ok(
  $$ update public.profiles set org_id = '00000000-0000-4000-a000-0000000000b0' where id = '00000000-0000-4000-b000-000000000001' $$,
  '42501', null,
  'guest cannot move self to another org'
);
select throws_ok(
  $$ update public.profiles set display_name = 'x' where id = '00000000-0000-4000-b000-000000000001' $$,
  '42501', null,
  'guest cannot write own profile directly (writes via service role)'
);
select throws_ok(
  $$ insert into public.profiles (id, org_id, role) values ('00000000-0000-4000-c000-0000000000a2', '00000000-0000-4000-a000-000000000001', 'admin') $$,
  '42501', null,
  'guest cannot insert profiles'
);
select throws_ok(
  $$ delete from public.profiles where id = '00000000-0000-4000-b000-000000000001' $$,
  '42501', null,
  'guest cannot delete profiles'
);
select throws_ok(
  $$ insert into public.organizations (slug, name) values ('evil', 'Evil') $$,
  '42501', null,
  'guest cannot create organizations'
);
reset role;

-- JWT role claims are ignored for authorization -------------------------------
select pg_temp.act_as(
  '00000000-0000-4000-b000-000000000001',
  '{"user_metadata": {"role": "auditor"}, "app_metadata": {"role": "admin"}, "app_role": "auditor"}'::jsonb
);
set local role authenticated;
select is(
  (select count(*)::int from public.profiles), 1,
  'role claims in the JWT do not grant auditor visibility'
);
select is(
  private.current_user_role(), 'guest'::public.app_role,
  'helper ignores forged JWT role metadata'
);
reset role;

-- Defense in depth: even if write grants + policies were added by mistake,
-- the trigger still blocks INSERT and role / org / id changes from authenticated.
insert into auth.users (id, email, aud, role) values
  ('00000000-0000-4000-c000-0000000000d1', 'unprofiled@example.com', 'authenticated', 'authenticated');
grant insert, update on public.profiles to authenticated;
create policy tmp_self_insert on public.profiles for insert to authenticated
  with check (id = (select auth.uid()));
create policy tmp_self_update on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

select pg_temp.act_as('00000000-0000-4000-c000-0000000000d1');
set local role authenticated;
select throws_ok(
  $$ insert into public.profiles (id, org_id, role) values ('00000000-0000-4000-c000-0000000000d1', '00000000-0000-4000-a000-000000000001', 'admin') $$,
  '42501', 'profiles can only be created by the service role',
  'trigger blocks profile INSERT even with a write grant'
);
reset role;

select pg_temp.act_as('00000000-0000-4000-b000-000000000001');
set local role authenticated;
select throws_ok(
  $$ update public.profiles set role = 'admin' where id = '00000000-0000-4000-b000-000000000001' $$,
  '42501', 'role, org_id and id can only be changed by the service role',
  'trigger blocks role escalation even with a write grant'
);
select throws_ok(
  $$ update public.profiles set org_id = '00000000-0000-4000-a000-0000000000b0' where id = '00000000-0000-4000-b000-000000000001' $$,
  '42501', 'role, org_id and id can only be changed by the service role',
  'trigger blocks org change even with a write grant'
);
select lives_ok(
  $$ update public.profiles set locale = 'de' where id = '00000000-0000-4000-b000-000000000001' $$,
  'non-privileged columns are unaffected by the trigger'
);
reset role;
drop policy tmp_self_insert on public.profiles;
drop policy tmp_self_update on public.profiles;
revoke insert, update on public.profiles from authenticated;

-- auditor (org A) -------------------------------------------------------------
select pg_temp.act_as('00000000-0000-4000-b000-000000000002');
set local role authenticated;

select set_eq(
  'select id from public.profiles',
  $$ values
       ('00000000-0000-4000-b000-000000000001'::uuid),
       ('00000000-0000-4000-b000-000000000002'::uuid),
       ('00000000-0000-4000-c000-0000000000a2'::uuid),
       ('00000000-0000-4000-c000-0000000000a3'::uuid) $$,
  'auditor sees every profile of own org'
);
select is_empty(
  $$ select 1 from public.profiles where org_id <> '00000000-0000-4000-a000-000000000001' $$,
  'auditor sees no profile from another org'
);
select results_eq(
  'select slug from public.organizations',
  $$ values ('arbio') $$,
  'auditor sees only own organization'
);
select throws_ok(
  $$ update public.profiles set role = 'admin' where id = '00000000-0000-4000-b000-000000000002' $$,
  '42501', null,
  'auditor cannot escalate own role'
);
reset role;

-- auditor (org B) is isolated from org A --------------------------------------
select pg_temp.act_as('00000000-0000-4000-c000-0000000000b2');
set local role authenticated;
select set_eq(
  'select id from public.profiles',
  $$ values
       ('00000000-0000-4000-c000-0000000000b1'::uuid),
       ('00000000-0000-4000-c000-0000000000b2'::uuid) $$,
  'auditor of org B sees only org B profiles'
);
select results_eq(
  'select slug from public.organizations',
  $$ values ('other-tenant') $$,
  'auditor of org B sees only org B organization'
);
reset role;

-- admin (org A) sees own org only and still cannot write directly -------------
select pg_temp.act_as('00000000-0000-4000-c000-0000000000a3');
set local role authenticated;
select set_eq(
  'select id from public.profiles',
  $$ values
       ('00000000-0000-4000-b000-000000000001'::uuid),
       ('00000000-0000-4000-b000-000000000002'::uuid),
       ('00000000-0000-4000-c000-0000000000a2'::uuid),
       ('00000000-0000-4000-c000-0000000000a3'::uuid) $$,
  'admin sees every profile of own org and none of org B'
);
select throws_ok(
  $$ update public.profiles set role = 'auditor' where id = '00000000-0000-4000-c000-0000000000a2' $$,
  '42501', null,
  'admin cannot write profiles directly as authenticated (writes via service role)'
);
reset role;

-- service role (server) can manage roles --------------------------------------
set local role service_role;
select lives_ok(
  $$ update public.profiles set role = 'auditor' where id = '00000000-0000-4000-c000-0000000000a2' $$,
  'service role can change a role'
);
select is(
  (select role from public.profiles where id = '00000000-0000-4000-c000-0000000000a2'),
  'auditor'::public.app_role,
  'role change by service role persisted'
);
select lives_ok(
  $$ insert into public.profiles (id, org_id, role, display_name)
     values ('00000000-0000-4000-c000-0000000000d1', '00000000-0000-4000-a000-000000000001', 'guest', 'Provisioned') $$,
  'service role can create a profile'
);
select lives_ok(
  $$ update public.profiles set org_id = '00000000-0000-4000-a000-0000000000b0' where id = '00000000-0000-4000-c000-0000000000d1' $$,
  'service role can move a profile to another organization'
);
select is(
  (select org_id from public.profiles where id = '00000000-0000-4000-c000-0000000000d1'),
  '00000000-0000-4000-a000-0000000000b0'::uuid,
  'organization change by service role persisted'
);
reset role;

-- Fail closed: authenticated user without a profile -----------------------------
insert into auth.users (id, email, aud, role) values
  ('00000000-0000-4000-c000-0000000000d2', 'no-profile@example.com', 'authenticated', 'authenticated');
select pg_temp.act_as('00000000-0000-4000-c000-0000000000d2');
set local role authenticated;
select is_empty('select 1 from public.profiles', 'authenticated user without a profile reads no profile');
select is_empty('select 1 from public.organizations', 'authenticated user without a profile reads no organization');
select is(private.current_user_role(), null::public.app_role, 'role helper is NULL without a profile');
select is(private.current_user_org_id(), null::uuid, 'organization helper is NULL without a profile');
reset role;

-- Fail closed: authenticated session without JWT claims ---------------------------
select set_config('request.jwt.claims', '', true);
set local role authenticated;
select is_empty('select 1 from public.profiles', 'authenticated session without claims reads no profile');
select is_empty('select 1 from public.organizations', 'authenticated session without claims reads no organization');
select is(private.current_user_role(), null::public.app_role, 'role helper is NULL without claims');
reset role;

select * from finish();
rollback;
