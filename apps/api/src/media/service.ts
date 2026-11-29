/**
 * Transactional guest photo media service:
 * - Signed upload URL creation (idempotent by clientUploadId, ownership & count enforced)
 * - Upload finalization (verifies object exists, sniffs magic bytes, strips EXIF/GPS, computes
 *   sha256, re-uploads sanitized object, writes `media_attachments` + `evidence` + guest-visible
 *   "photos received" event + `media_vision_analysis` outbox job)
 * - Direct multipart upload (<= 5 files, <= 8 MiB each, same magic-byte + EXIF stripping pipeline)
 * - Short-lived signed read URL issuance (guest: own objects only; staff: own org)
 * - Intake -> Case linkage on `submit_guest_intake`
 * - Batch Gemini Vision analysis (`analyzePendingCasePhotos`) storing observations with mandatory
 *   provenance (`source: 'guest_photo'`, `observedBy: 'model'`, `verifiedFact: false`), emitting
 *   an internal `evidence.recorded` event, and queuing re-triage if photos escalate!
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Evidence } from '@arbio/contracts';
import type postgres from 'postgres';
import type { DatabaseSql } from '../db.js';
import { AppError } from '../errors.js';
import type { Logger } from '../logger.js';
import type { VisionAnalyzer } from './analyze.js';
import { evaluatePhotoTriageEscalation } from './decisions.js';
import {
  DEFAULT_SIGNED_URL_TTL_SECONDS,
  MAX_PHOTO_BYTES,
  MAX_PHOTOS_PER_TARGET,
  SIGNED_UPLOAD_URL_TTL_SECONDS,
  type AllowedPhotoMime,
  type CreateMediaUploadRequest,
  type CreateMediaUploadResponse,
  type FinalizeMediaUploadResponse,
  type GuestCaseMediaItem,
  type GuestPhotoSummary,
  type MediaSignedUrlResponse,
  type MediaTargetType,
  type MultipartUploadResponse,
  type PhotoVisionObservation,
} from './schemas.js';
import type { MediaStorageAdapter } from './storage.js';
import {
  assertBatchCountWithinLimit,
  buildCanonicalStoragePath,
  MediaValidationError,
  validateAndSanitizePhoto,
} from './validation.js';

export const MEDIA_VISION_OUTBOX_DESTINATION = 'media_vision_analysis';
export const STALE_PENDING_UPLOAD_MAX_AGE_MS = 60 * 60 * 1000; // 1 hour

/** Escapes SQL LIKE wildcards (`\`, `%`, `_`) so caller-supplied prefixes match literally. */
export function escapeSqlLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

type Queryable = postgres.Sql | postgres.TransactionSql;

export interface GuestMediaScope {
  organizationId: string;
  userId: string;
}

export interface StaffMediaScope {
  organizationId: string;
  userId: string;
}

interface RawMediaAttachmentRow {
  id: string;
  organization_id: string;
  uploader_user_id: string;
  intake_id: string | null;
  case_id: string | null;
  message_id: string | null;
  evidence_id: string | null;
  client_upload_id: string;
  storage_path: string;
  status: 'pending_upload' | 'finalized' | 'analyzed' | 'rejected' | 'analysis_failed';
  detected_mime: AllowedPhotoMime | null;
  byte_size: number | null;
  sha256: string | null;
  exif_stripped: boolean;
  created_at: Date;
}

const notFound = (): AppError =>
  new AppError({ code: 'not_found', messageKey: 'errors.not_found' });

function mapValidationError(err: unknown): never {
  if (err instanceof MediaValidationError) {
    throw new AppError({
      code: 'invalid',
      messageKey: `errors.media_${err.code}`,
      detail: err.message,
      status: err.code === 'file_too_large' ? 413 : 400,
    });
  }
  throw err;
}

async function inTx<T>(
  sql: DatabaseSql,
  fn: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  const result = await sql.begin(async (tx) => {
    await tx`set local lock_timeout = '3s'`;
    await tx`set local statement_timeout = '15s'`;
    return fn(tx);
  });
  return result as T;
}

function toGuestPhotoSummary(row: RawMediaAttachmentRow): GuestPhotoSummary {
  const targetType: MediaTargetType = row.case_id ? 'case' : 'intake';
  const targetId = row.case_id ?? row.intake_id;
  if (!targetId || !row.detected_mime || !row.byte_size || !row.sha256 || !row.exif_stripped) {
    throw new AppError({ code: 'internal', messageKey: 'errors.internal' });
  }
  const status =
    row.status === 'analyzed' || row.status === 'analysis_failed' ? row.status : 'finalized';
  return {
    attachmentId: row.id,
    targetType,
    targetId,
    messageId: row.message_id,
    status,
    mimeType: row.detected_mime,
    byteSize: Number(row.byte_size),
    sha256: row.sha256,
    exifStripped: true,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

async function verifyGuestTargetOwnership(
  tx: Queryable,
  scope: GuestMediaScope,
  targetType: MediaTargetType,
  targetId: string,
  messageId?: string | null,
  options?: { forUpdate?: boolean },
): Promise<{
  conversationId: string | null;
  caseVersion: number | null;
  existingCount: number;
}> {
  const lockRow = options?.forUpdate === true;
  if (targetType === 'intake') {
    const intakeRows = lockRow
      ? await tx<{ id: string; status: string }[]>`
          select id, status
          from public.guest_intakes
          where id = ${targetId}::uuid
            and organization_id = ${scope.organizationId}::uuid
            and customer_user_id = ${scope.userId}::uuid
          limit 1
          for update
        `
      : await tx<{ id: string; status: string }[]>`
          select id, status
          from public.guest_intakes
          where id = ${targetId}::uuid
            and organization_id = ${scope.organizationId}::uuid
            and customer_user_id = ${scope.userId}::uuid
          limit 1
        `;
    if (!intakeRows[0]) throw notFound();
    if (intakeRows[0].status === 'submitted') {
      throw new AppError({
        code: 'conflict',
        messageKey: 'errors.intake_already_submitted',
        detail: 'Cannot attach new photos to an already submitted intake; attach to the case instead',
      });
    }
    if (messageId) {
      throw new AppError({
        code: 'invalid',
        messageKey: 'errors.invalid',
        detail: 'messageId can only be provided when targetType is case',
      });
    }
    const countRows = await tx<{ cnt: string }[]>`
      select count(*)::text as cnt
      from public.media_attachments
      where organization_id = ${scope.organizationId}::uuid
        and intake_id = ${targetId}::uuid
        and status in ('pending_upload', 'finalized', 'analyzed', 'analysis_failed')
    `;
    return {
      conversationId: null,
      caseVersion: null,
      existingCount: Number(countRows[0]?.cnt ?? 0),
    };
  }

  // targetType === 'case' (lock ONLY `cases` with `for update of c`, preserving lock order)
  const caseRows = lockRow
    ? await tx<{ id: string; conversation_id: string; version: number }[]>`
        select c.id, c.conversation_id, c.version
        from public.cases c
        join public.conversations v
          on v.id = c.conversation_id and v.organization_id = c.organization_id
        where c.id = ${targetId}::uuid
          and c.organization_id = ${scope.organizationId}::uuid
          and v.customer_user_id = ${scope.userId}::uuid
        limit 1
        for update of c
      `
    : await tx<{ id: string; conversation_id: string; version: number }[]>`
        select c.id, c.conversation_id, c.version
        from public.cases c
        join public.conversations v
          on v.id = c.conversation_id and v.organization_id = c.organization_id
        where c.id = ${targetId}::uuid
          and c.organization_id = ${scope.organizationId}::uuid
          and v.customer_user_id = ${scope.userId}::uuid
        limit 1
      `;
  const ownedCase = caseRows[0];
  if (!ownedCase) throw notFound();

  if (messageId) {
    const msgRows = await tx<{ id: string }[]>`
      select id
      from public.messages
      where id = ${messageId}::uuid
        and organization_id = ${scope.organizationId}::uuid
        and conversation_id = ${ownedCase.conversation_id}::uuid
        and author_user_id = ${scope.userId}::uuid
      limit 1
    `;
    if (!msgRows[0]) throw notFound();
  }

  const countRows = await tx<{ cnt: string }[]>`
    select count(*)::text as cnt
    from public.media_attachments
    where organization_id = ${scope.organizationId}::uuid
      and case_id = ${targetId}::uuid
      and status in ('pending_upload', 'finalized', 'analyzed', 'analysis_failed')
  `;
  return {
    conversationId: ownedCase.conversation_id,
    caseVersion: Number(ownedCase.version),
    existingCount: Number(countRows[0]?.cnt ?? 0),
  };
}

async function createPhotoEvidenceAndQueueAnalysis(
  tx: postgres.TransactionSql,
  params: {
    organizationId: string;
    userId: string;
    caseId: string;
    conversationId: string;
    caseVersion: number;
    attachments: ReadonlyArray<{
      id: string;
      storagePath: string;
      mimeType: AllowedPhotoMime;
      byteSize: number;
      sha256: string;
    }>;
  },
): Promise<string[]> {
  if (params.attachments.length === 0) return [];

  const evidenceIds: string[] = [];
  const attachmentIds: string[] = [];

  for (const att of params.attachments) {
    const evRows = await tx<{ id: string }[]>`
      insert into public.evidence (
        organization_id, case_id, kind, source, summary, storage_path, data, guest_visible
      )
      values (
        ${params.organizationId}::uuid,
        ${params.caseId}::uuid,
        'photo',
        ${tx.json({ type: 'guest', userId: params.userId })},
        'Guest uploaded photo evidence (pending visual analysis)',
        ${att.storagePath},
        ${tx.json({
          source: 'guest_photo',
          observedBy: 'guest',
          verifiedFact: false,
          attachmentId: att.id,
          sha256: att.sha256,
          mimeType: att.mimeType,
          byteSize: att.byteSize,
          exifStripped: true,
          analysisStatus: 'pending',
        })},
        false
      )
      returning id
    `;
    const evId = evRows[0]?.id;
    if (!evId) {
      throw new AppError({ code: 'internal', messageKey: 'errors.internal' });
    }
    evidenceIds.push(evId);
    attachmentIds.push(att.id);

    await tx`
      update public.media_attachments
      set evidence_id = ${evId}::uuid
      where id = ${att.id}::uuid
        and organization_id = ${params.organizationId}::uuid
    `;
  }

  // Emit guest-visible update "photos received" (using contract GUEST_VISIBLE_EVENT_TYPES event)
  const guestActor = tx.json({ type: 'user', userId: params.userId, role: 'guest' });
  await tx`
    insert into public.action_events (
      organization_id, conversation_id, case_id, actor, type, target_ref, status,
      public_summary, payload, case_version
    )
    values (
      ${params.organizationId}::uuid,
      ${params.conversationId}::uuid,
      ${params.caseId}::uuid,
      ${guestActor},
      'case.status_changed',
      ${`case:${params.caseId}`},
      'ok',
      ${tx.json({
        key: 'guest.updates.photos_received',
        params: { count: attachmentIds.length },
      })},
      ${tx.json({
        kind: 'photos_received',
        count: attachmentIds.length,
        attachmentIds,
        evidenceIds,
      })},
      ${params.caseVersion}
    )
  `;

  // Enqueue vision analysis batch via existing outbox pattern
  const batchHash = createHash('sha256')
    .update([...attachmentIds].sort().join(','))
    .digest('hex')
    .slice(0, 24);
  await tx`
    insert into public.outbox_messages (
      organization_id, case_id, destination, dedupe_key, payload
    )
    values (
      ${params.organizationId}::uuid,
      ${params.caseId}::uuid,
      ${MEDIA_VISION_OUTBOX_DESTINATION},
      ${`media-analyze:${params.caseId}:${batchHash}`},
      ${tx.json({
        kind: 'analyze_case_photos',
        caseId: params.caseId,
        attachmentIds,
      })}
    )
    on conflict (organization_id, dedupe_key) do nothing
  `;

  return evidenceIds;
}

/**
 * Step 1 of signed-URL upload flow: creates a pending `media_attachments` record and returns a
 * short-lived signed upload URL for `guest-evidence`. Idempotent by `clientUploadId`.
 */
export async function createSignedMediaUpload(params: {
  sql: DatabaseSql;
  storage: MediaStorageAdapter;
  scope: GuestMediaScope;
  input: CreateMediaUploadRequest;
}): Promise<CreateMediaUploadResponse> {
  const { sql, storage, scope, input } = params;

  const prepared = await inTx(sql, async (tx) => {
    // Check idempotent replay first
    const existingRows = await tx<RawMediaAttachmentRow[]>`
      select
        id, organization_id, uploader_user_id, intake_id, case_id, message_id, evidence_id,
        client_upload_id, storage_path, status, detected_mime, byte_size, sha256,
        exif_stripped, created_at
      from public.media_attachments
      where organization_id = ${scope.organizationId}::uuid
        and uploader_user_id = ${scope.userId}::uuid
        and client_upload_id = ${input.clientUploadId}
      limit 1
    `;
    const prior = existingRows[0];
    if (prior) {
      const matchesTarget =
        (input.targetType === 'intake' && prior.intake_id === input.targetId) ||
        (input.targetType === 'case' && prior.case_id === input.targetId);
      if (!matchesTarget) {
        throw new AppError({
          code: 'conflict',
          messageKey: 'errors.conflict',
          detail: 'clientUploadId reused for a different intake or case',
        });
      }
      return { row: prior, replayed: true };
    }

    // Lock target row (`for update`) so parallel uploads serialize on the 5-photo count check + insert
    const { existingCount } = await verifyGuestTargetOwnership(
      tx,
      scope,
      input.targetType,
      input.targetId,
      input.messageId,
      { forUpdate: true },
    );

    try {
      assertBatchCountWithinLimit(existingCount, 1);
    } catch (err) {
      mapValidationError(err);
    }

    const attachmentId = randomUUID();
    const storagePath = buildCanonicalStoragePath({
      organizationId: scope.organizationId,
      targetType: input.targetType,
      targetId: input.targetId,
      attachmentId,
      extension: 'bin',
    });

    const inserted = await tx<RawMediaAttachmentRow[]>`
      insert into public.media_attachments (
        id, organization_id, uploader_user_id, intake_id, case_id, message_id,
        client_upload_id, storage_bucket, storage_path, status
      )
      values (
        ${attachmentId}::uuid,
        ${scope.organizationId}::uuid,
        ${scope.userId}::uuid,
        ${input.targetType === 'intake' ? input.targetId : null}::uuid,
        ${input.targetType === 'case' ? input.targetId : null}::uuid,
        ${input.messageId ?? null}::uuid,
        ${input.clientUploadId},
        ${storage.bucket},
        ${storagePath},
        'pending_upload'
      )
      returning
        id, organization_id, uploader_user_id, intake_id, case_id, message_id, evidence_id,
        client_upload_id, storage_path, status, detected_mime, byte_size, sha256,
        exif_stripped, created_at
    `;
    const row = inserted[0];
    if (!row) throw new AppError({ code: 'internal', messageKey: 'errors.internal' });
    return { row, replayed: false };
  });

  const signed = await storage.createSignedUploadUrl(prepared.row.storage_path);
  return {
    attachmentId: prepared.row.id,
    storagePath: prepared.row.storage_path,
    uploadUrl: signed.uploadUrl,
    token: signed.token,
    expiresInSeconds: signed.expiresInSeconds,
    status: prepared.row.status,
    replayed: prepared.replayed,
  };
}

/**
 * Step 2 of signed-URL upload flow:
 * - Verifies ownership + object existence in `guest-evidence`
 * - Sniffs real MIME by magic bytes (JPEG/PNG/WebP/HEIC only; rejects SVG/PDF/spoofed files)
 * - Strips EXIF/GPS/XMP/IPTC metadata and re-uploads sanitized object under canonical extension
 * - Computes sha256 and persists finalized row + `evidence` + guest-visible update + outbox
 */
export async function finalizeMediaUpload(params: {
  sql: DatabaseSql;
  storage: MediaStorageAdapter;
  scope: GuestMediaScope;
  attachmentId: string;
  onCaseMediaQueued?: (organizationId: string, caseId: string) => void;
  /** Maximum lifetime of a signed upload URL before finalization is rejected (default 600s / 10 min). */
  maxUploadAgeSeconds?: number;
  now?: () => number;
}): Promise<FinalizeMediaUploadResponse> {
  const { sql, storage, scope, attachmentId } = params;
  const maxUploadAgeMs = (params.maxUploadAgeSeconds ?? SIGNED_UPLOAD_URL_TTL_SECONDS) * 1000;
  const nowMs = params.now ?? (() => Date.now());

  const rows = await sql<RawMediaAttachmentRow[]>`
    select
      id, organization_id, uploader_user_id, intake_id, case_id, message_id, evidence_id,
      client_upload_id, storage_path, status, detected_mime, byte_size, sha256,
      exif_stripped, created_at
    from public.media_attachments
    where id = ${attachmentId}::uuid
      and organization_id = ${scope.organizationId}::uuid
      and uploader_user_id = ${scope.userId}::uuid
    limit 1
  `;
  const row = rows[0];
  if (!row) throw notFound();

  if (row.status === 'finalized' || row.status === 'analyzed' || row.status === 'analysis_failed') {
    return {
      attachment: toGuestPhotoSummary(row),
      evidenceId: row.evidence_id,
      replayed: true,
    };
  }
  if (row.status === 'rejected') {
    throw new AppError({
      code: 'invalid',
      messageKey: 'errors.media_unsupported_mime',
      detail: 'Attachment was previously rejected during validation',
    });
  }

  const createdMs = new Date(row.created_at).getTime();
  if (Number.isFinite(createdMs) && nowMs() - createdMs > maxUploadAgeMs) {
    await storage.deleteObject(row.storage_path).catch(() => undefined);
    await sql`
      update public.media_attachments
      set status = 'rejected'
      where id = ${row.id}::uuid
        and organization_id = ${scope.organizationId}::uuid
        and status = 'pending_upload'
    `;
    throw new AppError({
      code: 'invalid',
      messageKey: 'errors.media_upload_expired',
      status: 410,
      detail: 'Signed upload URL has expired; request a new upload URL',
    });
  }

  const rawBytes = await storage.downloadObject(row.storage_path);
  if (!rawBytes) {
    throw new AppError({
      code: 'invalid',
      messageKey: 'errors.media_object_missing',
      detail: 'Uploaded file object was not found in storage; upload before finalizing',
    });
  }

  let validated;
  try {
    validated = validateAndSanitizePhoto(rawBytes);
  } catch (err) {
    // Reject & scrub invalid/spoofed object from storage immediately
    await storage.deleteObject(row.storage_path).catch(() => undefined);
    await sql`
      update public.media_attachments
      set status = 'rejected'
      where id = ${row.id}::uuid
        and organization_id = ${scope.organizationId}::uuid
    `;
    mapValidationError(err);
  }

  const targetType: MediaTargetType = row.case_id ? 'case' : 'intake';
  const targetId = (row.case_id ?? row.intake_id)!;
  const canonicalPath = buildCanonicalStoragePath({
    organizationId: scope.organizationId,
    targetType,
    targetId,
    attachmentId: row.id,
    extension: validated.extension,
  });

  // Persist sanitized (EXIF/GPS-stripped) bytes under canonical sniffed extension
  await storage.uploadObject(canonicalPath, validated.sanitizedBytes, validated.mimeType);
  if (canonicalPath !== row.storage_path) {
    await storage.deleteObject(row.storage_path).catch(() => undefined);
  }

  const committed = await inTx(sql, async (tx) => {
    const lockedRows = await tx<RawMediaAttachmentRow[]>`
      select
        id, organization_id, uploader_user_id, intake_id, case_id, message_id, evidence_id,
        client_upload_id, storage_path, status, detected_mime, byte_size, sha256,
        exif_stripped, created_at
      from public.media_attachments
      where id = ${row.id}::uuid
        and organization_id = ${scope.organizationId}::uuid
        and uploader_user_id = ${scope.userId}::uuid
      for update
    `;
    const locked = lockedRows[0];
    if (!locked) throw notFound();
    if (locked.status === 'finalized' || locked.status === 'analyzed') {
      return { row: locked, evidenceId: locked.evidence_id, replayed: true };
    }

    const updatedRows = await tx<RawMediaAttachmentRow[]>`
      update public.media_attachments
      set status = 'finalized',
          storage_path = ${canonicalPath},
          detected_mime = ${validated.mimeType},
          byte_size = ${validated.byteSize},
          sha256 = ${validated.sha256},
          exif_stripped = true
      where id = ${locked.id}::uuid
        and organization_id = ${scope.organizationId}::uuid
      returning
        id, organization_id, uploader_user_id, intake_id, case_id, message_id, evidence_id,
        client_upload_id, storage_path, status, detected_mime, byte_size, sha256,
        exif_stripped, created_at
    `;
    const updated = updatedRows[0]!;

    let evidenceId: string | null = null;
    if (updated.case_id) {
      const caseMeta = await tx<{ conversation_id: string; version: number }[]>`
        select conversation_id, version
        from public.cases
        where id = ${updated.case_id}::uuid
          and organization_id = ${scope.organizationId}::uuid
        limit 1
      `;
      const meta = caseMeta[0];
      if (meta) {
        const ids = await createPhotoEvidenceAndQueueAnalysis(tx, {
          organizationId: scope.organizationId,
          userId: scope.userId,
          caseId: updated.case_id,
          conversationId: meta.conversation_id,
          caseVersion: Number(meta.version),
          attachments: [
            {
              id: updated.id,
              storagePath: canonicalPath,
              mimeType: validated.mimeType,
              byteSize: validated.byteSize,
              sha256: validated.sha256,
            },
          ],
        });
        evidenceId = ids[0] ?? null;
      }
    }

    return { row: updated, evidenceId, replayed: false };
  });

  if (!committed.replayed && committed.row.case_id && params.onCaseMediaQueued) {
    params.onCaseMediaQueued(scope.organizationId, committed.row.case_id);
  }

  return {
    attachment: toGuestPhotoSummary(committed.row),
    evidenceId: committed.evidenceId,
    replayed: committed.replayed,
  };
}

/**
 * Direct multipart upload (<= 5 files, <= 8 MiB each).
 * Validates magic bytes, strips EXIF/GPS, computes sha256, uploads sanitized files to private
 * bucket `guest-evidence`, and atomically records `media_attachments` + `evidence` + event + outbox.
 */
export async function uploadMultipartMedia(params: {
  sql: DatabaseSql;
  storage: MediaStorageAdapter;
  scope: GuestMediaScope;
  targetType: MediaTargetType;
  targetId: string;
  messageId?: string | null;
  clientUploadId: string;
  files: ReadonlyArray<{ bytes: Uint8Array }>;
  onCaseMediaQueued?: (organizationId: string, caseId: string) => void;
}): Promise<MultipartUploadResponse> {
  const { sql, storage, scope, targetType, targetId, messageId, clientUploadId, files } = params;

  if (files.length === 0) {
    throw new AppError({
      code: 'invalid',
      messageKey: 'errors.media_empty_file',
      detail: 'At least one photo file is required',
    });
  }
  if (files.length > MAX_PHOTOS_PER_TARGET) {
    throw new AppError({
      code: 'invalid',
      messageKey: 'errors.media_too_many_files',
      detail: `At most ${MAX_PHOTOS_PER_TARGET} photos can be uploaded per request`,
    });
  }

  // Idempotent replay check before doing any validation/storage work
  const priorRows = await sql<RawMediaAttachmentRow[]>`
    select
      id, organization_id, uploader_user_id, intake_id, case_id, message_id, evidence_id,
      client_upload_id, storage_path, status, detected_mime, byte_size, sha256,
      exif_stripped, created_at
    from public.media_attachments
    where organization_id = ${scope.organizationId}::uuid
      and uploader_user_id = ${scope.userId}::uuid
      and (
        client_upload_id = ${clientUploadId}
        or client_upload_id like ${`${escapeSqlLikePattern(clientUploadId)}:%`} escape '\\'
      )
      and status in ('finalized', 'analyzed', 'analysis_failed')
    order by client_upload_id asc
  `;
  if (priorRows.length > 0) {
    const matchesTarget = priorRows.every(
      (r) =>
        (targetType === 'intake' && r.intake_id === targetId) ||
        (targetType === 'case' && r.case_id === targetId),
    );
    if (!matchesTarget) {
      throw new AppError({
        code: 'conflict',
        messageKey: 'errors.conflict',
        detail: 'clientUploadId reused for a different intake or case',
      });
    }
    return {
      attachments: priorRows.map(toGuestPhotoSummary),
      evidenceIds: priorRows.map((r) => r.evidence_id).filter((id): id is string => Boolean(id)),
      replayed: true,
    };
  }

  // Verify ownership & count limit before uploading to storage
  const preCheck = await verifyGuestTargetOwnership(sql, scope, targetType, targetId, messageId);
  try {
    assertBatchCountWithinLimit(preCheck.existingCount, files.length);
  } catch (err) {
    mapValidationError(err);
  }

  // Validate magic bytes & strip EXIF/GPS for every file BEFORE touching storage or DB
  const sanitizedBatch = files.map((f, idx) => {
    if (f.bytes.length > MAX_PHOTO_BYTES) {
      mapValidationError(
        new MediaValidationError(
          'file_too_large',
          `File ${idx + 1} exceeds maximum allowed size of ${MAX_PHOTO_BYTES} bytes`,
        ),
      );
    }
    try {
      const validated = validateAndSanitizePhoto(f.bytes);
      const attachmentId = randomUUID();
      const storagePath = buildCanonicalStoragePath({
        organizationId: scope.organizationId,
        targetType,
        targetId,
        attachmentId,
        extension: validated.extension,
      });
      return {
        attachmentId,
        clientUploadId: files.length === 1 ? clientUploadId : `${clientUploadId}:${idx}`,
        storagePath,
        ...validated,
      };
    } catch (err) {
      mapValidationError(err);
    }
  });

  // Upload sanitized objects to private bucket `guest-evidence`
  const uploadedPaths: string[] = [];
  try {
    for (const item of sanitizedBatch) {
      await storage.uploadObject(item.storagePath, item.sanitizedBytes, item.mimeType);
      uploadedPaths.push(item.storagePath);
    }
  } catch (err) {
    await Promise.all(uploadedPaths.map((p) => storage.deleteObject(p).catch(() => undefined)));
    throw new AppError({
      code: 'upstream_failed',
      messageKey: 'errors.upstream_failed',
      detail: err instanceof Error ? err.message : 'Storage upload failed',
    });
  }

  // Commit all rows + evidence + guest-visible event + outbox atomically
  try {
    const committed = await inTx(sql, async (tx) => {
      // Lock target row (`for update`) so parallel uploads serialize on the 5-photo count check + insert
      const ownership = await verifyGuestTargetOwnership(
        tx,
        scope,
        targetType,
        targetId,
        messageId,
        { forUpdate: true },
      );
      try {
        assertBatchCountWithinLimit(ownership.existingCount, sanitizedBatch.length);
      } catch (err) {
        mapValidationError(err);
      }

      const insertedRows: RawMediaAttachmentRow[] = [];
      for (const item of sanitizedBatch) {
        const rows = await tx<RawMediaAttachmentRow[]>`
          insert into public.media_attachments (
            id, organization_id, uploader_user_id, intake_id, case_id, message_id,
            client_upload_id, storage_bucket, storage_path, status,
            detected_mime, byte_size, sha256, exif_stripped
          )
          values (
            ${item.attachmentId}::uuid,
            ${scope.organizationId}::uuid,
            ${scope.userId}::uuid,
            ${targetType === 'intake' ? targetId : null}::uuid,
            ${targetType === 'case' ? targetId : null}::uuid,
            ${messageId ?? null}::uuid,
            ${item.clientUploadId},
            ${storage.bucket},
            ${item.storagePath},
            'finalized',
            ${item.mimeType},
            ${item.byteSize},
            ${item.sha256},
            true
          )
          returning
            id, organization_id, uploader_user_id, intake_id, case_id, message_id, evidence_id,
            client_upload_id, storage_path, status, detected_mime, byte_size, sha256,
            exif_stripped, created_at
        `;
        if (rows[0]) insertedRows.push(rows[0]);
      }

      let evidenceIds: string[] = [];
      if (targetType === 'case' && ownership.conversationId !== null && ownership.caseVersion !== null) {
        evidenceIds = await createPhotoEvidenceAndQueueAnalysis(tx, {
          organizationId: scope.organizationId,
          userId: scope.userId,
          caseId: targetId,
          conversationId: ownership.conversationId,
          caseVersion: ownership.caseVersion,
          attachments: sanitizedBatch.map((s) => ({
            id: s.attachmentId,
            storagePath: s.storagePath,
            mimeType: s.mimeType,
            byteSize: s.byteSize,
            sha256: s.sha256,
          })),
        });
      }

      return { insertedRows, evidenceIds };
    });

    if (targetType === 'case' && params.onCaseMediaQueued) {
      params.onCaseMediaQueued(scope.organizationId, targetId);
    }

    return {
      attachments: committed.insertedRows.map(toGuestPhotoSummary),
      evidenceIds: committed.evidenceIds,
      replayed: false,
    };
  } catch (err) {
    // Clean up orphaned storage objects on DB rollback
    await Promise.all(uploadedPaths.map((p) => storage.deleteObject(p).catch(() => undefined)));
    throw err;
  }
}

/**
 * Links all finalized photos attached to a `guest_intakes` draft onto the newly created/reused
 * `case` inside the `submit_guest_intake` transaction, creating `evidence` rows, emitting the
 * guest-visible "photos received" event, and enqueuing `media_vision_analysis`.
 */
export async function linkIntakeMediaToCase(
  tx: postgres.TransactionSql,
  params: {
    organizationId: string;
    userId: string;
    intakeId: string;
    caseId: string;
    conversationId: string;
    caseVersion: number;
  },
): Promise<{ linkedCount: number; evidenceIds: string[] }> {
  const rows = await tx<RawMediaAttachmentRow[]>`
    select
      id, organization_id, uploader_user_id, intake_id, case_id, message_id, evidence_id,
      client_upload_id, storage_path, status, detected_mime, byte_size, sha256,
      exif_stripped, created_at
    from public.media_attachments
    where organization_id = ${params.organizationId}::uuid
      and intake_id = ${params.intakeId}::uuid
      and uploader_user_id = ${params.userId}::uuid
      and status in ('finalized', 'analyzed')
      and case_id is null
    order by created_at asc
    for update
  `;

  if (rows.length === 0) {
    return { linkedCount: 0, evidenceIds: [] };
  }

  for (const row of rows) {
    await tx`
      update public.media_attachments
      set case_id = ${params.caseId}::uuid
      where id = ${row.id}::uuid
        and organization_id = ${params.organizationId}::uuid
    `;
  }

  const evidenceIds = await createPhotoEvidenceAndQueueAnalysis(tx, {
    organizationId: params.organizationId,
    userId: params.userId,
    caseId: params.caseId,
    conversationId: params.conversationId,
    caseVersion: params.caseVersion,
    attachments: rows
      .filter((r) => r.detected_mime && r.byte_size && r.sha256)
      .map((r) => ({
        id: r.id,
        storagePath: r.storage_path,
        mimeType: r.detected_mime!,
        byteSize: Number(r.byte_size!),
        sha256: r.sha256!,
      })),
  });

  return { linkedCount: rows.length, evidenceIds };
}

/**
 * Issues a short-lived signed read URL for a guest's OWN attachment only (foreign guest => 404).
 */
export async function issueGuestMediaReadUrl(params: {
  sql: DatabaseSql;
  storage: MediaStorageAdapter;
  scope: GuestMediaScope;
  attachmentId: string;
  ttlSeconds?: number;
}): Promise<MediaSignedUrlResponse> {
  const rows = await params.sql<
    { id: string; storage_path: string; detected_mime: AllowedPhotoMime | null; status: string }[]
  >`
    select id, storage_path, detected_mime, status
    from public.media_attachments
    where id = ${params.attachmentId}::uuid
      and organization_id = ${params.scope.organizationId}::uuid
      and uploader_user_id = ${params.scope.userId}::uuid
      and status in ('finalized', 'analyzed', 'analysis_failed')
    limit 1
  `;
  const row = rows[0];
  if (!row || !row.detected_mime) throw notFound();

  const signed = await params.storage.createSignedReadUrl(
    row.storage_path,
    params.ttlSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS,
  );
  return {
    attachmentId: row.id,
    signedUrl: signed.signedUrl,
    expiresAt: signed.expiresAt,
    expiresInSeconds: signed.expiresInSeconds,
    mimeType: row.detected_mime,
  };
}

/**
 * Lists a guest's OWN finalized photos for an owned case with short-lived signed read URLs.
 * Never returns internal vision observations or model confidence.
 */
export async function listGuestCaseMedia(params: {
  sql: DatabaseSql;
  storage: MediaStorageAdapter;
  scope: GuestMediaScope;
  caseId: string;
  ttlSeconds?: number;
}): Promise<GuestCaseMediaItem[] | null> {
  const owned = await params.sql<{ id: string }[]>`
    select c.id
    from public.cases c
    join public.conversations v
      on v.id = c.conversation_id and v.organization_id = c.organization_id
    where c.id = ${params.caseId}::uuid
      and c.organization_id = ${params.scope.organizationId}::uuid
      and v.customer_user_id = ${params.scope.userId}::uuid
    limit 1
  `;
  if (!owned[0]) return null;

  const rows = await params.sql<
    {
      id: string;
      storage_path: string;
      detected_mime: AllowedPhotoMime;
      byte_size: number;
      created_at: Date;
    }[]
  >`
    select id, storage_path, detected_mime, byte_size, created_at
    from public.media_attachments
    where organization_id = ${params.scope.organizationId}::uuid
      and case_id = ${params.caseId}::uuid
      and uploader_user_id = ${params.scope.userId}::uuid
      and status in ('finalized', 'analyzed', 'analysis_failed')
      and detected_mime is not null
      and byte_size is not null
    order by created_at asc
    limit ${MAX_PHOTOS_PER_TARGET}
  `;

  const ttl = params.ttlSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS;
  return Promise.all(
    rows.map(async (r) => {
      const signed = await params.storage.createSignedReadUrl(r.storage_path, ttl);
      return {
        attachmentId: r.id,
        signedUrl: signed.signedUrl,
        expiresAt: signed.expiresAt,
        mimeType: r.detected_mime,
        byteSize: Number(r.byte_size),
        createdAt: new Date(r.created_at).toISOString(),
      };
    }),
  );
}

/**
 * Issues a short-lived signed read URL for staff (`auditor` / `admin`) within their own org.
 */
export async function issueAuditorMediaReadUrl(params: {
  sql: DatabaseSql;
  storage: MediaStorageAdapter;
  scope: StaffMediaScope;
  attachmentId: string;
  ttlSeconds?: number;
}): Promise<MediaSignedUrlResponse> {
  const rows = await params.sql<
    { id: string; storage_path: string; detected_mime: AllowedPhotoMime | null; status: string }[]
  >`
    select id, storage_path, detected_mime, status
    from public.media_attachments
    where id = ${params.attachmentId}::uuid
      and organization_id = ${params.scope.organizationId}::uuid
      and status in ('finalized', 'analyzed', 'analysis_failed')
    limit 1
  `;
  const row = rows[0];
  if (!row || !row.detected_mime) throw notFound();

  const signed = await params.storage.createSignedReadUrl(
    row.storage_path,
    params.ttlSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS,
  );
  return {
    attachmentId: row.id,
    signedUrl: signed.signedUrl,
    expiresAt: signed.expiresAt,
    expiresInSeconds: signed.expiresInSeconds,
    mimeType: row.detected_mime,
  };
}

/**
 * Enriches photo `Evidence` rows in auditor case detail with short-lived signed URLs.
 */
export async function enrichAuditEvidenceWithSignedUrls(
  evidence: Evidence[],
  storage: MediaStorageAdapter | undefined,
  ttlSeconds: number = DEFAULT_SIGNED_URL_TTL_SECONDS,
): Promise<Evidence[]> {
  if (!storage) return evidence;
  return Promise.all(
    evidence.map(async (ev) => {
      if (ev.kind !== 'photo' || !ev.storagePath) return ev;
      try {
        const signed = await storage.createSignedReadUrl(ev.storagePath, ttlSeconds);
        return {
          ...ev,
          data: {
            ...ev.data,
            signedUrl: signed.signedUrl,
            signedUrlExpiresAt: signed.expiresAt,
          },
        };
      } catch {
        return ev;
      }
    }),
  );
}

// ---------- Batch vision analysis orchestration ----------

export interface CasePhotoAnalysisBatchOutcome {
  analyzedCount: number;
  model: string | null;
  latencyMs: number;
  escalatedRetriageQueued: boolean;
  observations: PhotoVisionObservation[];
  caseSummary: string | null;
}

/**
 * Loads all unanalyzed finalized photos for a case, executes ONE Gemini Vision batch call,
 * stores results with mandatory provenance (`source: 'guest_photo'`, `observedBy: 'model'`,
 * `verifiedFact: false`), emits an internal `evidence.recorded` event with the analysis, and
 * queues a re-triage (`triage_jobs` sequence + 1) if an already-triaged case needs escalation.
 */
export async function analyzePendingCasePhotos(params: {
  sql: DatabaseSql;
  storage: MediaStorageAdapter;
  visionAnalyzer: VisionAnalyzer;
  logger?: Logger;
  organizationId: string;
  caseId: string;
  onRetriageQueued?: (organizationId: string, caseId: string) => void;
}): Promise<CasePhotoAnalysisBatchOutcome> {
  const { sql, storage, visionAnalyzer, logger, organizationId, caseId } = params;

  const pendingRows = await sql<RawMediaAttachmentRow[]>`
    select
      id, organization_id, uploader_user_id, intake_id, case_id, message_id, evidence_id,
      client_upload_id, storage_path, status, detected_mime, byte_size, sha256,
      exif_stripped, created_at
    from public.media_attachments
    where organization_id = ${organizationId}::uuid
      and case_id = ${caseId}::uuid
      and status = 'finalized'
      and detected_mime is not null
    order by created_at asc
    limit ${MAX_PHOTOS_PER_TARGET}
  `;

  if (pendingRows.length === 0) {
    return {
      analyzedCount: 0,
      model: null,
      latencyMs: 0,
      escalatedRetriageQueued: false,
      observations: [],
      caseSummary: null,
    };
  }

  // Load guest claim text & case metadata for consistency check
  const caseRows = await sql<
    {
      id: string;
      conversation_id: string;
      category: string;
      subcategory: string | null;
      triage_mode: string | null;
      version: number;
      intake_free_text: string | null;
    }[]
  >`
    select
      c.id, c.conversation_id, c.category, c.subcategory, c.triage_mode, c.version,
      gi.summary ->> 'freeText' as intake_free_text
    from public.cases c
    left join public.guest_intakes gi
      on gi.id = c.intake_id and gi.organization_id = c.organization_id
    where c.id = ${caseId}::uuid
      and c.organization_id = ${organizationId}::uuid
    limit 1
  `;
  const caseRow = caseRows[0];
  if (!caseRow) {
    return {
      analyzedCount: 0,
      model: null,
      latencyMs: 0,
      escalatedRetriageQueued: false,
      observations: [],
      caseSummary: null,
    };
  }

  const msgRows = await sql<{ body: string }[]>`
    select body
    from public.messages
    where organization_id = ${organizationId}::uuid
      and conversation_id = ${caseRow.conversation_id}::uuid
      and author_type = 'guest'
      and (case_id = ${caseId}::uuid or case_id is null)
    order by seq asc
    limit 10
  `;
  const guestClaimText = [caseRow.intake_free_text ?? '', ...msgRows.map((m) => m.body)]
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .join('\n');

  // Download sanitized photo bytes from private storage
  const photoInputs: Array<{
    row: RawMediaAttachmentRow;
    bytes: Uint8Array;
    mimeType: AllowedPhotoMime;
  }> = [];
  for (const row of pendingRows) {
    const bytes = await storage.downloadObject(row.storage_path);
    if (!bytes || !row.detected_mime) continue;
    photoInputs.push({ row, bytes, mimeType: row.detected_mime });
  }

  if (photoInputs.length === 0) {
    return {
      analyzedCount: 0,
      model: null,
      latencyMs: 0,
      escalatedRetriageQueued: false,
      observations: [],
      caseSummary: null,
    };
  }

  let visionResult;
  try {
    visionResult = await visionAnalyzer.analyzeCasePhotos({
      caseId,
      guestClaimText,
      category: caseRow.category,
      subcategory: caseRow.subcategory,
      photos: photoInputs.map((p) => ({
        attachmentId: p.row.id,
        bytes: p.bytes,
        mimeType: p.mimeType,
      })),
    });
  } catch (err) {
    logger?.error('media.vision_analysis_failed', {
      caseId,
      photoCount: photoInputs.length,
      error: err instanceof Error ? err.message : String(err),
    });
    const ids = photoInputs.map((p) => p.row.id);
    await sql`
      update public.media_attachments
      set status = 'analysis_failed'
      where id = any(${ids}::uuid[])
        and organization_id = ${organizationId}::uuid
    `;
    throw err;
  }

  const analyzedAtIso = new Date().toISOString();

  // Persist observations + mandatory provenance + internal event atomically
  const persisted = await inTx(sql, async (tx) => {
    const evidenceLikeForEscalation: Array<{
      id: string;
      kind: string;
      data: Record<string, unknown>;
    }> = [];
    const attachmentIds: string[] = [];
    const evidenceIds: string[] = [];

    for (const item of photoInputs) {
      const obs = visionResult.byAttachmentId.get(item.row.id);
      if (!obs) continue;

      const storedData = {
        source: 'guest_photo' as const,
        observedBy: 'model' as const,
        verifiedFact: false as const,
        attachmentId: item.row.id,
        sha256: item.row.sha256,
        mimeType: item.mimeType,
        byteSize: Number(item.row.byte_size),
        exifStripped: true as const,
        analysisStatus: 'completed' as const,
        analysisModel: visionResult.model,
        analysisLatencyMs: visionResult.latencyMs,
        analyzedAt: analyzedAtIso,
        observation: obs,
        caseSummary: visionResult.analysis.caseSummary,
        promptInjectionInImageDetected: visionResult.promptInjectionInImageDetected,
      };

      const obsSummaryText = (
        obs.issuesDetected.length > 0
          ? `[guest_photo | observedBy: model | unverified] ${obs.sceneType}: ${obs.issuesDetected.map((i) => `${i.type}(${i.severity})`).join(', ')}`
          : `[guest_photo | observedBy: model | unverified] ${obs.sceneType}: ${obs.observations[0] ?? 'No visible issue detected'}`
      ).slice(0, 500);

      await tx`
        update public.media_attachments
        set status = 'analyzed',
            analysis = ${tx.json(storedData as unknown as postgres.JSONValue)},
            analysis_model = ${visionResult.model},
            analysis_latency_ms = ${visionResult.latencyMs},
            analyzed_at = ${analyzedAtIso}::timestamptz
        where id = ${item.row.id}::uuid
          and organization_id = ${organizationId}::uuid
      `;

      let evId = item.row.evidence_id;
      if (evId) {
        await tx`
          update public.evidence
          set summary = ${obsSummaryText},
              data = ${tx.json(storedData as unknown as postgres.JSONValue)},
              guest_visible = false
          where id = ${evId}::uuid
            and organization_id = ${organizationId}::uuid
        `;
      } else {
        const insertedEv = await tx<{ id: string }[]>`
          insert into public.evidence (
            organization_id, case_id, kind, source, summary, storage_path, data, guest_visible
          )
          values (
            ${organizationId}::uuid,
            ${caseId}::uuid,
            'photo',
            ${tx.json({ type: 'guest', userId: item.row.uploader_user_id })},
            ${obsSummaryText},
            ${item.row.storage_path},
            ${tx.json(storedData as unknown as postgres.JSONValue)},
            false
          )
          returning id
        `;
        evId = insertedEv[0]?.id ?? null;
        if (evId) {
          await tx`
            update public.media_attachments
            set evidence_id = ${evId}::uuid
            where id = ${item.row.id}::uuid
              and organization_id = ${organizationId}::uuid
          `;
        }
      }

      attachmentIds.push(item.row.id);
      if (evId) {
        evidenceIds.push(evId);
        evidenceLikeForEscalation.push({ id: evId, kind: 'photo', data: storedData });
      }
    }

    const escalation = evaluatePhotoTriageEscalation(evidenceLikeForEscalation);

    // Emit internal event with full vision analysis (public_summary = null => auditor only, never guest)
    const caseStateRows = await tx<{ version: number; triage_mode: string | null }[]>`
      select version, triage_mode
      from public.cases
      where id = ${caseId}::uuid
        and organization_id = ${organizationId}::uuid
      for update
    `;
    const currentVersion = Number(caseStateRows[0]?.version ?? caseRow.version);
    const currentTriageMode = caseStateRows[0]?.triage_mode ?? caseRow.triage_mode;

    await tx`
      insert into public.action_events (
        organization_id, conversation_id, case_id, actor, type, target_ref, status,
        public_summary, payload, case_version
      )
      values (
        ${organizationId}::uuid,
        ${caseRow.conversation_id}::uuid,
        ${caseId}::uuid,
        ${tx.json({ type: 'system', component: 'media_vision_analyzer' })},
        'evidence.recorded',
        ${`case:${caseId}`},
        'ok',
        null,
        ${tx.json({
          kind: 'photo_vision_analysis',
          provenance: {
            source: 'guest_photo',
            observedBy: 'model',
            verifiedFact: false,
          },
          model: visionResult.model,
          latencyMs: visionResult.latencyMs,
          attachmentIds,
          evidenceIds,
          caseSummary: visionResult.analysis.caseSummary,
          observations: Array.from(visionResult.byAttachmentId.values()),
          safetyHazard: escalation.isSafetyHazard,
          escalationTriggered: escalation.shouldEscalate,
          escalationReasons: escalation.reasons,
          promptInjectionInImageDetected: visionResult.promptInjectionInImageDetected,
        } as unknown as postgres.JSONValue)},
        ${currentVersion}
      )
    `;

    // If case was ALREADY triaged below `human_escalation` and photos require escalation -> queue re-triage!
    let escalatedRetriageQueued = false;
    if (
      escalation.shouldEscalate &&
      currentTriageMode !== null &&
      currentTriageMode !== 'human_escalation'
    ) {
      const seqRows = await tx<{ next_seq: number }[]>`
        select coalesce(max(sequence), 0)::int + 1 as next_seq
        from public.triage_jobs
        where case_id = ${caseId}::uuid
          and organization_id = ${organizationId}::uuid
      `;
      const nextSeq = Number(seqRows[0]?.next_seq ?? 2);
      await tx`
        insert into public.triage_jobs (organization_id, case_id, trigger, sequence)
        values (${organizationId}::uuid, ${caseId}::uuid, 'followup_message', ${nextSeq})
      `;
      escalatedRetriageQueued = true;
    }

    return { escalatedRetriageQueued };
  });

  if (persisted.escalatedRetriageQueued && params.onRetriageQueued) {
    params.onRetriageQueued(organizationId, caseId);
  }

  return {
    analyzedCount: photoInputs.length,
    model: visionResult.model,
    latencyMs: visionResult.latencyMs,
    escalatedRetriageQueued: persisted.escalatedRetriageQueued,
    observations: Array.from(visionResult.byAttachmentId.values()),
    caseSummary: visionResult.analysis.caseSummary,
  };
}

// ---------- Stale pending_upload cleanup sweeper ----------

export interface CleanupStalePendingUploadsParams {
  sql: DatabaseSql;
  storage: MediaStorageAdapter;
  logger?: Logger;
  /** Maximum age for pending_upload rows before cleanup (default 1 hour). */
  maxAgeMs?: number;
  /** Reference clock for deterministic testing (default new Date()). */
  now?: Date;
  /** Maximum rows removed per sweep batch (default 100). */
  batchSize?: number;
}

export interface CleanupStalePendingUploadsResult {
  deletedCount: number;
  deletedAttachmentIds: string[];
  storageDeleteFailures: number;
}

/**
 * Deletes abandoned `pending_upload` rows and their storage objects older than `maxAgeMs` (default 1 hour).
 * Uses `FOR UPDATE SKIP LOCKED` + `status = 'pending_upload'` predicate so concurrent finalizations
 * are never disrupted. Intended to be invoked periodically from the resolution worker timer sweep
 * (`apps/api/src/engine/worker.ts`) or server startup/scheduler (`apps/api/src/index.ts`).
 */
export async function cleanupStalePendingUploads(
  params: CleanupStalePendingUploadsParams,
): Promise<CleanupStalePendingUploadsResult> {
  const maxAgeMs = Math.max(60_000, params.maxAgeMs ?? STALE_PENDING_UPLOAD_MAX_AGE_MS);
  const now = params.now ?? new Date();
  const batchSize = Math.max(1, Math.min(params.batchSize ?? 100, 1000));
  const cutoffIso = new Date(now.getTime() - maxAgeMs).toISOString();

  const deletedRows = await params.sql<{ id: string; storage_path: string }[]>`
    with stale as (
      select id, organization_id, storage_path
      from public.media_attachments
      where status = 'pending_upload'
        and created_at < ${cutoffIso}::timestamptz
      order by created_at asc
      limit ${batchSize}
      for update skip locked
    )
    delete from public.media_attachments ma
    using stale
    where ma.id = stale.id
      and ma.organization_id = stale.organization_id
      and ma.status = 'pending_upload'
    returning ma.id, ma.storage_path
  `;

  let storageDeleteFailures = 0;
  for (const row of deletedRows) {
    try {
      await params.storage.deleteObject(row.storage_path);
    } catch (err) {
      storageDeleteFailures += 1;
      params.logger?.warn('media.stale_pending_storage_delete_failed', {
        attachmentId: row.id,
        storagePath: row.storage_path,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (deletedRows.length > 0) {
    params.logger?.info('media.stale_pending_uploads_cleaned', {
      deletedCount: deletedRows.length,
      storageDeleteFailures,
      cutoffIso,
    });
  }

  return {
    deletedCount: deletedRows.length,
    deletedAttachmentIds: deletedRows.map((r) => r.id),
    storageDeleteFailures,
  };
}
