/// <reference types="node" />
/**
 * Live end-to-end Playwright suite for Guest Photos + Auditor Evidence + Guest Voice Call
 * running against the REAL local stack (`@arbio/api` on :8787, `@arbio/web` on :5173, Mailpit).
 *
 * Headless only. Captures visual verification screenshots to `apps/web/e2e/shots/`.
 *
 * Run with:
 *   E2E_GUEST_EMAIL=guest.e2e58@example.com \
 *   E2E_AUDITOR_EMAIL=auditor.dev@example.com \
 *   E2E_MAILPIT_URL=http://127.0.0.1:56324 \
 *   E2E_PHOTO_PATH=/tmp/arbio-e2e-assets/leak-shower.jpg \
 *   E2E_WAV_PATH=/tmp/arbio-e2e-assets/guest-speech.wav \
 *   npx playwright test e2e/guest/photos-voice-live.spec.ts
 */
import { existsSync, mkdirSync } from 'node:fs';
import { chromium, expect, test, type Page } from '@playwright/test';
import { waitForMailpitOtp } from '../helpers';
import { LoginPage } from '../login/login-page';
import { EN, walkIntake } from './guest-api';

const GUEST_EMAIL = process.env.E2E_GUEST_EMAIL;
const AUDITOR_EMAIL = process.env.E2E_AUDITOR_EMAIL;
const MAILPIT_URL = process.env.E2E_MAILPIT_URL ?? 'http://127.0.0.1:56324';
const PHOTO_PATH = process.env.E2E_PHOTO_PATH ?? '/tmp/arbio-e2e-assets/leak-shower.jpg';
const WAV_PATH = process.env.E2E_WAV_PATH ?? '/tmp/arbio-e2e-assets/guest-speech.wav';
const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';

const HAS_LIVE_STACK = Boolean(GUEST_EMAIL && AUDITOR_EMAIL);
const OUT = 'e2e/shots';
mkdirSync(OUT, { recursive: true });

async function shoot(page: Page, name: string): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow, `${name}: horizontal overflow (${overflow}px)`).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
}

async function loginWithOtp(page: Page, email: string): Promise<void> {
  const loginPage = new LoginPage(page);
  await loginPage.open();
  let sentAfter = new Date();
  await loginPage.emailInput.fill(email);
  await loginPage.sendCodeButton.click();

  // Respect local API OTP rate-limit cooldown if back-to-back test runs hit the window
  const outcome = await Promise.race([
    loginPage.codeInput.waitFor({ state: 'visible', timeout: 8_000 }).then(() => 'code' as const),
    loginPage.alertBanner.waitFor({ state: 'visible', timeout: 8_000 }).then(() => 'alert' as const),
  ]);

  if (outcome === 'alert') {
    const text = (await loginPage.alertBanner.textContent()) ?? '';
    const match = text.match(/(\d+)\s*s/);
    if (!match) {
      throw new Error(`Unexpected OTP request alert for ${email}: ${text}`);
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

test.describe.serial('Live Guest Photos + Auditor Evidence + Voice Call', () => {
  test.skip(
    !HAS_LIVE_STACK,
    'Requires live local API + Supabase/Mailpit with E2E_GUEST_EMAIL and E2E_AUDITOR_EMAIL set.',
  );

  let createdCaseId = '';
  let guestStorageState: Awaited<ReturnType<Page['context']['prototype']['storageState']>> | null =
    null;

  test(
    'upload real JPEG in intake -> guest case shows thumbnail & lightbox -> auditor sees AI observations',
    { tag: ['@e2e', '@live', '@photos'] },
    async ({ page }) => {
      test.setTimeout(180_000);
      expect(existsSync(PHOTO_PATH), `Missing JPEG fixture at ${PHOTO_PATH}`).toBe(true);

      await page.setViewportSize({ width: 1440, height: 900 });
      await loginWithOtp(page, GUEST_EMAIL!);
      await expect(page).toHaveURL(/\/guest$/, { timeout: 20_000 });
      await expect(page.getByRole('heading', { level: 1, name: 'How can we help?' })).toBeVisible({
        timeout: 15_000,
      });

      // Clear any leftover local draft from previous runs
      await page.evaluate(() => window.sessionStorage.clear());
      await page.reload();
      await expect(page.getByRole('heading', { level: 1, name: 'How can we help?' })).toBeVisible({
        timeout: 15_000,
      });

      // Walk intake to Check step
      await walkIntake(page, 'check', EN);
      await expect(page.getByRole('heading', { level: 1, name: 'Check your pass' })).toBeVisible();

      // Attach real JPEG photo
      await page.locator('[data-photo-input="files"]').setInputFiles(PHOTO_PATH);
      const queueList = page.locator('[data-photo-queue]');
      await expect(queueList).toBeVisible();
      await expect(queueList.locator('img').first()).toBeVisible();

      // Capture photo-attach screenshots at 1440 and 390
      await shoot(page, 'photo-attach-1440');
      await page.setViewportSize({ width: 390, height: 844 });
      await shoot(page, 'photo-attach-390');
      await page.setViewportSize({ width: 1440, height: 900 });

      // Confirm pass (saves draft + uploads photo to real API) and continue via Chat
      await page.getByRole('button', { name: EN.confirm, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: EN.channelTitle })).toBeVisible({
        timeout: 25_000,
      });

      await page.getByRole('button', { name: /^Chat/ }).click();
      await expect(page).toHaveURL(/\/guest\/case\/[0-9a-f-]+$/i, { timeout: 25_000 });

      const urlMatch = page.url().match(/\/guest\/case\/([0-9a-f-]+)$/i);
      expect(urlMatch?.[1]).toBeTruthy();
      createdCaseId = urlMatch![1]!;

      // Save guest auth storage state for Test 2 (voice call)
      guestStorageState = await page.context().storageState();

      // Verify guest case shows thumbnail gallery, signed URL image loads, lightbox opens, no internal AI fields
      const pass = page.getByRole('article', { name: 'Your case pass' });
      await expect(pass).toBeVisible({ timeout: 15_000 });
      await expect(pass.getByText('Photos you sent')).toBeVisible({ timeout: 15_000 });

      const thumbImg = pass.locator('img').first();
      await expect(thumbImg).toBeVisible({ timeout: 15_000 });
      await expect
        .poll(
          async () =>
            thumbImg.evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0),
          { timeout: 15_000, message: 'Expected signed guest photo thumbnail to load' },
        )
        .toBe(true);

      // Verify guest-visible "Photos received" timeline update and that internal analysis NEVER leaks
      await expect(pass.getByText(/Photos received \(1\)/i)).toBeVisible({ timeout: 15_000 });
      const passText = await pass.innerText();
      expect(passText).not.toMatch(/observed by AI/i);
      expect(passText).not.toMatch(/confidence/i);

      await shoot(page, 'guest-case-photos-1440');

      // Open native <dialog> lightbox and close it
      await pass.getByRole('button', { name: /View photo 1 of/ }).click();
      await expect(page.locator('dialog[open]')).toBeVisible();
      await page.getByRole('button', { name: 'Close photo preview' }).click();
      await expect(page.locator('dialog[open]')).toHaveCount(0);

      // Open a fresh browser context to log in as auditor
      const auditorContext = await page.context().browser()!.newContext({
        baseURL: BASE_URL,
        viewport: { width: 1440, height: 900 },
      });
      try {
        const auditPage = await auditorContext.newPage();
        await loginWithOtp(auditPage, AUDITOR_EMAIL!);
        await expect(auditPage).toHaveURL(/\/audit$/, { timeout: 20_000 });

        // Open auditor case detail and wait for Gemini Vision analysis to complete
        await auditPage.goto(`/audit/case/${createdCaseId}`);
        await expect(auditPage.getByText('Photo evidence')).toBeVisible({ timeout: 20_000 });

        // Poll/reload until real Gemini Vision completes (or fails loudly)
        const provenanceDone = auditPage.getByText('Guest photo · observed by AI, not verified');
        const deadline = Date.now() + 45_000;
        while (Date.now() < deadline) {
          if ((await provenanceDone.count()) > 0 && (await provenanceDone.first().isVisible())) {
            break;
          }
          await auditPage.waitForTimeout(2500);
          await auditPage.reload();
          await expect(auditPage.getByText('Photo evidence')).toBeVisible({ timeout: 15_000 });
        }

        await expect(provenanceDone.first()).toBeVisible({ timeout: 5_000 });

        // Verify evidence photo image loaded and observation fields are rendered
        const auditSection = auditPage.locator('section', { hasText: 'Photo evidence' });
        const auditImg = auditSection.locator('img').first();
        await expect(auditImg).toBeVisible();
        await expect
          .poll(
            async () =>
              auditImg.evaluate(
                (el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0,
              ),
            { timeout: 15_000, message: 'Expected signed auditor evidence photo to load' },
          )
          .toBe(true);

        await expect(auditSection.getByText(/Confidence/i)).toBeVisible();
        await expect(auditSection.getByText(/Claim consistency/i)).toBeVisible();
        await expect(auditSection.getByText(/Model observations/i)).toBeVisible();

        await shoot(auditPage, 'auditor-evidence-1440');
      } finally {
        await auditorContext.close();
      }
    },
  );

  test(
    'guest voice call with fake WAV audio -> live transcript & assistant reply received',
    { tag: ['@e2e', '@live', '@voice'] },
    async () => {
      test.setTimeout(120_000);
      expect(existsSync(WAV_PATH), `Missing WAV fixture at ${WAV_PATH}`).toBe(true);
      expect(createdCaseId, 'Case ID from photo test must exist').toBeTruthy();

      const browser = await chromium.launch({
        headless: true,
        args: [
          '--use-fake-ui-for-media-stream',
          '--use-fake-device-for-media-stream',
          `--use-file-for-fake-audio-capture=${WAV_PATH}`,
          '--autoplay-policy=no-user-gesture-required',
        ],
      });

      try {
        const context = await browser.newContext({
          baseURL: BASE_URL,
          viewport: { width: 390, height: 844 },
          permissions: ['microphone'],
          ...(guestStorageState ? { storageState: guestStorageState } : {}),
        });
        const page = await context.newPage();

        // Track WebSocket voice traffic (JSON frames & binary TTS audio frames)
        const voiceFrames = {
          ready: false,
          guestTranscripts: [] as string[],
          assistantTranscripts: [] as string[],
          ttsBinaryBytes: 0,
          ttsAudioFrames: 0,
          errors: [] as string[],
        };

        page.on('websocket', (ws) => {
          if (!ws.url().includes('/api/voice/ws')) return;
          ws.on('framereceived', ({ payload }) => {
            if (typeof payload !== 'string') {
              voiceFrames.ttsBinaryBytes += payload.length;
              voiceFrames.ttsAudioFrames += 1;
              return;
            }
            try {
              const parsed = JSON.parse(payload) as Record<string, unknown>;
              if (parsed.type === 'ready') voiceFrames.ready = true;
              if (parsed.type === 'transcript' && typeof parsed.text === 'string') {
                if (parsed.speaker === 'guest') {
                  voiceFrames.guestTranscripts.push(parsed.text);
                } else if (parsed.speaker === 'concierge') {
                  voiceFrames.assistantTranscripts.push(parsed.text);
                }
              }
              if (parsed.type === 'tts_audio') {
                voiceFrames.ttsAudioFrames += 1;
              }
              if (parsed.type === 'error' && typeof parsed.message === 'string') {
                voiceFrames.errors.push(parsed.message);
              }
            } catch {
              // ignore non-json
            }
          });
        });

        await page.goto(`/guest/case/${createdCaseId}`);
        const log = page.getByRole('log', { name: 'Conversation' });
        await expect(log).toBeVisible({ timeout: 15_000 });

        // Open the browser call bar from the case page
        await page.getByRole('button', { name: /Call in the browser/i }).click();
        const callBar = page.locator('[data-browser-call-bar]');
        await expect(callBar).toBeVisible();
        await expect(callBar.getByText(/Arbio's AI Concierge/i)).toBeVisible();
        await expect(callBar.getByText(/microphone permission after you press Start call/i)).toBeVisible();
        await expect(callBar.getByRole('button', { name: 'Start call' })).toBeVisible();

        // Capture pre-call state at 390px
        await shoot(page, 'call-precall-390');

        // Press Start call -> mic opens, WS connects, AI disclosure greeting + live STT/TTS loop runs
        await callBar.getByRole('button', { name: 'Start call' }).click();

        // Wait for WS ready + live controls
        await expect
          .poll(() => voiceFrames.ready, {
            timeout: 20_000,
            message: `Expected voice WS ready frame (errors: ${voiceFrames.errors.join('; ')})`,
          })
          .toBe(true);
        await expect(callBar.getByRole('button', { name: 'Hang up' })).toBeVisible({
          timeout: 15_000,
        });

        // Wait for:
        // 1) Opening assistant greeting + TTS audio
        // 2) Guest speech from WAV transcribed
        // 3) Assistant reply after guest speech (assistantTranscripts.length >= 2)
        await expect
          .poll(() => voiceFrames.guestTranscripts.length, {
            timeout: 45_000,
            intervals: [1000],
            message: `Waiting for Gradium STT guest transcript (got assistant: ${voiceFrames.assistantTranscripts.length}, errors: ${voiceFrames.errors.join('; ')})`,
          })
          .toBeGreaterThanOrEqual(1);

        await expect
          .poll(() => voiceFrames.assistantTranscripts.length, {
            timeout: 45_000,
            intervals: [1000],
            message: `Waiting for Concierge assistant reply to spoken transcript (guest: ${voiceFrames.guestTranscripts.join(' | ')})`,
          })
          .toBeGreaterThanOrEqual(2);

        expect(voiceFrames.ttsAudioFrames).toBeGreaterThan(0);

        // Verify the live transcripts appear inside the same conversation thread
        const lastGuestText =
          voiceFrames.guestTranscripts[voiceFrames.guestTranscripts.length - 1]!;
        const lastAssistantText =
          voiceFrames.assistantTranscripts[voiceFrames.assistantTranscripts.length - 1]!;
        await expect(log).toContainText(lastGuestText.slice(0, Math.min(20, lastGuestText.length)), {
          timeout: 10_000,
        });
        await expect(log).toContainText(
          lastAssistantText.slice(0, Math.min(20, lastAssistantText.length)),
          { timeout: 10_000 },
        );

        // Capture live call state at 390px and 1440px
        await shoot(page, 'call-live-390');
        await page.setViewportSize({ width: 1440, height: 900 });
        await shoot(page, 'call-live-1440');
        await page.setViewportSize({ width: 390, height: 844 });

        // Test mute / unmute toggle
        await callBar.getByRole('button', { name: 'Mute' }).click();
        await expect(callBar.getByRole('button', { name: 'Unmute' })).toBeVisible();
        await callBar.getByRole('button', { name: 'Unmute' }).click();
        await expect(callBar.getByRole('button', { name: 'Mute' })).toBeVisible();

        // Hang up and verify ended state
        await callBar.getByRole('button', { name: 'Hang up' }).click();
        await expect(callBar.getByText('Call ended', { exact: true })).toBeVisible({ timeout: 10_000 });
        await shoot(page, 'call-ended-390');

        await context.close();
      } finally {
        await browser.close();
      }
    },
  );
});
