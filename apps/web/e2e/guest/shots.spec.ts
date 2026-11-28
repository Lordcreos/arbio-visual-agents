/// <reference types="node" />
/**
 * Headless screenshots of every guest screen at 390 and 1440, light and dark, plus German at
 * 360/390/1440 (longest strings). Output: apps/web/e2e/shots/ (gitignored). Also asserts there is
 * no horizontal page overflow at each size.
 */
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { DE, EN, IDS, setupGuest, walkIntake } from './guest-api';

const OUT = 'e2e/shots';
mkdirSync(OUT, { recursive: true });

type Screen = 'intake-category' | 'intake-questions' | 'intake-check' | 'intake-channel' | 'case';

async function open(page: Page, screen: Screen, labels: typeof EN) {
  if (screen === 'case') {
    await page.goto(`/guest/case/${IDS.case}`);
    await page.getByRole('log').waitFor();
    return;
  }
  // Each intake screenshot starts from a fresh draft (drafts are restored from sessionStorage).
  if (page.url().startsWith('http')) await page.evaluate(() => window.sessionStorage.clear());
  await page.goto('/guest');
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  if (screen === 'intake-questions') await walkIntake(page, 'questions', labels);
  if (screen === 'intake-check') await walkIntake(page, 'check', labels);
  if (screen === 'intake-channel') await walkIntake(page, 'channel', labels);
}

async function shoot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${name}: horizontal overflow`).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
}

const SCREENS: readonly Screen[] = ['intake-category', 'intake-questions', 'intake-check', 'intake-channel', 'case'];

test.use({ reducedMotion: 'reduce' });

for (const theme of ['light', 'dark'] as const) {
  for (const width of [390, 1440] as const) {
    test(`guest screens ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await setupGuest(page, { theme });
      for (const screen of SCREENS) {
        await open(page, screen, EN);
        await shoot(page, `guest-${screen}-${width}-${theme}`);
      }
    });
  }
}

for (const [width, theme] of [
  [360, 'light'],
  [390, 'dark'],
  [1440, 'light'],
] as const) {
  test(`guest screens German ${theme} ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 800 });
    await setupGuest(page, { theme, locale: 'de' });
    for (const screen of SCREENS) {
      await open(page, screen, DE);
      await shoot(page, `guest-${screen}-${width}-${theme}-de`);
    }
  });
}
