/// <reference types="node" />
/**
 * Live headless verification & screenshot suite for QA-v4 web fixes against the REAL local stack
 * (http://localhost:5173 + real API http://localhost:8787 + Mailpit http://127.0.0.1:56324).
 * Zero mocks, zero network interception.
 */
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { waitForMailpitOtp } from './helpers';
import { LoginPage } from './login/login-page';

const OUT = 'e2e/shots/qa-v4-fixes';
const GUEST_EMAIL = process.env.E2E_GUEST_EMAIL ?? 'guest.dev@example.com';
const AUDITOR_EMAIL = process.env.E2E_AUDITOR_EMAIL ?? 'auditor.dev@example.com';
const MAILPIT_URL = process.env.E2E_MAILPIT_URL ?? 'http://127.0.0.1:56324';

mkdirSync(OUT, { recursive: true });

interface HygieneTracker {
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  readonly badResponses: string[];
}

function attachHygiene(page: Page): HygieneTracker {
  const tracker: HygieneTracker = {
    consoleErrors: [],
    pageErrors: [],
    badResponses: [],
  };
  page.on('console', (msg) => {
    if (msg.type() === 'error') tracker.consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    tracker.pageErrors.push(err.message);
  });
  page.on('response', (res) => {
    const url = res.url();
    if (url.includes('/api/') && res.status() >= 400) {
      // Ignore expected OTP rate-limit 429 during back-to-back login cooldown handling
      if (url.includes('/api/auth/otp/request') && res.status() === 429) return;
      tracker.badResponses.push(`${res.status()} ${res.request().method()} ${url}`);
    }
  });
  return tracker;
}

async function loginWithOtp(page: Page, email: string): Promise<void> {
  const loginPage = new LoginPage(page);
  await loginPage.open();
  let sentAfter = new Date();
  await loginPage.emailInput.fill(email);
  await loginPage.sendCodeButton.click();

  const outcome = await Promise.race([
    loginPage.codeInput.waitFor({ state: 'visible', timeout: 8_000 }).then(() => 'code' as const),
    loginPage.alertBanner.waitFor({ state: 'visible', timeout: 8_000 }).then(() => 'alert' as const),
  ]);

  if (outcome === 'alert') {
    const text = (await loginPage.alertBanner.textContent()) ?? '';
    const match = text.match(/(\d+)\s*s/);
    if (!match) {
      throw new Error(`Unexpected OTP alert for ${email}: ${text}`);
    }
    const waitSec = Number(match[1]) + 2;
    await page.waitForTimeout(waitSec * 1000);
    sentAfter = new Date();
    await loginPage.sendCodeButton.click();
    await expect(loginPage.codeInput).toBeVisible({ timeout: 10_000 });
  }

  const otp = await waitForMailpitOtp({
    email,
    mailpitUrl: MAILPIT_URL,
    sentAfter,
    timeoutMs: 25_000,
  });
  await loginPage.submitCode(otp);
}

async function settleAndAssertNoOverflow(page: Page, label: string): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(450);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${label}: horizontal page overflow (${overflow}px)`).toBeLessThanOrEqual(1);
}

test.describe.serial('QA-v4 web fixes live verification', () => {
  test('guest mobile chat above the fold (390x844, 430x900, after new message, German)', async ({ page }) => {
    test.setTimeout(180_000);
    const hygiene = attachHygiene(page);

    await page.setViewportSize({ width: 390, height: 844 });
    await loginWithOtp(page, GUEST_EMAIL);
    await expect(page).toHaveURL(/\/guest$/, { timeout: 20_000 });

    // Open an existing open case from the guest portal (real local API data)
    const openCaseLink = page.locator('a[href^="/guest/case/"]').first();
    await expect(openCaseLink).toBeVisible({ timeout: 15_000 });
    const caseHref = await openCaseLink.getAttribute('href');
    expect(caseHref).toBeTruthy();
    await openCaseLink.click();
    await expect(page).toHaveURL(/\/guest\/case\/[0-9a-f-]+$/i, { timeout: 15_000 });

    const chatPanel = page.locator('[data-conversation-panel]');
    const log = page.getByRole('log', { name: 'Conversation' });
    const composer = page.locator('#guest-composer');
    await expect(chatPanel).toBeVisible({ timeout: 15_000 });
    await expect(log).toBeVisible();
    await expect(composer).toBeVisible();

    await settleAndAssertNoOverflow(page, 'guest-390x844-initial');

    // Assert chat log AND composer are visible inside 390x844 viewport WITHOUT scrolling!
    const metrics390 = await page.evaluate(() => {
      const logEl = document.querySelector('[role="log"]');
      const compEl = document.getElementById('guest-composer');
      const logRect = logEl?.getBoundingClientRect();
      const compRect = compEl?.getBoundingClientRect();
      return {
        scrollY: window.scrollY,
        innerHeight: window.innerHeight,
        logTop: logRect?.top ?? -1,
        logBottom: logRect?.bottom ?? -1,
        logClientHeight: logEl?.clientHeight ?? 0,
        logScrollHeight: logEl?.scrollHeight ?? 0,
        compTop: compRect?.top ?? -1,
        compBottom: compRect?.bottom ?? -1,
      };
    });
    expect(metrics390.scrollY).toBe(0);
    expect(metrics390.logTop, 'chat log must start above the fold at 390x844').toBeLessThan(400);
    expect(metrics390.logClientHeight, 'chat log must have real visible height').toBeGreaterThan(150);
    expect(metrics390.compBottom, 'composer must be inside 390x844 viewport without scrolling').toBeLessThanOrEqual(844);

    await page.screenshot({ path: `${OUT}/guest-case-390x844-initial.png`, fullPage: false });

    // Switch to 430x900 and verify initial view without scrolling
    await page.setViewportSize({ width: 430, height: 900 });
    await settleAndAssertNoOverflow(page, 'guest-430x900-initial');
    const metrics430 = await page.evaluate(() => {
      const compRect = document.getElementById('guest-composer')?.getBoundingClientRect();
      const logRect = document.querySelector('[role="log"]')?.getBoundingClientRect();
      return {
        logTop: logRect?.top ?? -1,
        compBottom: compRect?.bottom ?? -1,
      };
    });
    expect(metrics430.logTop).toBeLessThan(400);
    expect(metrics430.compBottom).toBeLessThanOrEqual(900);
    await page.screenshot({ path: `${OUT}/guest-case-430x900-initial.png`, fullPage: false });

    // Verify expanding compact mobile status strip shows StatusHero, NextUpdateBadge & collapsed tracks
    const statusToggle = page.getByRole('button', { name: 'Status & details' });
    await expect(statusToggle).toBeVisible();
    await statusToggle.click();
    await expect(page.locator('[data-status-hero]')).toBeVisible();
    await settleAndAssertNoOverflow(page, 'guest-430x900-status-expanded');
    await page.screenshot({ path: `${OUT}/guest-case-430x900-status-expanded.png`, fullPage: true });

    // Press Chat -> collapses status sheet and returns immediately to chat
    await page.locator('[data-channel-toggle]').getByRole('button', { name: 'Chat' }).click();
    await expect(page.getByRole('button', { name: 'Status & details' })).toHaveAttribute('aria-expanded', 'false');
    await settleAndAssertNoOverflow(page, 'guest-430x900-back-to-chat');

    // Send a real message and verify the scroll container follows the new message to the bottom
    const marker = `QA-v4 auto-scroll check (${Date.now().toString().slice(-4)})`;
    await composer.fill(marker);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(log).toContainText(marker, { timeout: 15_000 });
    // Wait briefly for smooth scroll + any Concierge response
    await page.waitForTimeout(2500);
    await settleAndAssertNoOverflow(page, 'guest-430x900-after-message');

    const scrollAfter = await page.evaluate(() => {
      const logEl = document.querySelector('[role="log"]') as HTMLElement | null;
      if (!logEl) return { distanceFromBottom: 9999, scrollHeight: 0, clientHeight: 0 };
      return {
        distanceFromBottom: logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight,
        scrollHeight: logEl.scrollHeight,
        clientHeight: logEl.clientHeight,
      };
    });
    expect(scrollAfter.distanceFromBottom, 'log must auto-scroll to follow new messages').toBeLessThanOrEqual(64);
    await page.screenshot({ path: `${OUT}/guest-case-430x900-after-message.png`, fullPage: false });

    // Switch to German (longest strings) at 390x844
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      window.localStorage.setItem('arbio.ui_locale', 'de');
    });
    await page.reload();
    await expect(page.getByRole('log', { name: 'Unterhaltung' })).toBeVisible({ timeout: 15_000 });
    await settleAndAssertNoOverflow(page, 'guest-390x844-de');
    const metricsDe = await page.evaluate(() => {
      const compRect = document.getElementById('guest-composer')?.getBoundingClientRect();
      return { compBottom: compRect?.bottom ?? -1 };
    });
    expect(metricsDe.compBottom, 'German composer must stay inside 390x844 viewport').toBeLessThanOrEqual(844);
    await page.screenshot({ path: `${OUT}/guest-case-390x844-de.png`, fullPage: false });

    expect(hygiene.pageErrors, `page errors: ${hygiene.pageErrors.join('; ')}`).toEqual([]);
    expect(hygiene.consoleErrors, `console errors: ${hygiene.consoleErrors.join('; ')}`).toEqual([]);
    expect(hygiene.badResponses, `failed API calls: ${hygiene.badResponses.join('; ')}`).toEqual([]);
  });

  test('auditor board stages view at 1280x900 and 1440x900, persistence across navigation, no raw IDs', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const hygiene = attachHygiene(page);

    await page.setViewportSize({ width: 1280, height: 900 });
    await loginWithOtp(page, AUDITOR_EMAIL);
    await expect(page).toHaveURL(/\/audit/, { timeout: 20_000 });

    // Wait for board to load, then explicitly switch to Stages
    const stagesBtn = page.getByRole('button', { name: 'Stages' });
    await expect(stagesBtn).toBeVisible({ timeout: 15_000 });
    await stagesBtn.click();
    await expect(page.locator('[data-stages-grid]')).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/view=stages/);

    // Verify all 7 agents are visible in the Agents strip at 1280x900 without clipping
    const agentCards = page.locator('[data-agent]');
    await expect(agentCards).toHaveCount(7);
    const allAgentsInView = await page.evaluate(() => {
      const strip = document.querySelector('section[aria-labelledby="audit-agents-heading"]');
      if (!strip) return false;
      const stripRect = strip.getBoundingClientRect();
      const items = [...strip.querySelectorAll('[data-agent]')];
      return items.every((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 80 && r.left >= stripRect.left - 1 && r.right <= stripRect.right + 1;
      });
    });
    expect(allAgentsInView, 'all 7 agents must fit cleanly inside the strip at 1280x900').toBe(true);

    // Verify no raw 12+ hex IDs appear in any "Waiting on ..." line on the board
    const rawIdMatches = await page.evaluate(() => {
      const text = document.body.innerText;
      return text.match(/Waiting on\s+[0-9a-f]{10,}/gi) ?? [];
    });
    expect(rawIdMatches, `found raw IDs on board: ${rawIdMatches.join(', ')}`).toEqual([]);

    await settleAndAssertNoOverflow(page, 'auditor-board-stages-1280x900');
    await page.screenshot({ path: `${OUT}/auditor-board-stages-1280x900.png`, fullPage: false });

    // Open a case and click Back to auditor console -> Stages view MUST persist!
    const firstCardLink = page.locator('[data-stages-grid] a[href^="/audit/case/"]').first();
    await expect(firstCardLink).toBeVisible({ timeout: 10_000 });
    await firstCardLink.click();
    await expect(page).toHaveURL(/\/audit\/case\//, { timeout: 15_000 });
    const backLink = page.getByRole('link', { name: 'Back to auditor console' });
    await expect(backLink).toBeVisible({ timeout: 15_000 });
    await backLink.click();
    await expect(page).toHaveURL(/\/audit/, { timeout: 15_000 });
    await expect(page.locator('[data-stages-grid]')).toBeVisible({ timeout: 15_000 });

    // Verify 1440x900 Stages view
    await page.setViewportSize({ width: 1440, height: 900 });
    await settleAndAssertNoOverflow(page, 'auditor-board-stages-1440x900');
    await page.screenshot({ path: `${OUT}/auditor-board-stages-1440x900.png`, fullPage: false });

    expect(hygiene.pageErrors, `page errors: ${hygiene.pageErrors.join('; ')}`).toEqual([]);
    expect(hygiene.consoleErrors, `console errors: ${hygiene.consoleErrors.join('; ')}`).toEqual([]);
    expect(hygiene.badResponses, `failed API calls: ${hygiene.badResponses.join('; ')}`).toEqual([]);
  });
});
