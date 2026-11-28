-- Seed integrity checks: verifies local seed creates Arbio plus one guest
-- and one auditor with confirmed emails, no usable password, and no role in
-- user_metadata.
-- Depends on supabase/seed.sql: run after `supabase db reset`.
begin;
create extension if not exists pgtap with schema extensions;

select plan(7);

select is(
  (select name from public.organizations where id = '00000000-0000-4000-a000-000000000001'),
  'Arbio',
  'seed creates Arbio organization'
);

select is(
  (
    select p.role
    from public.profiles p
    join auth.users u on u.id = p.id
    where u.email = 'guest.dev@example.com'
      and p.org_id = '00000000-0000-4000-a000-000000000001'
  ),
  'guest'::public.app_role,
  'seed creates guest profile linked to Arbio'
);

select is(
  (
    select p.role
    from public.profiles p
    join auth.users u on u.id = p.id
    where u.email = 'auditor.dev@example.com'
      and p.org_id = '00000000-0000-4000-a000-000000000001'
  ),
  'auditor'::public.app_role,
  'seed creates auditor profile linked to Arbio'
);

select is(
  (
    select count(*)::int
    from auth.identities i
    where i.provider = 'email'
      and i.user_id in (
        '00000000-0000-4000-b000-000000000001',
        '00000000-0000-4000-b000-000000000002'
      )
  ),
  2,
  'seed creates email identities for both dev users'
);

select ok(
  (
    select bool_and(u.email_confirmed_at is not null)
    from auth.users u
    where u.id in (
      '00000000-0000-4000-b000-000000000001',
      '00000000-0000-4000-b000-000000000002'
    )
  ),
  'seeded users have confirmed emails'
);

select ok(
  (
    select bool_and(coalesce(u.encrypted_password, '') = '')
    from auth.users u
    where u.id in (
      '00000000-0000-4000-b000-000000000001',
      '00000000-0000-4000-b000-000000000002'
    )
  ),
  'seeded users have no usable password (OTP-only auth)'
);

select is_empty(
  $$
    select id
    from auth.users
    where id in (
      '00000000-0000-4000-b000-000000000001',
      '00000000-0000-4000-b000-000000000002'
    )
      and (raw_user_meta_data ? 'role' or raw_user_meta_data ? 'org_id')
  $$,
  'seeded users never store role or org_id in editable raw_user_meta_data'
);

select * from finish();
rollback;
