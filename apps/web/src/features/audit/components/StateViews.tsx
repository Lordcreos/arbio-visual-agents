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
        'inline-flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface-raised px-3 py-1.5 text-sm text-text-muted',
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
      <span className={cn('text-[13px] font-medium', live && 'text-text')}>{t(FEED_KEY[status])}</span>
      {(status === 'reconnecting' || status === 'error') && (
        <Button variant="ghost" size="sm" onClick={onReconnect}>
          {t('feed.reconnect')}
        </Button>
      )}
    </div>
  );
}

export function LoadingBlock({ label }: { readonly label: string }) {
  return (
    <div role="status" aria-live="polite" className="rounded-lg border border-board-border bg-board px-6 py-10 text-board-text-muted shadow-raised">
      <p className="font-board text-[16px] font-semibold tracking-[0.08em] uppercase">{label}</p>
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
    <div role="alert" className="flex flex-col items-start gap-3 rounded-lg border border-border-strong bg-surface-raised p-6 shadow-raised">
      <p className="font-board text-[22px] font-semibold tracking-[0.03em] text-text uppercase">{title}</p>
      <p className="text-base text-text-muted">{message}</p>
      {children}
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          {t('audit.board.retry')}
        </Button>
      )}
    </div>
  );
}
