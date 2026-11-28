import { createContext, use, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ROLE_HOME, type MeResponse, type Role } from '@arbio/contracts';
import type { z } from 'zod';
import { ApiClientError, createApiClient, type ApiClient } from '../lib/api-client';
import { createSupabaseBrowserClient } from '../lib/supabase';
import type { WebEnv } from '../config/env';

export type MeData = z.infer<typeof MeResponse>;

export const AUTH_STATUS = {
  LOADING: 'loading',
  AUTHENTICATED: 'authenticated',
  UNAUTHENTICATED: 'unauthenticated',
} as const;

export type AuthStatus = (typeof AUTH_STATUS)[keyof typeof AUTH_STATUS];

export class AuthOtpError extends Error {
  readonly messageKey: string;
  readonly retryAfterSeconds: number | null;

  constructor(messageKey: string, detail?: string, retryAfterSeconds: number | null = null) {
    super(detail ?? messageKey);
    this.name = 'AuthOtpError';
    this.messageKey = messageKey;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface AuthErrorLike {
  readonly message: string;
  readonly status?: number;
  readonly code?: string;
}

export interface AuthSessionSnapshot {
  readonly access_token: string;
  readonly user: { readonly id: string };
}

export interface AuthClientLike {
  readonly auth: {
    getSession: () => Promise<{
      data: { session: AuthSessionSnapshot | null };
      error: AuthErrorLike | null;
    }>;
    setSession?: (currentSession: {
      access_token: string;
      refresh_token: string;
    }) => Promise<{
      data: { user: unknown; session: AuthSessionSnapshot | null };
      error: AuthErrorLike | null;
    }>;
    signOut: () => Promise<{ error: AuthErrorLike | null }>;
    onAuthStateChange: (
      callback: (
        event: string,
        session: AuthSessionSnapshot | null,
      ) => void,
    ) => {
      data: { subscription: { unsubscribe: () => void } };
    };
  };
}

export interface AuthContextValue {
  readonly status: AuthStatus;
  readonly me: MeData | null;
  readonly accessToken: string | null;
  readonly errorKey: string | null;
  readonly apiClient: ApiClient;
  readonly supabase: SupabaseClient | null;
  readonly requestEmailOtp: (email: string) => Promise<void>;
  readonly verifyEmailOtp: (email: string, token: string) => Promise<MeData>;
  readonly signOut: () => Promise<void>;
  readonly getHomeRoute: (role: Role) => string;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export interface AuthProviderProps {
  readonly env?: WebEnv;
  readonly supabaseClient?: SupabaseClient;
  readonly authClient?: AuthClientLike;
  readonly apiClient?: ApiClient;
  readonly children: ReactNode;
}

function mapOtpApiError(err: unknown, fallbackKey: string): AuthOtpError {
  if (err instanceof ApiClientError) {
    if (err.code === 'otp_invalid') {
      return new AuthOtpError('errors.otp_invalid', err.detail ?? undefined, err.retryAfterSeconds);
    }
    if (err.code === 'otp_locked') {
      return new AuthOtpError('errors.otp_locked', err.detail ?? undefined, err.retryAfterSeconds);
    }
    if (err.code === 'rate_limited') {
      return new AuthOtpError('errors.otp_rate_limited', err.detail ?? undefined, err.retryAfterSeconds);
    }
    if (err.code === 'invalid' && fallbackKey === 'errors.otp_send_failed') {
      return new AuthOtpError('errors.invalid_email', err.detail ?? undefined);
    }
    return new AuthOtpError(err.messageKey || fallbackKey, err.detail ?? undefined, err.retryAfterSeconds);
  }
  return new AuthOtpError(fallbackKey, err instanceof Error ? err.message : undefined);
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === 'AbortError'
    : err instanceof Error && err.name === 'AbortError';
}

export function AuthProvider({
  env,
  supabaseClient,
  authClient,
  apiClient: injectedApiClient,
  children,
}: AuthProviderProps) {
  const tokenRef = useRef<string | null>(null);
  const clientsRef = useRef<{
    readonly supabase: SupabaseClient | null;
    readonly auth: AuthClientLike;
    readonly api: ApiClient;
  } | null>(null);

  if (!clientsRef.current) {
    const resolvedSupabase =
      supabaseClient ?? (env ? createSupabaseBrowserClient(env) : null);
    const resolvedAuth: AuthClientLike | null = authClient ?? resolvedSupabase;
    if (!resolvedAuth) {
      throw new Error('AuthProvider requires either env, supabaseClient, or authClient');
    }

    const resolvedApi =
      injectedApiClient ??
      (env
        ? createApiClient({
            baseUrl: env.apiBaseUrl,
            getAccessToken: () => tokenRef.current,
          })
        : null);
    if (!resolvedApi) {
      throw new Error('AuthProvider requires either env or apiClient');
    }

    clientsRef.current = {
      supabase: resolvedSupabase,
      auth: resolvedAuth,
      api: resolvedApi,
    };
  }

  const { supabase, auth, api } = clientsRef.current;

  const [status, setStatus] = useState<AuthStatus>(AUTH_STATUS.LOADING);
  const [me, setMe] = useState<MeData | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const meRef = useRef<MeData | null>(null);
  meRef.current = me;
  const signingInRef = useRef<boolean>(false);

  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();

    async function hydrateFromSession(session: AuthSessionSnapshot | null): Promise<void> {
      if (!session) {
        tokenRef.current = null;
        if (!disposed) {
          setAccessToken(null);
          setMe(null);
          setStatus(AUTH_STATUS.UNAUTHENTICATED);
        }
        return;
      }

      tokenRef.current = session.access_token;
      if (!disposed) {
        setAccessToken(session.access_token);
      }

      try {
        const profile = await api.getMe(controller.signal);
        if (disposed) return;
        setMe(profile);
        setErrorKey(null);
        setStatus(AUTH_STATUS.AUTHENTICATED);
      } catch (err) {
        if (disposed || isAbortError(err)) return;
        const messageKey =
          err instanceof ApiClientError ? err.messageKey : 'errors.auth_failed';
        if (
          err instanceof ApiClientError &&
          (err.code === 'unauthorized' || err.code === 'forbidden')
        ) {
          await auth.auth.signOut().catch(() => undefined);
          tokenRef.current = null;
        }
        if (!disposed) {
          setAccessToken(null);
          setMe(null);
          setErrorKey(messageKey);
          setStatus(AUTH_STATUS.UNAUTHENTICATED);
        }
      }
    }

    void auth.auth
      .getSession()
      .then(({ data, error }) => {
        if (disposed) return;
        if (error) {
          tokenRef.current = null;
          setAccessToken(null);
          setMe(null);
          setErrorKey('errors.auth_failed');
          setStatus(AUTH_STATUS.UNAUTHENTICATED);
          return;
        }
        return hydrateFromSession(data.session);
      })
      .catch(() => {
        if (disposed) return;
        tokenRef.current = null;
        setAccessToken(null);
        setMe(null);
        setErrorKey('errors.auth_failed');
        setStatus(AUTH_STATUS.UNAUTHENTICATED);
      });

    const { data: listener } = auth.auth.onAuthStateChange((event, session) => {
      if (disposed) return;
      if (event === 'SIGNED_OUT' || !session) {
        tokenRef.current = null;
        setAccessToken(null);
        setMe(null);
        setStatus(AUTH_STATUS.UNAUTHENTICATED);
        return;
      }

      tokenRef.current = session.access_token;
      setAccessToken(session.access_token);

      if (
        event === 'SIGNED_IN' &&
        !signingInRef.current &&
        meRef.current?.userId !== session.user.id
      ) {
        void hydrateFromSession(session);
      }
    });

    return () => {
      disposed = true;
      controller.abort();
      listener.subscription.unsubscribe();
    };
  }, [api, auth]);

  const requestEmailOtp = async (email: string): Promise<void> => {
    setErrorKey(null);
    try {
      await api.requestOtp({ email: email.trim() });
    } catch (err) {
      throw mapOtpApiError(err, 'errors.otp_send_failed');
    }
  };

  const verifyEmailOtp = async (email: string, token: string): Promise<MeData> => {
    setErrorKey(null);
    signingInRef.current = true;
    try {
      const verified = await api.verifyOtp({
        email: email.trim(),
        code: token.trim(),
      });

      tokenRef.current = verified.accessToken;
      setAccessToken(verified.accessToken);

      if (auth.auth.setSession) {
        await auth.auth
          .setSession({
            access_token: verified.accessToken,
            refresh_token: verified.refreshToken,
          })
          .catch(() => undefined);
      }

      setMe(verified.user);
      setErrorKey(null);
      setStatus(AUTH_STATUS.AUTHENTICATED);
      return verified.user;
    } catch (err) {
      const otpError = mapOtpApiError(err, 'errors.auth_failed');
      setErrorKey(otpError.messageKey);
      throw otpError;
    } finally {
      signingInRef.current = false;
    }
  };

  const signOut = async (): Promise<void> => {
    await auth.auth.signOut().catch(() => undefined);
    tokenRef.current = null;
    setAccessToken(null);
    setMe(null);
    setErrorKey(null);
    setStatus(AUTH_STATUS.UNAUTHENTICATED);
  };

  const getHomeRoute = (role: Role): string => ROLE_HOME[role];

  return (
    <AuthContext
      value={{
        status,
        me,
        accessToken,
        errorKey,
        apiClient: api,
        supabase,
        requestEmailOtp,
        verifyEmailOtp,
        signOut,
        getHomeRoute,
      }}
    >
      {children}
    </AuthContext>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = use(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
