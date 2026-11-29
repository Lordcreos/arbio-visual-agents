import { useEffect, useState, type ReactNode } from 'react';
import type { PublicCase } from '@arbio/contracts';
import { Button } from '../../../components/ui/Button';
import { useI18n } from '../../../i18n';
import { formatTime } from '../../../lib/format';
import { ClockIcon } from '../intake/CategoryIcon';
import {
  nextUpdatePhase,
  nextUpdateTickMs,
  waitingOnOf,
  WAITING_OWNED_KEYS,
  WAITING_OWNED_NO_TIME_KEYS,
} from './status-model';

/** Refetch moments inside the 2-minute grace window, in case no live push arrived (§3.3). */
export const GRACE_REFETCH_OFFSETS_MS = [15_000, 45_000] as const;

export interface NextUpdateBadgeProps {
  readonly publicCase: PublicCase;
  /** serverTime − browser time (0 when unknown). Countdowns use the server's clock. */
  readonly clockOffsetMs: number;
  /** Silent refetch of the case (grace window, "Ask for an update now"). */
  readonly onRefresh: () => void;
  /** Opens "Talk to a person" when the promise is overdue; omitted when that is not possible. */
  readonly onTalkToPerson?: () => void;
}

/**
 * The "next update by HH:MM" promise as a tinted concierge ETA card with Lucide Clock.
 * Never shows a frozen 00:00: after the deadline it reads "Update in progress" for 2 minutes
 * (refetching), then an honest "Update delayed" in the blocked tone (never the `changed` colour).
 */
export function NextUpdateBadge({ publicCase, clockOffsetMs, onRefresh, onTalkToPerson }: NextUpdateBadgeProps) {
  const { t, locale } = useI18n();
  const [now, setNow] = useState(() => Date.now() + clockOffsetMs);
  const serverNow = now;
  const phase = nextUpdatePhase(publicCase, serverNow);
  const tickMs = nextUpdateTickMs(phase, serverNow);
  const nextUpdateBy = publicCase.handling?.nextUpdateBy ?? null;

  useEffect(() => {
    setNow(Date.now() + clockOffsetMs);
  }, [clockOffsetMs, nextUpdateBy]);

  useEffect(() => {
    const timer = setTimeout(() => setNow(Date.now() + clockOffsetMs), tickMs);
    return () => clearTimeout(timer);
  }, [now, tickMs, clockOffsetMs]);

  // Grace window: refetch at +15 s and +45 s past the deadline if nothing arrived by push.
  useEffect(() => {
    if (!nextUpdateBy || publicCase.status === 'resolved') return;
    const deadline = Date.parse(nextUpdateBy);
    if (!Number.isFinite(deadline)) return;
    const timers = GRACE_REFETCH_OFFSETS_MS.map((offset) => deadline + offset - (Date.now() + clockOffsetMs))
      .filter((wait) => wait > 0)
      .map((wait) => setTimeout(onRefresh, wait));
    return () => timers.forEach(clearTimeout);
    // onRefresh identity changes every render; the schedule only depends on the promise itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextUpdateBy, clockOffsetMs, publicCase.status]);

  if (phase.kind === 'hidden') return null;

  const label = (
    <p className="font-code text-[11px] font-semibold tracking-[0.04em] text-text-muted uppercase">
      {t('guest.hero.next_update_label')}
    </p>
  );

  if (phase.kind === 'calculating' || phase.kind === 'on_news') {
    const waitingOn = waitingOnOf(publicCase);
    return (
      <Box tone="neutral" phase={phase.kind}>
        <div className="flex items-center gap-1.5 text-text-muted">
          <ClockIcon className="size-3.5 shrink-0" />
          {label}
        </div>
        <p className="mt-1.5 text-[14px] font-semibold text-text">
          {t(phase.kind === 'calculating' ? 'guest.hero.next_update_calculating' : 'guest.hero.next_update_on_news')}
        </p>
        {waitingOn && <p className="mt-1 text-xs leading-snug text-text-muted">{t(WAITING_OWNED_NO_TIME_KEYS[waitingOn])}</p>}
      </Box>
    );
  }

  const time = formatTime(phase.at, locale);

  if (phase.kind === 'overdue') {
    return (
      <Box tone="blocked" phase={phase.kind}>
        <div className="flex items-start gap-2">
          <ClockIcon className="mt-0.5 size-4 shrink-0 opacity-85" />
          <div className="min-w-0 flex-1">
            <p className="text-[14px] leading-snug font-semibold">{t('guest.hero.next_update_overdue', { time })}</p>
            <p className="mt-1 text-xs leading-relaxed opacity-85 sm:text-[13px]">{t('guest.hero.next_update_overdue_body')}</p>
          </div>
        </div>
        <div className="mt-2.5 flex flex-col gap-2 min-[380px]:flex-row min-[380px]:flex-wrap">
          <Button variant="secondary" size="sm" onClick={onRefresh}>
            {t('guest.hero.next_update_request_now')}
          </Button>
          {onTalkToPerson && (
            <Button variant="secondary" size="sm" onClick={onTalkToPerson}>
              {t('guest.human.cta')}
            </Button>
          )}
        </div>
      </Box>
    );
  }

  if (phase.kind === 'checking') {
    return (
      <Box tone="accent" phase={phase.kind}>
        <div className="flex items-center gap-1.5 text-accent-text">
          <ClockIcon className="size-3.5 shrink-0" />
          <p className="font-code text-[11px] font-semibold tracking-[0.04em] uppercase">
            {t('guest.hero.next_update_label')}
          </p>
        </div>
        <p className="mt-1.5 text-[14px] font-semibold text-text">{t('guest.hero.next_update_checking')}</p>
        <p className="mt-0.5 text-xs leading-snug text-text-muted">{t('guest.hero.next_update_checking_body')}</p>
      </Box>
    );
  }

  const relative =
    phase.kind === 'under_minute'
      ? t('guest.hero.next_update_under_min')
      : phase.kind === 'soon'
        ? t('guest.hero.next_update_in', { minutes: phase.minutes })
        : t('guest.hero.next_update_in_about', { minutes: phase.minutes });
  const waitingOn = waitingOnOf(publicCase);
  const [before, after] = t('guest.hero.next_update_by', { time: '\u0000' }).split('\u0000');

  return (
    <Box tone="accent" phase={phase.kind}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-accent-text">
            <ClockIcon className="size-3.5 shrink-0" />
            <p className="font-code text-[11px] font-semibold tracking-[0.04em] uppercase">
              {t('guest.hero.next_update_label')}
            </p>
          </div>
          <span className="mt-1.5 inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-surface-raised/90 px-2.5 py-0.5 font-code text-[11.5px] font-medium text-text-muted tabular-nums shadow-2xs">
            <span className="relative flex size-1.5 shrink-0" aria-hidden="true">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-55 motion-reduce:hidden" />
              <span className="relative inline-flex size-1.5 rounded-full bg-success" />
            </span>
            {relative}
          </span>
        </div>
        <div className="shrink-0 text-right">
          <p className="font-code text-[16px] leading-tight font-bold tracking-[-0.015em] text-accent-text tabular-nums">
            {before}
            <time dateTime={phase.at}>{time}</time>
            {after}
          </p>
        </div>
      </div>
      <p className="mt-2.5 border-t border-accent/15 pt-2 text-xs leading-snug text-text-muted">
        {waitingOn ? t(WAITING_OWNED_KEYS[waitingOn], { time }) : t('guest.hero.next_update_promise')}
      </p>
    </Box>
  );
}

function Box({
  tone,
  phase,
  children,
}: {
  readonly tone: 'accent' | 'neutral' | 'blocked';
  readonly phase: string;
  readonly children: ReactNode;
}) {
  const toneClass =
    tone === 'accent'
      ? 'border border-accent/25 bg-accent/[0.08] text-text shadow-2xs'
      : tone === 'blocked'
        ? 'bg-blocked text-on-blocked'
        : 'border border-border/80 bg-surface-sunken/70 text-text';
  return (
    <div data-next-update={phase} className={`mt-2.5 rounded-xl px-3.5 py-3 ${toneClass}`}>
      {children}
    </div>
  );
}
