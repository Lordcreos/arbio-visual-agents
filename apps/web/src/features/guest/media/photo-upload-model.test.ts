import { describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../../lib/api-client';
import { MAX_PHOTO_BYTES, MAX_PHOTOS_PER_TARGET, type MultipartUploadResponse } from '../../../lib/media-types';
import { buildApi, IDS } from '../__tests__/fixtures';
import {
  createQueuedPhoto,
  INITIAL_PHOTO_QUEUE_STATE,
  PHOTO_ITEM_STATUS,
  photoQueueReducer,
  uploadQueuedPhotos,
  validateSelectedFiles,
  type PhotoQueueAction,
  type PhotoQueueState,
} from './photo-upload-model';

const SHA256_A = 'a'.repeat(64);
const ATT_1 = '11111111-1111-4111-8111-111111111111';
const ATT_2 = '22222222-2222-4222-8222-222222222222';
const EVIDENCE_1 = '33333333-3333-4333-8333-333333333333';

function makeFile(name: string, type: string, size: number): File {
  const file = new File([size > 0 ? 'x' : ''], name, { type });
  if (file.size !== size) {
    Object.defineProperty(file, 'size', { value: size, configurable: true });
  }
  return file;
}

function makeUploadResponse(attachmentId: string, replayed = false): MultipartUploadResponse {
  return {
    attachments: [
      {
        attachmentId,
        targetType: 'intake',
        targetId: IDS.intake,
        messageId: null,
        status: 'finalized',
        mimeType: 'image/jpeg',
        byteSize: 2048,
        sha256: SHA256_A,
        exifStripped: true,
        createdAt: '2026-11-28T10:00:00.000Z',
      },
    ],
    evidenceIds: [EVIDENCE_1],
    replayed,
  };
}

describe('validateSelectedFiles', () => {
  it('accepts JPEG, PNG, WebP, and HEIC files up to 5 files and 8 MiB', () => {
    const files = [
      makeFile('sink.jpg', 'image/jpeg', 1024),
      makeFile('wall.png', 'image/png', 2048),
      makeFile('pipe.webp', 'image/webp', 4096),
      makeFile('heater.heic', 'image/heic', MAX_PHOTO_BYTES),
      makeFile('mobile.heic', 'application/octet-stream', 5000),
    ];

    const result = validateSelectedFiles(files, 0);
    expect(result.accepted).toHaveLength(MAX_PHOTOS_PER_TARGET);
    expect(result.rejected).toHaveLength(0);
    expect(result.bannerErrorKey).toBeNull();
  });

  it('rejects empty files with errors.media_empty_file', () => {
    const empty = makeFile('empty.jpg', 'image/jpeg', 0);
    const result = validateSelectedFiles([empty], 0);
    expect(result.accepted).toHaveLength(0);
    expect(result.rejected).toEqual([{ file: empty, errorKey: 'errors.media_empty_file' }]);
    expect(result.bannerErrorKey).toBe('errors.media_empty_file');
  });

  it('rejects files larger than 8 MiB with errors.media_file_too_large', () => {
    const oversized = makeFile('huge.jpg', 'image/jpeg', MAX_PHOTO_BYTES + 1);
    const result = validateSelectedFiles([oversized], 0);
    expect(result.accepted).toHaveLength(0);
    expect(result.rejected).toEqual([{ file: oversized, errorKey: 'errors.media_file_too_large' }]);
    expect(result.bannerErrorKey).toBe('errors.media_file_too_large');
  });

  it('rejects SVG, PDF, and GIF files with errors.media_unsupported_mime', () => {
    const svg = makeFile('vector.svg', 'image/svg+xml', 512);
    const pdf = makeFile('receipt.pdf', 'application/pdf', 1024);
    const gif = makeFile('anim.gif', 'image/gif', 1024);

    const result = validateSelectedFiles([svg, pdf, gif], 0);
    expect(result.accepted).toHaveLength(0);
    expect(result.rejected.map((r) => r.errorKey)).toEqual([
      'errors.media_unsupported_mime',
      'errors.media_unsupported_mime',
      'errors.media_unsupported_mime',
    ]);
    expect(result.bannerErrorKey).toBe('errors.media_unsupported_mime');
  });

  it('enforces max 5 total photos accounting for existingCount', () => {
    const f1 = makeFile('a.jpg', 'image/jpeg', 1000);
    const f2 = makeFile('b.jpg', 'image/jpeg', 1000);
    const f3 = makeFile('c.jpg', 'image/jpeg', 1000);

    const result = validateSelectedFiles([f1, f2, f3], 3);
    expect(result.accepted).toEqual([f1, f2]);
    expect(result.rejected).toEqual([{ file: f3, errorKey: 'errors.media_too_many_files' }]);
    expect(result.bannerErrorKey).toBe('errors.media_too_many_files');
  });
});

describe('photoQueueReducer', () => {
  it('handles enqueue, remove, start_upload, clamped set_progress, upload_succeeded, upload_failed, clear_uploaded, and reset', () => {
    let seq = 0;
    const nextId = () => `id-${++seq}`;
    const photoA = createQueuedPhoto(makeFile('a.jpg', 'image/jpeg', 1000), () => 'blob:a', nextId);
    const photoB = createQueuedPhoto(makeFile('b.png', 'image/png', 2000), () => 'blob:b', nextId);

    // enqueue
    let state: PhotoQueueState = photoQueueReducer(INITIAL_PHOTO_QUEUE_STATE, {
      type: 'enqueue',
      items: [photoA, photoB],
      bannerErrorKey: 'errors.media_too_many_files',
    });
    expect(state.items).toHaveLength(2);
    expect(state.bannerErrorKey).toBe('errors.media_too_many_files');

    // start_upload clears bannerErrorKey and sets progress >= 5
    state = photoQueueReducer(state, { type: 'start_upload', localId: photoA.localId });
    expect(state.bannerErrorKey).toBeNull();
    expect(state.items[0]?.status).toBe(PHOTO_ITEM_STATUS.UPLOADING);
    expect(state.items[0]?.progress).toBe(5);

    // set_progress clamps to 0..100 and rounds
    state = photoQueueReducer(state, { type: 'set_progress', localId: photoA.localId, progress: -25 });
    expect(state.items[0]?.progress).toBe(0);
    state = photoQueueReducer(state, { type: 'set_progress', localId: photoA.localId, progress: 145 });
    expect(state.items[0]?.progress).toBe(100);
    state = photoQueueReducer(state, { type: 'set_progress', localId: photoA.localId, progress: 42.6 });
    expect(state.items[0]?.progress).toBe(43);

    // upload_succeeded
    state = photoQueueReducer(state, {
      type: 'upload_succeeded',
      localId: photoA.localId,
      attachmentId: ATT_1,
    });
    expect(state.items[0]).toMatchObject({
      status: PHOTO_ITEM_STATUS.UPLOADED,
      progress: 100,
      attachmentId: ATT_1,
      errorKey: null,
    });

    // upload_failed on photoB
    state = photoQueueReducer(state, {
      type: 'upload_failed',
      localId: photoB.localId,
      errorKey: 'errors.network',
    });
    expect(state.items[1]).toMatchObject({
      status: PHOTO_ITEM_STATUS.ERROR,
      progress: 0,
      errorKey: 'errors.network',
    });

    // clear_uploaded keeps non-uploaded items
    state = photoQueueReducer(state, { type: 'clear_uploaded' });
    expect(state.items.map((item) => item.localId)).toEqual([photoB.localId]);

    // remove before sending
    const photoC = createQueuedPhoto(makeFile('c.webp', 'image/webp', 1500), () => 'blob:c', nextId);
    state = photoQueueReducer(state, { type: 'enqueue', items: [photoC], bannerErrorKey: null });
    state = photoQueueReducer(state, { type: 'remove', localId: photoC.localId });
    expect(state.items.map((item) => item.localId)).toEqual([photoB.localId]);

    // reset
    state = photoQueueReducer(state, { type: 'reset' });
    expect(state).toEqual(INITIAL_PHOTO_QUEUE_STATE);
  });
});

describe('uploadQueuedPhotos', () => {
  it('uploads queued items sequentially with per-file progress and skips already-uploaded items', async () => {
    let seq = 0;
    const nextId = () => `id-${++seq}`;
    const alreadyUploaded = {
      ...createQueuedPhoto(makeFile('done.jpg', 'image/jpeg', 1000), () => null, nextId),
      status: PHOTO_ITEM_STATUS.UPLOADED,
      progress: 100,
      attachmentId: '99999999-9999-4999-8999-999999999999',
    };
    const first = createQueuedPhoto(makeFile('one.jpg', 'image/jpeg', 1000), () => null, nextId);
    const second = createQueuedPhoto(makeFile('two.jpg', 'image/jpeg', 1000), () => null, nextId);

    const callOrder: string[] = [];
    let releaseFirst: () => void = () => undefined;
    const uploadGuestMedia = vi.fn().mockImplementation(async (params) => {
      const fileName = params.files[0]?.name ?? '';
      callOrder.push(`start:${fileName}`);
      params.onProgress?.(40);
      if (fileName === 'one.jpg') {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        params.onProgress?.(100);
        callOrder.push(`end:${fileName}`);
        return makeUploadResponse(ATT_1);
      }
      params.onProgress?.(100);
      callOrder.push(`end:${fileName}`);
      return makeUploadResponse(ATT_2);
    });

    const actions: PhotoQueueAction[] = [];
    const api = buildApi({ uploadGuestMedia });

    const promise = uploadQueuedPhotos({
      api,
      targetType: 'intake',
      targetId: IDS.intake,
      items: [alreadyUploaded, first, second],
      dispatch: (action) => actions.push(action),
      isOnline: () => true,
    });

    // Wait a microtask to confirm second file has NOT started before first completes
    await Promise.resolve();
    expect(uploadGuestMedia).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(['start:one.jpg']);

    releaseFirst();
    const result = await promise;

    expect(result).toEqual({ uploadedIds: [ATT_1, ATT_2], allSucceeded: true });
    expect(uploadGuestMedia).toHaveBeenCalledTimes(2);
    expect(callOrder).toEqual(['start:one.jpg', 'end:one.jpg', 'start:two.jpg', 'end:two.jpg']);
    expect(actions).toEqual([
      { type: 'start_upload', localId: first.localId },
      { type: 'set_progress', localId: first.localId, progress: 40 },
      { type: 'set_progress', localId: first.localId, progress: 100 },
      { type: 'upload_succeeded', localId: first.localId, attachmentId: ATT_1 },
      { type: 'start_upload', localId: second.localId },
      { type: 'set_progress', localId: second.localId, progress: 40 },
      { type: 'set_progress', localId: second.localId, progress: 100 },
      { type: 'upload_succeeded', localId: second.localId, attachmentId: ATT_2 },
    ]);
  });

  it('preserves clientUploadId across retries after failure', async () => {
    let seq = 0;
    const photo = createQueuedPhoto(makeFile('leak.jpg', 'image/jpeg', 2048), () => null, () => `u-${++seq}`);
    let state: PhotoQueueState = { items: [photo], bannerErrorKey: null };
    const dispatch = (action: PhotoQueueAction) => {
      state = photoQueueReducer(state, action);
    };

    const uploadGuestMedia = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 503,
          code: 'upstream_failed',
          messageKey: 'errors.upstream_failed',
          detail: 'Temporary outage',
        }),
      )
      .mockResolvedValueOnce(makeUploadResponse(ATT_1, true));

    const api = buildApi({ uploadGuestMedia });

    const firstAttempt = await uploadQueuedPhotos({
      api,
      targetType: 'intake',
      targetId: IDS.intake,
      items: state.items,
      dispatch,
      isOnline: () => true,
    });

    expect(firstAttempt).toEqual({ uploadedIds: [], allSucceeded: false });
    expect(state.items[0]?.status).toBe(PHOTO_ITEM_STATUS.ERROR);
    expect(state.items[0]?.errorKey).toBe('errors.upstream_failed');

    const retryAttempt = await uploadQueuedPhotos({
      api,
      targetType: 'intake',
      targetId: IDS.intake,
      items: state.items,
      dispatch,
      isOnline: () => true,
    });

    expect(retryAttempt).toEqual({ uploadedIds: [ATT_1], allSucceeded: true });
    expect(state.items[0]?.status).toBe(PHOTO_ITEM_STATUS.UPLOADED);
    expect(uploadGuestMedia).toHaveBeenCalledTimes(2);
    expect(uploadGuestMedia.mock.calls[0]?.[0].clientUploadId).toBe(photo.clientUploadId);
    expect(uploadGuestMedia.mock.calls[1]?.[0].clientUploadId).toBe(photo.clientUploadId);
  });

  it('fails honestly when offline without calling the API', async () => {
    const photo = createQueuedPhoto(makeFile('offline.jpg', 'image/jpeg', 1024), () => null, () => 'off-1');
    const actions: PhotoQueueAction[] = [];
    const uploadGuestMedia = vi.fn();
    const api = buildApi({ uploadGuestMedia });

    const result = await uploadQueuedPhotos({
      api,
      targetType: 'intake',
      targetId: IDS.intake,
      items: [photo],
      dispatch: (action) => actions.push(action),
      isOnline: () => false,
    });

    expect(result).toEqual({ uploadedIds: [], allSucceeded: false });
    expect(uploadGuestMedia).not.toHaveBeenCalled();
    expect(actions).toEqual([
      { type: 'upload_failed', localId: photo.localId, errorKey: 'guest.photos.error_offline' },
      { type: 'set_banner_error', errorKey: 'guest.photos.error_offline' },
    ]);
  });

  it('maps HTTP 413 and structured API messageKey errors honestly', async () => {
    let seq = 0;
    const nextId = () => `err-${++seq}`;
    const bigPhoto = createQueuedPhoto(makeFile('big.jpg', 'image/jpeg', 4096), () => null, nextId);
    const badPhoto = createQueuedPhoto(makeFile('corrupt.jpg', 'image/jpeg', 4096), () => null, nextId);

    const uploadGuestMedia = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 413,
          code: 'invalid',
          messageKey: 'errors.payload_too_large',
          detail: 'Payload too large',
        }),
      )
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 422,
          code: 'invalid',
          messageKey: 'errors.media_malformed_image',
          detail: 'Image magic bytes invalid',
        }),
      );

    const actions: PhotoQueueAction[] = [];
    const api = buildApi({ uploadGuestMedia });

    const result = await uploadQueuedPhotos({
      api,
      targetType: 'case',
      targetId: IDS.case,
      items: [bigPhoto, badPhoto],
      dispatch: (action) => actions.push(action),
      isOnline: () => true,
    });

    expect(result).toEqual({ uploadedIds: [], allSucceeded: false });
    expect(actions).toContainEqual({
      type: 'upload_failed',
      localId: bigPhoto.localId,
      errorKey: 'errors.media_file_too_large',
    });
    expect(actions).toContainEqual({
      type: 'upload_failed',
      localId: badPhoto.localId,
      errorKey: 'errors.media_malformed_image',
    });
  });
});
