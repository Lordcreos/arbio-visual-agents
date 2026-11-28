import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { MotionConfig, useReducedMotion } from 'motion/react';
import type { GuestNotificationKind, PublicCase } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import { Button } from '../../../components/ui/Button';
import { CasePass, CodeStrip, PassField, PassHead, PassSegment, Perforation } from '../../../components/ui/CasePass';
import { Chip, SimulatedTag } from '../../../components/ui/Chip';
import { StatePanel } from '../../../components/ui/StatePanel';
import { StatusTrack, type TrackStep } from '../../../components/ui/StatusTrack';
import { useI18n, type I18nContextValue } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatDate, formatDateTime, formatMoney, formatTime } from '../../../lib/format';
import { categoryLabel, subcategoryLabel } from '../guest-labels';
import {
  ArrowLeftIcon,
  ChatIcon,
  CheckIcon,
  CopyIcon,
  GiftIcon,
  PhoneIcon,
  WrenchIcon,
} from '../intake/CategoryIcon';
import { BrowserCallBar } from './BrowserCallBar';
import {
  COMPENSATION_CHIP_KEYS,
  COMPENSATION_TONES,
  compensationSteps,
  compensationSummary,
  repairSteps,
  repairToneForCase,
  type TrackStepModel,
} from './case-tracks';
import { ConversationPanel } from './ConversationPanel';
import { OfflineBanner } from './OfflineBanner';
import { ResolutionFeedbackBar } from './ResolutionFeedbackBar';
import { StatusHero, summaryText } from './StatusHero';
import { alreadyWithPerson, canConfirmResolution, canReopen, canRequestHuman, heroChipKey, serviceKindKey } from './status-model';
import { TalkToPersonAction } from './TalkToPersonAction';
import { useGuestCase, useOnlineStatus, useSeenStatus } from './use-guest-case';

type I18n = Pick<I18nContextValue, 't' | 'tDynamic' | 'locale'>;

function stepText(i18n: I18n, step: TrackStepModel): string {
  if (step.text.dynamicKey) return summaryText(i18n, step.text.dynamicKey, step.text.params);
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
    const kindKey = serviceKindKey(requested?.kind ?? 'other');
    return i18n.t('guest.track.step.service_requested', { service: i18n.t(kindKey) });
  }
  return null;
}

/** Signature of what the guest can see change: status + both tracks (UX-AC05). */
function seenSignature(publicCase: PublicCase, comp: string): string {
  const services = publicCase.services.map((service) => `${service.kind}:${service.status}`).join(',');
  return `${publicCase.status}|${comp}|${services}`;
}

/** Embedded copyable goodwill voucher ticket rendered ONLY once a benefit is actually issued. */
function IssuedVoucherTicket({ benefit }: { readonly benefit: PublicCase['benefits'][number] }) {
  const { t, locale } = useI18n();
  const [copied, setCopied] = useState(false);

  if (benefit.status === 'under_review' || benefit.status === 'expired' || !benefit.value) {
    return null;
  }

  const copyCode = async () => {
    if (!benefit.code) return;
    try {
      await navigator.clipboard?.writeText(benefit.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be unavailable in restricted contexts; code remains selectable text.
    }
  };

  return (
    <div
      data-voucher-ticket
      className="mt-3 rounded-md border border-dashed border-success bg-surface-raised p-3.5 shadow-raised"
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-code text-xl font-bold text-text tabular-nums">
          {formatMoney(benefit.value, locale)}
        </span>
        <span className="font-board text-xs font-bold tracking-[0.06em] text-success uppercase">
          {t(benefit.kind === 'discount' ? 'guest.track.benefit.kind.discount' : 'guest.track.benefit.kind.coupon')}
        </span>
      </div>

      {benefit.code && (
        <div className="mt-2.5 flex items-center justify-between gap-2 rounded-sm border border-border bg-surface-sunken px-3 py-2">
          <span className="min-w-0 truncate font-code text-sm font-bold tracking-[0.06em] text-text select-all">
            {benefit.code}
          </span>
          <button
            type="button"
            onClick={() => void copyCode()}
            aria-label={t('guest.track.benefit.code', { code: benefit.code })}
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-sm border border-border-strong bg-surface-raised px-2.5 text-xs font-bold text-text transition-colors duration-[180ms] hover:bg-accent hover:text-on-accent motion-reduce:transition-none"
          >
            {copied ? <CheckIcon className="size-3.5 text-success" /> : <CopyIcon className="size-3.5" />}
            {copied && <span role="status" className="sr-only">{t('guest.track.state.done')}</span>}
          </button>
        </div>
      )}

      {(benefit.expiresAt || benefit.simulated) && (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
          {benefit.expiresAt && <span>{t('guest.track.benefit.expires', { date: formatDate(benefit.expiresAt, locale) })}</span>}
          {benefit.simulated && <SimulatedTag>{t('guest.simulated')}</SimulatedTag>}
        </div>
      )}
    </div>
  );
}

interface CaseSummaryPassProps {
  readonly publicCase: PublicCase;
  readonly clockOffsetMs: number;
  readonly latestNotification: GuestNotificationKind | null;
  readonly onRefresh: () => void;
  readonly onCase: (publicCase: PublicCase, serverTime?: string | null) => void;
  readonly onFocusChat?: () => void;
}

function CaseSummaryPass({
  publicCase,
  clockOffsetMs,
  latestNotification,
  onRefresh,
  onCase,
  onFocusChat,
}: CaseSummaryPassProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const { apiClient } = useAuth();
  const reduceMotion = useReducedMotion();
  const comp = compensationSummary(publicCase);
  const { changed, markSeen } = useSeenStatus(publicCase.id, seenSignature(publicCase, comp));
  const heroHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const talkRef = useRef<HTMLDivElement | null>(null);
  const prevTracksRef = useRef<{ status: string; comp: string } | null>(null);
  const [trackAnnouncement, setTrackAnnouncement] = useState('');
  const [talkOpen, setTalkOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const statusLabel = t(heroChipKey(publicCase));
  const stateLabels = {
    done: t('guest.track.state.done'),
    current: t('guest.track.state.current'),
    future: t('guest.track.state.future'),
  };
  const compSteps = compensationSteps(publicCase);
  const compLabel = t(COMPENSATION_CHIP_KEYS[comp]);
  const issuedBenefits = publicCase.benefits.filter(
    (b) => b.status !== 'under_review' && b.status !== 'expired' && b.value !== null,
  );

  // Politely announce whenever the status, Repair or Compensation tracks advance after initial load.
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

  const openTalk = () => {
    setTalkOpen(true);
    requestAnimationFrame(() => talkRef.current?.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' }));
  };
  const showTalk = canRequestHuman(publicCase) || alreadyWithPerson(publicCase);
  const showActions = showTalk || canConfirmResolution(publicCase) || canReopen(publicCase);
  const notificationAnnouncement = latestNotification ? t(`guest.notification.${latestNotification}`) : '';
  const combinedAnnouncement = trackAnnouncement || notificationAnnouncement;
  const passTitle = publicCase.unitName
    ? `${t('guest.pass.title')} · ${publicCase.unitName}`
    : t('guest.pass.title');

  return (
    <CasePass label={t('guest.pass.label')} reveal>
      <PassHead title={passTitle} meta={publicCase.reference} />

      <PassSegment className="pt-4">
        <StatusHero
          publicCase={publicCase}
          clockOffsetMs={clockOffsetMs}
          changed={changed}
          onSeen={markSeen}
          onRefresh={onRefresh}
          onTalkToPerson={canRequestHuman(publicCase) ? openTalk : undefined}
          onFocusChat={onFocusChat}
          announcement={combinedAnnouncement}
          headingRef={heroHeadingRef}
        />
      </PassSegment>

      <Perforation />

      <PassSegment>
        <StatusTrack
          title={
            <span className="inline-flex items-center gap-2">
              <WrenchIcon className="size-4 shrink-0 text-text-muted" />
              {t('guest.track.repair')}
            </span>
          }
          stateLabels={stateLabels}
          chip={<Chip tone={repairToneForCase(publicCase)}>{t(`guest.status.${publicCase.status}`)}</Chip>}
          steps={toTrackSteps(i18n, repairSteps(publicCase))}
          note={t('guest.track.repair_note')}
        />
      </PassSegment>

      <Perforation />

      <PassSegment>
        <StatusTrack
          title={
            <span className="inline-flex items-center gap-2">
              <GiftIcon className="size-4 shrink-0 text-text-muted" />
              {t('guest.track.compensation')}
            </span>
          }
          stateLabels={stateLabels}
          chip={<Chip tone={COMPENSATION_TONES[comp]}>{compLabel}</Chip>}
          steps={toTrackSteps(i18n, compSteps)}
          note={compSteps.length === 0 ? t('guest.track.comp_none_body') : t('guest.track.compensation_note')}
        />
        {issuedBenefits.map((benefit, index) => (
          // Order follows the persisted benefits array in PublicCase.
          // eslint-disable-next-line react/no-array-index-key
          <IssuedVoucherTicket key={`${benefit.code ?? benefit.kind}-${index}`} benefit={benefit} />
        ))}
      </PassSegment>

      {showActions && (
        <>
          <Perforation />
          <PassSegment className="flex flex-col gap-3">
            <ResolutionFeedbackBar api={apiClient} publicCase={publicCase} onCase={onCase} />
            {showTalk && (
              <div ref={talkRef}>
                <TalkToPersonAction
                  api={apiClient}
                  publicCase={publicCase}
                  open={talkOpen}
                  onOpenChange={setTalkOpen}
                  onCase={onCase}
                />
              </div>
            )}
          </PassSegment>
        </>
      )}

      <Perforation />

      <PassSegment className="bg-surface-sunken/35">
        <button
          type="button"
          aria-expanded={detailsOpen}
          aria-controls="guest-pass-details"
          onClick={() => setDetailsOpen((open) => !open)}
          className="inline-flex min-h-11 items-center gap-2 text-sm font-bold text-text-muted underline underline-offset-4 hover:text-text min-[1100px]:hidden"
        >
          {t(detailsOpen ? 'guest.pass.details_hide' : 'guest.pass.details_show')}
        </button>
        <div id="guest-pass-details" className={cn(detailsOpen ? 'mt-3 block' : 'hidden', 'min-[1100px]:mt-0 min-[1100px]:block')}>
          <dl className="grid grid-cols-1 gap-y-4 min-[420px]:grid-cols-2 min-[420px]:gap-x-4">
            {publicCase.unitName && (
              <PassField className="min-[420px]:col-span-2" label={t('guest.pass.apartment')} value={publicCase.unitName} />
            )}
            <PassField label={t('guest.pass.issue')} value={categoryLabel(i18n, publicCase.category)} />
            <PassField label={t('guest.pass.detail')} value={subcategoryLabel(i18n, publicCase.category, publicCase.subcategory)} />
            <PassField className="min-[420px]:col-span-2" label={t('guest.pass.reference')} value={publicCase.reference} mono />
          </dl>
          <CodeStrip value={publicCase.reference} className="mt-3 h-7 opacity-85" />
        </div>
      </PassSegment>
    </CasePass>
  );
}

/** /guest/case/:id — live status hero, the two tracks, guest actions, Browser Call & Concierge chat. */
export function GuestCaseView({ caseId }: { readonly caseId: string }) {
  const { apiClient, supabase } = useAuth();
  const i18n = useI18n();
  const { t, tDynamic, locale } = i18n;
  const [searchParams] = useSearchParams();
  const { load, feedStatus, retry, refresh, applyCase, stale, latestNotification } = useGuestCase(apiClient, caseId, supabase);
  const online = useOnlineStatus();
  const voiceRequested = searchParams.get('channel') === 'voice';
  const [callBarOpen, setCallBarOpen] = useState(() => voiceRequested);
  const reduceMotion = useReducedMotion();
  const chatRef = useRef<HTMLDivElement | null>(null);

  const back = (
    <Link
      to="/guest"
      className="inline-flex min-h-11 min-w-0 items-center gap-1.5 rounded-md border border-border bg-surface-sunken px-3 text-sm font-bold text-text-muted transition-colors duration-[180ms] hover:border-border-strong hover:text-text motion-reduce:transition-none"
    >
      <ArrowLeftIcon className="size-4 shrink-0" />
      <span className="truncate">{t('guest.case.back_to_portal')}</span>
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
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="secondary" onClick={retry}>
                {t('guest.portal.retry')}
              </Button>
              {back}
            </div>
          }
        />
      </MotionConfig>
    );
  }

  const { publicCase, conversationId, clockOffsetMs, syncedAt } = load;
  const waitingLine = honestWaitingLine(i18n, publicCase);
  const offline = !online || stale || feedStatus === 'reconnecting' || feedStatus === 'error';
  const firstReplyBy = publicCase.handling?.firstReplyAt ? null : (publicCase.handling?.nextUpdateBy ?? null);
  const emptyNotice = firstReplyBy
    ? t('guest.chat.empty_case_by', { reference: publicCase.reference, time: formatTime(firstReplyBy, locale) })
    : t('guest.chat.empty_case', { reference: publicCase.reference });

  /** On narrow screens the chat sits below the Case Pass: bring it into view instead of hiding the pass. */
  const scrollToChat = () => {
    if (typeof window === 'undefined' || !window.matchMedia?.('(max-width: 1099px)').matches) return;
    requestAnimationFrame(() => chatRef.current?.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' }));
  };

  const openChat = () => {
    setCallBarOpen(false);
    scrollToChat();
  };

  const openCall = () => {
    setCallBarOpen(true);
    scrollToChat();
  };

  const segmentClass = (active: boolean) =>
    cn(
      'inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-pill px-3 text-center font-board text-[13px] leading-tight font-bold tracking-[0.02em] transition-colors duration-[180ms] motion-reduce:transition-none min-[1100px]:px-3.5 min-[1100px]:text-sm min-[1100px]:tracking-[0.05em] min-[1100px]:uppercase',
      active
        ? 'bg-accent text-on-accent shadow-raised min-[1100px]:bg-surface-raised min-[1100px]:text-text'
        : 'text-text-muted hover:text-text',
    );

  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto flex w-full max-w-[1240px] flex-col gap-2.5 min-[1100px]:gap-4">
        {/* Case context bar: one compact row on mobile (back + live) with the Chat | Call toggle below it, so the StatusHero lands in the first viewport (UX-AC01). */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-raised px-3 py-2 shadow-raised sm:px-4 sm:py-2.5 min-[1100px]:gap-3">
          <div className="flex min-w-0 flex-[1_1_0%] items-center gap-2.5 min-[1100px]:flex-initial">
            {back}
            <span aria-hidden="true" className="hidden h-5 w-px bg-border min-[1100px]:inline-block" />
            <div className="hidden min-w-0 items-baseline gap-2 min-[1100px]:flex">
              <span className="rounded-xs bg-surface-sunken px-2 py-0.5 font-code text-xs font-bold text-text tabular-nums sm:text-sm">
                {publicCase.reference}
              </span>
              <span className="truncate font-board text-base font-semibold tracking-[0.03em] text-text-muted uppercase">
                {categoryLabel(i18n, publicCase.category) ?? publicCase.category}
              </span>
            </div>
          </div>

          {/* Chat / Browser Call segmented switch: full-width second row on mobile, inline on desktop. */}
          <div
            role="group"
            aria-label={t('guest.intake.step.channel')}
            data-channel-toggle
            className="order-last grid w-full grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-1 rounded-pill border border-border bg-surface-sunken p-1 min-[1100px]:order-none min-[1100px]:inline-flex min-[1100px]:w-auto"
          >
            <button type="button" aria-pressed={!callBarOpen} onClick={openChat} className={segmentClass(!callBarOpen)}>
              <ChatIcon className="size-3.5 shrink-0" />
              <span>{t('guest.intake.channel_chat')}</span>
            </button>
            <button type="button" aria-pressed={callBarOpen} onClick={openCall} className={segmentClass(callBarOpen)}>
              <PhoneIcon className="size-3.5 shrink-0" />
              <span>{t('guest.intake.channel_call')}</span>
            </button>
          </div>

          {/* Live Feed Status Pill */}
          <p
            className={cn(
              'inline-flex max-w-[50%] min-w-0 items-center gap-2 rounded-pill border border-border bg-surface-sunken/70 px-3 py-1.5 text-xs font-medium text-text-muted min-[1100px]:max-w-none',
              // The offline banner already states the reconnecting status on mobile; keep the bar to one row.
              offline && 'max-[1099px]:hidden',
            )}
            title={t(offline ? 'feed.status.reconnecting' : `feed.status.${feedStatus}`)}
            data-feed-status={offline ? 'offline' : feedStatus}
          >
            <span className="relative flex size-2 shrink-0" aria-hidden="true">
              {!offline && feedStatus === 'live' && (
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60 motion-reduce:hidden" />
              )}
              <span
                className={
                  !offline && feedStatus === 'live'
                    ? 'relative inline-flex size-2 rounded-full bg-success'
                    : 'relative inline-flex size-2 rounded-full border border-border-strong'
                }
              />
            </span>
            <span className="truncate">{t(offline ? 'feed.status.reconnecting' : `feed.status.${feedStatus}`)}</span>
          </p>
        </div>

        {offline && <OfflineBanner syncedAt={syncedAt} onRefresh={refresh} />}

        {/* Desktop: chat left, sticky 400px Case Pass right. Mobile: Case Pass (StatusHero first) stacked above the chat on one scrollable page. */}
        <div className="grid items-start gap-4 min-[1100px]:grid-cols-[minmax(0,1fr)_400px] min-[1100px]:gap-7">
          <div ref={chatRef} className="min-w-0 scroll-mt-3">
            <ConversationPanel
              key={conversationId}
              api={apiClient}
              conversationId={conversationId}
              messages={publicCase.messages}
              humanInControl={publicCase.humanInControl}
              waitingStatus={waitingLine}
              emptyNotice={emptyNotice}
              callBar={
                callBarOpen ? (
                  <BrowserCallBar api={apiClient} conversationId={conversationId} onClose={() => setCallBarOpen(false)} />
                ) : null
              }
              onSent={refresh}
            />
          </div>

          <div className="order-first min-w-0 min-[1100px]:sticky min-[1100px]:top-6 min-[1100px]:order-none">
            <CaseSummaryPass
              publicCase={publicCase}
              clockOffsetMs={clockOffsetMs}
              latestNotification={latestNotification}
              onRefresh={refresh}
              onCase={applyCase}
              onFocusChat={openChat}
            />
          </div>
        </div>
      </div>
    </MotionConfig>
  );
}
