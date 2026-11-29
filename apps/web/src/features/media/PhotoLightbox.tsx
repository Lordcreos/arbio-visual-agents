import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  ImageOff,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { UiLocale } from '@arbio/contracts';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/Button';
import {
  DURATION_ENTER_S,
  EASE_OUT,
  TRANSITION_EXIT,
  TRANSITION_INSTANT,
} from '../../components/ui/motion';
import { cn } from '../../lib/cn';
import { formatDateTime } from '../../lib/format';
import {
  formatPhotoSize,
  interpolateMediaLabel,
  type MediaPhotoItem,
} from './media-types';

export interface PhotoLightboxLabels {
  readonly dialogLabel: string;
  readonly close: string;
  readonly previous: string;
  readonly next: string;
  readonly openInNewTab: string;
  readonly download: string;
  readonly refreshLink: string;
  readonly refreshing: string;
  readonly loadError: string;
  readonly aiReviewed: string;
  readonly counter: string;
  readonly photoAlt: string;
}

export const DEFAULT_PHOTO_LIGHTBOX_LABELS: PhotoLightboxLabels = {
  dialogLabel: 'Photo viewer',
  close: 'Close photo viewer',
  previous: 'Previous photo',
  next: 'Next photo',
  openInNewTab: 'Open in new tab',
  download: 'Download',
  refreshLink: 'Refresh image',
  refreshing: 'Refreshing…',
  loadError: 'Unable to load this photo. Its signed link may have expired.',
  aiReviewed: 'AI-reviewed',
  counter: '{{current}} / {{total}}',
  photoAlt: 'Case photo {{index}}',
};

export interface PhotoLightboxProps {
  readonly photos: readonly MediaPhotoItem[];
  readonly activeIndex: number | null;
  readonly onClose: () => void;
  readonly onIndexChange: (nextIndex: number) => void;
  readonly locale?: UiLocale;
  readonly labels?: Partial<PhotoLightboxLabels>;
  /** Optional refreshed signed-URL lookup by attachmentId (overrides photo.signedUrl). */
  readonly resolvedUrls?: Readonly<Record<string, string>>;
  /** Optional signed-URL refresh callback when an image fails to load. */
  readonly onRefreshUrl?: (attachmentId: string) => Promise<string | void> | void;
  /** Optional custom caption / provenance slot rendered beneath the image. */
  readonly renderCaption?: (photo: MediaPhotoItem, index: number) => ReactNode;
}

function safeFormatDateTime(value: string, locale: UiLocale): string {
  try {
    return formatDateTime(value, locale);
  } catch {
    return value;
  }
}

export function PhotoLightbox({
  photos,
  activeIndex,
  onClose,
  onIndexChange,
  locale = 'en',
  labels: labelOverrides,
  resolvedUrls,
  onRefreshUrl,
  renderCaption,
}: PhotoLightboxProps) {
  const titleId = useId();
  const reduceMotion = useReducedMotion();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const [failedUrlMap, setFailedUrlMap] = useState<Readonly<Record<string, string>>>({});
  const [localUrls, setLocalUrls] = useState<Readonly<Record<string, string>>>({});
  const [refreshingId, setRefreshingId] = useState<string | null>(null);

  const labels: PhotoLightboxLabels = {
    ...DEFAULT_PHOTO_LIGHTBOX_LABELS,
    ...labelOverrides,
  };

  const isOpen =
    activeIndex !== null &&
    activeIndex >= 0 &&
    activeIndex < photos.length &&
    photos.length > 0;
  const currentIndex = isOpen ? activeIndex : 0;
  const activePhoto = isOpen ? photos[currentIndex] : undefined;
  const hasMultiple = photos.length > 1;

  const goPrevious = () => {
    if (!hasMultiple) return;
    const next = (currentIndex - 1 + photos.length) % photos.length;
    onIndexChange(next);
  };

  const goNext = () => {
    if (!hasMultiple) return;
    const next = (currentIndex + 1) % photos.length;
    onIndexChange(next);
  };

  // Keyboard shortcuts: Escape to close, ArrowLeft / ArrowRight to step.
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'ArrowLeft' && photos.length > 1) {
        event.preventDefault();
        onIndexChange((currentIndex - 1 + photos.length) % photos.length);
      } else if (event.key === 'ArrowRight' && photos.length > 1) {
        event.preventDefault();
        onIndexChange((currentIndex + 1) % photos.length);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, currentIndex, photos.length, onClose, onIndexChange]);

  // Focus management and body scroll lock while modal is open.
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    closeButtonRef.current?.focus();

    return () => {
      document.body.style.overflow = prevOverflow;
      previousFocusRef.current?.focus();
    };
  }, [isOpen]);

  if (!isOpen || !activePhoto || typeof document === 'undefined') {
    return null;
  }

  const displayUrl =
    localUrls[activePhoto.attachmentId] ??
    resolvedUrls?.[activePhoto.attachmentId] ??
    activePhoto.signedUrl;
  const hasLoadError = failedUrlMap[activePhoto.attachmentId] === displayUrl;
  const isRefreshing = refreshingId === activePhoto.attachmentId;

  const photoAlt =
    activePhoto.alt ??
    interpolateMediaLabel(labels.photoAlt, { index: currentIndex + 1 });
  const counterText = interpolateMediaLabel(labels.counter, {
    current: currentIndex + 1,
    total: photos.length,
  });

  const handleRefresh = async () => {
    if (!onRefreshUrl || isRefreshing) return;
    const targetId = activePhoto.attachmentId;
    setRefreshingId(targetId);
    try {
      const nextUrl = await onRefreshUrl(targetId);
      if (typeof nextUrl === 'string' && nextUrl.length > 0) {
        setLocalUrls((prev) => ({ ...prev, [targetId]: nextUrl }));
        setFailedUrlMap((prev) => {
          const next = { ...prev };
          delete next[targetId];
          return next;
        });
      }
    } catch {
      // Keep error state visible so the user can retry.
    } finally {
      setRefreshingId((current) => (current === targetId ? null : current));
    }
  };

  const handleImageError = () => {
    setFailedUrlMap((prev) => ({
      ...prev,
      [activePhoto.attachmentId]: displayUrl,
    }));
  };

  const customCaption = renderCaption ? renderCaption(activePhoto, currentIndex) : null;

  const dialogContent = (
    <AnimatePresence>
      <motion.div
        key="photo-lightbox-backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        initial={reduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={reduceMotion ? { opacity: 0, transition: TRANSITION_INSTANT } : { opacity: 0, transition: TRANSITION_EXIT }}
        transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            onClose();
          }
        }}
        className="fixed inset-0 z-50 flex items-center justify-center bg-surface/92 p-3 backdrop-blur-xl sm:p-6"
      >
        <motion.div
          initial={reduceMotion ? false : { opacity: 0, scale: 0.97 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={reduceMotion ? { opacity: 0, transition: TRANSITION_INSTANT } : { opacity: 0, scale: 0.98, transition: TRANSITION_EXIT }}
          transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
          className="flex max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-border/90 bg-surface-raised text-text shadow-lift"
        >
          {/* Top Bar */}
          <header className="flex items-center justify-between gap-3 border-b border-border/80 px-4 py-2.5 sm:px-5">
            <div className="flex min-w-0 items-center gap-2.5">
              <h2 id={titleId} className="truncate text-sm font-semibold tracking-[-0.01em] text-text">
                {labels.dialogLabel}
              </h2>
              <span className="font-code text-xs text-text-muted tabular-nums">{counterText}</span>
              {activePhoto.aiReviewed && (
                <Badge variant="accent" className="hidden sm:inline-flex">
                  <Sparkles className="size-3" aria-hidden="true" />
                  <span>{labels.aiReviewed}</span>
                </Badge>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <a
                href={displayUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(
                  'inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-border/80 bg-surface-sunken/70 px-3 text-xs font-semibold text-text',
                  'transition-colors duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken motion-reduce:transition-none',
                )}
              >
                <ExternalLink className="size-4" aria-hidden="true" />
                <span className="hidden sm:inline">{labels.openInNewTab}</span>
              </a>

              <a
                href={displayUrl}
                download
                rel="noopener noreferrer"
                className={cn(
                  'inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-border/80 bg-surface-sunken/70 px-3 text-xs font-semibold text-text',
                  'transition-colors duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken motion-reduce:transition-none',
                )}
              >
                <Download className="size-4" aria-hidden="true" />
                <span className="hidden sm:inline">{labels.download}</span>
              </a>

              <button
                ref={closeButtonRef}
                type="button"
                onClick={onClose}
                aria-label={labels.close}
                className={cn(
                  'inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-border/80 bg-surface-raised text-text',
                  'transition-colors duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken motion-reduce:transition-none',
                )}
              >
                <X className="size-5" aria-hidden="true" />
              </button>
            </div>
          </header>

          {/* Image Stage */}
          <div className="relative flex min-h-[280px] flex-1 items-center justify-center overflow-hidden bg-surface-sunken/75 p-4 sm:p-6">
            {hasMultiple && (
              <button
                type="button"
                onClick={goPrevious}
                aria-label={labels.previous}
                className={cn(
                  'absolute left-3 z-10 inline-flex size-11 cursor-pointer items-center justify-center rounded-full border border-border/90 bg-surface-raised/90 text-text shadow-raised backdrop-blur-md',
                  'transition-colors duration-150 ease-standard hover:bg-surface-raised motion-reduce:transition-none',
                )}
              >
                <ChevronLeft className="size-5" aria-hidden="true" />
              </button>
            )}

            {hasLoadError ? (
              <div className="flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-border bg-surface-raised px-6 py-6 text-center shadow-raised">
                <ImageOff className="size-7 text-text-subtle" aria-hidden="true" />
                <p className="text-sm text-text-muted">{labels.loadError}</p>
                {onRefreshUrl && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    disabled={isRefreshing}
                    onClick={() => void handleRefresh()}
                    className="min-h-11"
                  >
                    <RefreshCw
                      className={cn('size-4', isRefreshing && 'animate-spin motion-reduce:animate-none')}
                      aria-hidden="true"
                    />
                    <span>{isRefreshing ? labels.refreshing : labels.refreshLink}</span>
                  </Button>
                )}
              </div>
            ) : (
              <img
                key={`${activePhoto.attachmentId}-${displayUrl}`}
                src={displayUrl}
                alt={photoAlt}
                onError={handleImageError}
                className="max-h-[64dvh] max-w-full rounded-xl object-contain shadow-raised"
              />
            )}

            {hasMultiple && (
              <button
                type="button"
                onClick={goNext}
                aria-label={labels.next}
                className={cn(
                  'absolute right-3 z-10 inline-flex size-11 cursor-pointer items-center justify-center rounded-full border border-border/90 bg-surface-raised/90 text-text shadow-raised backdrop-blur-md',
                  'transition-colors duration-150 ease-standard hover:bg-surface-raised motion-reduce:transition-none',
                )}
              >
                <ChevronRight className="size-5" aria-hidden="true" />
              </button>
            )}
          </div>

          {/* Caption / Provenance Footer */}
          <footer className="flex flex-col gap-2 border-t border-border/80 bg-surface-raised px-4 py-3 sm:px-5">
            {customCaption ? (
              customCaption
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
                <div className="flex min-w-0 flex-col gap-0.5">
                  {activePhoto.caption && (
                    <p className="text-sm font-medium text-text">{activePhoto.caption}</p>
                  )}
                  {activePhoto.provenance && (
                    <p className="text-xs text-text-muted">{activePhoto.provenance}</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 font-code text-[11.5px] text-text-subtle tabular-nums">
                  <span>{safeFormatDateTime(activePhoto.createdAt, locale)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatPhotoSize(activePhoto.byteSize)}</span>
                  {activePhoto.aiReviewed && (
                    <Badge variant="accent" className="sm:hidden">
                      <Sparkles className="size-3" aria-hidden="true" />
                      <span>{labels.aiReviewed}</span>
                    </Badge>
                  )}
                </div>
              </div>
            )}
          </footer>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );

  return createPortal(dialogContent, document.body);
}
