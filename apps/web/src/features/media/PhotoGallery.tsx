import { useRef, useState, type ReactNode } from 'react';
import { ImageOff, RefreshCw, Sparkles, ZoomIn } from 'lucide-react';
import type { UiLocale } from '@arbio/contracts';
import { Badge } from '../../components/ui/badge';
import { cn } from '../../lib/cn';
import { formatDateTime, formatTime } from '../../lib/format';
import {
  formatPhotoSize,
  interpolateMediaLabel,
  type MediaPhotoItem,
} from './media-types';
import {
  PhotoLightbox,
  type PhotoLightboxLabels,
} from './PhotoLightbox';

export interface PhotoGalleryLabels {
  readonly galleryLabel: string;
  readonly openPhoto: string;
  readonly aiReviewed: string;
  readonly expiredLink: string;
  readonly refreshLink: string;
  readonly refreshing: string;
  readonly empty: string;
  readonly photoAlt: string;
}

export const DEFAULT_PHOTO_GALLERY_LABELS: PhotoGalleryLabels = {
  galleryLabel: 'Case photos',
  openPhoto: 'Inspect photo {{index}} of {{total}}',
  aiReviewed: 'AI-reviewed',
  expiredLink: 'Photo link expired',
  refreshLink: 'Refresh',
  refreshing: 'Refreshing…',
  empty: 'No photos attached yet.',
  photoAlt: 'Case photo {{index}}',
};

export interface PhotoGalleryProps {
  readonly photos: readonly MediaPhotoItem[];
  readonly locale?: UiLocale;
  /** Marks all tiles as AI-reviewed unless overridden per item (`photo.aiReviewed`). */
  readonly showAiReviewedBadge?: boolean;
  /** Renders an empty state block when `photos` is empty (default false). */
  readonly showEmptyState?: boolean;
  /**
   * Called automatically (once) when an image fails to load, and on manual Refresh button click.
   * Returning a new signed URL string immediately swaps the image source.
   */
  readonly onRefreshUrl?: (attachmentId: string) => Promise<string | void> | void;
  /** Optional custom caption / provenance slot passed through to `PhotoLightbox`. */
  readonly renderLightboxCaption?: (photo: MediaPhotoItem, index: number) => ReactNode;
  readonly labels?: Partial<PhotoGalleryLabels>;
  readonly lightboxLabels?: Partial<PhotoLightboxLabels>;
  readonly className?: string;
}

function safeFormatDateTime(value: string, locale: UiLocale): string {
  try {
    return formatDateTime(value, locale);
  } catch {
    return value;
  }
}

function safeFormatTime(value: string, locale: UiLocale): string {
  try {
    return formatTime(value, locale);
  } catch {
    return value;
  }
}

export function PhotoGallery({
  photos,
  locale = 'en',
  showAiReviewedBadge = false,
  showEmptyState = false,
  onRefreshUrl,
  renderLightboxCaption,
  labels: labelOverrides,
  lightboxLabels,
  className,
}: PhotoGalleryProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [refreshedUrls, setRefreshedUrls] = useState<Readonly<Record<string, string>>>({});
  const [failedUrlMap, setFailedUrlMap] = useState<Readonly<Record<string, string>>>({});
  const [refreshingIds, setRefreshingIds] = useState<Readonly<Record<string, boolean>>>({});
  const autoRetriedRef = useRef<Set<string>>(new Set());

  const labels: PhotoGalleryLabels = {
    ...DEFAULT_PHOTO_GALLERY_LABELS,
    ...labelOverrides,
  };

  if (photos.length === 0) {
    if (!showEmptyState) return null;
    return (
      <div className={cn('rounded-xl border border-border/80 bg-surface-sunken/50 px-4 py-5 text-center text-xs text-text-muted', className)}>
        {labels.empty}
      </div>
    );
  }

  const refreshSignedUrl = async (attachmentId: string): Promise<string | void> => {
    if (!onRefreshUrl) return undefined;
    setRefreshingIds((prev) => ({ ...prev, [attachmentId]: true }));
    try {
      const nextUrl = await onRefreshUrl(attachmentId);
      if (typeof nextUrl === 'string' && nextUrl.length > 0) {
        setRefreshedUrls((prev) => ({ ...prev, [attachmentId]: nextUrl }));
        setFailedUrlMap((prev) => {
          const next = { ...prev };
          delete next[attachmentId];
          return next;
        });
        return nextUrl;
      }
      return undefined;
    } catch {
      return undefined;
    } finally {
      setRefreshingIds((prev) => {
        const next = { ...prev };
        delete next[attachmentId];
        return next;
      });
    }
  };

  const handleThumbnailError = (photo: MediaPhotoItem, currentUrl: string) => {
    setFailedUrlMap((prev) => ({ ...prev, [photo.attachmentId]: currentUrl }));

    if (onRefreshUrl && !autoRetriedRef.current.has(photo.attachmentId)) {
      autoRetriedRef.current.add(photo.attachmentId);
      void refreshSignedUrl(photo.attachmentId);
    }
  };

  const enrichedPhotos: MediaPhotoItem[] = photos.map((photo) => ({
    ...photo,
    aiReviewed: photo.aiReviewed ?? showAiReviewedBadge,
  }));

  return (
    <>
      <ul
        aria-label={labels.galleryLabel}
        className={cn('grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4', className)}
      >
        {enrichedPhotos.map((photo, index) => {
          const displayUrl = refreshedUrls[photo.attachmentId] ?? photo.signedUrl;
          const isFailed = failedUrlMap[photo.attachmentId] === displayUrl;
          const isRefreshing = Boolean(refreshingIds[photo.attachmentId]);
          const photoAlt =
            photo.alt ??
            interpolateMediaLabel(labels.photoAlt, { index: index + 1 });
          const openAriaLabel = interpolateMediaLabel(labels.openPhoto, {
            index: index + 1,
            total: enrichedPhotos.length,
          });

          return (
            <li
              key={photo.attachmentId}
              className="flex flex-col overflow-hidden rounded-xl border border-border/90 bg-surface-raised shadow-2xs"
            >
              <div className="relative aspect-[4/3] w-full overflow-hidden bg-surface-sunken">
                {isFailed ? (
                  <div className="flex size-full flex-col items-center justify-center gap-2 px-3 text-center">
                    <ImageOff className="size-5 text-text-subtle" aria-hidden="true" />
                    <span className="text-[11.5px] text-text-muted">{labels.expiredLink}</span>
                    {onRefreshUrl && (
                      <button
                        type="button"
                        disabled={isRefreshing}
                        onClick={() => void refreshSignedUrl(photo.attachmentId)}
                        className={cn(
                          'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg border border-border-strong/80 bg-surface-raised px-3 text-xs font-semibold text-text shadow-2xs',
                          'transition-colors duration-150 ease-standard hover:bg-surface-sunken motion-reduce:transition-none',
                          'disabled:cursor-not-allowed disabled:opacity-50',
                        )}
                      >
                        <RefreshCw
                          className={cn('size-3.5', isRefreshing && 'animate-spin motion-reduce:animate-none')}
                          aria-hidden="true"
                        />
                        <span>{isRefreshing ? labels.refreshing : labels.refreshLink}</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveIndex(index)}
                    aria-label={openAriaLabel}
                    className="group relative block size-full min-h-11 cursor-pointer overflow-hidden focus-visible:outline-none"
                  >
                    <img
                      src={displayUrl}
                      alt={photoAlt}
                      loading="lazy"
                      onError={() => handleThumbnailError(photo, displayUrl)}
                      className="size-full object-cover transition-transform duration-200 ease-standard group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute right-2 bottom-2 inline-flex size-7 items-center justify-center rounded-full border border-border/80 bg-surface-raised/88 text-text opacity-0 shadow-xs backdrop-blur-sm transition-opacity duration-150 ease-standard group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none"
                    >
                      <ZoomIn className="size-3.5" />
                    </span>
                  </button>
                )}

                {photo.aiReviewed && (
                  <div className="pointer-events-none absolute top-2 left-2">
                    <Badge
                      variant="accent"
                      className="bg-surface-raised/90 px-2 py-0.5 text-[10.5px] shadow-2xs backdrop-blur-sm"
                    >
                      <Sparkles className="size-3" aria-hidden="true" />
                      <span>{labels.aiReviewed}</span>
                    </Badge>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-1.5 px-2.5 py-1.5">
                <span
                  title={safeFormatDateTime(photo.createdAt, locale)}
                  className="truncate font-code text-[11px] text-text-muted tabular-nums"
                >
                  {safeFormatTime(photo.createdAt, locale)}
                </span>
                <span className="shrink-0 font-code text-[11px] text-text-subtle tabular-nums">
                  {formatPhotoSize(photo.byteSize)}
                </span>
              </div>
            </li>
          );
        })}
      </ul>

      <PhotoLightbox
        photos={enrichedPhotos}
        activeIndex={activeIndex}
        onClose={() => setActiveIndex(null)}
        onIndexChange={setActiveIndex}
        locale={locale}
        resolvedUrls={refreshedUrls}
        onRefreshUrl={onRefreshUrl ? refreshSignedUrl : undefined}
        renderCaption={renderLightboxCaption}
        labels={lightboxLabels}
      />
    </>
  );
}
