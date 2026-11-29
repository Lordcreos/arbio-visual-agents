import { IsoDateTime, Uuid } from '@arbio/contracts';
import { z } from 'zod';

/** Maximum number of photos allowed per intake or case (matches apps/api/src/media/schemas.ts). */
export const MAX_PHOTOS_PER_TARGET = 5;

/** Maximum byte size per photo (8 MiB, matches apps/api/src/media/schemas.ts). */
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

export const ALLOWED_PHOTO_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
] as const;
export const AllowedPhotoMime = z.enum(ALLOWED_PHOTO_MIMES);
export type AllowedPhotoMime = z.infer<typeof AllowedPhotoMime>;

export const ALLOWED_PHOTO_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'heic'] as const;
export type AllowedPhotoExtension = (typeof ALLOWED_PHOTO_EXTENSIONS)[number];

/** Value for `<input type="file" accept={...}>`. */
export const PHOTO_INPUT_ACCEPT =
  'image/jpeg,image/png,image/webp,image/heic,.jpg,.jpeg,.png,.webp,.heic';

export const MEDIA_TARGET_TYPES = {
  INTAKE: 'intake',
  CASE: 'case',
} as const;
export const MEDIA_TARGET_TYPE_VALUES = [
  MEDIA_TARGET_TYPES.INTAKE,
  MEDIA_TARGET_TYPES.CASE,
] as const;
export const MediaTargetType = z.enum(MEDIA_TARGET_TYPE_VALUES);
export type MediaTargetType = z.infer<typeof MediaTargetType>;

export const GUEST_PHOTO_STATUSES = {
  FINALIZED: 'finalized',
  ANALYZED: 'analyzed',
  ANALYSIS_FAILED: 'analysis_failed',
} as const;
export const GUEST_PHOTO_STATUS_VALUES = [
  GUEST_PHOTO_STATUSES.FINALIZED,
  GUEST_PHOTO_STATUSES.ANALYZED,
  GUEST_PHOTO_STATUSES.ANALYSIS_FAILED,
] as const;
export const GuestPhotoStatus = z.enum(GUEST_PHOTO_STATUS_VALUES);
export type GuestPhotoStatus = z.infer<typeof GuestPhotoStatus>;

export const GuestPhotoSummary = z.strictObject({
  attachmentId: Uuid,
  targetType: MediaTargetType,
  targetId: Uuid,
  messageId: Uuid.nullable(),
  status: GuestPhotoStatus,
  mimeType: AllowedPhotoMime,
  byteSize: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  exifStripped: z.literal(true),
  createdAt: IsoDateTime,
});
export type GuestPhotoSummary = z.infer<typeof GuestPhotoSummary>;
export type GuestPhotoSummaryType = GuestPhotoSummary;

export const MultipartUploadResponse = z.object({
  attachments: z.array(GuestPhotoSummary).min(1).max(MAX_PHOTOS_PER_TARGET),
  evidenceIds: z.array(Uuid),
  replayed: z.boolean(),
});
export type MultipartUploadResponse = z.infer<typeof MultipartUploadResponse>;
export type MultipartUploadResponseType = MultipartUploadResponse;

export const GuestCaseMediaItem = z.strictObject({
  attachmentId: Uuid,
  signedUrl: z.string().url(),
  expiresAt: IsoDateTime,
  mimeType: AllowedPhotoMime,
  byteSize: z.number().int().positive(),
  createdAt: IsoDateTime,
});
export type GuestCaseMediaItem = z.infer<typeof GuestCaseMediaItem>;
export type GuestCaseMediaItemType = GuestCaseMediaItem;

export const GuestCaseMediaListResponse = z.strictObject({
  caseId: Uuid,
  photos: z.array(GuestCaseMediaItem),
});
export type GuestCaseMediaListResponse = z.infer<typeof GuestCaseMediaListResponse>;
export type GuestCaseMediaListResponseType = GuestCaseMediaListResponse;

export const MediaSignedUrlResponse = z.strictObject({
  attachmentId: Uuid,
  signedUrl: z.string().url(),
  expiresAt: IsoDateTime,
  expiresInSeconds: z.number().int().positive(),
  mimeType: AllowedPhotoMime,
});
export type MediaSignedUrlResponse = z.infer<typeof MediaSignedUrlResponse>;
export type MediaSignedUrlResponseType = MediaSignedUrlResponse;

export const PHOTO_VALIDATION_ERROR_CODES = {
  EMPTY_FILE: 'empty_file',
  UNSUPPORTED_TYPE: 'unsupported_type',
  FILE_TOO_LARGE: 'file_too_large',
  TOO_MANY_FILES: 'too_many_files',
} as const;
export type PhotoValidationErrorCode =
  (typeof PHOTO_VALIDATION_ERROR_CODES)[keyof typeof PHOTO_VALIDATION_ERROR_CODES];

export interface PhotoValidationRejection {
  readonly file: File;
  readonly fileName: string;
  readonly code: PhotoValidationErrorCode;
}

export interface PhotoValidationOptions {
  readonly maxFiles?: number;
  readonly maxBytes?: number;
}

export interface PhotoValidationResult {
  readonly accepted: File[];
  readonly rejected: PhotoValidationRejection[];
  readonly remainingSlots: number;
}

/**
 * Display model accepted by PhotoGallery and PhotoLightbox.
 * Structurally compatible with `GuestCaseMediaItem` plus optional metadata/provenance fields.
 */
export interface MediaPhotoItem {
  readonly attachmentId: string;
  readonly signedUrl: string;
  readonly expiresAt?: string | null;
  readonly mimeType: AllowedPhotoMime | string;
  readonly byteSize: number;
  readonly createdAt: string;
  readonly alt?: string | null;
  readonly caption?: string | null;
  readonly provenance?: string | null;
  readonly aiReviewed?: boolean;
}

const ALLOWED_MIME_SET = new Set<string>(ALLOWED_PHOTO_MIMES);
const ALLOWED_EXTENSION_SET = new Set<string>(ALLOWED_PHOTO_EXTENSIONS);

function extractExtension(fileName: string): string | null {
  const trimmed = fileName.trim();
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === trimmed.length - 1) {
    return null;
  }
  return trimmed.slice(lastDot + 1).toLowerCase();
}

/**
 * Returns true if the file's MIME type and/or extension match the allowed photo set
 * (`jpg`, `jpeg`, `png`, `webp`, `heic`).
 *
 * - Explicit disallowed MIME types (e.g. `application/pdf`, `image/gif`) are always rejected.
 * - Empty or generic `application/octet-stream` MIME types (common for `.heic` in browsers)
 *   fall back to extension validation.
 */
export function isAllowedPhotoFile(file: File): boolean {
  const mime = file.type.trim().toLowerCase();
  const ext = extractExtension(file.name);

  if (mime.length === 0 || mime === 'application/octet-stream') {
    return ext !== null && ALLOWED_EXTENSION_SET.has(ext);
  }

  if (!ALLOWED_MIME_SET.has(mime)) {
    return false;
  }

  if (ext !== null && !ALLOWED_EXTENSION_SET.has(ext)) {
    return false;
  }

  return true;
}

/**
 * Validates candidate photo files against MIME/extension, byte size (<= 8 MiB),
 * non-empty payload, and cumulative photo count (`existingCount + accepted <= 5`).
 */
export function validatePhotoFiles(
  files: readonly File[] | FileList,
  existingCount = 0,
  options?: PhotoValidationOptions,
): PhotoValidationResult {
  const maxFiles = options?.maxFiles ?? MAX_PHOTOS_PER_TARGET;
  const maxBytes = options?.maxBytes ?? MAX_PHOTO_BYTES;
  const safeExisting = Math.max(0, Math.floor(existingCount));
  const list = Array.from(files);

  const accepted: File[] = [];
  const rejected: PhotoValidationRejection[] = [];

  for (const file of list) {
    const fileName = file.name || 'photo';

    if (file.size <= 0) {
      rejected.push({
        file,
        fileName,
        code: PHOTO_VALIDATION_ERROR_CODES.EMPTY_FILE,
      });
      continue;
    }

    if (!isAllowedPhotoFile(file)) {
      rejected.push({
        file,
        fileName,
        code: PHOTO_VALIDATION_ERROR_CODES.UNSUPPORTED_TYPE,
      });
      continue;
    }

    if (file.size > maxBytes) {
      rejected.push({
        file,
        fileName,
        code: PHOTO_VALIDATION_ERROR_CODES.FILE_TOO_LARGE,
      });
      continue;
    }

    if (safeExisting + accepted.length >= maxFiles) {
      rejected.push({
        file,
        fileName,
        code: PHOTO_VALIDATION_ERROR_CODES.TOO_MANY_FILES,
      });
      continue;
    }

    accepted.push(file);
  }

  const remainingSlots = Math.max(0, maxFiles - (safeExisting + accepted.length));
  return { accepted, rejected, remainingSlots };
}

/** Formats a byte length into a concise human-readable label (e.g. `420 KB`, `2.4 MB`). */
export function formatPhotoSize(byteSize: number): string {
  if (!Number.isFinite(byteSize) || byteSize <= 0) return '0 B';
  if (byteSize < 1024) return `${Math.round(byteSize)} B`;
  const kb = byteSize / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

/** Replaces `{{key}}` placeholders inside localized label templates. */
export function interpolateMediaLabel(
  template: string,
  params: Readonly<Record<string, string | number>>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    const value = params[key];
    return value === undefined ? '' : String(value);
  });
}
