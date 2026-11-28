# Supabase Local Foundation — Identity & Roles (WP1 Part A)

Local-only Supabase stack (Supabase CLI + Docker) providing the tenant, identity, passwordless email-OTP authentication, and role-based access control (RBAC/RLS) foundation for **Arbio Visual Agents**.

> **Local only.** Never run `supabase link` or `supabase db push` from this branch. No remote project is linked.

## Prerequisites

- Docker Desktop / Engine running locally
- Supabase CLI (`supabase --version`)

## Commands

Run from the repository root:

```sh
# Start the local Supabase stack (PostgreSQL 17, Auth, PostgREST, Realtime, Storage, Studio, Mailpit)
supabase start

# Inspect local URLs and keys (API, DB, Studio, Mailpit)
supabase status

# Re-apply all migrations cleanly and run supabase/seed.sql
supabase db reset

# Run all pgTAP database security and access tests
supabase test db

# Run local Supabase database advisors (security & performance lints)
supabase db advisors --local

# Stop the local stack (add --no-backup to discard local state)
supabase stop
```

## Local Ports (`supabase/config.toml`)

Ports are offset to the `563xx` range so this stack can coexist with other local Supabase projects on the same host:

| Service | Port | URL |
|---|---|---|
| API Gateway (PostgREST / Auth / Realtime / Storage) | `56321` | `http://127.0.0.1:56321` |
| PostgreSQL 17 | `56322` | `postgresql://postgres:postgres@127.0.0.1:56322/postgres` |
| Shadow DB (`db diff`) | `56320` | — |
| Supabase Studio | `56323` | `http://127.0.0.1:56323` |
| Local SMTP / **Mailpit** | `56324` | `http://127.0.0.1:56324` |
| Analytics | `56327` | — |

## Authentication: Email OTP Code Only (Passwordless)

Human accounts authenticate exclusively via a **6-digit one-time code sent by email** — no passwords are used or accepted.

### Auth Configuration (`supabase/config.toml`)

- **Public self-signup disabled:** `[auth].enable_signup = false` (`GOTRUE_DISABLE_SIGNUP=true`). Only provisioned/seeded users can request an OTP code.
  > **Supabase CLI note:** `[auth.email].enable_signup` maps to `GOTRUE_EXTERNAL_EMAIL_ENABLED` in GoTrue. Setting `[auth.email].enable_signup = false` disables the entire email provider (including `/auth/v1/otp`, returning `422 email_provider_disabled`). Keep `[auth.email].enable_signup = true` so OTP login works while `[auth].enable_signup = false` blocks all self-signups.
- **Email OTP parameters (`[auth.email]`):**
  - `enable_confirmations = true` (requires confirmed email addresses)
  - `otp_length = 6`
  - `otp_expiry = 600` (10 minutes)
  - `max_frequency = "60s"` (60-second resend cooldown)
- **Custom email template (`[auth.email.template.magic_link]`):**
  - Renders [templates/magic_link.html](./templates/magic_link.html), which displays the 6-digit `{{ .Token }}` code directly and **does not depend on a clickable magic link**.

### Local Email Delivery (Mailpit)

In local development, outbound auth emails are captured by **Mailpit** on port **`56324`** (no real email is sent):

1. Request an OTP code for a seeded email:
   ```sh
   curl -X POST "http://127.0.0.1:56321/auth/v1/otp" \
     -H "apikey: <PUBLISHABLE_KEY from supabase status>" \
     -H "Content-Type: application/json" \
     -d '{"email":"guest.dev@example.com","create_user":false}'
   ```
2. Open **Mailpit** at `http://127.0.0.1:56324` (or query `GET http://127.0.0.1:56324/api/v1/messages`) and copy the 6-digit code from the email.
3. Verify the 6-digit code to obtain a session JWT:
   ```sh
   curl -X POST "http://127.0.0.1:56321/auth/v1/verify" \
     -H "apikey: <PUBLISHABLE_KEY from supabase status>" \
     -H "Content-Type: application/json" \
     -d '{"email":"guest.dev@example.com","token":"123456","type":"email"}'
   ```

### Real Email Delivery (SMTP via `env()`)

To send real OTP emails outside local development, enable `[auth.email.smtp]` in `supabase/config.toml` using `env(...)` lookups — **never put SMTP credentials or real values in the repository**:

```toml
[auth.email.smtp]
enabled = true
host = "env(SUPABASE_AUTH_SMTP_HOST)"
port = 587
user = "env(SUPABASE_AUTH_SMTP_USER)"
pass = "env(SUPABASE_AUTH_SMTP_PASS)"
admin_email = "env(SUPABASE_AUTH_SMTP_ADMIN_EMAIL)"
sender_name = "Arbio"
```

Keep `[auth.email.smtp]` commented out locally so `[local_smtp]` (Mailpit on port `56324`) continues capturing emails without requiring external credentials.

## Seeded Dev-Only Accounts (`supabase/seed.sql`)

`supabase/seed.sql` is idempotent and runs automatically during `supabase db reset`. Both accounts are seeded with **confirmed emails** (`email_confirmed_at`) and **no usable password** (`encrypted_password = ''`), so password sign-in is rejected and login works only via email OTP.

- **Organization:** `Arbio` (`slug: arbio`, `id: 00000000-0000-4000-a000-000000000001`)

| Account | Role (`public.profiles.role`) | Email | User ID | Locale |
|---|---|---|---|---|
| Guest (client) | `guest` | `guest.dev@example.com` | `00000000-0000-4000-b000-000000000001` | `en` |
| Auditor | `auditor` | `auditor.dev@example.com` | `00000000-0000-4000-b000-000000000002` | `en` |

## Security Model

1. **Source of truth:** `public.profiles` (1:1 with `auth.users`) holds `org_id` and `role` (`public.app_role`: `guest | auditor | admin`). Roles are **never** read from user-editable JWT `user_metadata`.
2. **Private helper functions:** `private.current_user_role()` and `private.current_user_org_id()` live in the unexposed `private` schema, use `SECURITY DEFINER` with `set search_path = ''`, and only read the caller's own row via `(select auth.uid())`.
3. **RLS on every table:**
   - `public.organizations`: authenticated members read only their own organization.
   - `public.profiles`: guests read only their own profile; `auditor` and `admin` read profiles within their own organization only.
4. **Server-only writes:** `PUBLIC` and `anon` hold zero table privileges; `authenticated` holds `SELECT` only. All inserts, updates, and deletes go through `service_role` in backend code with explicit organization and permission checks.
5. **Defense-in-depth trigger:** `private.guard_profile_privileged_columns()` blocks any non-privileged `INSERT` or mutation of `role`, `org_id`, or `id`, even if a write grant or permissive RLS policy were mistakenly added later.

## Migrations, Templates & Tests

- **Migrations:**
  - `supabase/migrations/20261128142804_identity_and_roles.sql` — `app_role` enum, `organizations`, `profiles`, `private` helper functions, triggers, least-privilege grants, and RLS policies.
- **Email templates:**
  - `supabase/templates/magic_link.html` — 6-digit OTP email template (`{{ .Token }}`, link-independent).
- **pgTAP tests (`supabase/tests/`):**
  - `supabase/tests/00_rls_enabled.test.sql` — RLS enabled on all `public`/`private` tables, privilege boundaries (`PUBLIC`, `anon`, `authenticated`), `SECURITY DEFINER` + empty `search_path` checks, `profiles(org_id)` index check.
  - `supabase/tests/01_profiles_access.test.sql` — Cross-role & cross-tenant isolation (`anon`, `guest`, `auditor`, `admin`, `service_role`), forged JWT metadata rejection, and trigger defense-in-depth checks.
  - `supabase/tests/02_seed_identity.test.sql` — Verifies seeded Arbio org, guest/auditor profiles, email identities, confirmed emails, absence of usable passwords, and absence of role/org claims in `raw_user_meta_data`.

## Intentionally Missing (Pending Shared Contracts)

This deliverable covers **WP1 Part A (identity & roles)** only. The following are intentionally deferred until the architect finalizes `packages/contracts/` (WP0):

- Domain tables: `units`, `reservations`, `conversations`, `messages`, `call_sessions`, `guest_intakes`, `tickets`, `tasks`, `task_dependencies`, `agent_roles`, `agent_runs`, `approval_requests`, `review_decisions`, `conversation_controls`, `human_tasks`, `playbooks`, `evidence`, `compensation_policies`, `compensations`, `payment_records`, `refund_requests`, `action_events`, `outbox_messages`.
- Domain RLS policies, Realtime `realtime.messages` channel authorization policies, and private Storage buckets for guest attachments/evidence.
- Knowledge & scenario fixtures imported from `knowledge/` and `scripts/import-arbio/`.
