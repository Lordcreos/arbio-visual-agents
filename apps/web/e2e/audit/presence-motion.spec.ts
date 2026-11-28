/// <reference types="node" />
/**
 * WP-P6 Playwright evidence:
 * 1. 3-moment recorded sequence of a board card moving across columns with its presence tab & focus ring
 *    saved under apps/web/e2e/shots/ (motion-move-1-before.png, motion-move-2-mid.png, motion-move-3-settled.png).
 * 2. Focus ring and presence tab alignment after scroll and resize (AC12), with zero card-text overlap.
 * 3. Reduced-motion run proving no travel animations, instant final state, identity & changed highlight kept.
 * 4. No horizontal scroll across 360–1920 and zero decorative spinner loops (AC11).
 */
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { ActionEvent, toKanbanColumn } from '@arbio/contracts';
import { AUDITOR_ID, ORG, buildScenario } from './audit-fixtures';
import { IDS as GUEST_IDS, liveCase, me as guestMe } from '../guest/guest-api';

const SHOTS = 'e2e/shots';
mkdirSync(SHOTS, { recursive: true });

const API_GLOB = /\/api\//;
const SUPABASE_STORAGE_KEY = `sb-${(process.env.E2E_SUPABASE_HOST ?? '127.0.0.1').split('.')[0]}-auth-token`;

interface DynamicScenarioController {
  triggerMove: () => Promise<void>;
}

async function setupAuditBoard(
  page: Page,
  opts: { theme?: 'light' | 'dark'; locale?: 'en' | 'es' | 'de'; reducedMotion?: 'reduce' | 'no-preference' } = {},
): Promise<{ scenario: ReturnType<typeof buildScenario>; controller: DynamicScenarioController }> {
  const theme = opts.theme ?? 'light';
  const locale = opts.locale ?? 'en';
  const scenario = buildScenario(Date.now());
  let moved = false;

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

  if (opts.reducedMotion) {
    await page.emulateMedia({ reducedMotion: opts.reducedMotion });
  }

  await page.addInitScript(
    ({ key, session, theme, locale }) => {
      localStorage.setItem(key, JSON.stringify(session));
      localStorage.setItem('arbio.theme', theme);
      localStorage.setItem('arbio.ui_locale', locale);
    },
    {
      key: SUPABASE_STORAGE_KEY,
      session,
      theme,
      locale,
    },
  );

  // Build the post-move snapshot: ARB-1042 moves from in_progress → verifying with OPS riding it.
  const movedEvent = ActionEvent.parse({
    id: '99999999-9999-4999-8999-999999999013',
    seq: 13,
    organizationId: ORG,
    conversationId: scenario.board.cases[0]!.case.conversationId,
    caseId: scenario.ids.hotWater,
    taskId: null,
    runId: null,
    parentRunId: null,
    actor: { type: 'agent', agentId: 'operations', runId: '99999999-9999-4999-8999-999999999014' },
    type: 'case.status_changed',
    targetRef: 'case:ARB-1042',
    tool: 'update_case_status',
    status: 'ok',
    publicSummary: null,
    payload: {},
    caseVersion: 7,
    createdAt: new Date().toISOString(),
  });

  const movedBoard = {
    ...scenario.board,
    lastEventSeq: 13,
    cases: scenario.board.cases.map((c) =>
      c.case.id === scenario.ids.hotWater
        ? {
            ...c,
            column: toKanbanColumn('verifying'),
            case: {
              ...c.case,
              operationalStatus: 'verifying' as const,
              version: c.case.version + 1,
              updatedAt: new Date().toISOString(),
            },
          }
        : c,
    ),
    agents: scenario.board.agents.map((a) =>
      a.agentId === 'operations'
        ? {
            ...a,
            status: 'working' as const,
            currentCaseId: scenario.ids.hotWater,
            targetRef: 'case:ARB-1042',
            currentAction: 'Confirming boiler fix with the guest',
          }
        : a,
    ),
  };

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
        uiLocale: locale,
        home: '/audit',
      });
    }
    if (url.pathname === '/api/audit/board') {
      return json(moved ? movedBoard : scenario.board);
    }
    if (url.pathname === '/api/audit/events') {
      const after = Number(url.searchParams.get('afterSeq') ?? '0');
      const source = moved ? [...scenario.events, movedEvent] : scenario.events;
      const events = source.filter((e) => e.seq > after);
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
    return json({ error: { code: 'not_found', messageKey: 'errors.not_found', detail: null } }, 404);
  });

  return {
    scenario,
    controller: {
      triggerMove: async () => {
        moved = true;
        // Trigger useLiveFeed's real online catch-up cycle so /api/audit/events?afterSeq=12 is fetched immediately.
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
      },
    },
  };
}

async function assertPresenceAndFocusAlignment(page: Page, caseId: string, agentIds: readonly string[]) {
  const card = page.locator(`[data-case-id="${caseId}"]`);
  const ring = page.locator(`[data-agent-focus-ring="${caseId}"]`);
  await expect(card).toBeVisible();
  await expect(ring).toBeVisible();

  const cardBox = await card.boundingBox();
  const ringBox = await ring.boundingBox();
  expect(cardBox).not.toBeNull();
  expect(ringBox).not.toBeNull();

  // Focus ring frames the card with 3px outset (±3px rounding tolerance).
  expect(Math.abs(ringBox!.x - (cardBox!.x - 3))).toBeLessThanOrEqual(4);
  expect(Math.abs(ringBox!.y - (cardBox!.y - 3))).toBeLessThanOrEqual(4);
  expect(Math.abs(ringBox!.width - (cardBox!.width + 6))).toBeLessThanOrEqual(5);
  expect(Math.abs(ringBox!.height - (cardBox!.height + 6))).toBeLessThanOrEqual(5);

  const tabBoxes: Array<{ agentId: string; x: number; y: number; width: number; height: number }> = [];
  for (const agentId of agentIds) {
    const tab = page.locator(`[data-presence-tab="${agentId}"]`);
    await expect(tab).toBeVisible();
    const box = await tab.boundingBox();
    expect(box).not.toBeNull();
    // Presence tab must sit strictly ABOVE the card (never covering card text).
    expect(box!.y + box!.height, `presence tab ${agentId} must not overlap card text`).toBeLessThanOrEqual(
      cardBox!.y + 1,
    );
    tabBoxes.push({ agentId, ...box! });
  }

  // Multiple agents on one card must line up side-by-side without overlapping each other.
  if (tabBoxes.length >= 2) {
    const sorted = [...tabBoxes].sort((a, b) => a.x - b.x);
    for (let i = 1; i < sorted.length; i += 1) {
      expect(
        sorted[i - 1]!.x + sorted[i - 1]!.width,
        `presence tabs ${sorted[i - 1]!.agentId} and ${sorted[i]!.agentId} must not overlap`,
      ).toBeLessThanOrEqual(sorted[i]!.x + 1);
    }
  }
}

test.describe('WP-P6 presence, focus and motion polish', () => {
  test('records 3-moment sequence of a card moving with its presence tab and focus ring', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { scenario, controller } = await setupAuditBoard(page, { reducedMotion: 'no-preference' });

    await page.goto('/audit');
    await expect(page.getByRole('region', { name: /^In progress/ })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);

    // Moment 1: before move — ARB-1042 in In progress with OPS + CMP lined up above it and focus ring framing it.
    const inProgress = page.getByRole('region', { name: /^In progress/ });
    const beforeCard = inProgress.locator(`[data-case-id="${scenario.ids.hotWater}"]`);
    await expect(beforeCard).toBeVisible();
    await assertPresenceAndFocusAlignment(page, scenario.ids.hotWater, ['operations', 'compensation']);
    const beforeCardBox = (await beforeCard.boundingBox())!;
    const beforeOpsBox = (await page.locator('[data-presence-tab="operations"]').boundingBox())!;
    await page.screenshot({ path: `${SHOTS}/motion-move-1-before.png`, fullPage: false });

    // Trigger real persisted event and wait for the board refetch response so we capture exact mid-flight.
    const boardRefetch = page.waitForResponse((r) => r.url().includes('/api/audit/board') && r.status() === 200);
    await controller.triggerMove();
    await boardRefetch;

    const verifying = page.getByRole('region', { name: /^Verifying/ });
    const movedCard = verifying.locator(`[data-case-id="${scenario.ids.hotWater}"]`);
    await expect(movedCard).toBeAttached({ timeout: 5_000 });

    // Moment 2: mid-flight (~90ms into SPRING_TRAVEL) — card + riding presence tab are in transit between columns.
    await page.waitForTimeout(90);
    const midCardBox = (await movedCard.boundingBox())!;
    const midOpsBox = (await page.locator('[data-presence-tab="operations"]').boundingBox())!;
    // Presence tab stays above card even mid-flight (never covers card text).
    expect(midOpsBox.y + midOpsBox.height).toBeLessThanOrEqual(midCardBox.y + 4);
    await page.screenshot({ path: `${SHOTS}/motion-move-2-mid.png`, fullPage: false });

    // Moment 3: settled (~950ms later) — card in Verifying, presence tabs & focus ring docked at new position, changed held until Seen.
    await page.waitForTimeout(950);
    const settledCardBox = (await movedCard.boundingBox())!;
    const settledOpsBox = (await page.locator('[data-presence-tab="operations"]').boundingBox())!;
    // Confirm card and presence tab actually traveled from origin → mid-flight → destination (not teleported).
    expect(midCardBox.x).toBeGreaterThan(beforeCardBox.x + 15);
    expect(midCardBox.x).toBeLessThan(settledCardBox.x - 15);
    expect(midOpsBox.x).toBeGreaterThan(beforeOpsBox.x + 15);
    expect(midOpsBox.x).toBeLessThan(settledOpsBox.x - 15);

    await assertPresenceAndFocusAlignment(page, scenario.ids.hotWater, ['operations', 'compensation']);
    await expect(movedCard).toHaveAttribute('data-changed', 'true');
    await expect(page.locator('[data-board-live-region]')).toContainText('ARB-1042 moved to Verifying');
    await page.screenshot({ path: `${SHOTS}/motion-move-3-settled.png`, fullPage: false });

    // Click Seen → clears changed hold, returns focus to the card link, announces politely.
    await verifying.getByRole('button', { name: 'Mark ARB-1042 as seen' }).click();
    await expect(movedCard).not.toHaveAttribute('data-changed', 'true');
    await expect(page.locator('[data-board-live-region]')).toContainText('ARB-1042 marked as seen');
  });

  test('focus ring and presence tabs stay matched after scroll and resize (AC12)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { scenario } = await setupAuditBoard(page, { reducedMotion: 'reduce' });

    await page.goto('/audit');
    await expect(page.getByRole('region', { name: /^In progress/ })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);

    await assertPresenceAndFocusAlignment(page, scenario.ids.hotWater, ['operations', 'compensation']);

    // Scroll vertically and resize viewport narrower, then wider.
    await page.evaluate(() => window.scrollTo(0, 140));
    await page.setViewportSize({ width: 1180, height: 760 });
    await page.waitForTimeout(250);
    await assertPresenceAndFocusAlignment(page, scenario.ids.hotWater, ['operations', 'compensation']);

    await page.setViewportSize({ width: 1680, height: 960 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);
    await assertPresenceAndFocusAlignment(page, scenario.ids.hotWater, ['operations', 'compensation']);
  });

  test('reduced-motion run skips travel animations while preserving identity, highlight and announcements', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { scenario, controller } = await setupAuditBoard(page, { reducedMotion: 'reduce' });

    await page.goto('/audit');
    await expect(page.getByRole('region', { name: /^In progress/ })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    // Confirm CSS motion duration tokens collapse to 0ms under prefers-reduced-motion: reduce.
    const durTravel = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--dur-travel').trim(),
    );
    expect(durTravel).toBe('0ms');

    await controller.triggerMove();
    const verifying = page.getByRole('region', { name: /^Verifying/ });
    const movedCard = verifying.locator(`[data-case-id="${scenario.ids.hotWater}"]`);
    await expect(movedCard).toBeVisible({ timeout: 10_000 });

    // Immediately after move under reduced motion: no travel transform, no lift shadow, instant alignment.
    const cardState = await movedCard.evaluate((el) => ({
      transform: getComputedStyle(el).transform,
      lifted: el.getAttribute('data-lifted'),
      runningAnimations: el.getAnimations().filter((a) => a.playState === 'running').length,
    }));
    expect(cardState.transform).toBe('none');
    expect(cardState.lifted).toBeNull();
    expect(cardState.runningAnimations).toBe(0);

    await assertPresenceAndFocusAlignment(page, scenario.ids.hotWater, ['operations', 'compensation']);
    await expect(movedCard).toHaveAttribute('data-changed', 'true');
    await expect(page.locator('[data-board-live-region]')).toContainText('ARB-1042 moved to Verifying');
    await page.screenshot({ path: `${SHOTS}/motion-reduced-settled.png`, fullPage: false });
  });

  test('no horizontal scroll on auditor board across 360–1920 and no decorative spinner loops (AC11)', async ({
    page,
  }) => {
    await setupAuditBoard(page, { reducedMotion: 'reduce' });

    for (const [width, height] of [
      [360, 780],
      [390, 844],
      [720, 900],
      [1100, 900],
      [1440, 900],
      [1920, 1080],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto('/audit');
      await expect(page.getByRole('region', { name: /^In progress/ })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `/audit horizontal overflow at ${width}px`).toBeLessThanOrEqual(1);
      await expect(page.locator('.animate-spin')).toHaveCount(0);
    }
  });

  test('no horizontal scroll on guest case across 360–1920 and honest waiting state without loops', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const nowSec = Math.floor(Date.now() / 1000);
    await page.addInitScript(
      ({ key, userId, expiresAt }) => {
        localStorage.setItem(
          key,
          JSON.stringify({
            access_token: 'e2e-guest-token',
            refresh_token: 'e2e-guest-refresh',
            token_type: 'bearer',
            expires_in: 3600,
            expires_at: expiresAt,
            user: {
              id: userId,
              aud: 'authenticated',
              role: 'authenticated',
              email: 'guest@example.test',
              app_metadata: {},
              user_metadata: {},
              created_at: new Date().toISOString(),
            },
          }),
        );
        localStorage.setItem('arbio.theme', 'light');
        localStorage.setItem('arbio.ui_locale', 'en');
      },
      { key: SUPABASE_STORAGE_KEY, userId: GUEST_IDS.user, expiresAt: nowSec + 3600 },
    );

    await page.route(API_GLOB, async (route) => {
      const url = new URL(route.request().url());
      const json = (body: unknown, status = 200) =>
        route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (url.pathname === '/api/me') return json(guestMe);
      if (url.pathname === `/api/guest/cases/${GUEST_IDS.case}`) {
        return json({ case: liveCase, conversationId: GUEST_IDS.conversation });
      }
      if (url.pathname === `/api/guest/cases/${GUEST_IDS.case}/updates`) {
        return json({ updates: [], nextAfterSeq: 0 });
      }
      return json({ error: { code: 'not_found', messageKey: 'errors.not_found', detail: null } }, 404);
    });

    for (const [width, height] of [
      [360, 780],
      [1440, 900],
      [1920, 1080],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/guest/case/${GUEST_IDS.case}`);
      await page.getByRole('log').waitFor();
      await page.evaluate(() => document.fonts.ready);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `/guest/case horizontal overflow at ${width}px`).toBeLessThanOrEqual(1);
      await expect(page.locator('.animate-spin')).toHaveCount(0);
      await expect(page.locator('[data-pass-reveal]')).toBeVisible();
      await expect(page.locator('[data-honest-waiting]')).toBeVisible();
    }
  });
});
