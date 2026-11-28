import type { ReactNode } from 'react';
import { Button } from '../../../components/ui/Button';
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
  return (
    <div
      role="status"
      className={cn(
        'inline-flex min-h-9 flex-wrap items-center gap-2 rounded-full border border-border/80 bg-surface-raised px-3 py-1 text-[12.5px] text-text-muted',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-2 shrink-0 rounded-full',
          live ? 'audit-live-dot bg-success' : 'border border-border-strong bg-transparent',
        )}
      />
      <span className={cn('font-medium tracking-[-0.005em]', live && 'text-text')}>
        {t(FEED_KEY[status])}
      </span>
      {(status === 'reconnecting' || status === 'error') && (
        <Button variant="ghost" size="sm" onClick={onReconnect} className="rounded-full">
          {t('feed.reconnect')}
        </Button>
      )}
    </div>
  );
}

export function LoadingBlock({ label }: { readonly label: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-3 rounded-2xl border border-board-border bg-board px-6 py-12 text-board-text-muted shadow-raised"
    >
      <span aria-hidden="true" className="audit-live-dot size-2 shrink-0 rounded-full bg-accent" />
      <p className="text-[14.5px] font-medium tracking-[-0.01em]">{label}</p>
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
      className="flex flex-col items-start gap-3 rounded-2xl border border-border bg-surface-raised p-6 shadow-raised"
    >
      <p className="text-[18px] leading-snug font-semibold tracking-[-0.015em] text-text">{title}</p>
      <p className="text-[14px] leading-relaxed text-text-muted">{message}</p>
      {children}
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          {t('audit.board.retry')}
        </Button>
      )}
    </div>
  );
}
