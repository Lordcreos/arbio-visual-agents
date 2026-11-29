import { Button } from '../../../components/ui/Button';
import { useI18n } from '../../../i18n';
import { formatTime } from '../../../lib/format';
import { RefreshIcon, WifiOffIcon } from '../intake/CategoryIcon';

export interface OfflineBannerProps {
  /** Client time of the last good snapshot. */
  readonly syncedAt: number;
  readonly onRefresh: () => void;
}

/**
 * Honest offline state (GUEST_STATUS_UX §3.7): we never pretend to be live. Blocked tone, never
 * the `changed` colour; shows when the snapshot on screen was taken and offers a manual refresh.
 */
export function OfflineBanner({ syncedAt, onRefresh }: OfflineBannerProps) {
  const { t, locale } = useI18n();
  return (
    <div
      role="status"
      data-offline-banner
      className="flex items-center justify-between gap-3 rounded-2xl bg-blocked px-3.5 py-2.5 text-on-blocked shadow-raised sm:px-4 sm:py-3"
    >
      <p className="flex min-w-0 items-start gap-2.5 text-[13px] leading-snug font-medium sm:items-center sm:text-sm">
        <WifiOffIcon className="mt-0.5 size-4 shrink-0 opacity-85 sm:mt-0" />
        <span>{t('guest.offline.banner', { time: formatTime(syncedAt, locale) })}</span>
      </p>
      <Button size="sm" variant="secondary" onClick={onRefresh} className="shrink-0">
        <RefreshIcon className="size-3.5" />
        {t('guest.offline.refresh')}
      </Button>
    </div>
  );
}
