/// <reference types="node" />
import { expect, test } from '@playwright/test';
import { LoginPage } from './login-page';

const GUEST_EMAIL = process.env.E2E_GUEST_EMAIL;
const GUEST_PASSWORD = process.env.E2E_GUEST_PASSWORD;
const AUDITOR_EMAIL = process.env.E2E_AUDITOR_EMAIL;
const AUDITOR_PASSWORD = process.env.E2E_AUDITOR_PASSWORD;

const HAS_SEEDED_STACK = Boolean(
  GUEST_EMAIL && GUEST_PASSWORD && AUDITOR_EMAIL && AUDITOR_PASSWORD,
);

test.describe('Authentication & ROLE_HOME redirects (AC01)', () => {
  test.skip(
    !HAS_SEEDED_STACK,
    'Requires local Supabase + B1/B2 seed + running @arbio/api + @arbio/web with E2E_GUEST_EMAIL, E2E_GUEST_PASSWORD, E2E_AUDITOR_EMAIL, and E2E_AUDITOR_PASSWORD set.',
  );

  test(
    'guest logs in and lands on /guest; /audit redirects back to /guest',
    { tag: ['@critical', '@e2e', '@login', '@LOGIN-E2E-001'] },
    async ({ page }) => {
      const loginPage = new LoginPage(page);

      await loginPage.open();
      await loginPage.login({
        email: GUEST_EMAIL!,
        password: GUEST_PASSWORD!,
      });

      await expect(page).toHaveURL(/\/guest$/);
      await expect(page.getByRole('heading', { name: 'Guest portal' })).toBeVisible();

      await page.goto('/audit');
      await expect(page).toHaveURL(/\/guest$/);

      await loginPage.signOut();
    },
  );

  test(
    'auditor logs in and lands on /audit; /guest redirects back to /audit',
    { tag: ['@critical', '@e2e', '@login', '@LOGIN-E2E-002'] },
    async ({ page }) => {
      const loginPage = new LoginPage(page);

      await loginPage.open();
      await loginPage.login({
        email: AUDITOR_EMAIL!,
        password: AUDITOR_PASSWORD!,
      });

      await expect(page).toHaveURL(/\/audit$/);
      await expect(page.getByRole('heading', { name: 'Auditor console' })).toBeVisible();

      await page.goto('/guest');
      await expect(page).toHaveURL(/\/audit$/);

      await loginPage.signOut();
    },
  );
});
