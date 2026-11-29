/**
 * HTTP routes for guest photo evidence upload & short-lived signed URL reads.
 *
 * Guest routes (mounted under `/api/guest/media`, behind `requireAuth` + `requireRole('guest')`):
 * - `POST /api/guest/media/uploads`                  -> create signed upload URL (idempotent)
 * - `POST /api/guest/media/uploads/:attachmentId/finalize` -> validate magic bytes, strip EXIF, sha256, record evidence
 * - `POST /api/guest/media/upload`                   -> multipart upload (<= 5 files, <= 8 MiB each)
 * - `GET  /api/guest/media/:attachmentId/url`        -> short-lived signed read URL (own objects only)
 * - `GET  /api/guest/media/cases/:caseId`            -> list own case photos with signed URLs
 *
 * Auditor routes (mounted under `/api/audit/media`, behind `requireAuth` + `requireRole('auditor', 'admin')`):
 * - `GET  /api/audit/media/:attachmentId/url`        -> short-lived signed read URL (own org)
 */
import { IdempotencyKey, Uuid } from '@arbio/contracts';
import { Hono, type Context } from 'hono';
import type { AppVariables } from '../app.js';
import type { DatabaseSql } from '../db.js';
import { AppError } from '../errors.js';
import { RateLimiter, rateLimitByUser } from '../rate-limit.js';
import {
  CreateMediaUploadRequest,
  CreateMediaUploadResponse,
  DEFAULT_MAX_IN_FLIGHT_UPLOADS_PER_USER,
  FinalizeMediaUploadResponse,
  GuestCaseMediaListResponse,
  MAX_MULTIPART_UPLOAD_BYTES,
  MAX_PHOTO_BYTES,
  MAX_PHOTOS_PER_TARGET,
  MediaSignedUrlResponse,
  MediaTargetType,
  MultipartUploadResponse,
} from './schemas.js';
import {
  createSignedMediaUpload,
  finalizeMediaUpload,
  issueAuditorMediaReadUrl,
  issueGuestMediaReadUrl,
  listGuestCaseMedia,
  uploadMultipartMedia,
} from './service.js';
import type { MediaStorageAdapter } from './storage.js';

export interface MediaRouteDeps {
  sql: DatabaseSql;
  storage: MediaStorageAdapter;
  /** Per-user upload rate limiter (default 20 req/min). */
  uploadLimiter?: RateLimiter;
  /** Maximum Content-Length accepted for direct multipart upload before buffering (default 42 MiB). */
  maxMultipartBytes?: number;
  /** Maximum concurrent in-flight multipart uploads per user (default 2). */
  maxInFlightUploadsPerUser?: number;
  /** Default signed read URL TTL in seconds (default 300s). */
  signedUrlTtlSeconds?: number;
  /** Optional callback after case photo evidence is queued in outbox. */
  onCaseMediaQueued?: (organizationId: string, caseId: string) => void;
}

type MediaContext = Context<{ Variables: AppVariables }>;

const notFound = (): AppError =>
  new AppError({ code: 'not_found', messageKey: 'errors.not_found' });

function pathUuid(c: MediaContext, name: string): string {
  const parsed = Uuid.safeParse(c.req.param(name));
  if (!parsed.success) throw notFound();
  return parsed.data;
}

function guestScopeOf(c: MediaContext) {
  const { session } = c.get('auth');
  return { organizationId: session.organizationId, userId: session.userId };
}

export function createGuestMediaRoutes(deps: MediaRouteDeps): Hono<{ Variables: AppVariables }> {
  const routes = new Hono<{ Variables: AppVariables }>();
  const maxMultipartBytes = deps.maxMultipartBytes ?? MAX_MULTIPART_UPLOAD_BYTES;
  const maxInFlightUploadsPerUser =
    deps.maxInFlightUploadsPerUser ?? DEFAULT_MAX_IN_FLIGHT_UPLOADS_PER_USER;
  const inFlightUploadsByUser = new Map<string, number>();
  const uploadLimit = rateLimitByUser({
    limiter: deps.uploadLimiter ?? new RateLimiter({ maxRequests: 20, windowMs: 60_000 }),
    keyPrefix: 'guest-media-upload',
  });

  // 1. Create signed upload URL (JSON)
  routes.post('/uploads', uploadLimit, async (c) => {
    const body = CreateMediaUploadRequest.parse(await c.req.json());
    const result = await createSignedMediaUpload({
      sql: deps.sql,
      storage: deps.storage,
      scope: guestScopeOf(c),
      input: body,
    });
    return c.json(CreateMediaUploadResponse.parse(result), result.replayed ? 200 : 201);
  });

  // 2. Finalize signed upload (magic-byte sniffing, EXIF/GPS strip, sha256, evidence row + event)
  routes.post('/uploads/:attachmentId/finalize', uploadLimit, async (c) => {
    const attachmentId = pathUuid(c, 'attachmentId');
    const result = await finalizeMediaUpload({
      sql: deps.sql,
      storage: deps.storage,
      scope: guestScopeOf(c),
      attachmentId,
      onCaseMediaQueued: deps.onCaseMediaQueued,
    });
    return c.json(FinalizeMediaUploadResponse.parse(result), 200);
  });

  // 3. Direct multipart upload (<= 5 files, <= 8 MiB each)
  routes.post('/upload', uploadLimit, async (c) => {
    const contentType = c.req.header('content-type') ?? '';
    if (!contentType.toLowerCase().includes('multipart/form-data')) {
      throw new AppError({
        code: 'invalid',
        messageKey: 'errors.invalid',
        detail: 'Expected multipart/form-data payload',
      });
    }

    // Reject oversized payloads BEFORE buffering multipart form data into memory.
    const rawContentLength = c.req.header('content-length');
    if (rawContentLength !== undefined) {
      const contentLength = Number(rawContentLength);
      if (!Number.isFinite(contentLength) || contentLength < 0) {
        throw new AppError({
          code: 'invalid',
          messageKey: 'errors.invalid',
          detail: 'Invalid Content-Length header',
        });
      }
      if (contentLength > maxMultipartBytes) {
        throw new AppError({
          code: 'invalid',
          messageKey: 'errors.media_file_too_large',
          status: 413,
          detail: `Multipart photo upload exceeds maximum allowed size of ${maxMultipartBytes} bytes`,
        });
      }
    }

    // Bound concurrent in-flight multipart uploads per user before buffering.
    const scope = guestScopeOf(c);
    const inFlight = inFlightUploadsByUser.get(scope.userId) ?? 0;
    if (inFlight >= maxInFlightUploadsPerUser) {
      throw new AppError({
        code: 'rate_limited',
        messageKey: 'errors.media_upload_in_flight_limit',
        status: 429,
        detail: `Maximum ${maxInFlightUploadsPerUser} concurrent photo uploads in flight per user`,
      });
    }
    inFlightUploadsByUser.set(scope.userId, inFlight + 1);

    try {
      const form = await c.req.formData();
      const targetType = MediaTargetType.parse(form.get('targetType'));
      const targetId = Uuid.parse(form.get('targetId'));
      const rawMsgId = form.get('messageId');
      const messageId =
        typeof rawMsgId === 'string' && rawMsgId.trim().length > 0
          ? Uuid.parse(rawMsgId.trim())
          : null;
      const clientUploadId = IdempotencyKey.parse(form.get('clientUploadId'));

      const rawEntries = [
        ...form.getAll('photos'),
        ...form.getAll('files'),
        ...form.getAll('file'),
      ];
      const fileEntries = rawEntries.filter((entry): entry is File => entry instanceof File);

      if (fileEntries.length === 0) {
        throw new AppError({
          code: 'invalid',
          messageKey: 'errors.media_empty_file',
          detail: 'No photo files found in multipart field "photos", "files", or "file"',
        });
      }
      if (fileEntries.length > MAX_PHOTOS_PER_TARGET) {
        throw new AppError({
          code: 'invalid',
          messageKey: 'errors.media_too_many_files',
          detail: `Maximum ${MAX_PHOTOS_PER_TARGET} photos allowed per upload`,
        });
      }

      const files: Array<{ bytes: Uint8Array }> = [];
      for (const file of fileEntries) {
        if (file.size > MAX_PHOTO_BYTES) {
          throw new AppError({
            code: 'invalid',
            messageKey: 'errors.media_file_too_large',
            status: 413,
            detail: `File exceeds maximum allowed size of ${MAX_PHOTO_BYTES} bytes`,
          });
        }
        const ab = await file.arrayBuffer();
        files.push({ bytes: new Uint8Array(ab) });
      }

      const result = await uploadMultipartMedia({
        sql: deps.sql,
        storage: deps.storage,
        scope,
        targetType,
        targetId,
        messageId,
        clientUploadId,
        files,
        onCaseMediaQueued: deps.onCaseMediaQueued,
      });
      return c.json(MultipartUploadResponse.parse(result), result.replayed ? 200 : 201);
    } finally {
      const next = (inFlightUploadsByUser.get(scope.userId) ?? 1) - 1;
      if (next <= 0) {
        inFlightUploadsByUser.delete(scope.userId);
      } else {
        inFlightUploadsByUser.set(scope.userId, next);
      }
    }
  });

  // 4. Short-lived signed read URL (guest's OWN attachment only; foreign guest => 404)
  routes.get('/:attachmentId/url', async (c) => {
    const attachmentId = pathUuid(c, 'attachmentId');
    const signed = await issueGuestMediaReadUrl({
      sql: deps.sql,
      storage: deps.storage,
      scope: guestScopeOf(c),
      attachmentId,
      ttlSeconds: deps.signedUrlTtlSeconds,
    });
    return c.json(MediaSignedUrlResponse.parse(signed), 200);
  });

  // 5. List guest's own photos for an owned case (short-lived signed URLs, no internal observations)
  routes.get('/cases/:caseId', async (c) => {
    const caseId = pathUuid(c, 'caseId');
    const photos = await listGuestCaseMedia({
      sql: deps.sql,
      storage: deps.storage,
      scope: guestScopeOf(c),
      caseId,
      ttlSeconds: deps.signedUrlTtlSeconds,
    });
    if (photos === null) throw notFound();
    return c.json(GuestCaseMediaListResponse.parse({ caseId, photos }), 200);
  });

  return routes;
}

export function createAuditMediaRoutes(deps: MediaRouteDeps): Hono<{ Variables: AppVariables }> {
  const routes = new Hono<{ Variables: AppVariables }>();

  // Staff of the organization can obtain a short-lived signed read URL for any attachment in their org
  routes.get('/:attachmentId/url', async (c) => {
    const attachmentId = pathUuid(c, 'attachmentId');
    const { session } = c.get('auth');
    const signed = await issueAuditorMediaReadUrl({
      sql: deps.sql,
      storage: deps.storage,
      scope: { organizationId: session.organizationId, userId: session.userId },
      attachmentId,
      ttlSeconds: deps.signedUrlTtlSeconds,
    });
    return c.json(MediaSignedUrlResponse.parse(signed), 200);
  });

  return routes;
}
