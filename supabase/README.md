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
| Signals & Conversation | `signals` (`received_at` = T0, `unique(organization_id, source, dedupe_key)`), `conversations`, `messages` (`visibility`, `seq`, `origin`, `signal_id`), `call_sessions`, `guest_intakes` |
| Case | `cases` (`reference` `ARB-####`, `version`, `origin`, `opened_by_signal_id`, SLA timestamps/deadlines, `handling_class`), `guest_case_states` (guest projection), `case_links`, `case_seen` (per-auditor), `tasks`, `task_dependencies`, `agent_runs`, `delegations` |
| Triage & Timers | `triage_jobs` (`unique(case_id, sequence)`, `decision_deadline_at`, `deadline_at`, `decided_at`), `triage_decisions` (`unique(case_id, sequence)`, re-triage lineage & label columns), `followup_timers` (`due_at`, `owner`) |
| Operations | `service_requests`, `evidence`, `human_tasks` (`decision_card`), `conversation_controls` |
| Review & money | `approval_requests`, `review_decisions`, `compensations`, `payment_records`, `refund_requests` |
| Events | `action_events` (`seq`), `outbox_messages`, `idempotency_keys` |

Rules the database enforces by itself:

- **Canonical 7-agent domain (`public.agent_id`).** Every agent column across the schema (`messages.agent_id`, `tasks.assigned_agent`, `agent_runs.agent_id`, `delegations.from_agent/to_agent`, `human_tasks.created_by_agent`, `approval_requests.requested_by_agent`, `compensations.proposed_by`, `signals.produced_by_agent`, `followup_timers.created_by_agent`) uses the single `public.agent_id` domain (`triage`, `concierge`, `operations`, `stays`, `compensation`, `verifier`, `sentinel`).
- **Sequencing (AC13).** `messages.seq` is assigned by trigger under the conversation row lock (gapless per conversation; a caller-supplied value is ignored). `action_events.seq` is assigned under a transaction-scoped advisory lock per organization. In both cases seq order equals commit order, so "give me everything after seq N" never skips a row. Writers should emit events at the end of their transaction to keep that lock short.
- **Append-only history.** `action_events`, `review_decisions` and `triage_decisions` reject `UPDATE` and `DELETE` for every role, including the service role.
- **Triage & SLA timers (AC29–AC32).** `triage_jobs` and `triage_decisions` support re-triage via `unique(case_id, sequence)` and accept all 9 `TRIAGE_TRIGGERS`. `deadline_at` defaults to `started_at + 60 s` and cannot exceed it; optional `decision_deadline_at` must fall within `(started_at, deadline_at]`. Inserting a decision closes only its matching `(case_id, sequence)` job. Pending-timer partial indexes cover `triage_jobs(deadline_at)`, `triage_jobs(decision_deadline_at)`, `cases(first_reply_deadline_at)`, `cases(handling_deadline_at)`, and `followup_timers(due_at)`. `decided_by = 'timeout_failsafe'` can only decide `human_escalation`.
- **Single effect (AC09).** `unique (organization_id, uniqueness_key)` on `compensations` and `refund_requests`, `unique (organization_id, dedupe_key)` on `outbox_messages`, primary key `(organization_id, key)` on `idempotency_keys`, one conversation per guest and reservation, one message per `client_message_id`.
- **Honest states (AC07, AC11).** A service request cannot carry a time without a recorded acceptance; evidence has no `agent` source; a compensation has a code exactly when it is issued; a refund cannot reach the provider without an approval request; payments and refunds always carry the simulated-provider marker.
- **Cases.** `version` never decreases; organization, reference, conversation and reservation are immutable.

Additive changes to the identity tables: `organizations.external_ref` (dataset `organisationId`) and `unique (id, org_id)` on `profiles` (target of the composite user foreign keys).

### Access (RLS)

`anon` has no access. `authenticated` has `SELECT` only, filtered by one permissive policy per table; there is **no** insert, update or delete policy or grant. Every write goes through the server (`service_role` / `DATABASE_URL`).

| Who | Reads |
|---|---|
| Auditor / admin | Every row of their own organization, in every table and view |
| Guest | Base tables: their `conversations` and `guest_case_states` only · Safe `security_invoker` views: `public_cases`, `public_reservations` (linked to their account), `public_messages` (`visibility = 'public'` in their conversations, coarse author), `public_compensations` (own issued+ benefits), `public_refunds` (own reservation refunds past internal proposal), `public_evidence` (`guest_visible` rows on their cases) |
| Guest never reads directly | `cases`, `reservations`, `messages`, `compensations`, `refund_requests`, `evidence`, `action_events`, `agent_runs`, `tasks`, `triage_decisions`, `approval_requests`, `service_requests`, `payment_records`, `knowledge_documents`, `units` (Wi-Fi), `staff_members` |

**Guest projection & column privacy (AC17, security finding I6).** PostgreSQL RLS is row-level only, and guests and staff share the `authenticated` role, so table-wide `SELECT` on base tables with internal columns would leak those columns to guests. Guests therefore have **no** RLS visibility on `cases`, `compensations`, `refund_requests`, `evidence`, `messages`, or `reservations` (those base tables are staff-only). Instead:
- `guest_case_states` is a trigger-maintained projection table holding only guest-safe columns of `cases`, exposed via the `security_invoker = true` view `public_cases`.
- `public_compensations`, `public_refunds`, `public_evidence`, `public_messages`, and `public_reservations` are `security_invoker = true` views backed by `STABLE SECURITY DEFINER` projection functions in the unexposed `private` schema (fixed empty `search_path`). Each exposes only guest-safe columns aligned with `packages/contracts/src/projection.ts` and enforces tenant scoping plus guest ownership/visibility filtering.

**Realtime.** The `supabase_realtime` publication carries `messages`, `guest_case_states`, `cases`, `action_events`, `approval_requests` and `agent_runs`. `postgres_changes` applies each table's RLS per subscriber:
- **Staff (`auditor`, `admin`)** receive Realtime events for their own organization on all six published tables.
- **Guests** receive `postgres_changes` events **only** on `guest_case_states` (which holds exclusively guest-safe columns). Because `public.messages` is now staff-only to prevent leaking `author_user_id`, `agent_id`, and `client_message_id` over Realtime, guests receive **zero** events from `messages`, `cases`, `action_events`, `approval_requests`, or `agent_runs`. Guest clients should subscribe to `guest_case_states` for live case updates and fetch messages, reservations, compensations, refunds, and evidence through the backend API (`GET /api/guest/cases/:caseId`, `GET /api/guest/cases/:caseId/updates?afterSeq=`, `GET /api/guest/reservations`) or query the `public_*` views.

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
  - `supabase/migrations/20261128170400_guest_column_privacy.sql` — closes guest column leaks (I6): restricts `compensations`, `refund_requests`, `evidence`, `messages`, `reservations` base tables to staff roles and adds `security_invoker = true` projection views (`public_compensations`, `public_refunds`, `public_evidence`, `public_messages`, `public_reservations`).
  - `supabase/migrations/20261128170500_contracts_v2.sql` — adapts the schema to contracts v2 (PRD §27): `public.agent_id` 7-agent domain, re-triage (`unique(case_id, sequence)`, 9 triggers, label/SLA columns), expanded checks (`service_requests.kind`, `tasks.kind`, `approval_requests.action`, `action_events.type` +16, `knowledge_documents.kind`), new staff-only tables (`signals`, `followup_timers`, `case_seen`, `case_links`), optional v2 columns on `cases`/`human_tasks`/`messages`, and pending-timer partial indexes.
- **Email templates:**
  - `supabase/templates/magic_link.html` — 6-digit OTP email template (`{{ .Token }}`, link-independent).
  - `supabase/templates/unavailable_flow.html` — neutral text for the email flows the product does not offer.
- **pgTAP tests (`supabase/tests/`):**
  - `supabase/tests/00_rls_enabled.test.sql` — RLS enabled on all `public`/`private` tables, privilege boundaries (`PUBLIC`, `anon`, `authenticated`), `SECURITY DEFINER` + empty `search_path` checks, `profiles(org_id)` index check.
  - `supabase/tests/01_profiles_access.test.sql` — Cross-role & cross-tenant isolation (`anon`, `guest`, `auditor`, `admin`, `service_role`), forged JWT metadata rejection, and trigger defense-in-depth checks.
  - `supabase/tests/02_seed_identity.test.sql` — Verifies seeded Arbio org, guest/auditor profiles, email identities, confirmed emails, absence of usable passwords, and absence of role/org claims in `raw_user_meta_data`.
  - `supabase/tests/03_domain_rls.test.sql` — AC02, AC03, AC17 on all 30 domain tables: guest A reads nothing of guest B, no internal messages or columns; guests and auditors cannot insert, update or delete anywhere; an auditor of another organization reads nothing; users without a profile or without claims read nothing; the service role can write.
  - `supabase/tests/04_domain_integrity.test.sql` — sequencing, append-only history, triage clock and single decision, uniqueness keys, cross-organization references, case projection.
  - `supabase/tests/05_guest_column_privacy.test.sql` — I6 column privacy: guest selects of internal columns on `compensations`, `refund_requests`, `evidence`, `messages`, `reservations` (plus `cases`, `action_events`, `approval_requests`, `agent_runs`) return 0 rows; `public_*` views expose only safe columns and own rows; cross-guest isolation; staff base-table access for own org only; fail-closed behavior.
  - `supabase/tests/06_contracts_v2.test.sql` — Contracts v2 invariants: 7-agent `public.agent_id` domain, 9 triage triggers and re-triage sequences, expanded CHECK constraints, integrity and staff-only SELECT RLS on `signals`/`followup_timers`/`case_seen`/`case_links`, optional v2 columns, and pending-timer partial indexes.

  Tests `01`–`06` depend on `supabase/seed.sql`, so run them after `supabase db reset`. They do not depend on the domain seed and pass with or without it. Total: 830 assertions.

## Not Included Yet

- Realtime Broadcast / Presence channel policies on `realtime.messages`: the web uses `postgres_changes` only. Add private-channel policies before using Broadcast.
- Private Storage bucket for guest attachments and evidence (`evidence.storage_path` is ready for it).
- `organization_memberships` and `profiles.preferred_language` from the contracts: the identity layer keeps role and organization on `profiles` (one organization per user).
- `payment_records` rows: created by the simulated payment provider (WP-B8), not by the seed.
