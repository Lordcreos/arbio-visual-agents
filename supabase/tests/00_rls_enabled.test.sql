-- Schema security invariants:
--   * RLS enabled on every table in public and private.
--   * PUBLIC and anon hold no table privileges in public or private.
--   * authenticated holds SELECT only on public tables.
--   * Private role/org helper functions are SECURITY DEFINER with empty search_path.
--   * FK / RLS index exists on public.profiles(org_id).
begin;
create extension if not exists pgtap with schema extensions;

select plan(8);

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

select * from finish();
rollback;
