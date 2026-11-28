import fs from 'node:fs';
import path from 'node:path';
import { E2E_OUT_DIR, type E2eEnvConfig } from './env.js';

export interface CachedToken {
  email: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number; // unix seconds
  obtainedAt: number; // unix ms
}

interface MailpitListResponse {
  messages?: Array<{
    ID: string;
    To?: Array<{ Address?: string }>;
    Subject?: string;
    Created?: string;
    Snippet?: string;
  }>;
}

interface MailpitMessageResponse {
  ID?: string;
  Text?: string;
  HTML?: string;
  Snippet?: string;
}

interface SupabaseVerifyResponse {
  access_token?: string;
  refresh_token?: string;
  expires_at?: number;
  expires_in?: number;
  error_description?: string;
  msg?: string;
}

const TOKEN_CACHE_FILE = path.join(E2E_OUT_DIR, '.token-cache.json');
const OTP_MIN_RESEND_GAP_MS = 61_000;

export class OtpAuthManager {
  private readonly memoryCache = new Map<string, CachedToken>();
  private readonly lastOtpRequestedAt = new Map<string, number>();

  constructor(private readonly env: E2eEnvConfig) {
    this.loadDiskCache();
  }

  private loadDiskCache(): void {
    try {
      if (!fs.existsSync(TOKEN_CACHE_FILE)) return;
      const parsed = JSON.parse(fs.readFileSync(TOKEN_CACHE_FILE, 'utf8')) as Record<
        string,
        CachedToken
      >;
      const nowSec = Math.floor(Date.now() / 1000);
      for (const [email, tok] of Object.entries(parsed)) {
        if (tok && typeof tok.accessToken === 'string' && tok.expiresAt > nowSec + 120) {
          this.memoryCache.set(email.toLowerCase(), tok);
        }
      }
    } catch {
      // Ignore corrupt cache file; fresh OTP login will replace it.
    }
  }

  private saveDiskCache(): void {
    try {
      fs.mkdirSync(E2E_OUT_DIR, { recursive: true });
      const serializable: Record<string, CachedToken> = {};
      for (const [k, v] of this.memoryCache.entries()) {
        serializable[k] = v;
      }
      fs.writeFileSync(TOKEN_CACHE_FILE, JSON.stringify(serializable, null, 2), { mode: 0o600 });
    } catch {
      // Non-fatal: in-memory cache still holds tokens for the whole run.
    }
  }

  invalidate(email: string): void {
    this.memoryCache.delete(email.toLowerCase());
    this.saveDiskCache();
  }

  async getAccessToken(email: string, options?: { forceRefresh?: boolean }): Promise<string> {
    const key = email.toLowerCase();
    const nowSec = Math.floor(Date.now() / 1000);
    const existing = this.memoryCache.get(key);
    if (!options?.forceRefresh && existing && existing.expiresAt > nowSec + 120) {
      return existing.accessToken;
    }

    const token = await this.loginViaSupabaseOtpAndMailpit(key);
    this.memoryCache.set(key, token);
    this.saveDiskCache();
    return token.accessToken;
  }

  private async loginViaSupabaseOtpAndMailpit(email: string): Promise<CachedToken> {
    const lastReq = this.lastOtpRequestedAt.get(email);
    if (lastReq !== undefined) {
      const elapsed = Date.now() - lastReq;
      if (elapsed < OTP_MIN_RESEND_GAP_MS) {
        const waitMs = OTP_MIN_RESEND_GAP_MS - elapsed;
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }

    // Snapshot existing Mailpit message IDs before requesting OTP so we never read a stale code.
    const prevIds = await this.fetchMailpitMessageIds();
    this.lastOtpRequestedAt.set(email, Date.now());

    const otpRes = await fetch(`${this.env.supabaseUrl}/auth/v1/otp`, {
      method: 'POST',
      headers: {
        apikey: this.env.supabaseAnonKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ email, create_user: false }),
    });

    if (!otpRes.ok) {
      const errBody = await otpRes.text();
      throw new Error(
        `Supabase OTP request failed for ${email} (HTTP ${otpRes.status}): ${errBody.slice(0, 300)}`,
      );
    }

    const code = await this.pollMailpitForOtpCode(email, prevIds);

    const verifyRes = await fetch(`${this.env.supabaseUrl}/auth/v1/verify`, {
      method: 'POST',
      headers: {
        apikey: this.env.supabaseAnonKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ email, token: code, type: 'email' }),
    });

    const verifyJson = (await verifyRes.json()) as SupabaseVerifyResponse;
    if (!verifyRes.ok || !verifyJson.access_token) {
      throw new Error(
        `Supabase OTP verify failed for ${email} (HTTP ${verifyRes.status}): ${JSON.stringify(verifyJson).slice(0, 300)}`,
      );
    }

    const expiresAt =
      typeof verifyJson.expires_at === 'number'
        ? verifyJson.expires_at
        : Math.floor(Date.now() / 1000) + (verifyJson.expires_in ?? 3600);

    return {
      email,
      accessToken: verifyJson.access_token,
      refreshToken: verifyJson.refresh_token ?? null,
      expiresAt,
      obtainedAt: Date.now(),
    };
  }

  private async fetchMailpitMessageIds(): Promise<Set<string>> {
    const res = await fetch(`${this.env.mailpitUrl}/api/v1/messages?limit=200`);
    if (!res.ok) {
      throw new Error(
        `Mailpit unreachable at ${this.env.mailpitUrl} (HTTP ${res.status}). Start Supabase local stack.`,
      );
    }
    const json = (await res.json()) as MailpitListResponse;
    return new Set((json.messages ?? []).map((m) => m.ID));
  }

  private async pollMailpitForOtpCode(email: string, prevIds: Set<string>): Promise<string> {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300));
      const listRes = await fetch(`${this.env.mailpitUrl}/api/v1/messages?limit=200`);
      if (!listRes.ok) continue;
      const list = (await listRes.json()) as MailpitListResponse;
      const match = (list.messages ?? []).find(
        (m) =>
          !prevIds.has(m.ID) &&
          (m.To ?? []).some((to) => (to.Address ?? '').toLowerCase() === email),
      );
      if (!match) continue;

      const msgRes = await fetch(`${this.env.mailpitUrl}/api/v1/message/${match.ID}`);
      if (!msgRes.ok) continue;
      const full = (await msgRes.json()) as MailpitMessageResponse;
      const body = full.Text || full.Snippet || match.Snippet || full.HTML || '';
      const digits = body.match(/\b(\d{6})\b/);
      if (digits?.[1]) {
        return digits[1];
      }
    }
    throw new Error(`Timed out waiting for 6-digit OTP email for ${email} in Mailpit (${this.env.mailpitUrl})`);
  }
}
