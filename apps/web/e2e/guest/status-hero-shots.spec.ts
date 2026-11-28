/// <reference types="node" />
/**
 * Headless screenshot evidence for docs/GUEST_STATUS_UX.md §6.4 (UX-AC01..UX-AC12):
 * first 60s, Class B (light, dark, German, changed+Seen desktop), Class C human takeover (ES),
 * Class A resolved+confirm, 300s fail-safe + overdue nextUpdateBy (blocked tone, never 00:00),
 * and offline/reconnecting banner. Output: apps/web/e2e/shots/ (gitignored).
 */
import { mkdirSync } from 'node:fs';
import { expect, test, type Page, type Route } from '@playwright/test';
import {
  GuestCaseResponse,
  GuestUpdatesResponse,
  MeResponse,
  PublicCase,
  type PublicCase as PublicCaseType,
} from '@arbio/contracts';
import { API_BASE, IDS, SUPABASE_BASE } from './guest-api';

const OUT = 'e2e/shots';
mkdirSync(OUT, { recursive: true });

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, accept',
  'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
};

function json(route: Route, status: number, body: unknown) {
  return route.fulfill({
    status,
    headers: { ...CORS, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function buildScenarioCase(nowMs: number, overrides: Partial<PublicCaseType>): PublicCaseType {
  const iso = (offsetMs: number) => new Date(nowMs + offsetMs).toISOString();
  return PublicCase.parse({
    id: IDS.case,
    reference: 'ARB-1042',
    unitName: 'Balcony 21',
    category: 'apartment_equipment',
    subcategory: 'hot_water',
    status: 'service_requested',
    triage: { state: 'decided', handledBy: 'assistant', decidedAt: iso(-6 * 60_000) },
    services: [
      {
        kind: 'building_management',
        status: 'requested',
        scheduledFor: null,
        simulated: true,
        requestedAt: iso(-4 * 60_000),
      },
    ],
    benefits: [
      {
        kind: 'coupon',
        status: 'under_review',
        value: null,
        code: null,
        expiresAt: null,
        simulated: true,
        updatedAt: iso(-3 * 60_000),
      },
    ],
    refunds: [],
    humanInControl: false,
    messages: [
      {
        id: 'a0415d77-3061-4d84-8fa1-6cbd4e5f6a05',
        author: 'system',
        channel: 'chat',
        body: 'Case opened · ARB-1042',
        seq: 1,
        createdAt: iso(-7 * 60_000),
      },
      {
        id: 'b1526e88-4172-4e95-90b2-7dce5f6a7b06',
        author: 'assistant',
        channel: 'chat',
        body: "We've logged your report about no hot water in Balcony 21 and contacted building management. We'll update you before the next scheduled check-in.",
        seq: 2,
        createdAt: iso(-5 * 60_000),
      },
    ],
    simulatedLabels: ['maintenance_provider'],
    version: 6,
    createdAt: iso(-7 * 60_000),
    updatedAt: iso(-3 * 60_000),
    handling: {
      state: 'handled',
      firstReplyAt: iso(-5 * 60_000),
      handledAt: iso(-4 * 60_000),
      nextUpdateBy: iso(22 * 60_000),
      nextUpdateReason: 'provider_followup',
      currentStep: 'waiting_third_party',
      ownerKind: 'assistant',
      ownerDisplayName: null,
      waitingOn: 'building_management',
      lastActionAt: iso(-4 * 60_000),
      lastAction: { key: 'guest.timeline.service_requested', params: {} },
      handlingDelayed: false,
    },
    timeline: [
      {
        id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a51',
        seq: 1,
        track: 'general',
        at: iso(-7 * 60_000),
        summary: { key: 'guest.timeline.case_created', params: {} },
      },
      {
        id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a52',
        seq: 2,
        track: 'repair',
        at: iso(-4 * 60_000),
        summary: { key: 'guest.timeline.service_requested', params: {} },
        simulated: true,
      },
    ],
    canRequestHuman: true,
    canConfirmResolution: false,
    canReopen: false,
    ...overrides,
  });
}

async function mountStatusScenario(
  page: Page,
  opts: {
    readonly publicCase: PublicCaseType;
    readonly serverTime: string;
    readonly theme: 'light' | 'dark';
    readonly locale: 'en' | 'es' | 'de';
    readonly preSeedSeenSignature?: string;
    readonly updatesFail?: boolean;
  },
) {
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
    ([key, value, theme, locale, caseId, seenSig]) => {
      window.localStorage.clear();
      window.localStorage.setItem(key, value);
      window.localStorage.setItem('arbio.theme', theme);
      window.localStorage.setItem('arbio.ui_locale', locale);
      if (seenSig) {
        window.localStorage.setItem(`arbio.guest.seen.${caseId}`, seenSig);
      }
    },
    [storageKey, JSON.stringify(session), opts.theme, opts.locale, IDS.case, opts.preSeedSeenSignature ?? ''] as const,
  );

  await page.route(`${SUPABASE_BASE}/**`, (route) => json(route, 200, {}));
  await page.route(`${API_BASE}/**`, (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const { pathname } = new URL(req.url());
    if (pathname === '/api/me') {
      return json(
        route,
        200,
        MeResponse.parse({
          userId: IDS.user,
          organizationId: IDS.org,
          role: 'guest',
          displayName: 'Sarah Whitfield',
          uiLocale: opts.locale,
          home: '/guest',
        }),
      );
    }
    if (pathname === `/api/guest/cases/${IDS.case}`) {
      return json(
        route,
        200,
        GuestCaseResponse.parse({
          case: opts.publicCase,
          conversationId: IDS.conversation,
          serverTime: opts.serverTime,
        }),
      );
    }
    if (pathname === `/api/guest/cases/${IDS.case}/updates`) {
      if (opts.updatesFail) {
        return json(route, 503, { error: { code: 'upstream_failed', messageKey: 'errors.upstream_failed', detail: null } });
      }
      return json(route, 200, GuestUpdatesResponse.parse({ updates: [], nextAfterSeq: 2 }));
    }
    return json(route, 404, { error: { code: 'not_found', messageKey: 'errors.not_found', detail: null } });
  });
}

async function capture(page: Page, filename: string, checkFirstViewport = false) {
  await page.locator('[data-status-hero]').waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${filename}: horizontal overflow`).toBeLessThanOrEqual(0);
  if (checkFirstViewport) {
    const heroBox = await page.locator('[data-status-hero]').boundingBox();
    expect(heroBox, `${filename}: hero bounding box`).not.toBeNull();
    // Entire StatusHero (status, sentence, owner, last step, nextUpdateBy) fits inside 390x844 (UX-AC01).
    expect(heroBox!.y).toBeLessThan(360);
    expect(heroBox!.y + heroBox!.height).toBeLessThanOrEqual(844);
  }
  await page.screenshot({ path: `${OUT}/${filename}`, fullPage: true });
}

test.use({ reducedMotion: 'reduce' });

test('GUEST_STATUS_UX 9 screenshots across classes A/B/C, first 60s, delay/overdue, offline and locales', async ({ page }) => {
  const now = Date.now();
  const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();

  // 1. First 60s (triaging, < 1 min, no spinner) — 390 light EN
  await page.setViewportSize({ width: 390, height: 844 });
  await mountStatusScenario(page, {
    theme: 'light',
    locale: 'en',
    serverTime: iso(0),
    publicCase: buildScenarioCase(now, {
      status: 'triaging',
      triage: { state: 'pending', handledBy: null, decidedAt: null },
      services: [],
      benefits: [],
      messages: [],
      simulatedLabels: [],
      createdAt: iso(-5_000),
      updatedAt: iso(-5_000),
      handling: {
        state: 'in_progress',
        firstReplyAt: null,
        handledAt: null,
        nextUpdateBy: iso(50_000),
        nextUpdateReason: 'first_reply',
        currentStep: 'routing',
        ownerKind: 'pending',
        ownerDisplayName: null,
        waitingOn: null,
        lastActionAt: iso(-5_000),
        lastAction: { key: 'guest.timeline.case_created', params: {} },
        handlingDelayed: false,
      },
      timeline: [
        {
          id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a51',
          seq: 1,
          track: 'general',
          at: iso(-5_000),
          summary: { key: 'guest.timeline.case_created', params: {} },
        },
      ],
    }),
  });
  await page.goto(`/guest/case/${IDS.case}`);
  await capture(page, 'status-01-first-60s-mobile-390-light-en.png', true);

  // 2. Class B (service requested, waitingOn building_management, two tracks, SimulatedTag) — 390 light EN
  const classBCase = buildScenarioCase(now, {});
  await mountStatusScenario(page, { theme: 'light', locale: 'en', serverTime: iso(0), publicCase: classBCase });
  await page.goto(`/guest/case/${IDS.case}`);
  await capture(page, 'status-02-class-b-mobile-390-light-en.png', true);

  // 3. Class B — 390 dark EN
  await mountStatusScenario(page, { theme: 'dark', locale: 'en', serverTime: iso(0), publicCase: classBCase });
  await page.goto(`/guest/case/${IDS.case}`);
  await capture(page, 'status-03-class-b-mobile-390-dark-en.png', true);

  // 4. Class B — 390 light DE (longest strings, zero overflow)
  await mountStatusScenario(page, { theme: 'light', locale: 'de', serverTime: iso(0), publicCase: classBCase });
  await page.goto(`/guest/case/${IDS.case}`);
  await capture(page, 'status-04-class-b-mobile-390-light-de.png', true);

  // 5. Class B changed + Seen — 1440 light EN
  await page.setViewportSize({ width: 1440, height: 900 });
  await mountStatusScenario(page, {
    theme: 'light',
    locale: 'en',
    serverTime: iso(0),
    publicCase: classBCase,
    preSeedSeenSignature: 'triaging|none|',
  });
  await page.goto(`/guest/case/${IDS.case}`);
  await expect(page.getByRole('button', { name: 'Seen' })).toBeVisible();
  await capture(page, 'status-05-class-b-changed-seen-desktop-1440-light-en.png');

  // 6. Class C human takeover — 390 light ES
  await page.setViewportSize({ width: 390, height: 844 });
  await mountStatusScenario(page, {
    theme: 'light',
    locale: 'es',
    serverTime: iso(0),
    publicCase: buildScenarioCase(now, {
      status: 'human_agent',
      humanInControl: true,
      triage: { state: 'decided', handledBy: 'staff_team', decidedAt: iso(-8 * 60_000) },
      services: [],
      benefits: [],
      simulatedLabels: [],
      canRequestHuman: false,
      handling: {
        state: 'with_staff',
        firstReplyAt: iso(-7 * 60_000),
        handledAt: null,
        nextUpdateBy: iso(15 * 60_000),
        currentStep: 'human_active',
        ownerKind: 'human_person',
        ownerDisplayName: 'Equipo de guardia',
        waitingOn: 'staff_review',
        lastActionAt: iso(-2 * 60_000),
        lastAction: { key: 'guest.updates.human_takeover_started', params: {} },
        handlingDelayed: false,
      },
    }),
  });
  await page.goto(`/guest/case/${IDS.case}`);
  await capture(page, 'status-06-class-c-human-takeover-mobile-390-light-es.png', true);

  // 7. Class A resolved + confirmation/reopen — 390 light EN
  await mountStatusScenario(page, {
    theme: 'light',
    locale: 'en',
    serverTime: iso(0),
    publicCase: buildScenarioCase(now, {
      status: 'resolved',
      services: [],
      benefits: [
        {
          kind: 'coupon',
          status: 'issued',
          value: { amountMinor: 2500, currency: 'EUR' },
          code: 'ARB-7Q2K',
          expiresAt: iso(180 * 86_400_000),
          simulated: true,
          issuedAt: iso(-2 * 60_000),
          updatedAt: iso(-2 * 60_000),
        },
      ],
      canRequestHuman: false,
      canConfirmResolution: true,
      canReopen: true,
      handling: {
        state: 'handled',
        firstReplyAt: iso(-6 * 60_000),
        handledAt: iso(-3 * 60_000),
        nextUpdateBy: null,
        currentStep: 'resolved',
        ownerKind: 'assistant',
        ownerDisplayName: null,
        waitingOn: null,
        lastActionAt: iso(-2 * 60_000),
        lastAction: { key: 'guest.updates.case_resolved', params: {} },
        handlingDelayed: false,
      },
    }),
  });
  await page.goto(`/guest/case/${IDS.case}`);
  await expect(page.getByRole('button', { name: "It's fixed" })).toBeVisible();
  await capture(page, 'status-07-class-a-resolved-confirm-mobile-390-light-en.png', true);

  // 8. Timeout fail-safe + overdue nextUpdateBy (blocked tone, never 00:00) — 390 light EN
  await mountStatusScenario(page, {
    theme: 'light',
    locale: 'en',
    serverTime: iso(0),
    publicCase: buildScenarioCase(now, {
      status: 'escalated_to_team',
      canRequestHuman: false,
      handling: {
        state: 'with_staff',
        firstReplyAt: iso(-12 * 60_000),
        handledAt: null,
        nextUpdateBy: iso(-4 * 60_000),
        currentStep: 'staff_reviewing',
        ownerKind: 'staff_team',
        ownerDisplayName: null,
        waitingOn: 'staff_review',
        lastActionAt: iso(-6 * 60_000),
        lastAction: { key: 'guest.updates.escalated_to_team', params: {} },
        handlingDelayed: true,
      },
    }),
  });
  await page.goto(`/guest/case/${IDS.case}`);
  await expect(page.locator('[data-next-update="overdue"]')).toBeVisible();
  await capture(page, 'status-08-timeout-failsafe-overdue-mobile-390-light-en.png', true);

  // 9. Offline / reconnecting banner — 390 dark EN
  await mountStatusScenario(page, {
    theme: 'dark',
    locale: 'en',
    serverTime: iso(0),
    publicCase: classBCase,
    updatesFail: true,
  });
  await page.goto(`/guest/case/${IDS.case}`);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(page.locator('[data-offline-banner]')).toBeVisible();
  await capture(page, 'status-09-offline-reconnecting-mobile-390-dark-en.png', false);
});
