/// <reference types="node" />
/**
 * Headless screenshot evidence for WP-P4/WP-P5 (auditor board + case detail).
 * The API is being built in parallel, so `VITE_API_URL` is intercepted with the zod-validated
 * scenario from audit-fixtures.ts and a local Supabase session is seeded. Run against a dev server:
 *   E2E_BASE_URL=http://localhost:5199 pnpm exec playwright test e2e/audit
 */
import { expect, test, type Page } from '@playwright/test';
import { AUDITOR_ID, ORG, buildScenario } from './audit-fixtures';

const SHOTS = 'e2e/shots';
const API_GLOB = /\/api\//;
const SUPABASE_STORAGE_KEY = `sb-${(process.env.E2E_SUPABASE_HOST ?? '127.0.0.1').split('.')[0]}-auth-token`;

const scenario = buildScenario(Date.now());

type Theme = 'light' | 'dark';
type Locale = 'en' | 'es' | 'de';

/** The same board with extra agents appended (ids unknown to the contract → every fallback). */
const EXTRA_AGENTS = ['night_ops', 'quality_check', 'housekeeping_lead'] as const;
function boardWithAgents(count: number) {
  const base = scenario.board.agents;
  const extras = EXTRA_AGENTS.slice(0, Math.max(0, count - base.length)).map((agentId, i) => ({
    ...base[1]!,
    agentId,
    status: i === 0 ? ('working' as const) : ('idle' as const),
    currentCaseId: i === 0 ? scenario.ids.payment : null,
    currentAction: i === 0 ? 'Reconciling the duplicate city-tax charge' : null,
  }));
  return { ...scenario.board, agents: [...base, ...extras] };
}

async function prepare(
  page: Page,
  opts: { theme: Theme; locale: Locale; api: 'up' | 'down'; agents?: number },
) {
  const nowSec = Math.floor(Date.now() / 1000);
  const session = {
    access_token: 'e2e-access-token',
    refresh_token: 'e2e-refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: nowSec + 3600,
    user: {
      id: AUDITOR_ID,
      aud: 'authenticated',
      role: 'authenticated',
      email: 'auditor@example.test',
      app_metadata: {},
      user_metadata: {},
      created_at: new Date().toISOString(),
    },
  };
  await page.addInitScript(
    ({ key, session, theme, locale, seenKey, seen }) => {
      localStorage.setItem(key, JSON.stringify(session));
      localStorage.setItem('arbio.theme', theme);
      localStorage.setItem('arbio.ui_locale', locale);
      localStorage.setItem(seenKey, JSON.stringify(seen));
    },
    {
      key: SUPABASE_STORAGE_KEY,
      session,
      theme: opts.theme,
      locale: opts.locale,
      seenKey: `arbio.audit.seen.${AUDITOR_ID}`,
      seen: scenario.seen,
    },
  );

  await page.route(API_GLOB, async (route) => {
    const url = new URL(route.request().url());
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/api/me') {
      return json({
        userId: AUDITOR_ID,
        organizationId: ORG,
        role: 'auditor',
        displayName: 'Sam Auditor',
        uiLocale: opts.locale,
        home: '/audit',
      });
    }
    if (opts.api === 'down') {
      return json({ error: { code: 'upstream_failed', messageKey: 'errors.upstream_failed', detail: null } }, 503);
    }
    if (url.pathname === '/api/audit/board') return json(boardWithAgents(opts.agents ?? 4));
    if (url.pathname === '/api/audit/events') {
      const after = Number(url.searchParams.get('afterSeq') ?? '0');
      const events = scenario.events.filter((e) => e.seq > after);
      return json({ events, nextAfterSeq: Math.max(after, ...events.map((e) => e.seq)) });
    }
    if (url.pathname === `/api/audit/cases/${scenario.ids.hotWater}`) return json(scenario.hotWaterCase);
    if (url.pathname === `/api/audit/cases/${scenario.ids.payment}`) return json(scenario.paymentCase);
    return json({ error: { code: 'not_found', messageKey: 'errors.not_found', detail: null } }, 404);
  });
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, 'page must not scroll horizontally').toBeLessThanOrEqual(1);
}

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
}

const MATRIX: Array<{ width: number; height: number; theme: Theme }> = [
  { width: 390, height: 844, theme: 'light' },
  { width: 390, height: 844, theme: 'dark' },
  { width: 1440, height: 900, theme: 'light' },
  { width: 1440, height: 900, theme: 'dark' },
];

test.use({ reducedMotion: 'reduce' });

for (const { width, height, theme } of MATRIX) {
  test(`board ${width} ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await prepare(page, { theme, locale: 'en', api: 'up' });
    await page.goto('/audit');
    await expect(page.getByRole('region', { name: /^In progress/ })).toBeVisible();
    await expect(page.locator('[data-agent]')).toHaveCount(4);
    await settle(page);
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: `${SHOTS}/board-stages-${width}-${theme}.png`, fullPage: true });
  });

  test(`case detail ${width} ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await prepare(page, { theme, locale: 'en', api: 'up' });
    await page.goto(`/audit/case/${scenario.ids.hotWater}`);
    await expect(page.getByRole('button', { name: 'Approve €25.00' })).toBeVisible();
    await settle(page);
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: `${SHOTS}/case-proposal-${width}-${theme}.png`, fullPage: true });
  });
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`board with 7 agents ${width} light`, async ({ page }) => {
    // Blocked by @arbio/contracts: AuditBoardResponse.agents is `.length(4)` and AgentId is a
    // 4-value enum, so the typed API client rejects a 7-agent board (errors.invalid_response).
    // The UI is roster-driven (unit tests cover 4 and 7); remove this skip once contracts open up.
    test.skip(true, 'contracts still fix the roster at 4 agents');
    await page.setViewportSize({ width, height });
    await prepare(page, { theme: 'light', locale: 'en', api: 'up', agents: 7 });
    await page.goto('/audit');
    await expect(page.locator('[data-agent]')).toHaveCount(7);
    await expect(page.locator('[data-presence="night_ops"]')).toHaveText('NIG');
    await settle(page);
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: `${SHOTS}/board-stages-${width}-light-7agents.png`, fullPage: true });
  });
}

test('board departures 1440 light', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await prepare(page, { theme: 'light', locale: 'en', api: 'up' });
  await page.goto('/audit');
  await page.getByRole('button', { name: 'Departures' }).click();
  await expect(page.getByRole('table', { name: 'Cases ordered by SLA due time' })).toBeVisible();
  await settle(page);
  await page.screenshot({ path: `${SHOTS}/board-departures-1440-light.png`, fullPage: true });
});

test('case in human control 1440 dark + 390 light', async ({ page }) => {
  for (const [width, height, theme] of [
    [1440, 900, 'dark'],
    [390, 844, 'light'],
  ] as const) {
    await page.setViewportSize({ width, height });
    await prepare(page, { theme, locale: 'en', api: 'up' });
    await page.goto(`/audit/case/${scenario.ids.payment}`);
    await expect(page.getByRole('heading', { name: 'You are in control · agents paused' })).toBeVisible();
    await settle(page);
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: `${SHOTS}/case-control-${width}-${theme}.png`, fullPage: true });
  }
});

test('German (longest) at 360 and 1920', async ({ page }) => {
  for (const [width, height] of [
    [360, 780],
    [1920, 1080],
  ] as const) {
    await page.setViewportSize({ width, height });
    await prepare(page, { theme: 'light', locale: 'de', api: 'up' });
    await page.goto('/audit');
    await expect(page.getByRole('region', { name: /^In Bearbeitung/ })).toBeVisible();
    await settle(page);
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: `${SHOTS}/board-stages-${width}-light-de.png`, fullPage: true });

    await page.goto(`/audit/case/${scenario.ids.hotWater}`);
    await expect(page.getByRole('button', { name: /freigeben/ }).first()).toBeVisible();
    await settle(page);
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: `${SHOTS}/case-proposal-${width}-light-de.png`, fullPage: true });
  }
});

test('API down shows the honest error state', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await prepare(page, { theme: 'light', locale: 'en', api: 'down' });
  await page.goto('/audit');
  await expect(page.getByRole('alert')).toContainText('The board could not be loaded');
  await settle(page);
  await page.screenshot({ path: `${SHOTS}/board-api-down-1440-light.png`, fullPage: true });
});
