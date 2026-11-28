/// <reference types="node" />
import { expect, test } from '@playwright/test';
import { waitForMailpitOtp } from '../helpers';
import { LoginPage } from './login-page';

const GUEST_EMAIL = process.env.E2E_GUEST_EMAIL;
const AUDITOR_EMAIL = process.env.E2E_AUDITOR_EMAIL;

const HAS_SEEDED_STACK = Boolean(GUEST_EMAIL && AUDITOR_EMAIL);

test.describe('Email OTP authentication & ROLE_HOME redirects (AC01)', () => {
  test.skip(
    !HAS_SEEDED_STACK,
    'Requires local Supabase (with Mailpit on E2E_MAILPIT_URL, default http://127.0.0.1:54324) + B1/B2 seed + running @arbio/api + @arbio/web with E2E_GUEST_EMAIL and E2E_AUDITOR_EMAIL set.',
  );

  test(
    'guest logs in with 6-digit email OTP from Mailpit and lands on /guest; /audit redirects back to /guest',
    { tag: ['@critical', '@e2e', '@login', '@LOGIN-E2E-001'] },
    async ({ page }) => {
      const loginPage = new LoginPage(page);

      await loginPage.open();
      const sentAfter = new Date();
      await loginPage.requestCode(GUEST_EMAIL!);
      const otp = await waitForMailpitOtp({ email: GUEST_EMAIL!, sentAfter });
      await loginPage.submitCode(otp);

      await expect(page).toHaveURL(/\/guest$/);
      await expect(page.getByRole('heading', { level: 1, name: 'How can we help?' })).toBeVisible();

      await page.goto('/audit');
      await expect(page).toHaveURL(/\/guest$/);

      await loginPage.signOut();
    },
  );

  test(
    'auditor logs in with 6-digit email OTP from Mailpit and lands on /audit; /guest redirects back to /audit',
    { tag: ['@critical', '@e2e', '@login', '@LOGIN-E2E-002'] },
    async ({ page }) => {
      const loginPage = new LoginPage(page);

      await loginPage.open();
      const sentAfter = new Date();
      await loginPage.requestCode(AUDITOR_EMAIL!);
      const otp = await waitForMailpitOtp({ email: AUDITOR_EMAIL!, sentAfter });
      await loginPage.submitCode(otp);

      await expect(page).toHaveURL(/\/audit$/);
      await expect(page.getByRole('heading', { name: 'Auditor console' })).toBeVisible();

      await page.goto('/guest');
      await expect(page).toHaveURL(/\/audit$/);

      await loginPage.signOut();
    },
  );
});
