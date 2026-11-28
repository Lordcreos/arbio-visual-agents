import { useRef, type RefObject } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { PublicCase } from '@arbio/contracts';
import { Button } from '../../../components/ui/Button';
import { Chip } from '../../../components/ui/Chip';
import { SPRING_SETTLE, TRANSITION_EXIT, TRANSITION_INSTANT } from '../../../components/ui/motion';
import { useI18n, type I18nContextValue } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatDateTime, formatTime } from '../../../lib/format';
import { NextUpdateBadge } from './NextUpdateBadge';
import { heroChipKey, heroSentence, heroTone, lastActionOf, ownerLabel, type LastAction } from './status-model';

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
  if (action.dynamicKey) return summaryText(i18n, action.dynamicKey, action.params);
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
}

/**
 * Live StatusHero (GUEST_STATUS_UX §3.3): what is happening now, who has it, the last real step
 * with its time, and when we will write next.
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
}: StatusHeroProps) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const reduceMotion = useReducedMotion();
  const ownRef = useRef<HTMLHeadingElement | null>(null);
  const ref = headingRef ?? ownRef;

  const owner = ownerLabel(publicCase);
  const lastAction = lastActionOf(publicCase);
  const sentence = heroSentenceText(i18n, publicCase);
  const chipLabel = t(heroChipKey(publicCase));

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
        <p id="status-hero-label" className="font-board text-sm font-bold tracking-[0.08em] text-text-muted uppercase">
          {t('guest.hero.label')}
        </p>
        <span className="flex flex-wrap items-center gap-2">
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
                className="relative inline-flex h-7 items-center rounded-sm border border-border-strong bg-surface-raised px-2.5 text-xs font-bold text-text hover:bg-surface-sunken before:absolute before:-inset-y-2 before:inset-x-0 before:content-['']"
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
        className="mt-2.5 text-[18px] leading-[1.32] font-bold break-words text-text outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        {sentence}
      </h3>

      {publicCase.status === 'waiting_on_you' && (
        <Button variant="secondary" className="mt-3 min-h-11 w-full sm:w-auto" onClick={focusComposer}>
          {t('guest.hero.answer_in_chat')}
        </Button>
      )}

      <dl className="mt-3.5 flex flex-col gap-2.5 rounded-md border border-border bg-surface-sunken/60 p-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <dt className="w-24 shrink-0 text-xs font-bold tracking-[0.06em] text-text-muted uppercase">{t('guest.hero.owner_label')}</dt>
          <dd className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium text-text">
            <span
              aria-hidden="true"
              className={cn(
                'size-2.5 shrink-0 rounded-full',
                owner.mark === 'assistant' && 'bg-agent-concierge',
                owner.mark === 'person' && 'bg-human',
                owner.mark === 'pending' && 'border-[1.5px] border-border-strong',
              )}
            />
            <span className="min-w-0 break-words">{t(owner.key, { name: owner.name ?? '' })}</span>
          </dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-t border-border/70 pt-2">
          <dt className="w-24 shrink-0 text-xs font-bold tracking-[0.06em] text-text-muted uppercase">{t('guest.hero.last_action_label')}</dt>
          <dd className="min-w-0 flex-1 text-sm text-text">
            {lastAction ? (
              <>
                <time dateTime={lastAction.at} className="font-code text-xs font-semibold text-text-muted tabular-nums">
                  {formatTime(lastAction.at, locale)}
                </time>
                <span aria-hidden="true" className="px-1.5 text-text-subtle">
                  ·
                </span>
                <span className="break-words">{lastActionText(i18n, lastAction)}</span>
              </>
            ) : (
              <span className="text-text-subtle">—</span>
            )}
          </dd>
        </div>
      </dl>

      <NextUpdateBadge
        publicCase={publicCase}
        clockOffsetMs={clockOffsetMs}
        onRefresh={onRefresh}
        onTalkToPerson={onTalkToPerson}
      />

      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement || t('guest.hero.announce', { status: chipLabel })}
      </p>
    </section>
  );
}
