### E2E Tests: Authentication & Role Routing

**Suite ID:** `LOGIN-E2E`
**Feature:** Supabase email/password login, `GET /api/me` resolution, and `ROLE_HOME` routing (AC01)

---

## Test Case: `LOGIN-E2E-001` - Guest login redirects to `/guest`

**Priority:** `critical`
**Tags:** `@critical`, `@e2e`, `@login`, `@LOGIN-E2E-001`

**Preconditions:**
- Local Supabase stack running with WP-B1/B2 seed accounts.
- `@arbio/api` running on `VITE_API_URL` and `@arbio/web` running on `E2E_BASE_URL`.
- `E2E_GUEST_EMAIL` and `E2E_GUEST_PASSWORD` configured in the environment.

### Flow Steps:
1. Navigate to `/login`.
2. Fill email and password for the seeded guest account and click "Sign in".
3. Verify redirect to `/guest` and Guest portal heading.
4. Navigate to `/audit` and verify UX guard redirects back to `/guest`.
5. Click "Sign out" and verify redirect to `/login`.

---

## Test Case: `LOGIN-E2E-002` - Auditor login redirects to `/audit`

**Priority:** `critical`
**Tags:** `@critical`, `@e2e`, `@login`, `@LOGIN-E2E-002`

**Preconditions:**
- Same stack running plus `E2E_AUDITOR_EMAIL` and `E2E_AUDITOR_PASSWORD`.

### Flow Steps:
1. Navigate to `/login`.
2. Fill email and password for the seeded auditor account and click "Sign in".
3. Verify redirect to `/audit` and Auditor console heading.
4. Navigate to `/guest` and verify UX guard redirects back to `/audit`.
5. Click "Sign out" and verify redirect to `/login`.
