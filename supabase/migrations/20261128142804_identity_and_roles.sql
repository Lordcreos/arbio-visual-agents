-- Identity & roles foundation (WP1 part A).
--
-- Scope: tenants (organizations) and human profiles only. Domain tables
-- (cases, tasks, compensation, events) come later from packages/contracts.
--
-- Security model:
--   * Role and organization are read from public.profiles, never from JWT
--     user_metadata (user-editable).
--   * RLS is enabled on every table. anon gets no privileges.
--   * authenticated may only SELECT; every write goes through the service role
--     (server code with explicit org + permission checks).
--   * A trigger blocks role / org_id changes from any non-privileged session,
--     as defense in depth on top of the missing grants.

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------

create type public.app_role as enum ('guest', 'auditor', 'admin');

comment on type public.app_role is
  'Human account role. guest = apartment guest (client); auditor = human supervisor of the agents; admin = org administrator.';

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.organizations (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique
              check (slug ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
  name        text not null check (length(btrim(name)) between 1 and 200),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table public.organizations is 'Tenants. Arbio is the launch tenant.';

create table public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  org_id        uuid not null references public.organizations (id) on delete restrict,
  role          public.app_role not null default 'guest',
  display_name  text check (display_name is null or length(btrim(display_name)) between 1 and 200),
  locale        text not null default 'en' check (locale in ('en', 'es', 'de')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

comment on table public.profiles is
  '1:1 with auth.users. Source of truth for role and organization used by RLS.';

-- FK lookups and the auditor "same org" policy filter on org_id.
create index profiles_org_id_idx on public.profiles (org_id);

-- ---------------------------------------------------------------------------
-- Private helpers (schema not exposed through the Data API)
-- ---------------------------------------------------------------------------

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

-- SECURITY DEFINER so RLS policies on profiles can read profiles without
-- recursing into themselves. Fixed empty search_path; every name qualified.
-- They only ever answer about the caller (auth.uid()).
create function private.current_user_role()
returns public.app_role
language sql
stable
security definer
set search_path = ''
as $$
  select p.role
  from public.profiles p
  where p.id = (select auth.uid());
$$;

create function private.current_user_org_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.org_id
  from public.profiles p
  where p.id = (select auth.uid());
$$;

revoke all on function private.current_user_role() from public, anon;
revoke all on function private.current_user_org_id() from public, anon;
grant execute on function private.current_user_role() to authenticated, service_role;
grant execute on function private.current_user_org_id() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

create function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Only privileged backend roles may create profiles or change role / org_id.
-- SECURITY INVOKER on purpose: current_user is the session role
-- (authenticated / anon via PostgREST, service_role for the server).
create function private.guard_profile_privileged_columns()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('service_role', 'postgres', 'supabase_admin') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    raise exception 'profiles can only be created by the service role'
      using errcode = '42501';
  end if;

  if new.role is distinct from old.role
     or new.org_id is distinct from old.org_id
     or new.id is distinct from old.id then
    raise exception 'role, org_id and id can only be changed by the service role'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function private.set_updated_at() from public, anon, authenticated;
revoke all on function private.guard_profile_privileged_columns() from public, anon, authenticated;

create trigger organizations_set_updated_at
  before update on public.organizations
  for each row execute function private.set_updated_at();

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function private.set_updated_at();

create trigger profiles_guard_privileged_columns
  before insert or update on public.profiles
  for each row execute function private.guard_profile_privileged_columns();

-- ---------------------------------------------------------------------------
-- Privileges: Supabase default privileges grant ALL to anon/authenticated on
-- new public tables. Reset to read-only for authenticated, nothing for anon.
-- ---------------------------------------------------------------------------

revoke all on public.organizations from public, anon, authenticated;
revoke all on public.profiles from public, anon, authenticated;

grant select on public.organizations to authenticated;
grant select on public.profiles to authenticated;

grant all on public.organizations to service_role;
grant all on public.profiles to service_role;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.organizations enable row level security;
alter table public.profiles enable row level security;

-- Members read their own organization.
create policy organizations_select_own
  on public.organizations
  for select
  to authenticated
  using ( id = (select private.current_user_org_id()) );

-- Guests read only their own profile; auditors and admins read every profile
-- of their own organization. Kept as a single permissive SELECT policy to avoid
-- multiple_permissive_policies overhead. Helpers are wrapped in (select ...)
-- so they run once per statement.
create policy profiles_select_authorized
  on public.profiles
  for select
  to authenticated
  using (
    id = (select auth.uid())
    or (
      (select private.current_user_role()) in ('auditor', 'admin')
      and org_id = (select private.current_user_org_id())
    )
  );

-- No INSERT / UPDATE / DELETE policies: writes only via service role
-- (which bypasses RLS).
