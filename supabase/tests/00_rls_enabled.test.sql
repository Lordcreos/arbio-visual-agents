-- Schema security invariants:
--   * RLS enabled on every table in public and private.
--   * PUBLIC and anon hold no table privileges in public or private.
--   * authenticated holds SELECT only on public tables.
--   * Private role/org helper functions are SECURITY DEFINER with empty search_path.
--   * FK / RLS index exists on public.profiles(org_id).
begin;
create extension if not exists pgtap with schema extensions;

select plan(22);

select is_empty(
  $$
    select n.nspname || '.' || c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p')
      and n.nspname in ('public', 'private')
      and not c.relrowsecurity
  $$,
  'RLS is enabled on every table in public and private'
);

select ok(
  (select count(*) from pg_tables where schemaname = 'public') >= 2,
  'public schema contains the identity tables'
);

select is_empty(
  $$
    select table_schema || '.' || table_name || ':' || privilege_type
    from information_schema.role_table_grants
    where grantee = 'PUBLIC' and table_schema in ('public', 'private')
  $$,
  'PUBLIC has no table privileges in public or private'
);

select is_empty(
  $$
    select table_schema || '.' || table_name || ':' || privilege_type
    from information_schema.role_table_grants
    where grantee = 'anon' and table_schema in ('public', 'private')
  $$,
  'anon has no table privileges in public or private'
);

select is_empty(
  $$
    select table_name || ':' || privilege_type
    from information_schema.role_table_grants
    where grantee = 'authenticated'
      and table_schema = 'public'
      and privilege_type <> 'SELECT'
  $$,
  'authenticated only has SELECT on public tables (writes via service role)'
);

select ok(
  exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private'
      and p.proname = 'current_user_role'
      and p.prosecdef = true
      and p.proconfig @> array['search_path=""']
  ),
  'private.current_user_role is SECURITY DEFINER with empty search_path'
);

select ok(
  exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private'
      and p.proname = 'current_user_org_id'
      and p.prosecdef = true
      and p.proconfig @> array['search_path=""']
  ),
  'private.current_user_org_id is SECURITY DEFINER with empty search_path'
);

select ok(
  exists (
    select 1
    from pg_indexes
    where schemaname = 'public'
      and tablename = 'profiles'
      and indexname = 'profiles_org_id_idx'
  ),
  'public.profiles(org_id) is indexed for FK lookups and RLS'
);

-- Helpers and functions --------------------------------------------------------

select is_empty(
  $$
    select p.proname
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private'
      and p.proname in ('current_user_role', 'current_user_org_id')
      and p.provolatile <> 's'
  $$,
  'RLS helpers are STABLE (evaluated once per statement)'
);

select is_empty(
  $$
    select p.proname
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private'
      and not coalesce(p.proconfig @> array['search_path=""'], false)
  $$,
  'every function in private pins an empty search_path'
);

select is_empty(
  $$
    select p.oid::regprocedure::text
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and (
        has_function_privilege('anon', p.oid, 'EXECUTE')
        or exists (
          select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
        )
      )
  $$,
  'no function in public is executable by anon or PUBLIC'
);

select is_empty(
  $$
    select p.oid::regprocedure::text
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private'
      and p.prorettype = 'trigger'::regtype
      and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  $$,
  'trigger functions in private are not executable by anon or authenticated'
);

select ok(
  not has_schema_privilege('authenticated', 'private', 'CREATE')
    and not has_schema_privilege('anon', 'private', 'CREATE')
    and not has_schema_privilege('anon', 'private', 'USAGE'),
  'authenticated cannot create in private; anon cannot even use it'
);

-- Sequences ----------------------------------------------------------------------

select is_empty(
  $$
    select c.relname || ':' || r.rolname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join (select rolname from pg_roles where rolname in ('anon', 'authenticated')) r
    where c.relkind = 'S'
      and n.nspname in ('public', 'private')
      and (
        has_sequence_privilege(r.rolname, c.oid, 'USAGE')
        or has_sequence_privilege(r.rolname, c.oid, 'SELECT')
        or has_sequence_privilege(r.rolname, c.oid, 'UPDATE')
      )
  $$,
  'anon and authenticated hold no privilege on any sequence'
);

-- Policies -------------------------------------------------------------------------

select is_empty(
  $$
    select tablename || ':' || policyname
    from pg_policies
    where schemaname in ('public', 'private')
      and (cmd <> 'SELECT' or permissive <> 'PERMISSIVE' or roles <> '{authenticated}')
  $$,
  'every policy is a permissive SELECT policy for authenticated (no client write policy exists)'
);

select is_empty(
  $$
    select t.tablename
    from pg_tables t
    left join pg_policies p on p.schemaname = t.schemaname and p.tablename = t.tablename
    where t.schemaname = 'public'
    group by t.tablename
    having count(p.policyname) <> 1
  $$,
  'every public table has exactly one SELECT policy'
);

select is_empty(
  $$
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where c.relkind = 'v'
      and n.nspname = 'public'
      and not coalesce(c.reloptions @> array['security_invoker=true'], false)
  $$,
  'every view in public is security_invoker (the caller''s RLS applies)'
);

-- Realtime ---------------------------------------------------------------------------

select set_eq(
  $$ select schemaname || '.' || tablename from pg_publication_tables where pubname = 'supabase_realtime' $$,
  $$ values
       ('public.messages'), ('public.guest_case_states'), ('public.cases'),
       ('public.action_events'), ('public.approval_requests'), ('public.agent_runs') $$,
  'the Realtime publication carries only the tables the web needs'
);

-- Default privileges: objects created later in public start closed ------------------

create table public.zz_default_privileges_probe (id bigint generated always as identity primary key);
create function public.zz_default_privileges_probe_fn() returns integer language sql as 'select 1';

select is_empty(
  $$
    select grantee || ':' || privilege_type
    from information_schema.role_table_grants
    where table_schema = 'public'
      and table_name = 'zz_default_privileges_probe'
      and grantee in ('anon', 'authenticated', 'PUBLIC')
  $$,
  'a new table in public grants nothing to anon, authenticated or PUBLIC'
);

select ok(
  not has_sequence_privilege('anon', 'public.zz_default_privileges_probe_id_seq', 'USAGE')
    and not has_sequence_privilege('authenticated', 'public.zz_default_privileges_probe_id_seq', 'USAGE'),
  'a new sequence in public grants nothing to anon or authenticated'
);

select ok(
  not has_function_privilege('anon', 'public.zz_default_privileges_probe_fn()', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.zz_default_privileges_probe_fn()', 'EXECUTE'),
  'a new function in public is not executable by anon or authenticated'
);

select ok(
  (select count(*) from pg_tables where schemaname = 'public') >= 32,
  'public schema contains the identity and domain tables'
);

select * from finish();
rollback;
