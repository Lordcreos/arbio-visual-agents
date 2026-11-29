import { randomUUID } from 'node:crypto';
import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { AGENT_IDS, MeResponse, ROLE_HOME } from '@arbio/contracts';
import { requireAuth, requireRole, type AuthContext } from './auth/middleware.js';
import {
  createClientIpResolver,
  createOtpRoutes,
  requireClientIp,
  type ClientIpResolver,
  type OtpTimingOptions,
} from './auth/otp-routes.js';
import type { AuthClient } from './auth/supabase-auth.js';
import type { ProfileLoader } from './db.js';
import { AppError, handleError, handleNotFound, sendAppError } from './errors.js';
import { createLogger, type Logger } from './logger.js';
import type { ModelHealthSnapshot } from './agents/model-health.js';
import { createAnalyticsRoutes, type AnalyticsRouteDeps } from './analytics/index.js';
import { createAuditRoutes, type AuditRouteDeps } from './audit/routes.js';
import { createGuestRoutes, type GuestRouteDeps } from './guest/routes.js';
import {
  createAuditMediaRoutes,
  createGuestMediaRoutes,
  type MediaRouteDeps,
} from './media/routes.js';
import { RateLimiter, type OtpLockoutStore } from './rate-limit.js';
import { createSignalRoutes, type SignalRouteDeps } from './triage/signal-tools.js';
import { createVoiceRoutes, type VoiceRouteDeps } from './voice/routes.js';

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
  otpResendCooldownMs?: number;
  otpNow?: () => number;
  /** Guest domain routes (WP-B4). Omitted in auth-only unit tests. */
  guest?: GuestRouteDeps;
  /** Guest voice session routes (WP-B9). Omitted in auth-only unit tests. */
  voice?: VoiceRouteDeps;
  /** Auditor domain routes (WP-B7). Omitted in auth-only unit tests. */
  audit?: AuditRouteDeps;
  /** ClickHouse SLA & Agent Observability analytics routes (`/api/audit/analytics/sla`). */
  analytics?: AnalyticsRouteDeps;
  /** Signal ingestion route (`POST /api/signals`, staff/integration). */
  signals?: SignalRouteDeps;
  /** Guest & auditor photo evidence media routes (`/api/guest/media`, `/api/audit/media`). */
  media?: MediaRouteDeps;
  /** Per-IP limit on authenticated API routes, applied before token verification (default 300/min). */
  apiIpLimiter?: RateLimiter;
  /**
   * Local evals only: opt in to the elevated 5,000/min loopback rate-limit tier.
   * Defaults to `process.env.ALLOW_LOOPBACK_RATE_LIMIT_TIER` (false when unset/empty),
   * so 127.0.0.1 / ::1 stay at 300/min unless explicitly opted in.
   */
  allowLoopbackRateLimitTier?: boolean;
  /** Optional model health snapshot provider; marks /health degraded (503) if TRIAGE_MODEL fails. */
  getModelHealth?: () => ModelHealthSnapshot;
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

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
    const incomingId = c.req.header('x-request-id');
    const requestId = incomingId && REQUEST_ID_PATTERN.test(incomingId) ? incomingId : randomUUID();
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

  // Guard JSON API routes against oversized payload DoS (64 KiB cap).
  // Multipart photo upload (`/api/guest/media/upload`) has its own bounded cap (42 MiB for <= 5 x 8 MiB files).
  const jsonBodyLimit = bodyLimit({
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
  });
  const mediaUploadBodyLimit = bodyLimit({
    maxSize: 42 * 1024 * 1024,
    onError: (c) =>
      sendAppError(
        c,
        new AppError({
          code: 'invalid',
          messageKey: 'errors.media_file_too_large',
          status: 413,
          detail: 'Multipart photo upload exceeds maximum allowed size',
        }),
      ),
  });
  app.use('/api/*', async (c, next) => {
    if (c.req.path === '/api/guest/media/upload') {
      return mediaUploadBodyLimit(c, next);
    }
    return jsonBodyLimit(c, next);
  });

  // Health probe (returns HTTP 503 degraded when TRIAGE_MODEL startup/runtime probe failed)
  app.get('/health', (c) => {
    if (!deps.getModelHealth) {
      return c.json({ ok: true, agents: AGENT_IDS }, 200);
    }
    const models = deps.getModelHealth();
    const degraded = models.status === 'degraded';
    return c.json(
      {
        ok: !degraded,
        degraded,
        agents: AGENT_IDS,
        models,
      },
      degraded ? 503 : 200,
    );
  });

  // Passwordless OTP auth proxy routes (browser never calls GoTrue directly for codes).
  // TRUST_PROXY=true is only valid behind a reverse proxy that overwrites X-Forwarded-For.
  const getClientIp = deps.getClientIp ?? createClientIpResolver(deps.trustProxy ?? false);
  const otpRoutes = createOtpRoutes({
    authClient: deps.authClient,
    loadProfile: deps.loadProfile,
    logger,
    getClientIp,
    ...(deps.otpRequestIpLimiter ? { requestIpLimiter: deps.otpRequestIpLimiter } : {}),
    ...(deps.otpRequestEmailLimiter ? { requestEmailLimiter: deps.otpRequestEmailLimiter } : {}),
    ...(deps.otpVerifyIpLimiter ? { verifyIpLimiter: deps.otpVerifyIpLimiter } : {}),
    ...(deps.otpLockoutStore ? { lockoutStore: deps.otpLockoutStore } : {}),
    ...(deps.otpTiming ? { timing: deps.otpTiming } : {}),
    ...(deps.otpSleep ? { sleep: deps.otpSleep } : {}),
    ...(deps.otpResendCooldownMs !== undefined ? { resendCooldownMs: deps.otpResendCooldownMs } : {}),
    ...(deps.otpNow ? { now: deps.otpNow } : {}),
  });
  app.route('/api/auth/otp', otpRoutes);

  // Per-IP limit BEFORE token verification, so floods never reach GoTrue (security review I7).
  // Default is 300/min for all source addresses (including 127.0.0.1 / ::1 behind a same-host proxy).
  // The elevated 5,000/min loopback tier is opt-in only via ALLOW_LOOPBACK_RATE_LIMIT_TIER (local evals).
  const allowLoopbackTier =
    deps.allowLoopbackRateLimitTier ??
    (process.env['ALLOW_LOOPBACK_RATE_LIMIT_TIER'] === 'true' ||
      process.env['ALLOW_LOOPBACK_RATE_LIMIT_TIER'] === '1');
  const apiIpLimiter = deps.apiIpLimiter ?? new RateLimiter({ maxRequests: 300, windowMs: 60_000 });
  const loopbackIpLimiter =
    deps.apiIpLimiter ??
    (allowLoopbackTier ? new RateLimiter({ maxRequests: 5_000, windowMs: 60_000 }) : apiIpLimiter);
  const ipLimit: MiddlewareHandler = async (c, next) => {
    const clientIp = requireClientIp(getClientIp, c);
    const isLoopback = clientIp === '127.0.0.1' || clientIp === '::1' || clientIp === '::ffff:127.0.0.1';
    const limiter = isLoopback && allowLoopbackTier ? loopbackIpLimiter : apiIpLimiter;
    const result = limiter.consume(`api_ip:${clientIp}`);
    if (!result.allowed) {
      throw new AppError({
        code: 'rate_limited',
        messageKey: 'errors.rate_limited',
        retryAfterSeconds: result.retryAfterSeconds,
        headers: { 'Retry-After': String(result.retryAfterSeconds) },
      });
    }
    await next();
  };
  app.use('/api/me', ipLimit);
  app.use('/api/guest/*', ipLimit);
  app.use('/api/audit/*', ipLimit);
  app.use('/api/signals', ipLimit);
  app.use('/api/signals/*', ipLimit);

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
  app.use('/api/signals', authMiddleware, requireRole('auditor', 'admin'));
  app.use('/api/signals/*', authMiddleware, requireRole('auditor', 'admin'));

  if (deps.guest) {
    app.route('/api/guest', createGuestRoutes(deps.guest));
  }
  if (deps.voice) {
    app.route('/api/guest', createVoiceRoutes(deps.voice));
  }
  if (deps.media) {
    app.route('/api/guest/media', createGuestMediaRoutes(deps.media));
    app.route('/api/audit/media', createAuditMediaRoutes(deps.media));
  }
  if (deps.audit) {
    app.route('/api/audit', createAuditRoutes(deps.audit));
  }
  if (deps.analytics) {
    app.route('/api/audit', createAnalyticsRoutes(deps.analytics));
  }
  const signalDeps =
    deps.signals ??
    (deps.audit
      ? { sql: deps.audit.sql, toolExecutor: deps.audit.toolExecutor, logger }
      : undefined);
  if (signalDeps) {
    app.route('/api/signals', createSignalRoutes(signalDeps));
  }

  // Uniform error & 404 responses (ApiError contract, never leaks stack traces)
  app.notFound((c) => handleNotFound(c));
  app.onError((err, c) => handleError(err, c, logger));

  return app;
}
