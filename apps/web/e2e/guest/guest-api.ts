/// <reference types="node" />
/**
 * Headless guest E2E harness. The web app runs for real (vite dev server); the browser's calls to
 * the API (VITE_API_URL) are fulfilled here with payloads parsed by the @arbio/contracts zod
 * schemas, so a contract drift fails the test. The guest catalog is the real
 * knowledge/guest_catalog.yaml. Supabase auth is a pre-seeded browser session (no network).
 *
 *   VITE_SUPABASE_URL=http://127.0.0.1:54399 VITE_SUPABASE_ANON_KEY=e2e \
 *   VITE_API_URL=http://127.0.0.1:8799 pnpm --filter @arbio/web exec vite --port 5183
 *   E2E_BASE_URL=http://localhost:5183 pnpm --filter @arbio/web exec playwright test e2e/guest
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { Page, Route } from '@playwright/test';
import {
  GuestCaseResponse,
  GuestCatalog,
  GuestReservationsResponse,
  GuestUpdatesResponse,
  MeResponse,
  PublicCase,
  SaveIntakeDraftResponse,
  SendMessageResponse,
  SubmitIntakeResponse,
} from '@arbio/contracts';

export const API_BASE = process.env.E2E_API_URL ?? 'http://127.0.0.1:8799';
export const SUPABASE_BASE = process.env.E2E_SUPABASE_URL ?? 'http://127.0.0.1:54399';

const REPO_ROOT = resolve(process.cwd(), '../..');

export const IDS = {
  user: '11111111-1111-4111-8111-111111111111',
  org: '22222222-2222-4222-8222-222222222222',
  reservation: '5b0d1d55-6f0c-4b47-8f3e-2b6f2f0c1a01',
  case: '7c1e2a44-0d3b-4a51-9c7e-3f8a1b2c3d02',
  conversation: '8d2f3b55-1e4c-4b62-8d8f-4a9b2c3d4e03',
  intake: '9e304c66-2f5d-4c73-9e90-5bac3d4e5f04',
} as const;

function loadRealCatalog() {
  // yaml is only a transitive dependency of the workspace; resolve it from the pnpm store.
  const store = resolve(REPO_ROOT, 'node_modules/.pnpm');
  const dir = readdirSync(store).find((name) => /^yaml@\d/.test(name));
  if (!dir) throw new Error('yaml package not found in node_modules/.pnpm');
  const require = createRequire(resolve(store, dir, 'node_modules/yaml/package.json'));
  const yaml = require('yaml') as { parse: (src: string) => unknown };
  return GuestCatalog.parse(yaml.parse(readFileSync(resolve(REPO_ROOT, 'knowledge/guest_catalog.yaml'), 'utf8')));
}

export const catalog = loadRealCatalog();

export const me = MeResponse.parse({
  userId: IDS.user,
  organizationId: IDS.org,
  role: 'guest',
  displayName: 'Sarah Whitfield',
  uiLocale: 'en',
  home: '/guest',
});

export const reservations = GuestReservationsResponse.parse({
  reservations: [
    {
      reservationId: IDS.reservation,
      unitName: 'Lindenhof Balcony 21',
      city: 'Berlin',
      arrivalDate: '2026-11-25',
      departureDate: '2026-11-29',
      lifecycleState: 'in_house',
      openCaseIds: [],
    },
  ],
});

/** Building-heating case: building heating, local team requested (not confirmed), gesture under review. */
export const liveCase = PublicCase.parse({
  id: IDS.case,
  reference: 'AV-2611-0281',
  category: 'apartment_equipment',
  subcategory: 'hot_water',
  status: 'service_requested',
  triage: { state: 'decided', handledBy: 'assistant_with_staff_review', decidedAt: '2026-11-28T10:03:40+01:00' },
  services: [{ kind: 'maintenance', status: 'requested', scheduledFor: null, simulated: true }],
  benefits: [{ kind: 'coupon', status: 'under_review', value: null, code: null, expiresAt: null, simulated: true }],
  refunds: [],
  humanInControl: false,
  messages: [
    { id: 'a0415d77-3061-4d84-8fa1-6cbd4e5f6a05', author: 'system', channel: 'chat', body: 'Case opened · AV-2611-0281', seq: 1, createdAt: '2026-11-28T10:03:00+01:00' },
    {
      id: 'b1526e88-4172-4e95-90b2-7dce5f6a7b06',
      author: 'assistant',
      channel: 'chat',
      body: "You've had no hot water since 08:15 and the radiators are cold too. I'm checking the building's heating. One question: may our team enter the flat while you're out?",
      seq: 2,
      createdAt: '2026-11-28T10:03:30+01:00',
    },
    { id: 'c2637f99-5283-4fa6-81c3-8edf6a7b8c07', author: 'guest', channel: 'chat', body: "Yes, we're leaving around 11. We'd really like to shower before that.", seq: 3, createdAt: '2026-11-28T10:04:10+01:00' },
    {
      id: 'd374800a-6394-40b7-92d4-9fe07b8c9d08',
      author: 'assistant',
      channel: 'chat',
      body: "Understood. I've asked our local team to look at it now. I'll tell you what they find, and I won't promise a time until someone has actually confirmed one.",
      seq: 4,
      createdAt: '2026-11-28T10:06:00+01:00',
    },
  ],
  simulatedLabels: ['maintenance_provider'],
  version: 6,
  updatedAt: '2026-11-28T10:06:00+01:00',
});

export interface GuestApiCounters {
  submits: number;
  drafts: number;
  messages: number;
  caseLoads: number;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, accept',
  'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
};

function json(route: Route, status: number, body: unknown) {
  return route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

export interface SetupGuestOptions {
  readonly theme?: 'light' | 'dark';
  readonly locale?: 'en' | 'es' | 'de';
  /** HTTP status for GET /api/guest/cases/:id (error-state evidence). */
  readonly caseStatus?: number;
}

/** Seeds an authenticated guest session + theme/locale and wires the API routes. */
export async function setupGuest(page: Page, opts: SetupGuestOptions = {}): Promise<GuestApiCounters> {
  const counters: GuestApiCounters = { submits: 0, drafts: 0, messages: 0, caseLoads: 0 };
  const storageKey = `sb-${new URL(SUPABASE_BASE).hostname.split('.')[0]}-auth-token`;
  const lifetime = 365 * 24 * 3600;
  const session = {
    access_token: 'e2e-guest-token',
    refresh_token: 'e2e-refresh',
    token_type: 'bearer',
    expires_in: lifetime,
    expires_at: Math.floor(Date.now() / 1000) + lifetime,
    user: {
      id: IDS.user,
      aud: 'authenticated',
      role: 'authenticated',
      email: 'guest@example.test',
      app_metadata: {},
      user_metadata: {},
      created_at: '2026-11-01T00:00:00Z',
    },
  };
  await page.addInitScript(
    ([key, value, theme, locale]) => {
      window.localStorage.setItem(key, value);
      window.localStorage.setItem('arbio.theme', theme);
      window.localStorage.setItem('arbio.ui_locale', locale);
    },
    [storageKey, JSON.stringify(session), opts.theme ?? 'light', opts.locale ?? 'en'] as const,
  );

  await page.route(`${SUPABASE_BASE}/**`, (route) => json(route, 200, {}));

  await page.route(`${API_BASE}/**`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const { pathname } = new URL(request.url());
    const method = request.method();

    if (method === 'GET' && pathname === '/api/me') return json(route, 200, me);
    if (method === 'GET' && pathname === '/api/guest/reservations') return json(route, 200, reservations);
    if (method === 'GET' && pathname === '/api/guest/catalog') return json(route, 200, catalog);
    if (method === 'GET' && pathname === '/api/guest/cases') return json(route, 200, { cases: [] });
    if (method === 'PUT' && pathname.startsWith('/api/guest/intakes/')) {
      counters.drafts += 1;
      return json(route, 200, SaveIntakeDraftResponse.parse({ intakeId: IDS.intake, intakeVersion: counters.drafts }));
    }
    if (method === 'POST' && pathname.endsWith('/submit')) {
      counters.submits += 1;
      // Slow enough that a double click lands while the first submit is in flight.
      await new Promise((r) => setTimeout(r, 400));
      return json(
        route,
        200,
        SubmitIntakeResponse.parse({
          intakeId: IDS.intake,
          conversationId: IDS.conversation,
          caseId: IDS.case,
          caseReference: liveCase.reference,
          replayed: counters.submits > 1,
        }),
      );
    }
    if (method === 'GET' && pathname === `/api/guest/cases/${IDS.case}`) {
      counters.caseLoads += 1;
      if (opts.caseStatus && opts.caseStatus >= 400) {
        return json(route, opts.caseStatus, { error: { code: 'upstream_failed', messageKey: 'errors.upstream_failed', detail: null } });
      }
      return json(route, 200, GuestCaseResponse.parse({ case: liveCase, conversationId: IDS.conversation }));
    }
    if (method === 'GET' && pathname === `/api/guest/cases/${IDS.case}/updates`) {
      return json(route, 200, GuestUpdatesResponse.parse({ updates: [], nextAfterSeq: 0 }));
    }
    if (method === 'GET' && pathname === `/api/guest/media/cases/${IDS.case}`) {
      return json(route, 200, { caseId: IDS.case, photos: [] });
    }
    if (method === 'POST' && pathname === `/api/guest/conversations/${IDS.conversation}/messages`) {
      counters.messages += 1;
      const body = request.postDataJSON() as { body: string };
      return json(
        route,
        200,
        SendMessageResponse.parse({
          replayed: false,
          message: {
            id: 'e48591bb-74a5-41c8-a3e5-a0f18c9d0e09',
            author: 'guest',
            channel: 'chat',
            body: body.body,
            seq: 5,
            createdAt: '2026-11-28T10:07:00+01:00',
          },
        }),
      );
    }
    return json(route, 404, { error: { code: 'not_found', messageKey: 'errors.not_found', detail: null } });
  });

  return counters;
}

/** Walks the intake to a given step on the real catalog (no hot water). */
export async function walkIntake(page: Page, until: 'questions' | 'check' | 'channel', labels = EN): Promise<void> {
  await page.getByRole('button', { name: new RegExp(labels.category) }).click();
  await page.getByRole('button', { name: new RegExp(labels.subcategory) }).click();
  const radiators = page.getByRole('group', { name: labels.radiators });
  await radiators.getByRole('button', { name: labels.yes, exact: true }).click();
  await page.getByRole('button', { name: labels.sinceOption, exact: true }).click();
  if (until === 'questions') return;
  await page.getByRole('button', { name: labels.continue, exact: true }).click();
  if (until === 'check') return;
  await page.getByRole('button', { name: labels.confirm, exact: true }).click();
  await page.getByRole('heading', { level: 1, name: labels.channelTitle }).waitFor();
}

export const EN = {
  category: 'Apartment & equipment',
  subcategory: 'No hot water',
  radiators: 'Are the radiators cold too?',
  yes: 'Yes',
  sinceOption: 'This morning',
  continue: 'Continue',
  confirm: 'Looks right',
  channelTitle: 'How do you want to continue?',
};

export const DE = {
  category: 'Apartment & Ausstattung',
  subcategory: 'Kein Warmwasser',
  radiators: 'Sind die Heizkörper auch kalt?',
  yes: 'Ja',
  sinceOption: 'Seit heute Morgen',
  continue: 'Weiter',
  confirm: 'Stimmt so',
  channelTitle: 'Wie möchtest du weitermachen?',
};
