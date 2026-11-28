import type { ReactNode } from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { Skeleton } from '../../../components/ui/skeleton';
import type { LiveFeedStatus } from '../../../hooks/use-live-feed';
import { useI18n, type TranslationKey } from '../../../i18n';
import { cn } from '../../../lib/cn';

const FEED_KEY: Readonly<Record<LiveFeedStatus, TranslationKey>> = {
  idle: 'feed.status.idle',
  connecting: 'feed.status.connecting',
  live: 'feed.status.live',
  reconnecting: 'feed.status.reconnecting',
  error: 'feed.status.error',
};

/** Honest connection pill: says when updates are not live, offers a manual reconnect. */
export function FeedStatusLine({
  status,
  onReconnect,
  className,
}: {
  readonly status: LiveFeedStatus;
  readonly onReconnect: () => void;
  readonly className?: string;
}) {
  const { t } = useI18n();
  const live = status === 'live';
  const degraded = status === 'reconnecting' || status === 'error';
  return (
    <div
      role="status"
      className={cn(
        'inline-flex min-h-9 flex-wrap items-center gap-2 rounded-full border px-3 py-1 text-[12px] text-text-muted',
        live
          ? 'border-border/80 bg-surface-raised'
          : degraded
            ? 'border-changed/35 bg-changed-tint/40'
            : 'border-border/80 bg-surface-raised',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-2 shrink-0 rounded-full',
          live
            ? 'audit-live-dot bg-success'
            : degraded
              ? 'bg-changed'
              : 'border border-border-strong bg-transparent',
        )}
      />
      <span className={cn('font-medium tracking-[-0.005em]', live && 'text-text')}>
        {t(FEED_KEY[status])}
      </span>
      {degraded && (
        <Button variant="ghost" size="sm" onClick={onReconnect} className="gap-1.5 rounded-full">
          <RefreshCw className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{t('feed.reconnect')}</span>
        </Button>
      )}
    </div>
  );
}

/** Honest shimmer skeleton loading block (zero infinite spinners, AC11). */
export function LoadingBlock({ label }: { readonly label: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col gap-4 rounded-2xl border border-board-border bg-board p-5 text-board-text-muted shadow-raised"
    >
      <div className="flex items-center gap-2.5">
        <span aria-hidden="true" className="audit-live-dot size-2 shrink-0 rounded-full bg-accent" />
        <p className="text-[13.5px] font-medium tracking-[-0.01em] text-board-text-muted">{label}</p>
      </div>

      {/* Bento KPI shimmer row */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-hidden="true">
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            className="flex flex-col gap-3 rounded-xl border border-board-border/80 bg-board-raised p-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <Skeleton className="h-3 w-20 rounded-md" />
              <Skeleton className="size-7 rounded-lg" />
            </div>
            <Skeleton className="h-6 w-14 rounded-md" />
          </div>
        ))}
      </div>

      {/* Board columns shimmer */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-6" aria-hidden="true">
        {[0, 1, 2, 3, 4, 5].map((col) => (
          <div
            key={col}
            className="flex flex-col gap-2.5 rounded-xl border border-board-border/70 bg-board-raised/60 p-3"
          >
            <div className="flex items-center justify-between gap-2 pb-1">
              <Skeleton className="h-3 w-16 rounded-md" />
              <Skeleton className="size-5 rounded-full" />
            </div>
            <Skeleton className="h-24 w-full rounded-lg" />
            {col % 2 === 0 && <Skeleton className="h-16 w-full rounded-lg" />}
          </div>
        ))}
      </div>
    </div>
  );
}

export function ErrorBlock({
  title,
  message,
  onRetry,
  children,
}: {
  readonly title: string;
  readonly message: string;
  readonly onRetry?: () => void;
  readonly children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-3.5 rounded-2xl border border-changed/35 bg-surface-raised p-6 shadow-raised"
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-changed/30 bg-changed-tint text-changed-text"
        >
          <AlertTriangle className="size-4" />
        </span>
        <p className="text-[17px] leading-snug font-semibold tracking-[-0.015em] text-text">{title}</p>
      </div>
      <p className="text-[13.5px] leading-relaxed text-text-muted">{message}</p>
      {children}
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry} className="gap-1.5">
          <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{t('audit.board.retry')}</span>
        </Button>
      )}
    </div>
  );
}
