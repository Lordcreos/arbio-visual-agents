import { ApiClientError, type ApiClient } from '../../../lib/api-client';
import {
  ALLOWED_PHOTO_MIMES,
  MAX_PHOTO_BYTES,
  MAX_PHOTOS_PER_TARGET,
  type MediaTargetType,
} from '../../../lib/media-types';

/**
 * Pure upload-queue reducer & validation for guest photo attachments (intake summary & case chat).
 * Keeps files staged locally so the guest can preview and remove before sending, validates bounds
 * up front, and preserves idempotent `clientUploadId` keys across retries.
 */

export const PHOTO_ITEM_STATUS = {
  QUEUED: 'queued',
  UPLOADING: 'uploading',
  UPLOADED: 'uploaded',
  ERROR: 'error',
} as const;
export type PhotoItemStatus = (typeof PHOTO_ITEM_STATUS)[keyof typeof PHOTO_ITEM_STATUS];

export interface QueuedPhoto {
  readonly localId: string;
  readonly clientUploadId: string;
  readonly file: File;
  readonly name: string;
  readonly byteSize: number;
  readonly mimeType: string;
  readonly previewUrl: string | null;
  readonly status: PhotoItemStatus;
  readonly progress: number;
  readonly errorKey: string | null;
  readonly attachmentId: string | null;
}

export interface PhotoQueueState {
  readonly items: readonly QueuedPhoto[];
  readonly bannerErrorKey: string | null;
}

export const INITIAL_PHOTO_QUEUE_STATE: PhotoQueueState = {
  items: [],
  bannerErrorKey: null,
};

export type PhotoQueueAction =
  | { readonly type: 'enqueue'; readonly items: readonly QueuedPhoto[]; readonly bannerErrorKey: string | null }
  | { readonly type: 'remove'; readonly localId: string }
  | { readonly type: 'start_upload'; readonly localId: string }
  | { readonly type: 'set_progress'; readonly localId: string; readonly progress: number }
  | { readonly type: 'upload_succeeded'; readonly localId: string; readonly attachmentId: string }
  | { readonly type: 'upload_failed'; readonly localId: string; readonly errorKey: string }
  | { readonly type: 'set_banner_error'; readonly errorKey: string | null }
  | { readonly type: 'clear_uploaded' }
  | { readonly type: 'reset' };

const ALLOWED_MIME_SET: ReadonlySet<string> = new Set([
  ...ALLOWED_PHOTO_MIMES,
  'image/jpg',
  'image/heif',
]);

const ALLOWED_EXT_RE = /\.(jpe?g|png|webp|heic|heif)$/i;

/** Checks client-side MIME + extension (server still enforces magic bytes). */
export function isAllowedPhotoFile(file: Pick<File, 'name' | 'type'>): boolean {
  const mime = file.type.trim().toLowerCase();
  if (mime.length > 0) {
    if (ALLOWED_MIME_SET.has(mime)) return true;
    // Some mobile browsers report empty or generic octet-stream for HEIC files.
    if (mime === 'application/octet-stream' && ALLOWED_EXT_RE.test(file.name)) return true;
    return false;
  }
  return ALLOWED_EXT_RE.test(file.name);
}

export interface FileValidationIssue {
  readonly file: File;
  readonly errorKey: string;
}

export interface FileValidationResult {
  readonly accepted: readonly File[];
  readonly rejected: readonly FileValidationIssue[];
  readonly bannerErrorKey: string | null;
}

/**
 * Validates newly picked/dropped files against max count (5), max size (8 MiB), non-empty,
 * and allowed image formats (JPEG, PNG, WebP, HEIC).
 */
export function validateSelectedFiles(
  files: readonly File[],
  existingCount: number,
  maxPhotos = MAX_PHOTOS_PER_TARGET,
): FileValidationResult {
  const accepted: File[] = [];
  const rejected: FileValidationIssue[] = [];
  const remainingSlots = Math.max(0, maxPhotos - existingCount);

  for (const file of files) {
    if (file.size <= 0) {
      rejected.push({ file, errorKey: 'errors.media_empty_file' });
      continue;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      rejected.push({ file, errorKey: 'errors.media_file_too_large' });
      continue;
    }
    if (!isAllowedPhotoFile(file)) {
      rejected.push({ file, errorKey: 'errors.media_unsupported_mime' });
      continue;
    }
    if (accepted.length >= remainingSlots) {
      rejected.push({ file, errorKey: 'errors.media_too_many_files' });
      continue;
    }
    accepted.push(file);
  }

  return {
    accepted,
    rejected,
    bannerErrorKey: rejected[0]?.errorKey ?? null,
  };
}

export function createQueuedPhoto(
  file: File,
  createPreviewUrl: (file: File) => string | null = defaultCreatePreviewUrl,
  createId: () => string = () => globalThis.crypto.randomUUID(),
): QueuedPhoto {
  const localId = createId();
  return {
    localId,
    clientUploadId: `photo:${createId()}`,
    file,
    name: file.name || 'photo.jpg',
    byteSize: file.size,
    mimeType: file.type || 'image/jpeg',
    previewUrl: createPreviewUrl(file),
    status: PHOTO_ITEM_STATUS.QUEUED,
    progress: 0,
    errorKey: null,
    attachmentId: null,
  };
}

function defaultCreatePreviewUrl(file: File): string | null {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
  // Most desktop browsers cannot decode HEIC natively inside <img>; show fallback tile cleanly.
  if (file.type === 'image/heic' || file.type === 'image/heif' || /\.hei[cf]$/i.test(file.name)) {
    return null;
  }
  try {
    return URL.createObjectURL(file);
  } catch {
    return null;
  }
}

export function photoQueueReducer(state: PhotoQueueState, action: PhotoQueueAction): PhotoQueueState {
  switch (action.type) {
    case 'enqueue':
      return {
        items: [...state.items, ...action.items],
        bannerErrorKey: action.bannerErrorKey,
      };
    case 'remove':
      return {
        items: state.items.filter((item) => item.localId !== action.localId),
        bannerErrorKey: null,
      };
    case 'start_upload':
      return {
        ...state,
        bannerErrorKey: null,
        items: state.items.map((item) =>
          item.localId === action.localId
            ? { ...item, status: PHOTO_ITEM_STATUS.UPLOADING, progress: Math.max(5, item.progress), errorKey: null }
            : item,
        ),
      };
    case 'set_progress':
      return {
        ...state,
        items: state.items.map((item) =>
          item.localId === action.localId
            ? { ...item, progress: Math.max(0, Math.min(100, Math.round(action.progress))) }
            : item,
        ),
      };
    case 'upload_succeeded':
      return {
        ...state,
        items: state.items.map((item) =>
          item.localId === action.localId
            ? {
                ...item,
                status: PHOTO_ITEM_STATUS.UPLOADED,
                progress: 100,
                errorKey: null,
                attachmentId: action.attachmentId,
              }
            : item,
        ),
      };
    case 'upload_failed':
      return {
        ...state,
        items: state.items.map((item) =>
          item.localId === action.localId
            ? { ...item, status: PHOTO_ITEM_STATUS.ERROR, progress: 0, errorKey: action.errorKey }
            : item,
        ),
      };
    case 'set_banner_error':
      return { ...state, bannerErrorKey: action.errorKey };
    case 'clear_uploaded':
      return {
        items: state.items.filter((item) => item.status !== PHOTO_ITEM_STATUS.UPLOADED),
        bannerErrorKey: null,
      };
    case 'reset':
      return INITIAL_PHOTO_QUEUE_STATE;
  }
}

/** Maps an upload failure into an honest i18n error key (respecting offline & API error codes). */
export function mapUploadErrorKey(err: unknown, isOnline = true): string {
  if (!isOnline) return 'guest.photos.error_offline';
  if (err instanceof ApiClientError) {
    if (err.status === 413) return 'errors.media_file_too_large';
    if (err.messageKey) return err.messageKey;
  }
  return 'errors.upstream_failed';
}

export interface UploadQueuedPhotosParams {
  readonly api: ApiClient;
  readonly targetType: MediaTargetType;
  readonly targetId: string;
  readonly messageId?: string | null;
  readonly items: readonly QueuedPhoto[];
  readonly dispatch: (action: PhotoQueueAction) => void;
  readonly signal?: AbortSignal;
  readonly isOnline?: () => boolean;
}

export interface UploadQueuedPhotosResult {
  readonly uploadedIds: readonly string[];
  readonly allSucceeded: boolean;
}

/**
 * Uploads queued/failed photos sequentially with per-file progress and idempotent `clientUploadId`.
 * Already-uploaded items are skipped cleanly.
 */
export async function uploadQueuedPhotos({
  api,
  targetType,
  targetId,
  messageId = null,
  items,
  dispatch,
  signal,
  isOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
}: UploadQueuedPhotosParams): Promise<UploadQueuedPhotosResult> {
  const pending = items.filter(
    (item) => item.status === PHOTO_ITEM_STATUS.QUEUED || item.status === PHOTO_ITEM_STATUS.ERROR,
  );
  if (pending.length === 0) {
    return { uploadedIds: [], allSucceeded: true };
  }

  if (!isOnline()) {
    for (const item of pending) {
      dispatch({ type: 'upload_failed', localId: item.localId, errorKey: 'guest.photos.error_offline' });
    }
    dispatch({ type: 'set_banner_error', errorKey: 'guest.photos.error_offline' });
    return { uploadedIds: [], allSucceeded: false };
  }

  const uploadedIds: string[] = [];
  let allSucceeded = true;

  for (const item of pending) {
    if (signal?.aborted) {
      allSucceeded = false;
      break;
    }
    dispatch({ type: 'start_upload', localId: item.localId });
    try {
      const response = await api.uploadGuestMedia({
        targetType,
        targetId,
        messageId,
        clientUploadId: item.clientUploadId,
        files: [item.file],
        onProgress: (percent) => {
          dispatch({ type: 'set_progress', localId: item.localId, progress: percent });
        },
        signal,
      });
      const firstAttachment = response.attachments[0];
      if (!firstAttachment) {
        throw new ApiClientError({
          status: 500,
          code: 'invalid',
          messageKey: 'errors.invalid_response',
          detail: 'Upload returned no attachment record',
        });
      }
      dispatch({
        type: 'upload_succeeded',
        localId: item.localId,
        attachmentId: firstAttachment.attachmentId,
      });
      uploadedIds.push(firstAttachment.attachmentId);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        allSucceeded = false;
        break;
      }
      const errorKey = mapUploadErrorKey(err, isOnline());
      dispatch({ type: 'upload_failed', localId: item.localId, errorKey });
      allSucceeded = false;
    }
  }

  return { uploadedIds, allSucceeded };
}
