# Supabase Local Stack — Identity, Domain Schema, RLS and Seed (WP-B1 + WP-B2)

Local-only Supabase stack (Supabase CLI + Docker) for **Arbio Visual Agents**: tenant and identity, passwordless email-OTP authentication, the full domain schema of `packages/contracts`, row level security, and the seed that loads the Arbio fixtures and the knowledge base.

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

# Re-apply all migrations cleanly and run supabase/seed.sql (organization + accounts)
supabase db reset

# Load the domain seed (fixtures + knowledge + guest reservations). See "Domain seed".
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:56322/postgres \
  pnpm --dir supabase/seed run seed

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
  - `otp_expiry = 300` (5 minutes)
  - `max_frequency = "60s"` (60-second resend cooldown)
- **Rate limits (`[auth.rate_limit]`):** `token_verifications = 10` per 5 minutes per IP (a 6-digit code cannot be brute-forced within its lifetime); `email_sent = 100` per hour.
- **Redirects:** `site_url` and `additional_redirect_urls` point at the web dev server (`http://127.0.0.1:5173`, `http://localhost:5173`).
- **Passwords are not a sign-in method.** `minimum_password_length = 12`, `password_requirements = "lower_upper_letters_digits_symbols"` and `secure_password_change = true` are defense in depth only.
- **Other email flows are neutralized:** the `recovery`, `invite`, `confirmation` and `email_change` templates render [templates/unavailable_flow.html](./templates/unavailable_flow.html), which contains no token and no link.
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

## Domain Schema (WP-B2)

Tables mirror `packages/contracts/src` in snake_case. Every table has `organization_id`, and every reference is a **composite foreign key** `(child_id, organization_id) → (id, organization_id)`, so a row can never point at a parent of another organization, whatever the writer does.

| Area | Tables |
|---|---|
| Inventory (imported) | `property_nodes`, `units`, `reservations` (`customer_user_id`), `staff_members`, `service_jobs` |
| Knowledge | `knowledge_documents (kind, doc_id, version, body)` |
| Conversation | `conversations`, `messages` (`visibility`, `seq`), `call_sessions`, `guest_intakes` |
| Case | `cases` (`reference` `ARB-####`, `version`), `guest_case_states` (guest projection), `tasks`, `task_dependencies`, `agent_runs`, `delegations` |
| Triage ≤ 60 s | `triage_jobs` (`deadline_at`, `decided_at`), `triage_decisions` (`unique(case_id)`) |
| Operations | `service_requests`, `evidence`, `human_tasks`, `conversation_controls` |
| Review & money | `approval_requests`, `review_decisions`, `compensations`, `payment_records`, `refund_requests` |
| Events | `action_events` (`seq`), `outbox_messages`, `idempotency_keys` |

Rules the database enforces by itself:

- **Sequencing (AC13).** `messages.seq` is assigned by trigger under the conversation row lock (gapless per conversation; a caller-supplied value is ignored). `action_events.seq` is assigned under a transaction-scoped advisory lock per organization. In both cases seq order equals commit order, so "give me everything after seq N" never skips a row. Writers should emit events at the end of their transaction to keep that lock short.
- **Append-only history.** `action_events`, `review_decisions` and `triage_decisions` reject `UPDATE` and `DELETE` for every role, including the service role.
- **Triage (AC29).** One `triage_jobs` row and one `triage_decisions` row per case. `deadline_at` defaults to `started_at + 60 s` and cannot exceed it. Inserting the decision sets `triage_jobs.decided_at`; the failsafe scans `decided_at is null and deadline_at <= now()` (partial index). `decided_by = 'timeout_failsafe'` can only decide `human_escalation`. `case.triaged` is an accepted `action_events.type`.
- **Single effect (AC09).** `unique (organization_id, uniqueness_key)` on `compensations` and `refund_requests`, `unique (organization_id, dedupe_key)` on `outbox_messages`, primary key `(organization_id, key)` on `idempotency_keys`, one conversation per guest and reservation, one message per `client_message_id`.
- **Honest states (AC07, AC11).** A service request cannot carry a time without a recorded acceptance; evidence has no `agent` source; a compensation has a code exactly when it is issued; a refund cannot reach the provider without an approval request; payments and refunds always carry the simulated-provider marker.
- **Cases.** `version` never decreases; organization, reference, conversation and reservation are immutable.

Additive changes to the identity tables: `organizations.external_ref` (dataset `organisationId`) and `unique (id, org_id)` on `profiles` (target of the composite user foreign keys).

### Access (RLS)

`anon` has no access. `authenticated` has `SELECT` only, filtered by one permissive policy per table; there is **no** insert, update or delete policy or grant. Every write goes through the server (`service_role` / `DATABASE_URL`).

| Who | Reads |
|---|---|
| Auditor / admin | Every row of their own organization, in every table |
| Guest | `reservations` linked to their account · their `conversations` · `messages` with `visibility = 'public'` in their conversations · `guest_case_states` / `public_cases` of their cases · their `compensations` once issued · `refund_requests` of their reservations once past the internal proposal · `evidence` marked `guest_visible` on their cases |
| Guest never reads | `cases`, `action_events`, `agent_runs`, `tasks`, `triage_decisions`, `approval_requests`, `service_requests`, `payment_records`, `knowledge_documents`, `units` (Wi-Fi), `staff_members`, internal messages |

**Guest projection (AC17).** Guests have no policy on `cases`, because guests and auditors share the `authenticated` role and column privileges cannot tell them apart. `guest_case_states` is a separate table holding only guest-safe columns (no waiting reason, priority, case type, playbook or commercial status); a trigger on `cases` maintains it in the same transaction. `public_cases` is a `security_invoker` view over it.

**Realtime.** The `supabase_realtime` publication carries `messages`, `guest_case_states`, `cases`, `action_events`, `approval_requests` and `agent_runs`. `postgres_changes` applies the same RLS per subscriber: a guest receives public messages of their own conversations and their own `guest_case_states` rows; the other four reach staff of the organization only. The guest web subscribes to `guest_case_states`, not `cases`.

**Default privileges.** New tables, sequences and functions created in `public` grant nothing to `anon`, `authenticated` or `PUBLIC`; each migration grants `SELECT` explicitly where a client needs it.

## Domain Seed (`supabase/seed/`)

`supabase/seed.sql` (run by `supabase db reset`) creates only the organization and the two accounts. The domain data is loaded by a TypeScript script, because it must validate its inputs with the `@arbio/contracts` schemas and partner data cannot live in a versioned SQL file.

```sh
pnpm install && pnpm --filter @arbio/contracts build       # once
pnpm --filter @arbio/import-arbio run import               # writes scripts/import-arbio/out/fixtures.json
pnpm --dir supabase/seed install --ignore-workspace        # once (standalone package, see below)

export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:56322/postgres
pnpm --dir supabase/seed run seed     # seed only
pnpm --dir supabase/seed run reset    # supabase db reset + seed
```

It loads `ArbioFixtures` (property nodes, units, reservations, people, jobs), every `knowledge/*.yaml` file plus `knowledge/agents/*.md` into `knowledge_documents`, and links the seeded guest account to the two demo reservations. Everything is validated before the first write, written in one transaction and upserted by `(organization, external ref)`, so re-running it is safe.

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | none (required) | Postgres connection. Non-local hosts are refused unless `SEED_ALLOW_REMOTE=1` |
| `ARBIO_FIXTURES_PATH` | `scripts/import-arbio/out/fixtures.json` | Importer output |
| `ARBIO_KNOWLEDGE_DIR` | `knowledge/` | Knowledge directory |
| `SEED_ORGANIZATION_SLUG` | `arbio` | Target organization |
| `SEED_GUEST_EMAIL` | `guest.dev@example.com` | Guest account to link |
| `SEED_GUEST_RESERVATIONS` | `rsv-03585cf0370c,rsv-4008fed7aa7f` | S04 (cold shower, Lindenhof Balcony 21, `during_stay`) and S12 (old promise, Lindenhof Loft 31, `completed`) |

There is no fallback data: a missing variable, file, organization, guest account or reservation stops the seed with an explicit error and writes nothing.

Rows after `reset` with dataset commit `a7b2133`: 11 property nodes, 10 units, 95 reservations (2 linked to the guest), 33 staff members, 99 service jobs, 55 knowledge documents (4 single files, 1 compensation policy, 8 playbooks, 38 KB entries, 4 agent instruction files).

`supabase/seed` is a standalone package with its own lockfile because `pnpm-workspace.yaml` (owned by the lead) does not include it yet. It depends on `@arbio/contracts` through `link:../../packages/contracts` and runs with Node 24's native TypeScript support.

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
  - `supabase/migrations/20261128170000_domain_inventory.sql` — property hierarchy, units, reservations, staff, service jobs, knowledge documents; additive identity changes.
  - `supabase/migrations/20261128170100_domain_cases.sql` — conversations, messages, calls, intakes, cases and their guest projection, tasks, runs, delegations, triage, service requests, evidence, human tasks, conversation control.
  - `supabase/migrations/20261128170200_domain_review_compensation_events.sql` — approval requests, review decisions, compensations, payments, refunds, action events, outbox, idempotency keys.
  - `supabase/migrations/20261128170300_domain_access.sql` — default privileges, grants, RLS policies, `public_cases` view, Realtime publication.
- **Email templates:**
  - `supabase/templates/magic_link.html` — 6-digit OTP email template (`{{ .Token }}`, link-independent).
  - `supabase/templates/unavailable_flow.html` — neutral text for the email flows the product does not offer.
- **pgTAP tests (`supabase/tests/`):**
  - `supabase/tests/00_rls_enabled.test.sql` — RLS enabled on all `public`/`private` tables, privilege boundaries (`PUBLIC`, `anon`, `authenticated`), `SECURITY DEFINER` + empty `search_path` checks, `profiles(org_id)` index check.
  - `supabase/tests/01_profiles_access.test.sql` — Cross-role & cross-tenant isolation (`anon`, `guest`, `auditor`, `admin`, `service_role`), forged JWT metadata rejection, and trigger defense-in-depth checks.
  - `supabase/tests/02_seed_identity.test.sql` — Verifies seeded Arbio org, guest/auditor profiles, email identities, confirmed emails, absence of usable passwords, and absence of role/org claims in `raw_user_meta_data`.
  - `supabase/tests/03_domain_rls.test.sql` — AC02, AC03, AC17 on all 30 domain tables: guest A reads nothing of guest B, no internal messages or columns; guests and auditors cannot insert, update or delete anywhere; an auditor of another organization reads nothing; users without a profile or without claims read nothing; the service role can write.
  - `supabase/tests/04_domain_integrity.test.sql` — sequencing, append-only history, triage clock and single decision, uniqueness keys, cross-organization references, case projection.

  Tests `01`–`04` depend on `supabase/seed.sql`, so run them after `supabase db reset`. They do not depend on the domain seed and pass with or without it. Total: 596 assertions.

## Not Included Yet

- Realtime Broadcast / Presence channel policies on `realtime.messages`: the web uses `postgres_changes` only. Add private-channel policies before using Broadcast.
- Private Storage bucket for guest attachments and evidence (`evidence.storage_path` is ready for it).
- `organization_memberships` and `profiles.preferred_language` from the contracts: the identity layer keeps role and organization on `profiles` (one organization per user).
- `payment_records` rows: created by the simulated payment provider (WP-B8), not by the seed.
