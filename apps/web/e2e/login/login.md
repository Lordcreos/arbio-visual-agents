### E2E Tests: Email OTP Authentication & Role Routing

**Suite ID:** `LOGIN-E2E`
**Feature:** Passwordless Supabase 6-digit email OTP login (via local Mailpit), `GET /api/me` resolution, and `ROLE_HOME` routing (AC01)

---

## Test Case: `LOGIN-E2E-001` - Guest OTP login redirects to `/guest`

**Priority:** `critical`
**Tags:** `@critical`, `@e2e`, `@login`, `@LOGIN-E2E-001`

**Preconditions:**
- Local Supabase stack running with Mailpit (`E2E_MAILPIT_URL`, default `http://127.0.0.1:54324`) and WP-B1/B2 seed accounts.
- `@arbio/api` running on `VITE_API_URL` and `@arbio/web` running on `E2E_BASE_URL`.
- `E2E_GUEST_EMAIL` configured in the environment.

### Flow Steps:
1. Navigate to `/login`.
2. Enter the seeded guest email and click "Send code".
3. Read the 6-digit OTP from Mailpit via `waitForMailpitOtp`, fill "6-digit code", and click "Verify and sign in".
4. Verify redirect to `/guest` and the intake heading "How can we help?".
5. Navigate to `/audit` and verify UX guard redirects back to `/guest`.
6. Click "Sign out" and verify redirect to `/login`.

---

## Test Case: `LOGIN-E2E-002` - Auditor OTP login redirects to `/audit`

**Priority:** `critical`
**Tags:** `@critical`, `@e2e`, `@login`, `@LOGIN-E2E-002`

**Preconditions:**
- Same stack running plus `E2E_AUDITOR_EMAIL`.

### Flow Steps:
1. Navigate to `/login`.
2. Enter the seeded auditor email and click "Send code".
3. Read the 6-digit OTP from Mailpit via `waitForMailpitOtp`, fill "6-digit code", and click "Verify and sign in".
4. Verify redirect to `/audit` and Auditor console heading.
5. Navigate to `/guest` and verify UX guard redirects back to `/audit`.
6. Click "Sign out" and verify redirect to `/login`.
