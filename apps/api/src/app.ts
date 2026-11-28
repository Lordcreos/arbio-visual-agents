import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { AGENT_IDS, MeResponse, ROLE_HOME } from '@arbio/contracts';
import { requireAuth, requireRole, type AuthContext } from './auth/middleware.js';
import {
  createClientIpResolver,
  createOtpRoutes,
  type ClientIpResolver,
  type OtpTimingOptions,
} from './auth/otp-routes.js';
import type { AuthClient } from './auth/supabase-auth.js';
import type { ProfileLoader } from './db.js';
import { AppError, handleError, handleNotFound, sendAppError } from './errors.js';
import { createLogger, type Logger } from './logger.js';
import type { OtpLockoutStore, RateLimiter } from './rate-limit.js';

export interface AppVariables {
  requestId: string;
  auth: AuthContext;
}

export interface CreateAppDeps {
  webOrigin: string;
  authClient: AuthClient;
  loadProfile: ProfileLoader;
  logger?: Logger;
  trustProxy?: boolean;
  getClientIp?: ClientIpResolver;
  otpRequestIpLimiter?: RateLimiter;
  otpRequestEmailLimiter?: RateLimiter;
  otpVerifyIpLimiter?: RateLimiter;
  otpLockoutStore?: OtpLockoutStore;
  otpTiming?: OtpTimingOptions;
  otpSleep?: (ms: number) => Promise<void>;
}

/**
 * HTTP application factory (WP-B3 core: CORS, security headers, error envelope,
 * OTP auth proxy, JWT/profile auth middleware, role guards, GET /api/me).
 */
export function createApp(deps: CreateAppDeps): Hono<{ Variables: AppVariables }> {
  if (!deps.webOrigin || deps.webOrigin.trim().length === 0) {
    throw new Error('webOrigin is required to configure CORS.');
  }

  const logger = deps.logger ?? createLogger();
  const app = new Hono<{ Variables: AppVariables }>();

  // Request correlation ID + security response headers + structured access log
  app.use('*', async (c, next) => {
    const requestId = c.req.header('x-request-id')?.slice(0, 64) || randomUUID();
    c.set('requestId', requestId);
    const startedAt = performance.now();

    await next();

    c.header('X-Request-Id', requestId);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    if (c.req.path.startsWith('/api/')) {
      c.header('Cache-Control', 'no-store');
    }

    logger.info(
      'http.request',
      {
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        durationMs: Math.round(performance.now() - startedAt),
      },
      requestId,
    );
  });

  // Strict single-origin CORS limited to WEB_ORIGIN
  app.use(
    '*',
    cors({
      origin: (origin) => (origin === deps.webOrigin ? deps.webOrigin : ''),
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Authorization', 'Content-Type', 'X-Request-Id'],
      exposeHeaders: ['Retry-After', 'X-Request-Id'],
      credentials: false,
      maxAge: 600,
    }),
  );

  // Guard JSON API routes against oversized payload DoS (64 KiB cap)
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: 64 * 1024,
      onError: (c) =>
        sendAppError(
          c,
          new AppError({
            code: 'invalid',
            messageKey: 'errors.payload_too_large',
            status: 413,
            detail: 'Request body exceeds maximum allowed size',
          }),
        ),
    }),
  );

  // Health probe
  app.get('/health', (c) => c.json({ ok: true, agents: AGENT_IDS }));

  // Passwordless OTP auth proxy routes (browser never calls GoTrue directly for codes)
  const otpRoutes = createOtpRoutes({
    authClient: deps.authClient,
    loadProfile: deps.loadProfile,
    logger,
    getClientIp: deps.getClientIp ?? createClientIpResolver(deps.trustProxy ?? false),
    ...(deps.otpRequestIpLimiter ? { requestIpLimiter: deps.otpRequestIpLimiter } : {}),
    ...(deps.otpRequestEmailLimiter ? { requestEmailLimiter: deps.otpRequestEmailLimiter } : {}),
    ...(deps.otpVerifyIpLimiter ? { verifyIpLimiter: deps.otpVerifyIpLimiter } : {}),
    ...(deps.otpLockoutStore ? { lockoutStore: deps.otpLockoutStore } : {}),
    ...(deps.otpTiming ? { timing: deps.otpTiming } : {}),
    ...(deps.otpSleep ? { sleep: deps.otpSleep } : {}),
  });
  app.route('/api/auth/otp', otpRoutes);

  // Authenticated routes
  const authMiddleware = requireAuth({
    authClient: deps.authClient,
    loadProfile: deps.loadProfile,
    logger,
  });

  app.get('/api/me', authMiddleware, (c) => {
    const auth = c.get('auth');
    const body = MeResponse.parse({
      userId: auth.session.userId,
      organizationId: auth.session.organizationId,
      role: auth.session.role,
      displayName: auth.profile.displayName,
      uiLocale: auth.profile.uiLocale,
      home: ROLE_HOME[auth.session.role],
    });
    return c.json(body, 200);
  });

  // Role-enforced route namespaces (domain handlers added in WP-B4 / WP-B7)
  app.use('/api/guest/*', authMiddleware, requireRole('guest'));
  app.use('/api/audit/*', authMiddleware, requireRole('auditor', 'admin'));

  // Uniform error & 404 responses (ApiError contract, never leaks stack traces)
  app.notFound((c) => handleNotFound(c));
  app.onError((err, c) => handleError(err, c, logger));

  return app;
}
