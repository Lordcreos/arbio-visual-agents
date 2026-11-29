import { useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Camera, ImagePlus, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatByteSize, MAX_PHOTOS_PER_TARGET } from '../../../lib/media-types';
import {
  createQueuedPhoto,
  PHOTO_ITEM_STATUS,
  validateSelectedFiles,
  type PhotoQueueAction,
  type PhotoQueueState,
  type QueuedPhoto,
} from './photo-upload-model';

const ACCEPT_ATTR = 'image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif';

export interface PhotoAttachStripProps {
  readonly variant: 'intake' | 'chat';
  readonly state: PhotoQueueState;
  readonly dispatch: (action: PhotoQueueAction) => void;
  /** Number of photos already saved on the server for this target (counts toward max 5). */
  readonly serverPhotoCount?: number;
  readonly disabled?: boolean;
  readonly onRetryItem?: (item: QueuedPhoto) => void;
}

/**
 * Accessible guest photo picker / dropzone / camera capture strip (up to 5 photos, <= 8 MB each).
 * Supports drag-and-drop, device file selection, mobile progressive-enhancement camera capture,
 * client-side thumbnails, per-file progress, remove before sending, and honest error banners.
 */
export function PhotoAttachStrip({
  variant,
  state,
  dispatch,
  serverPhotoCount = 0,
  disabled = false,
  onRetryItem,
}: PhotoAttachStripProps) {
  const { t, tDynamic } = useI18n();
  const fileInputId = useId();
  const cameraInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const previewsRef = useRef<Set<string>>(new Set());

  // Track created object URLs and revoke any removed/unmounted ones cleanly.
  useEffect(() => {
    const activeUrls = new Set(
      state.items.map((item) => item.previewUrl).filter((url): url is string => Boolean(url)),
    );
    for (const prev of previewsRef.current) {
      if (!activeUrls.has(prev)) {
        URL.revokeObjectURL(prev);
        previewsRef.current.delete(prev);
      }
    }
    for (const url of activeUrls) {
      previewsRef.current.add(url);
    }
  }, [state.items]);

  useEffect(() => {
    const tracked = previewsRef.current;
    return () => {
      for (const url of tracked) {
        URL.revokeObjectURL(url);
      }
      tracked.clear();
    };
  }, []);

  const totalUsed = serverPhotoCount + state.items.length;
  const atLimit = totalUsed >= MAX_PHOTOS_PER_TARGET;

  const handleFiles = (rawFiles: FileList | readonly File[] | null) => {
    if (!rawFiles || rawFiles.length === 0) return;
    const list = Array.from(rawFiles);
    const { accepted, bannerErrorKey } = validateSelectedFiles(list, totalUsed, MAX_PHOTOS_PER_TARGET);
    const queued = accepted.map((file) => createQueuedPhoto(file));
    dispatch({ type: 'enqueue', items: queued, bannerErrorKey });
    if (queued.length > 0) {
      setAnnouncement(t('guest.photos.announced_added', { count: queued.length }));
    }
  };

  const onInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    handleFiles(event.target.files);
    // Reset value so picking the same file again after removing still triggers onChange.
    event.target.value = '';
  };

  const onDragOver = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    if (!disabled && !atLimit) setDragging(true);
  };

  const onDragLeave = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;
    handleFiles(event.dataTransfer.files);
  };

  const removeItem = (item: QueuedPhoto) => {
    dispatch({ type: 'remove', localId: item.localId });
    setAnnouncement(t('guest.photos.announced_removed', { name: item.name }));
  };

  const hiddenInputs = (
    <>
      <input
        ref={fileInputRef}
        id={fileInputId}
        type="file"
        accept={ACCEPT_ATTR}
        multiple
        disabled={disabled || atLimit}
        onChange={onInputChange}
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        data-photo-input="files"
      />
      <input
        ref={cameraInputRef}
        id={cameraInputId}
        type="file"
        accept="image/*"
        capture="environment"
        disabled={disabled || atLimit}
        onChange={onInputChange}
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        data-photo-input="camera"
      />
    </>
  );

  const previewList = state.items.length > 0 && (
    <ul
      data-photo-queue
      className={cn(
        'grid gap-2.5',
        variant === 'intake' ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2',
      )}
    >
      {state.items.map((item) => {
        const isUploading = item.status === PHOTO_ITEM_STATUS.UPLOADING;
        const isUploaded = item.status === PHOTO_ITEM_STATUS.UPLOADED;
        const isError = item.status === PHOTO_ITEM_STATUS.ERROR;
        const canRemove = !isUploading && !isUploaded && !disabled;

        return (
          <li
            key={item.localId}
            data-photo-item={item.status}
            className={cn(
              'flex items-center gap-3 rounded-xl border p-2.5 transition-colors duration-150 ease-standard motion-reduce:transition-none',
              isError
                ? 'border-blocked/45 bg-surface-raised'
                : isUploaded
                  ? 'border-success/35 bg-success-tint/50'
                  : 'border-border/85 bg-surface-raised',
            )}
          >
            <div className="relative size-14 shrink-0 overflow-hidden rounded-lg border border-border/75 bg-surface-sunken">
              {item.previewUrl ? (
                <img
                  src={item.previewUrl}
                  alt={item.name}
                  className="size-full object-cover"
                />
              ) : (
                <div className="flex size-full items-center justify-center text-text-subtle" aria-hidden="true">
                  <ImagePlus className="size-5" />
                </div>
              )}
            </div>

            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex items-baseline justify-between gap-2">
                <p className="truncate text-[13px] font-semibold text-text" title={item.name}>
                  {item.name}
                </p>
                <span className="shrink-0 font-code text-[11px] text-text-muted tabular-nums">
                  {formatByteSize(item.byteSize)}
                </span>
              </div>

              {isUploading ? (
                <div className="flex flex-col gap-1">
                  <div
                    role="progressbar"
                    aria-valuenow={item.progress}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={t('guest.photos.status.uploading', { percent: item.progress })}
                    className="h-1.5 w-full overflow-hidden rounded-full bg-surface-sunken"
                  >
                    <div
                      className="h-full rounded-full bg-accent transition-[width] duration-150 motion-reduce:transition-none"
                      style={{ width: `${item.progress}%` }}
                    />
                  </div>
                  <span className="font-code text-[11px] font-medium text-accent-text tabular-nums">
                    {t('guest.photos.status.uploading', { percent: item.progress })}
                  </span>
                </div>
              ) : isError ? (
                <p role="alert" className="text-xs leading-snug text-text">
                  {tDynamic(item.errorKey ?? 'guest.photos.status.error')}
                </p>
              ) : (
                <span
                  className={cn(
                    'text-xs font-medium',
                    isUploaded ? 'text-success' : 'text-text-muted',
                  )}
                >
                  {t(isUploaded ? 'guest.photos.status.uploaded' : 'guest.photos.status.queued')}
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {isError && onRetryItem && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onRetryItem(item)}
                  aria-label={t('guest.photos.retry', { name: item.name })}
                  className="inline-flex size-11 cursor-pointer items-center justify-center rounded-xl border border-border-strong bg-surface-raised text-text transition-colors duration-150 hover:bg-surface-sunken disabled:cursor-not-allowed disabled:opacity-45 motion-reduce:transition-none"
                >
                  <RefreshCw className="size-4" aria-hidden="true" />
                </button>
              )}
              {canRemove && (
                <button
                  type="button"
                  onClick={() => removeItem(item)}
                  aria-label={t('guest.photos.remove', { name: item.name })}
                  className="inline-flex size-11 cursor-pointer items-center justify-center rounded-xl border border-transparent text-text-muted transition-colors duration-150 hover:border-border hover:bg-surface-sunken hover:text-text motion-reduce:transition-none"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );

  const errorBanner = state.bannerErrorKey && (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-xl border border-blocked/35 bg-surface-sunken/80 px-3.5 py-2.5 text-xs leading-relaxed text-text"
    >
      <ShieldAlert className="mt-0.5 size-4 shrink-0 text-text" aria-hidden="true" />
      <p className="min-w-0 flex-1">{tDynamic(state.bannerErrorKey)}</p>
    </div>
  );

  if (variant === 'chat') {
    return (
      <div
        data-photo-attach="chat"
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={cn(
          'flex flex-col gap-2.5',
          dragging && 'rounded-xl ring-2 ring-accent/40',
        )}
      >
        {hiddenInputs}
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {announcement}
        </div>
        {errorBanner}
        {previewList}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={disabled || atLimit}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-border/90 bg-surface-sunken/70 px-3 text-xs font-semibold text-text transition-colors duration-150 hover:border-border-strong hover:bg-surface-sunken disabled:cursor-not-allowed disabled:opacity-45 motion-reduce:transition-none"
            >
              <ImagePlus className="size-4 shrink-0 text-accent-text" aria-hidden="true" />
              <span>{t('guest.photos.attach_in_chat')}</span>
            </button>
            <button
              type="button"
              disabled={disabled || atLimit}
              onClick={() => cameraInputRef.current?.click()}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-border/90 bg-surface-sunken/70 px-3 text-xs font-semibold text-text transition-colors duration-150 hover:border-border-strong hover:bg-surface-sunken disabled:cursor-not-allowed disabled:opacity-45 motion-reduce:transition-none sm:hidden"
            >
              <Camera className="size-4 shrink-0 text-accent-text" aria-hidden="true" />
              <span>{t('guest.photos.camera_button')}</span>
            </button>
          </div>
          <span className="font-code text-[11px] font-medium text-text-muted tabular-nums">
            {t('guest.photos.count', { used: totalUsed, max: MAX_PHOTOS_PER_TARGET })}
          </span>
        </div>
      </div>
    );
  }

  return (
    <section
      aria-labelledby={`${fileInputId}-heading`}
      data-photo-attach="intake"
      className="flex flex-col gap-3"
    >
      {hiddenInputs}
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2
          id={`${fileInputId}-heading`}
          className="text-[14.5px] font-semibold tracking-[-0.01em] text-text"
        >
          {t('guest.photos.heading')}
        </h2>
        <span className="font-code text-xs font-medium text-text-muted tabular-nums">
          {t('guest.photos.count', { used: totalUsed, max: MAX_PHOTOS_PER_TARGET })}
        </span>
      </div>

      <p className="text-xs leading-relaxed text-text-muted">
        {t('guest.photos.hint', { max: MAX_PHOTOS_PER_TARGET })}
      </p>

      <div
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={cn(
          'flex flex-col items-start gap-3 rounded-xl border-2 border-dashed p-4 transition-colors duration-150 ease-standard motion-reduce:transition-none sm:flex-row sm:items-center sm:justify-between',
          dragging
            ? 'border-accent bg-accent/10'
            : 'border-border-strong/80 bg-surface-sunken/45',
        )}
      >
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden="true"
            className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl border border-border/80 bg-surface-raised text-accent-text shadow-2xs"
          >
            <ImagePlus className="size-5" />
          </span>
          <p className="text-sm font-medium text-text">{t('guest.photos.drop_prompt')}</p>
        </div>

        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <Button
            variant="secondary"
            size="md"
            disabled={disabled || atLimit}
            onClick={() => fileInputRef.current?.click()}
            className="flex-1 sm:flex-initial"
          >
            <ImagePlus className="size-4" aria-hidden="true" />
            <span>{t('guest.photos.add_button')}</span>
          </Button>
          <Button
            variant="secondary"
            size="md"
            disabled={disabled || atLimit}
            onClick={() => cameraInputRef.current?.click()}
            className="flex-1 sm:hidden"
          >
            <Camera className="size-4" aria-hidden="true" />
            <span>{t('guest.photos.camera_button')}</span>
          </Button>
        </div>
      </div>

      {errorBanner}
      {previewList}
    </section>
  );
}
