/// <reference types="node" />

export const DEFAULT_MAILPIT_URL = 'http://127.0.0.1:54324';

interface MailpitAddress {
  readonly Address?: string;
}

interface MailpitMessageSummary {
  readonly ID: string;
  readonly Created?: string;
  readonly To?: readonly MailpitAddress[];
}

interface MailpitMessagesResponse {
  readonly messages?: readonly MailpitMessageSummary[];
}

interface MailpitMessageDetail {
  readonly Text?: string;
  readonly HTML?: string;
}

export interface WaitForMailpitOtpOptions {
  readonly email: string;
  readonly mailpitUrl?: string;
  readonly sentAfter?: Date;
  readonly timeoutMs?: number;
  readonly pollIntervalMs?: number;
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ');
}

/** Extracts a standalone 6-digit OTP code from email body text. */
export function extractSixDigitOtp(text: string): string | null {
  const match = text.match(/\b(\d{6})\b/);
  return match?.[1] ?? null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Polls the local Supabase Mailpit API for the latest 6-digit OTP sent to `email`.
 * Default Mailpit URL in `supabase start` is `http://127.0.0.1:54324` (override via E2E_MAILPIT_URL).
 */
export async function waitForMailpitOtp(
  options: WaitForMailpitOtpOptions,
): Promise<string> {
  const mailpitBase = (
    options.mailpitUrl ??
    process.env.E2E_MAILPIT_URL ??
    DEFAULT_MAILPIT_URL
  ).replace(/\/+$/, '');
  const targetEmail = options.email.trim().toLowerCase();
  const minCreatedMs = options.sentAfter ? options.sentAfter.getTime() - 1000 : 0;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const pollIntervalMs = options.pollIntervalMs ?? 400;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const searchUrl = `${mailpitBase}/api/v1/search?query=${encodeURIComponent(`to:${targetEmail}`)}`;
    const listResponse = await fetch(searchUrl, {
      headers: { Accept: 'application/json' },
    });

    if (listResponse.ok) {
      const payload = (await listResponse.json()) as MailpitMessagesResponse;
      const candidates = (payload.messages ?? [])
        .filter((msg) => {
          const matchesRecipient = (msg.To ?? []).some(
            (addr) => addr.Address?.toLowerCase() === targetEmail,
          );
          if (!matchesRecipient) return false;
          if (!msg.Created) return true;
          const createdMs = Date.parse(msg.Created);
          return Number.isNaN(createdMs) || createdMs >= minCreatedMs;
        })
        .sort((a, b) => Date.parse(b.Created ?? '') - Date.parse(a.Created ?? ''));

      for (const summary of candidates) {
        const detailResponse = await fetch(
          `${mailpitBase}/api/v1/message/${encodeURIComponent(summary.ID)}`,
          { headers: { Accept: 'application/json' } },
        );
        if (!detailResponse.ok) continue;
        const detail = (await detailResponse.json()) as MailpitMessageDetail;
        const bodyText =
          detail.Text && detail.Text.trim().length > 0
            ? detail.Text
            : stripHtml(detail.HTML ?? '');
        const otp = extractSixDigitOtp(bodyText);
        if (otp) {
          return otp;
        }
      }
    }

    await sleep(pollIntervalMs);
  }

  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for 6-digit OTP email to ${targetEmail} in Mailpit (${mailpitBase}).`,
  );
}
