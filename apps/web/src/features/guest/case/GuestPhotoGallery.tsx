import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  ImageOff,
  RefreshCw,
  X,
} from 'lucide-react';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/Button';
import { Card } from '../../../components/ui/card';
import { useI18n } from '../../../i18n';
import type { ApiClient } from '../../../lib/api-client';
import { formatDateTime, formatTime } from '../../../lib/format';
import { formatByteSize, type GuestCaseMediaItem } from '../../../lib/media-types';

export interface GuestPhotoGalleryProps {
  readonly api: ApiClient;
  readonly photos: readonly GuestCaseMediaItem[];
}

/**
 * Guest-only case photo gallery + native `<dialog>` lightbox.
 * Displays strictly guest-safe metadata (thumbnail, timestamp, byte size) — never internal
 * AI vision observations, confidence scores, or audit provenance.
 */
export function GuestPhotoGallery({ api, photos }: GuestPhotoGalleryProps) {
  const { t, locale } = useI18n();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [urlOverrides, setUrlOverrides] = useState<Readonly<Record<string, string>>>({});
  const [failedIds, setFailedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [refreshingIds, setRefreshingIds] = useState<ReadonlySet<string>>(() => new Set());

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const triggerRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const lastTriggerIdRef = useRef<string | null>(null);

  const activePhoto = activeIndex !== null ? (photos[activeIndex] ?? null) : null;

  const resolveUrl = useCallback(
    (photo: GuestCaseMediaItem): string => urlOverrides[photo.attachmentId] ?? photo.signedUrl,
    [urlOverrides],
  );

  const markFailed = useCallback((attachmentId: string) => {
    setFailedIds((prev) => {
      if (prev.has(attachmentId)) return prev;
      const next = new Set(prev);
      next.add(attachmentId);
      return next;
    });
  }, []);

  const refreshPhotoUrl = useCallback(
    async (attachmentId: string) => {
      setRefreshingIds((prev) => {
        if (prev.has(attachmentId)) return prev;
        const next = new Set(prev);
        next.add(attachmentId);
        return next;
      });
      try {
        const refreshed = await api.getGuestMediaReadUrl(attachmentId);
        setUrlOverrides((prev) => ({ ...prev, [attachmentId]: refreshed.signedUrl }));
        setFailedIds((prev) => {
          if (!prev.has(attachmentId)) return prev;
          const next = new Set(prev);
          next.delete(attachmentId);
          return next;
        });
      } catch {
        markFailed(attachmentId);
      } finally {
        setRefreshingIds((prev) => {
          if (!prev.has(attachmentId)) return prev;
          const next = new Set(prev);
          next.delete(attachmentId);
          return next;
        });
      }
    },
    [api, markFailed],
  );

  const closeLightbox = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog) {
      if (typeof dialog.close === 'function' && dialog.open) {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
    }
    setActiveIndex(null);
    const triggerId = lastTriggerIdRef.current;
    if (triggerId) {
      triggerRefs.current.get(triggerId)?.focus();
    }
  }, []);

  const openLightbox = useCallback(
    (index: number) => {
      const target = photos[index];
      if (!target) return;
      lastTriggerIdRef.current = target.attachmentId;
      setActiveIndex(index);
    },
    [photos],
  );

  const showPrevious = useCallback(() => {
    setActiveIndex((current) => {
      if (current === null || current <= 0) return current;
      const nextIndex = current - 1;
      const target = photos[nextIndex];
      if (target) lastTriggerIdRef.current = target.attachmentId;
      return nextIndex;
    });
  }, [photos]);

  const showNext = useCallback(() => {
    setActiveIndex((current) => {
      if (current === null || current >= photos.length - 1) return current;
      const nextIndex = current + 1;
      const target = photos[nextIndex];
      if (target) lastTriggerIdRef.current = target.attachmentId;
      return nextIndex;
    });
  }, [photos]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || activePhoto === null) return;
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    }
  }, [activePhoto]);

  useEffect(() => {
    if (activePhoto === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeLightbox();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        showPrevious();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        showNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activePhoto, closeLightbox, showNext, showPrevious]);

  return (
    <Card className="p-5">
      <section aria-labelledby="guest-photo-gallery-heading" className="flex flex-col gap-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Camera className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
            <h2
              id="guest-photo-gallery-heading"
              className="truncate text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-text"
            >
              {t('guest.photos.gallery_heading')}
            </h2>
          </div>
          <Badge variant="default" className="font-code text-[11px] font-semibold tabular-nums">
            {photos.length}
          </Badge>
        </div>

        {photos.length === 0 ? (
          <p className="rounded-xl border border-border/70 bg-surface-sunken/40 px-3.5 py-3 text-sm text-text-muted">
            {t('guest.photos.gallery_empty')}
          </p>
        ) : (
          <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {photos.map((photo, index) => {
              const failed = failedIds.has(photo.attachmentId);
              const refreshing = refreshingIds.has(photo.attachmentId);
              const url = resolveUrl(photo);
              const timeLabel = formatTime(photo.createdAt, locale);
              const sizeLabel = formatByteSize(photo.byteSize);

              return (
                <li key={photo.attachmentId} className="flex min-w-0 flex-col gap-1.5">
                  {failed ? (
                    <div className="flex aspect-square flex-col items-center justify-center gap-2 rounded-xl border border-border bg-surface-sunken/70 p-2 text-center">
                      <ImageOff className="size-5 shrink-0 text-text-subtle" aria-hidden="true" />
                      <p className="text-[11px] leading-tight text-text-muted">
                        {t('guest.photos.load_failed')}
                      </p>
                      <Button
                        variant="secondary"
                        size="md"
                        disabled={refreshing}
                        onClick={() => void refreshPhotoUrl(photo.attachmentId)}
                        className="min-h-11 w-full px-2 text-xs"
                      >
                        <RefreshCw
                          className={refreshing ? 'size-3.5 shrink-0 animate-spin motion-reduce:animate-none' : 'size-3.5 shrink-0'}
                          aria-hidden="true"
                        />
                        <span className="truncate">{t('guest.photos.refresh_url')}</span>
                      </Button>
                    </div>
                  ) : (
                    <button
                      ref={(node) => {
                        triggerRefs.current.set(photo.attachmentId, node);
                      }}
                      type="button"
                      aria-label={t('guest.photos.open_lightbox', {
                        index: index + 1,
                        total: photos.length,
                      })}
                      onClick={() => openLightbox(index)}
                      className="group relative aspect-square min-h-11 min-w-11 w-full cursor-pointer overflow-hidden rounded-xl border border-border/85 bg-surface-sunken transition-colors duration-150 ease-standard hover:border-border-strong motion-reduce:transition-none"
                    >
                      <img
                        src={url}
                        alt={t('guest.photos.open_lightbox', {
                          index: index + 1,
                          total: photos.length,
                        })}
                        loading="lazy"
                        onError={() => markFailed(photo.attachmentId)}
                        className="size-full object-cover transition-transform duration-200 ease-standard group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
                      />
                    </button>
                  )}

                  <div className="flex items-center justify-between gap-1 px-0.5 font-code text-[11px] text-text-subtle tabular-nums">
                    <time dateTime={photo.createdAt} title={formatDateTime(photo.createdAt, locale)}>
                      {timeLabel}
                    </time>
                    <span className="whitespace-nowrap">{sizeLabel}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {activePhoto && activeIndex !== null && (
        <dialog
          ref={dialogRef}
          aria-label={t('guest.photos.lightbox_label')}
          onCancel={(event) => {
            event.preventDefault();
            closeLightbox();
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              closeLightbox();
            }
          }}
          className="m-auto max-h-[92dvh] w-[min(94vw,56rem)] overflow-hidden rounded-2xl border border-border bg-surface-raised p-0 text-text shadow-lift backdrop:bg-surface/80 backdrop:backdrop-blur-md"
        >
          <div className="flex max-h-[92dvh] flex-col">
            <header className="flex items-center justify-between gap-3 border-b border-border/80 px-4 py-2.5 sm:px-5">
              <div className="flex min-w-0 flex-wrap items-center gap-2 font-code text-xs text-text-muted tabular-nums">
                <span className="font-semibold text-text">
                  {activeIndex + 1} / {photos.length}
                </span>
                <span aria-hidden="true">·</span>
                <time
                  dateTime={activePhoto.createdAt}
                  title={formatDateTime(activePhoto.createdAt, locale)}
                >
                  {formatTime(activePhoto.createdAt, locale)}
                </time>
                <span aria-hidden="true">·</span>
                <span>{formatByteSize(activePhoto.byteSize)}</span>
              </div>

              <button
                type="button"
                aria-label={t('guest.photos.lightbox_close')}
                onClick={closeLightbox}
                className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-border/80 bg-surface-sunken/70 text-text transition-colors duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken motion-reduce:transition-none"
              >
                <X className="size-4.5" aria-hidden="true" />
              </button>
            </header>

            <div className="relative flex min-h-64 flex-1 items-center justify-center overflow-auto bg-surface-sunken/50 p-4">
              {failedIds.has(activePhoto.attachmentId) ? (
                <div className="flex max-w-xs flex-col items-center gap-3 rounded-xl border border-border bg-surface-raised p-6 text-center shadow-raised">
                  <ImageOff className="size-7 text-text-subtle" aria-hidden="true" />
                  <p className="text-sm text-text-muted">{t('guest.photos.load_failed')}</p>
                  <Button
                    variant="secondary"
                    size="md"
                    disabled={refreshingIds.has(activePhoto.attachmentId)}
                    onClick={() => void refreshPhotoUrl(activePhoto.attachmentId)}
                  >
                    <RefreshCw
                      className={
                        refreshingIds.has(activePhoto.attachmentId)
                          ? 'size-4 shrink-0 animate-spin motion-reduce:animate-none'
                          : 'size-4 shrink-0'
                      }
                      aria-hidden="true"
                    />
                    <span>{t('guest.photos.refresh_url')}</span>
                  </Button>
                </div>
              ) : (
                <img
                  src={resolveUrl(activePhoto)}
                  alt={t('guest.photos.open_lightbox', {
                    index: activeIndex + 1,
                    total: photos.length,
                  })}
                  onError={() => markFailed(activePhoto.attachmentId)}
                  className="max-h-[70dvh] max-w-full rounded-xl object-contain"
                />
              )}
            </div>

            {photos.length > 1 && (
              <footer className="flex items-center justify-between gap-3 border-t border-border/80 px-4 py-2.5 sm:px-5">
                <Button
                  variant="secondary"
                  size="md"
                  disabled={activeIndex <= 0}
                  aria-label={t('guest.photos.lightbox_prev')}
                  onClick={showPrevious}
                >
                  <ChevronLeft className="size-4 shrink-0" aria-hidden="true" />
                  <span>{t('guest.photos.lightbox_prev')}</span>
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  disabled={activeIndex >= photos.length - 1}
                  aria-label={t('guest.photos.lightbox_next')}
                  onClick={showNext}
                >
                  <span>{t('guest.photos.lightbox_next')}</span>
                  <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
                </Button>
              </footer>
            )}
          </div>
        </dialog>
      )}
    </Card>
  );
}
