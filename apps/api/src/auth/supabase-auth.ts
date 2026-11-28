import { createClient } from '@supabase/supabase-js';
import { AppError } from '../errors.js';

export interface VerifiedTokenUser {
  userId: string;
}

export const OTP_REQUEST_OUTCOMES = {
  OK: 'ok',
  SWALLOWED: 'swallowed',
  UPSTREAM_ERROR: 'upstream_error',
} as const;
export type OtpRequestOutcomeKind = (typeof OTP_REQUEST_OUTCOMES)[keyof typeof OTP_REQUEST_OUTCOMES];

export interface OtpRequestOutcome {
  kind: OtpRequestOutcomeKind;
}

export interface OtpVerifySuccess {
  kind: 'ok';
  userId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number | null;
  expiresIn: number;
}

export interface OtpVerifyInvalid {
  kind: 'invalid';
}

export interface OtpVerifyUpstreamError {
  kind: 'upstream_error';
}

export type OtpVerifyOutcome = OtpVerifySuccess | OtpVerifyInvalid | OtpVerifyUpstreamError;

export interface AuthClient {
  verifyToken(jwt: string): Promise<VerifiedTokenUser | null>;
  requestEmailOtp(email: string): Promise<OtpRequestOutcome>;
  verifyEmailOtp(email: string, code: string): Promise<OtpVerifyOutcome>;
}

export interface SupabaseAuthConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
}

function isUpstreamAuthError(error: { status?: number; name?: string } | null): boolean {
  if (!error) return false;
  if (error.name === 'AuthRetryableFetchError') return true;
  if (typeof error.status === 'number' && error.status >= 500) return true;
  return false;
}

/**
 * Stateless server-side Supabase Auth wrapper.
 * Uses the anon key + explicit JWT verification against GoTrue (never persists sessions).
 */
export function createSupabaseAuthClient(config: SupabaseAuthConfig): AuthClient {
  const supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return {
    async verifyToken(jwt: string): Promise<VerifiedTokenUser | null> {
      try {
        const { data, error } = await supabase.auth.getUser(jwt);
        if (error) {
          if (isUpstreamAuthError(error)) {
            throw new AppError({
              code: 'upstream_failed',
              messageKey: 'errors.upstream_failed',
              detail: null,
            });
          }
          return null;
        }
        if (!data.user?.id) {
          return null;
        }
        // Only return the verified auth user ID; role and org are NEVER read from JWT/metadata.
        return { userId: data.user.id };
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw new AppError({
          code: 'upstream_failed',
          messageKey: 'errors.upstream_failed',
          detail: null,
        });
      }
    },

    async requestEmailOtp(email: string): Promise<OtpRequestOutcome> {
      try {
        const { error } = await supabase.auth.signInWithOtp({
          email,
          options: { shouldCreateUser: false },
        });
        if (!error) {
          return { kind: OTP_REQUEST_OUTCOMES.OK };
        }
        if (isUpstreamAuthError(error)) {
          return { kind: OTP_REQUEST_OUTCOMES.UPSTREAM_ERROR };
        }
        // Swallow user_not_found, signup_disabled, otp_disabled, and cooldown responses
        // so callers never leak whether an account exists.
        return { kind: OTP_REQUEST_OUTCOMES.SWALLOWED };
      } catch {
        return { kind: OTP_REQUEST_OUTCOMES.UPSTREAM_ERROR };
      }
    },

    async verifyEmailOtp(email: string, code: string): Promise<OtpVerifyOutcome> {
      try {
        const { data, error } = await supabase.auth.verifyOtp({
          email,
          token: code,
          type: 'email',
        });
        if (error) {
          if (isUpstreamAuthError(error)) {
            return { kind: 'upstream_error' };
          }
          return { kind: 'invalid' };
        }
        if (!data.session || !data.user?.id) {
          return { kind: 'invalid' };
        }
        return {
          kind: 'ok',
          userId: data.user.id,
          accessToken: data.session.access_token,
          refreshToken: data.session.refresh_token,
          expiresAt: data.session.expires_at ?? null,
          expiresIn: data.session.expires_in,
        };
      } catch {
        return { kind: 'upstream_error' };
      }
    },
  };
}
