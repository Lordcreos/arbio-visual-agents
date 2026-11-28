import { expect, test } from '@playwright/test';
import { IDS, setupGuest, walkIntake } from './guest-api';

test.describe('Guest intake and case (WP-P2 / WP-P3)', () => {
  test('double click on Chat opens exactly one case (AC23)', { tag: ['@e2e', '@guest'] }, async ({ page }) => {
    const counters = await setupGuest(page);
    await page.goto('/guest');
    await walkIntake(page, 'channel');

    await page.getByRole('button', { name: /^Chat/ }).dblclick();
    await expect(page).toHaveURL(new RegExp(`/guest/case/${IDS.case}$`));
    expect(counters.submits).toBe(1);
    expect(counters.drafts).toBe(1);
  });

  test('reloading the case page keeps the history (AC13)', { tag: ['@e2e', '@guest'] }, async ({ page }) => {
    await setupGuest(page);
    await page.goto(`/guest/case/${IDS.case}`);
    const log = page.getByRole('log', { name: 'Conversation' });
    await expect(log).toContainText("We'd really like to shower before that.");
    const pass = page.getByRole('article', { name: 'Your case pass' });
    await expect(pass.getByText('Repair visit: requested, not confirmed yet')).toBeVisible();

    await page.reload();
    await expect(log).toContainText("We'd really like to shower before that.");
    await expect(page.getByText('AV-2611-0281').first()).toBeVisible();
  });

  test('case load failure shows an honest error with retry', { tag: ['@e2e', '@guest'] }, async ({ page }) => {
    await setupGuest(page, { caseStatus: 503 });
    await page.goto(`/guest/case/${IDS.case}`);
    await expect(page.getByRole('heading', { name: "We couldn't load this case" })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  });

  test('intake draft survives a reload', { tag: ['@e2e', '@guest'] }, async ({ page }) => {
    await setupGuest(page);
    await page.goto('/guest');
    await walkIntake(page, 'check');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Check your pass' })).toBeVisible();
  });
});
