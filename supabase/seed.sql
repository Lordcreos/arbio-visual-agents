-- Local development seed. Runs after migrations on `supabase db reset`.
-- Idempotent: safe to re-run without duplicating rows.
--
-- Passwordless email-OTP authentication only: seeded users have confirmed
-- emails and an empty encrypted_password so password sign-in is never usable.

-- Tenant ---------------------------------------------------------------------

insert into public.organizations (id, slug, name)
values ('00000000-0000-4000-a000-000000000001', 'arbio', 'Arbio')
on conflict do nothing;

-- Auth users -----------------------------------------------------------------
-- Token columns and encrypted_password are set to '' because GoTrue rejects
-- NULL string fields on sign-in, while '' is not a valid bcrypt hash.

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change,
  email_change_token_current, phone_change, phone_change_token, reauthentication_token
)
select
  '00000000-0000-0000-0000-000000000000',
  u.id,
  'authenticated',
  'authenticated',
  u.email,
  '',
  now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  jsonb_build_object('display_name', u.display_name),
  now(),
  now(),
  '', '', '', '',
  '', '', '', ''
from (values
  ('00000000-0000-4000-b000-000000000001'::uuid, 'guest.dev@example.com',   'Dev Guest'),
  ('00000000-0000-4000-b000-000000000002'::uuid, 'auditor.dev@example.com', 'Dev Auditor')
) as u(id, email, display_name)
on conflict do nothing;

insert into auth.identities (
  provider_id, user_id, identity_data, provider,
  last_sign_in_at, created_at, updated_at
)
select
  u.id::text,
  u.id,
  jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
  'email',
  now(), now(), now()
from auth.users u
where u.id in (
  '00000000-0000-4000-b000-000000000001',
  '00000000-0000-4000-b000-000000000002'
)
on conflict (provider_id, provider) do nothing;

-- Profiles (role and org live here, never in user metadata) -------------------

insert into public.profiles (id, org_id, role, display_name, locale)
values
  ('00000000-0000-4000-b000-000000000001', '00000000-0000-4000-a000-000000000001', 'guest',   'Dev Guest',   'en'),
  ('00000000-0000-4000-b000-000000000002', '00000000-0000-4000-a000-000000000001', 'auditor', 'Dev Auditor', 'en')
on conflict do nothing;

-- Local/dev E2E load-testing guest pool (60 distinct guest accounts, deterministic UUIDs) --
-- Linked to 60 distinct real dataset reservations by supabase/seed/seed.ts.

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change,
  email_change_token_current, phone_change, phone_change_token, reauthentication_token
)
select
  '00000000-0000-0000-0000-000000000000',
  ('00000000-0000-4000-b000-' || lpad((100 + n)::text, 12, '0'))::uuid,
  'authenticated',
  'authenticated',
  'guest.e2e' || lpad(n::text, 2, '0') || '@example.com',
  '',
  now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  jsonb_build_object('display_name', 'E2E Guest ' || lpad(n::text, 2, '0')),
  now(),
  now(),
  '', '', '', '',
  '', '', '', ''
from generate_series(1, 60) as s(n)
on conflict do nothing;

insert into auth.identities (
  provider_id, user_id, identity_data, provider,
  last_sign_in_at, created_at, updated_at
)
select
  u.id::text,
  u.id,
  jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
  'email',
  now(), now(), now()
from auth.users u
where u.email like 'guest.e2e%@example.com'
on conflict (provider_id, provider) do nothing;

insert into public.profiles (id, org_id, role, display_name, locale)
select
  ('00000000-0000-4000-b000-' || lpad((100 + n)::text, 12, '0'))::uuid,
  '00000000-0000-4000-a000-000000000001'::uuid,
  'guest',
  'E2E Guest ' || lpad(n::text, 2, '0'),
  'en'
from generate_series(1, 60) as s(n)
on conflict do nothing;
