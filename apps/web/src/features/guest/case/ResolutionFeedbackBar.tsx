import { useRef, useState, type KeyboardEvent } from 'react';
import { Star } from 'lucide-react';
import type { PublicCase, ResolutionFeedbackOutcome } from '@arbio/contracts';
import { Button } from '../../../components/ui/Button';
import { useI18n } from '../../../i18n';
import type { ApiClient } from '../../../lib/api-client';
import { cn } from '../../../lib/cn';
import { CheckIcon } from '../intake/CategoryIcon';
import { canConfirmResolution, canReopen } from './status-model';

export interface ResolutionFeedbackBarProps {
  readonly api: ApiClient;
  readonly publicCase: PublicCase;
  readonly onCase: (publicCase: PublicCase, serverTime: string) => void;
  /** Hide the secondary Reopen button when ResolvedBanner already displays the reopen CTA. */
  readonly hideReopen?: boolean;
}

const RATING_STARS = [1, 2, 3, 4, 5] as const;

interface LocalResult {
  readonly caseId: string;
  readonly outcome: ResolutionFeedbackOutcome;
  readonly rating: number | null;
}

function parseValidRating(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5 ? value : null;
}

/**
 * Derives whether the current resolution cycle was already confirmed on the server (survives reload).
 * Reads only persisted PublicCase fields (`canConfirmResolution`, `timeline`, or additive server fields).
 */
function extractPersistedConfirmation(publicCase: PublicCase): {
  readonly confirmed: boolean;
  readonly rating: number | null;
} {
  if (publicCase.status !== 'resolved') {
    return { confirmed: false, rating: null };
  }

  const raw = publicCase as unknown as Record<string, unknown>;
  const rawConfirmedAt =
    typeof raw['resolutionConfirmedAt'] === 'string' && raw['resolutionConfirmedAt'].trim().length > 0;
  const rawRating = parseValidRating(raw['resolutionRating']);

  let timelineConfirmed = false;
  let timelineRating: number | null = null;
  for (const item of publicCase.timeline ?? []) {
    const key = item.summary.key;
    if (key === 'guest.updates.case_reopened' || key === 'guest.updates.resolution_still_broken') {
      timelineConfirmed = false;
      timelineRating = null;
    } else if (key === 'guest.updates.resolution_confirmed') {
      timelineConfirmed = true;
      const paramRating = parseValidRating(item.summary.params['rating']);
      if (paramRating !== null) {
        timelineRating = paramRating;
      }
    }
  }

  const serverDisallowedConfirm = !canConfirmResolution(publicCase);
  return {
    confirmed: serverDisallowedConfirm || rawConfirmedAt || timelineConfirmed,
    rating: rawRating ?? timelineRating,
  };
}

/**
 * "It's fixed" (with accessible 1-5 star rating) / "Still not fixed · reopen" (GUEST_STATUS_UX §3.9, §5.4).
 * Persisted confirmation survives reload without re-prompting. Idempotency keys are scoped by
 * caseId + caseVersion + outcome + rating so retries replay safely and new resolve cycles never collide.
 */
export function ResolutionFeedbackBar({
  api,
  publicCase,
  onCase,
  hideReopen = false,
}: ResolutionFeedbackBarProps) {
  const { t } = useI18n();
  const [sending, setSending] = useState<ResolutionFeedbackOutcome | null>(null);
  const [failed, setFailed] = useState(false);
  const [selectedRating, setSelectedRating] = useState<number | null>(null);
  const [hoverRating, setHoverRating] = useState<number | null>(null);
  const [result, setResult] = useState<LocalResult | null>(null);
  const keysRef = useRef<Record<string, string>>({});
  const starRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const persisted = extractPersistedConfirmation(publicCase);
  const activeResult =
    result &&
    result.caseId === publicCase.id &&
    !(result.outcome === 'confirmed' && publicCase.status === 'reopened') &&
    !(result.outcome === 'still_broken' && publicCase.status === 'resolved')
      ? result
      : null;

  const isConfirmed = activeResult?.outcome === 'confirmed' || persisted.confirmed;
  const confirmedRating = activeResult?.outcome === 'confirmed' ? (activeResult.rating ?? persisted.rating) : persisted.rating;

  if (isConfirmed) {
    return (
      <div
        role="status"
        data-resolution-feedback="confirmed"
        className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-success/25 bg-success-tint/55 px-3.5 py-2.5 text-sm font-medium text-text"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-success text-on-accent"
          >
            <CheckIcon className="size-3.5" />
          </span>
          <span>{t('guest.resolution.confirmed')}</span>
        </span>
        {confirmedRating !== null && (
          <span
            data-resolution-rating={confirmedRating}
            aria-label={t('guest.resolution.rated_aria', { rating: confirmedRating })}
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border/80 bg-surface-raised/90 px-2.5 py-1 text-xs font-semibold text-text tabular-nums shadow-2xs"
          >
            <span aria-hidden="true" className="inline-flex items-center gap-0.5">
              {RATING_STARS.map((star) => (
                <Star
                  key={star}
                  className={cn(
                    'size-3.5',
                    star <= confirmedRating ? 'fill-changed text-changed' : 'text-border-strong',
                  )}
                />
              ))}
            </span>
            <span className="font-code text-[11px] text-text-muted">
              {t('guest.resolution.rated_badge', { rating: confirmedRating })}
            </span>
          </span>
        )}
      </div>
    );
  }

  if (activeResult?.outcome === 'still_broken') {
    return (
      <p
        role="status"
        data-resolution-feedback="still_broken"
        className="flex items-start gap-2.5 rounded-xl border border-changed/30 bg-changed-tint/60 px-3.5 py-2.5 text-sm font-medium text-text"
      >
        <span
          aria-hidden="true"
          className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-changed text-on-accent"
        >
          <CheckIcon className="size-3.5" />
        </span>
        <span>{t('guest.resolution.reopened')}</span>
      </p>
    );
  }

  const showConfirm = canConfirmResolution(publicCase);
  const showReopen = canReopen(publicCase) && !hideReopen;
  if (!showConfirm && !showReopen) return null;

  const displayedRating = hoverRating ?? selectedRating ?? 0;

  const focusAndSelectStar = (star: number) => {
    setSelectedRating(star);
    starRefs.current[star - 1]?.focus();
  };

  const handleStarKeyDown = (event: KeyboardEvent<HTMLButtonElement>, star: number) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      focusAndSelectStar(Math.min(5, star + 1));
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      focusAndSelectStar(Math.max(1, star - 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusAndSelectStar(1);
    } else if (event.key === 'End') {
      event.preventDefault();
      focusAndSelectStar(5);
    }
  };

  const send = async (outcome: ResolutionFeedbackOutcome) => {
    if (sending) return;
    const ratingPayload = outcome === 'confirmed' ? selectedRating : null;
    const scopeKey = `${publicCase.id}:${publicCase.version}:${outcome}:${ratingPayload ?? 'none'}`;
    const key = (keysRef.current[scopeKey] ??= globalThis.crypto.randomUUID());
    setSending(outcome);
    setFailed(false);
    try {
      const response = await api.sendGuestResolutionFeedback(publicCase.id, {
        outcome,
        ...(outcome === 'confirmed' ? { rating: ratingPayload } : {}),
        note: null,
        idempotencyKey: key,
      });
      delete keysRef.current[scopeKey];
      setResult({ caseId: publicCase.id, outcome: response.outcome, rating: ratingPayload });
      onCase(response.case, response.serverTime);
    } catch {
      setFailed(true);
    } finally {
      setSending(null);
    }
  };

  return (
    <div data-resolution-feedback="ask" className="rounded-xl border border-border/85 bg-surface-sunken/55 p-3.5 sm:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-[14.5px] font-semibold tracking-[-0.015em] text-text sm:text-[15px]">
          {t('guest.resolution.title')}
        </h3>
        {showConfirm && (
          <span className="text-xs text-text-muted">
            {selectedRating
              ? t('guest.resolution.rated_badge', { rating: selectedRating })
              : t('guest.resolution.rating_hint')}
          </span>
        )}
      </div>

      {showConfirm && (
        <div
          role="radiogroup"
          aria-label={t('guest.resolution.rating_label')}
          data-resolution-stars
          onMouseLeave={() => setHoverRating(null)}
          className="mt-2 inline-flex items-center gap-0.5 rounded-xl border border-border/75 bg-surface-raised/85 p-0.5 shadow-2xs"
        >
          {RATING_STARS.map((star) => {
            const checked = selectedRating === star;
            const filled = star <= displayedRating;
            const isTabStop = checked || (selectedRating === null && star === 1);
            return (
              <button
                key={star}
                ref={(el) => {
                  starRefs.current[star - 1] = el;
                }}
                type="button"
                role="radio"
                aria-checked={checked}
                aria-label={t(
                  star === 1 ? 'guest.resolution.rating_star_one' : 'guest.resolution.rating_star_many',
                  { count: star },
                )}
                tabIndex={isTabStop ? 0 : -1}
                disabled={sending !== null}
                onMouseEnter={() => setHoverRating(star)}
                onFocus={() => setHoverRating(star)}
                onBlur={() => setHoverRating(null)}
                onClick={() => setSelectedRating(star)}
                onKeyDown={(event) => handleStarKeyDown(event, star)}
                className={cn(
                  'inline-flex size-11 cursor-pointer items-center justify-center rounded-lg transition-transform duration-150 ease-standard hover:scale-105 focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none active:scale-95 motion-reduce:transition-none motion-reduce:hover:scale-100 motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45',
                  checked && 'bg-changed-tint/70',
                )}
              >
                <Star
                  aria-hidden="true"
                  className={cn(
                    'size-5 transition-colors duration-150 motion-reduce:transition-none',
                    filled ? 'fill-changed text-changed' : 'text-text-subtle/60',
                  )}
                />
              </button>
            );
          })}
        </div>
      )}

      <div className="mt-2.5 flex flex-col gap-2 min-[420px]:flex-row min-[420px]:flex-wrap">
        {showConfirm && (
          <Button className="flex-1" disabled={sending !== null} onClick={() => void send('confirmed')}>
            <CheckIcon className="size-4" />
            {sending === 'confirmed' ? t('guest.resolution.sending') : t('guest.resolution.confirm')}
          </Button>
        )}
        {showReopen && (
          <Button variant="secondary" className="flex-1" disabled={sending !== null} onClick={() => void send('still_broken')}>
            {sending === 'still_broken' ? t('guest.resolution.sending') : t('guest.resolution.reopen')}
          </Button>
        )}
      </div>
      {failed && (
        <p role="alert" className="mt-3 rounded-xl bg-blocked px-3.5 py-2.5 text-sm text-on-blocked">
          {t('guest.resolution.error')}
        </p>
      )}
    </div>
  );
}
