/// <reference types="node" />
/**
 * Headless screenshot evidence for WP-P4/WP-P5 + contracts v2 (7-agent auditor board + case detail).
 * The API is intercepted with the zod-validated scenario from audit-fixtures.ts and a local
 * Supabase session is seeded. Run against a dev server:
 *   E2E_BASE_URL=http://localhost:5173 pnpm exec playwright test e2e/audit/audit-shots.spec.ts
 */
import { expect, test, type Page } from '@playwright/test';
import { AGENT_IDS } from '@arbio/contracts';
import { AUDITOR_ID, ORG, buildScenario } from './audit-fixtures';

const SHOTS = 'e2e/shots';
const API_GLOB = /\/api\//;
const SUPABASE_STORAGE_KEY = `sb-${(process.env.E2E_SUPABASE_HOST ?? '127.0.0.1').split('.')[0]}-auth-token`;

const scenario = buildScenario(Date.now());

type Theme = 'light' | 'dark';
type Locale = 'en' | 'es' | 'de';

async function prepare(
  page: Page,
  opts: { theme: Theme; locale: Locale; api: 'up' | 'down' },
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
    ({ key, session, theme, locale }) => {
      localStorage.setItem(key, JSON.stringify(session));
      localStorage.setItem('arbio.theme', theme);
      localStorage.setItem('arbio.ui_locale', locale);
    },
    {
      key: SUPABASE_STORAGE_KEY,
      session,
      theme: opts.theme,
      locale: opts.locale,
    },
  );

  await page.route(API_GLOB, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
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
    if (url.pathname === '/api/audit/board') return json(scenario.board);
    if (url.pathname === '/api/audit/events') {
      const after = Number(url.searchParams.get('afterSeq') ?? '0');
      const events = scenario.events.filter((e) => e.seq > after);
      return json({ events, nextAfterSeq: Math.max(after, ...events.map((e) => e.seq)) });
    }
    const seenMatch = /^\/api\/audit\/cases\/([^/]+)\/seen$/.exec(url.pathname);
    if (request.method() === 'PUT' && seenMatch) {
      const body = request.postDataJSON() as { seenCaseVersion: number; seenEventSeq: number };
      return json({
        seen: {
          caseId: seenMatch[1],
          auditorUserId: AUDITOR_ID,
          seenCaseVersion: body.seenCaseVersion,
          seenEventSeq: body.seenEventSeq,
          seenAt: new Date().toISOString(),
        },
      });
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
    await expect(page.locator('[data-agent]')).toHaveCount(AGENT_IDS.length);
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
    await page.setViewportSize({ width, height });
    await prepare(page, { theme: 'light', locale: 'en', api: 'up' });
    await page.goto('/audit');
    await expect(page.locator('[data-agent]')).toHaveCount(7);
    await expect(page.locator('[data-agent-avatar="triage"]')).toHaveText('TRI');
    await expect(page.locator('[data-agent-avatar="stays"]')).toHaveText('STA');
    await expect(page.locator('[data-agent-avatar="sentinel"]')).toHaveText('SEN');
    await expect(page.locator('[data-presence-tab="triage"]')).toHaveText('TRI');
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
