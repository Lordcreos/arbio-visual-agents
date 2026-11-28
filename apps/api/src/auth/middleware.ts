import type { MiddlewareHandler } from 'hono';
import { Role, SessionContext, type UiLocale } from '@arbio/contracts';
import type { ProfileLoader } from '../db.js';
import { AppError } from '../errors.js';
import type { Logger } from '../logger.js';
import type { AuthClient } from './supabase-auth.js';

export interface AuthProfileSummary {
  displayName: string;
  uiLocale: UiLocale;
}

export interface AuthContext {
  session: SessionContext;
  profile: AuthProfileSummary;
}

export interface AuthMiddlewareDeps {
  authClient: AuthClient;
  loadProfile: ProfileLoader;
  logger: Logger;
}

const BEARER_HEADER_PATTERN = /^Bearer\s+(\S+)$/i;

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) return null;
  const match = BEARER_HEADER_PATTERN.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

/**
 * Verifies the Supabase JWT and resolves role + organization strictly from `public.profiles`.
 * Never reads role/org from JWT claims or user_metadata. Missing profile row => 403 Forbidden.
 */
export function requireAuth(deps: AuthMiddlewareDeps): MiddlewareHandler {
  return async (c, next) => {
    const requestId = c.get('requestId') as string | undefined;
    const token = extractBearerToken(c.req.header('authorization'));
    if (!token) {
      throw new AppError({
        code: 'unauthorized',
        messageKey: 'errors.unauthorized',
        detail: null,
      });
    }

    const verified = await deps.authClient.verifyToken(token);
    if (!verified) {
      deps.logger.warn('auth.token_rejected', { path: c.req.path }, requestId);
      throw new AppError({
        code: 'unauthorized',
        messageKey: 'errors.unauthorized',
        detail: null,
      });
    }

    const profile = await deps.loadProfile(verified.userId);
    if (!profile) {
      // Security requirement: never default to guest when a profile row is missing.
      deps.logger.warn(
        'auth.profile_missing',
        { userId: verified.userId, path: c.req.path },
        requestId,
      );
      throw new AppError({
        code: 'forbidden',
        messageKey: 'errors.forbidden',
        detail: null,
      });
    }

    const session = SessionContext.parse({
      userId: profile.userId,
      organizationId: profile.organizationId,
      role: profile.role,
    });

    const authContext: AuthContext = {
      session,
      profile: {
        displayName: profile.displayName,
        uiLocale: profile.uiLocale,
      },
    };
    c.set('auth', authContext);

    await next();
  };
}

/**
 * Enforces that the authenticated principal has one of the allowed server-verified roles.
 */
export function requireRole(...allowedRoles: readonly Role[]): MiddlewareHandler {
  const allowed = new Set<Role>(allowedRoles);

  return async (c, next) => {
    const auth = c.get('auth') as AuthContext | undefined;
    if (!auth) {
      throw new AppError({
        code: 'unauthorized',
        messageKey: 'errors.unauthorized',
        detail: null,
      });
    }

    if (!allowed.has(auth.session.role)) {
      throw new AppError({
        code: 'forbidden',
        messageKey: 'errors.forbidden',
        detail: null,
      });
    }

    await next();
  };
}
