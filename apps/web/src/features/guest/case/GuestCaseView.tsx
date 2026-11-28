import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'motion/react';
import type { PublicCase } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import { Button } from '../../../components/ui/Button';
import { CasePass, CodeStrip, PassField, PassHead, PassSegment, Perforation } from '../../../components/ui/CasePass';
import { Chip, SimulatedTag } from '../../../components/ui/Chip';
import { SPRING_SETTLE, TRANSITION_EXIT, TRANSITION_INSTANT } from '../../../components/ui/motion';
import { StatePanel } from '../../../components/ui/StatePanel';
import { StatusTrack, type TrackStep } from '../../../components/ui/StatusTrack';
import { useI18n, type I18nContextValue } from '../../../i18n';
import { formatDate, formatDateTime, formatMoney, formatTime } from '../../../lib/format';
import { categoryLabel, subcategoryLabel } from '../guest-labels';
import {
  COMPENSATION_CHIP_KEYS,
  COMPENSATION_TONES,
  compensationSteps,
  compensationSummary,
  handledByKey,
  repairSteps,
  repairTone,
  type TrackStepModel,
} from './case-tracks';
import { ConversationPanel } from './ConversationPanel';
import { useGuestCase, useSeenStatus } from './use-guest-case';

type I18n = Pick<I18nContextValue, 't' | 'locale'>;

function stepText(i18n: I18n, step: TrackStepModel): string {
  const params: Record<string, string> = {};
  for (const [name, key] of Object.entries(step.text.keyParams ?? {})) params[name] = i18n.t(key);
  if (step.text.money) params.amount = formatMoney(step.text.money, i18n.locale);
  if (step.text.dateTime) params.time = formatDateTime(step.text.dateTime, i18n.locale);
  return i18n.t(step.text.key, params);
}

function toTrackSteps(i18n: I18n, steps: readonly TrackStepModel[]): TrackStep[] {
  return steps.map((step) => {
    const extras = [
      step.code ? i18n.t('guest.track.benefit.code', { code: step.code }) : null,
      step.expiresAt ? i18n.t('guest.track.benefit.expires', { date: formatDate(step.expiresAt, i18n.locale) }) : null,
      step.reference ? i18n.t('guest.track.refund.reference', { ref: step.reference }) : null,
    ].filter((value): value is string => value !== null);
    const hasExtra = extras.length > 0 || step.simulated;
    return {
      id: step.id,
      state: step.state,
      time: step.at ? formatTime(step.at, i18n.locale) : null,
      text: stepText(i18n, step),
      extra: hasExtra ? (
        <>
          {extras.map((extra) => (
            <span key={extra} className="font-code text-[13px] text-text-muted">
              {extra}
            </span>
          ))}
          {step.simulated && <SimulatedTag>{i18n.t('guest.simulated')}</SimulatedTag>}
        </>
      ) : undefined,
    };
  });
}

/** Honest waiting status shown in the chat panel when the case is genuinely waiting on triage/team/provider. */
function honestWaitingLine(i18n: I18n, publicCase: PublicCase): string | null {
  if (publicCase.humanInControl) return null;
  if (publicCase.triage.state === 'pending') return i18n.t('guest.track.step.triage_pending');
  if (publicCase.status === 'awaiting_staff_review') return i18n.t('guest.track.step.staff_review');
  if (publicCase.status === 'escalated_to_team') return i18n.t('guest.track.step.escalated');
  if (publicCase.status === 'service_requested') {
    const requested = publicCase.services.find((s) => s.status === 'requested');
    const kindKey =
      requested?.kind === 'maintenance'
        ? 'guest.service.kind.maintenance'
        : requested?.kind === 'housekeeping'
          ? 'guest.service.kind.housekeeping'
          : requested?.kind === 'it_support'
            ? 'guest.service.kind.it_support'
            : 'guest.service.kind.other';
    return i18n.t('guest.track.step.service_requested', { service: i18n.t(kindKey) });
  }
  return null;
}

function CaseSummaryPass({ publicCase }: { readonly publicCase: PublicCase }) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const reduceMotion = useReducedMotion();
  const { changed, markSeen } = useSeenStatus(publicCase.id, publicCase.status);
  const repairHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const prevTracksRef = useRef<{ status: string; comp: string } | null>(null);
  const [trackAnnouncement, setTrackAnnouncement] = useState('');

  const statusLabel = t(`guest.status.${publicCase.status}`);
  const stateLabels = {
    done: t('guest.track.state.done'),
    current: t('guest.track.state.current'),
    future: t('guest.track.state.future'),
  };
  const comp = compensationSummary(publicCase);
  const compSteps = compensationSteps(publicCase);
  const compLabel = t(COMPENSATION_CHIP_KEYS[comp]);

  // Politely announce whenever Repair or Compensation tracks advance after initial load.
  useEffect(() => {
    const prev = prevTracksRef.current;
    prevTracksRef.current = { status: publicCase.status, comp };
    if (!prev) return;
    const notices: string[] = [];
    if (prev.status !== publicCase.status) {
      notices.push(t('guest.track.updated', { track: t('guest.track.repair'), status: statusLabel }));
    }
    if (prev.comp !== comp) {
      notices.push(t('guest.track.updated', { track: t('guest.track.compensation'), status: compLabel }));
    }
    if (notices.length > 0) setTrackAnnouncement(notices.join('. '));
  }, [publicCase.status, comp, statusLabel, compLabel, t]);

  const handleSeen = () => {
    markSeen();
    requestAnimationFrame(() => repairHeadingRef.current?.focus());
  };

  return (
    <CasePass label={t('guest.pass.label')} reveal>
      <PassHead title={t('guest.pass.title')} meta={t('guest.pass.updated', { time: formatTime(publicCase.updatedAt, locale) })} />
      <PassSegment>
        <motion.div
          initial={reduceMotion ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={reduceMotion ? TRANSITION_INSTANT : SPRING_SETTLE}
        >
          <dl>
            <PassField label={t('guest.pass.reference')} value={publicCase.reference} mono />
          </dl>
          <CodeStrip value={publicCase.reference} className="mt-2" />
        </motion.div>
      </PassSegment>
      <Perforation />
      <PassSegment>
        <dl className="grid grid-cols-1 gap-y-4 min-[420px]:grid-cols-2 min-[420px]:gap-x-4">
          <PassField label={t('guest.pass.issue')} value={categoryLabel(i18n, publicCase.category)} />
          <PassField
            label={t('guest.pass.detail')}
            value={subcategoryLabel(i18n, publicCase.category, publicCase.subcategory)}
          />
          <div className="min-[420px]:col-span-2">
            <dt className="text-xs font-bold tracking-[0.06em] text-text-muted uppercase">{t('guest.pass.handled_by')}</dt>
            <dd className="mt-1 text-base">
              {t(handledByKey(publicCase))}
              {publicCase.triage.decidedAt && (
                <span className="ml-2 font-code text-[13px] text-text-muted tabular-nums">
                  {formatTime(publicCase.triage.decidedAt, locale)}
                </span>
              )}
            </dd>
          </div>
        </dl>
        {/* Polite announcement whenever the honest status or tracks advance. */}
        <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {trackAnnouncement || statusLabel}
        </p>
      </PassSegment>
      <Perforation />
      <PassSegment className="flex flex-col gap-6">
        <StatusTrack
          title={t('guest.track.repair')}
          headingRef={repairHeadingRef}
          stateLabels={stateLabels}
          chip={
            <span className="flex flex-wrap items-center gap-2">
              <Chip tone={changed ? 'changed' : repairTone(publicCase.status)}>
                {changed && <span className="sr-only">{t('guest.changed')}: </span>}
                {statusLabel}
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
                    className="relative inline-flex h-7 items-center rounded-sm border border-border-strong px-2 text-xs font-bold before:absolute before:-inset-y-2 before:inset-x-0 before:content-['']"
                  >
                    {t('guest.seen')}
                  </motion.button>
                )}
              </AnimatePresence>
            </span>
          }
          steps={toTrackSteps(i18n, repairSteps(publicCase))}
          note={t('guest.track.repair_note')}
        />
        <div className="border-t border-border pt-5">
          <StatusTrack
            title={t('guest.track.compensation')}
            stateLabels={stateLabels}
            chip={<Chip tone={COMPENSATION_TONES[comp]}>{compLabel}</Chip>}
            steps={toTrackSteps(i18n, compSteps)}
            note={compSteps.length === 0 ? t('guest.track.comp_none_body') : t('guest.track.compensation_note')}
          />
        </div>
      </PassSegment>
    </CasePass>
  );
}

/** /guest/case/:id — the case pass, two tracks and the Concierge chat (WP-P3 / WP-P6). */
export function GuestCaseView({ caseId }: { readonly caseId: string }) {
  const { apiClient } = useAuth();
  const i18n = useI18n();
  const { t, tDynamic } = i18n;
  const { load, feedStatus, retry, refresh } = useGuestCase(apiClient, caseId);

  const back = (
    <Link
      to="/guest"
      className="inline-flex min-h-11 items-center rounded-md px-1 text-sm font-bold text-text-muted underline underline-offset-4 hover:text-text"
    >
      {t('guest.case.back_to_portal')}
    </Link>
  );

  if (load.status === 'loading') {
    return (
      <MotionConfig reducedMotion="user">
        <StatePanel kind="loading" title={t('guest.casepage.loading')} />
      </MotionConfig>
    );
  }
  if (load.status === 'not_found') {
    return (
      <MotionConfig reducedMotion="user">
        <StatePanel kind="empty" title={t('guest.casepage.not_found_title')} body={t('guest.casepage.not_found_body')} action={back} />
      </MotionConfig>
    );
  }
  if (load.status === 'error') {
    return (
      <MotionConfig reducedMotion="user">
        <StatePanel
          kind="error"
          title={t('guest.casepage.error_title')}
          body={tDynamic(load.errorKey)}
          action={
            <Button variant="secondary" onClick={retry}>
              {t('guest.portal.retry')}
            </Button>
          }
        />
      </MotionConfig>
    );
  }

  const { publicCase, conversationId } = load;
  const waitingLine = honestWaitingLine(i18n, publicCase);

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {back}
          <p className="flex items-center gap-2 text-xs text-text-muted">
            <span
              aria-hidden="true"
              className={feedStatus === 'live' ? 'size-2 rounded-full bg-success' : 'size-2 rounded-full border border-border-strong'}
            />
            {t(`feed.status.${feedStatus}`)}
          </p>
        </div>
        <div className="grid items-start gap-6 min-[1100px]:grid-cols-[380px_minmax(0,1fr)]">
          <CaseSummaryPass publicCase={publicCase} />
          <ConversationPanel
            key={conversationId}
            api={apiClient}
            conversationId={conversationId}
            messages={publicCase.messages}
            humanInControl={publicCase.humanInControl}
            waitingStatus={waitingLine}
            onSent={refresh}
          />
        </div>
      </div>
    </MotionConfig>
  );
}
