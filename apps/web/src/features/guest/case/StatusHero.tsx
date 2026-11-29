import { useRef, type RefObject } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { PublicCase } from '@arbio/contracts';
import { Button } from '../../../components/ui/Button';
import { Chip } from '../../../components/ui/Chip';
import { SPRING_SETTLE, TRANSITION_EXIT, TRANSITION_INSTANT } from '../../../components/ui/motion';
import { useI18n, type I18nContextValue } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatDateTime, formatTime } from '../../../lib/format';
import { translateExtraTimelineKey } from './case-extras-i18n';
import { LiveProgressRail } from './LiveProgressRail';
import { NextUpdateBadge } from './NextUpdateBadge';
import { heroChipKey, heroSentence, heroTone, lastActionOf, nextUpdatePhase, ownerLabel, type LastAction } from './status-model';

type I18n = Pick<I18nContextValue, 't' | 'tDynamic' | 'locale'>;

/** Translates a persisted summary ref; unknown keys fall back to "Case updated" (never raw keys). */
export function summaryText(i18n: I18n, key: string, params: Readonly<Record<string, string | number>> = {}): string {
  const resolved: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(params)) {
    resolved[name] =
      (name === 'service' || name === 'kind') && typeof value === 'string'
        ? i18n.tDynamic(`guest.service.kind.${value}`, undefined, 'guest.service.kind.other')
        : value;
  }
  return i18n.tDynamic(key, resolved, 'guest.timeline.updated');
}

function lastActionText(i18n: I18n, action: LastAction): string {
  if (action.dynamicKey) {
    return (
      translateExtraTimelineKey(i18n, action.dynamicKey, action.params) ??
      summaryText(i18n, action.dynamicKey, action.params)
    );
  }
  return i18n.t(action.key ?? 'guest.hero.last_action.updated');
}

export function heroSentenceText(i18n: I18n, publicCase: PublicCase): string {
  const sentence = heroSentence(publicCase);
  return i18n.t(sentence.key, {
    service: sentence.serviceKey ? i18n.t(sentence.serviceKey) : '',
    time: sentence.scheduledFor ? formatDateTime(sentence.scheduledFor, i18n.locale) : '',
    name: sentence.name ?? '',
  });
}

export interface StatusHeroProps {
  readonly publicCase: PublicCase;
  readonly clockOffsetMs: number;
  /** "Changed since you last looked" (held until Seen; DESIGN.md › One Change Colour Rule). */
  readonly changed: boolean;
  readonly onSeen: () => void;
  readonly onRefresh: () => void;
  readonly onTalkToPerson?: () => void;
  /** Optional mobile view callback before focusing the chat composer. */
  readonly onFocusChat?: () => void;
  /** Polite live-region text when the status or tracks advance. */
  readonly announcement: string;
  readonly headingRef?: RefObject<HTMLHeadingElement | null>;
  /** Reveals the full Handled by / Last step + NextUpdateBadge block on mobile (<1100px). */
  readonly expandedOnMobile?: boolean;
}

/**
 * Luxury Concierge StatusHero (GUEST_STATUS_UX §3.3): what is happening right now, who owns it,
 * the last real persisted step with its timestamp, and when we will write next.
 */
export function StatusHero({
  publicCase,
  clockOffsetMs,
  changed,
  onSeen,
  onRefresh,
  onTalkToPerson,
  onFocusChat,
  announcement,
  headingRef,
  expandedOnMobile = false,
}: StatusHeroProps) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const reduceMotion = useReducedMotion();
  const ownRef = useRef<HTMLHeadingElement | null>(null);
  const ref = headingRef ?? ownRef;

  const owner = ownerLabel(publicCase);
  const ownerText = t(owner.key, { name: owner.name ?? '' });
  const lastAction = lastActionOf(publicCase);
  const lastStepLabel = lastAction ? lastActionText(i18n, lastAction) : null;
  const sentence = heroSentenceText(i18n, publicCase);
  const chipLabel = t(heroChipKey(publicCase));
  const nextUpdatePhaseNow = nextUpdatePhase(publicCase, Date.now() + clockOffsetMs);
  const isOverdue = nextUpdatePhaseNow.kind === 'overdue';
  const nextUpdateBy = publicCase.status !== 'resolved' ? (publicCase.handling?.nextUpdateBy ?? null) : null;
  const compactSecondary = nextUpdateBy
    ? t('guest.hero.next_update_by', { time: formatTime(nextUpdateBy, locale) })
    : lastStepLabel;
  const compactSummaryLine = compactSecondary
    ? `${ownerText} · ${compactSecondary}`
    : `${t('guest.hero.owner_label')}: ${ownerText}`;

  const handleSeen = () => {
    onSeen();
    requestAnimationFrame(() => ref.current?.focus());
  };

  const focusComposer = () => {
    onFocusChat?.();
    requestAnimationFrame(() => {
      const composer = document.getElementById('guest-composer');
      composer?.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
      composer?.focus({ preventScroll: true });
    });
  };

  return (
    <section aria-labelledby="status-hero-label" data-status-hero data-status={publicCase.status}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p
          id="status-hero-label"
          className="font-code text-[11px] font-semibold tracking-[0.06em] text-text-subtle uppercase"
        >
          {t('guest.hero.label')}
        </p>
        <span className="flex flex-wrap items-center gap-1.5">
          <Chip tone={changed ? 'changed' : heroTone(publicCase)}>
            {changed && <span className="sr-only">{t('guest.changed')}: </span>}
            {chipLabel}
          </Chip>
          <AnimatePresence initial={false}>
            {changed && (
              <motion.button
                key="guest-seen"
                type="button"
                initial={reduceMotion ? false : { scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={reduceMotion ? { opacity: 0, transition: TRANSITION_INSTANT } : { scale: 0.9, opacity: 0, transition: TRANSITION_EXIT }}
                transition={reduceMotion ? TRANSITION_INSTANT : SPRING_SETTLE}
                onClick={handleSeen}
                className="relative inline-flex h-7 cursor-pointer items-center rounded-full border border-border-strong bg-surface-raised px-3 text-xs font-semibold text-text shadow-2xs transition-colors duration-150 hover:bg-surface-sunken before:absolute before:-inset-y-2 before:inset-x-0 before:content-['']"
              >
                {t('guest.seen')}
              </motion.button>
            )}
          </AnimatePresence>
        </span>
      </div>

      <h3
        ref={ref}
        tabIndex={-1}
        className="mt-1.5 font-display text-[15.5px] leading-[1.28] font-semibold tracking-[-0.02em] text-pretty break-words text-text outline-none focus-visible:ring-2 focus-visible:ring-focus min-[1100px]:mt-2 min-[1100px]:text-[21px] min-[1100px]:leading-[1.25] min-[1100px]:tracking-[-0.022em]"
      >
        {sentence}
      </h3>

      <LiveProgressRail
        publicCase={publicCase}
        className="mt-2 px-2.5 py-2 min-[1100px]:mt-3 min-[1100px]:px-3 min-[1100px]:py-2.5"
      />

      {!expandedOnMobile && (
        <p
          data-status-compact-summary
          className="mt-2 flex items-center gap-2 truncate text-xs text-text-muted min-[1100px]:hidden"
        >
          <span className="relative flex size-2 shrink-0" aria-hidden="true">
            {owner.mark === 'assistant' && publicCase.status !== 'resolved' && (
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-agent-concierge opacity-50 motion-reduce:hidden" />
            )}
            <span
              className={cn(
                'relative inline-flex size-2 rounded-full',
                owner.mark === 'assistant' && 'bg-agent-concierge',
                owner.mark === 'person' && 'bg-changed',
                owner.mark === 'pending' && 'border-[1.5px] border-border-strong',
              )}
            />
          </span>
          <span className="min-w-0 truncate font-medium">{compactSummaryLine}</span>
        </p>
      )}

      {publicCase.status === 'waiting_on_you' && (
        <Button variant="primary" size="sm" className="mt-2 w-full sm:w-auto min-[1100px]:mt-2.5" onClick={focusComposer}>
          {t('guest.hero.answer_in_chat')}
        </Button>
      )}

      <dl
        className={cn(
          'mt-2.5 divide-y divide-border/70 rounded-xl border border-border/80 bg-surface-sunken/60 px-3.5 py-1 shadow-2xs',
          expandedOnMobile ? 'block' : 'hidden min-[1100px]:block',
        )}
      >
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2">
          <dt className="w-22 shrink-0 text-xs font-medium text-text-muted">{t('guest.hero.owner_label')}</dt>
          <dd className="flex min-w-0 flex-1 items-center gap-2 text-[13px] font-medium text-text">
            <span className="relative flex size-2 shrink-0" aria-hidden="true">
              {owner.mark === 'assistant' && publicCase.status !== 'resolved' && (
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-agent-concierge opacity-50 motion-reduce:hidden" />
              )}
              <span
                className={cn(
                  'relative inline-flex size-2 rounded-full',
                  owner.mark === 'assistant' && 'bg-agent-concierge',
                  owner.mark === 'person' && 'bg-changed',
                  owner.mark === 'pending' && 'border-[1.5px] border-border-strong',
                )}
              />
            </span>
            <span className="min-w-0 break-words">{ownerText}</span>
          </dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2">
          <dt className="w-22 shrink-0 text-xs font-medium text-text-muted">{t('guest.hero.last_action_label')}</dt>
          <dd className="min-w-0 flex-1 text-[13px] text-text">
            {lastAction ? (
              <>
                <time dateTime={lastAction.at} className="font-code text-xs font-medium text-text-muted tabular-nums">
                  {formatTime(lastAction.at, locale)}
                </time>
                <span aria-hidden="true" className="px-1.5 text-text-subtle">
                  ·
                </span>
                <span className="break-words">{lastStepLabel}</span>
              </>
            ) : (
              <span className="text-text-subtle">—</span>
            )}
          </dd>
        </div>
      </dl>

      <div className={cn(expandedOnMobile || isOverdue ? 'block' : 'hidden min-[1100px]:block')}>
        <NextUpdateBadge
          publicCase={publicCase}
          clockOffsetMs={clockOffsetMs}
          onRefresh={onRefresh}
          onTalkToPerson={onTalkToPerson}
        />
      </div>

      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement || t('guest.hero.announce', { status: chipLabel })}
      </p>
    </section>
  );
}
