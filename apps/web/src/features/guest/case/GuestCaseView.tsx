import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Camera, Clock } from 'lucide-react';
import { MotionConfig, useReducedMotion } from 'motion/react';
import type { GuestNotificationKind, PublicCase } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/Button';
import { CasePass, PassField, PassHead, PassSegment, Perforation } from '../../../components/ui/CasePass';
import { Chip, SimulatedTag } from '../../../components/ui/Chip';
import { StatePanel } from '../../../components/ui/StatePanel';
import { StatusTrack, type TrackStep } from '../../../components/ui/StatusTrack';
import { useI18n, type I18nContextValue } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatDate, formatDateTime, formatMoney, formatTime } from '../../../lib/format';
import type { GuestCaseMediaItem } from '../../../lib/media-types';
import { categoryLabel, subcategoryLabel } from '../guest-labels';
import {
  ArrowLeftIcon,
  ChatIcon,
  CheckIcon,
  ChevronIcon,
  CopyIcon,
  GiftIcon,
  PhoneIcon,
  TicketIcon,
  WrenchIcon,
} from '../intake/CategoryIcon';
import type { LiveTranscriptEntry } from '../voice/call-model';
import { BrowserCallBar } from './BrowserCallBar';
import {
  COMPENSATION_CHIP_KEYS,
  COMPENSATION_TONES,
  collapseRepeatedTrackSteps,
  compensationSteps,
  compensationSummary,
  repairSteps,
  repairToneForCase,
  type TrackStepModel,
} from './case-tracks';
import { ConversationPanel } from './ConversationPanel';
import { GuestPhotoGallery } from './GuestPhotoGallery';
import { OfflineBanner } from './OfflineBanner';
import { ResolutionFeedbackBar } from './ResolutionFeedbackBar';
import { StatusHero, heroSentenceText, summaryText } from './StatusHero';
import {
  alreadyWithPerson,
  canConfirmResolution,
  canReopen,
  canRequestHuman,
  heroChipKey,
  heroTone,
  nextUpdatePhase,
  serviceKindKey,
} from './status-model';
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
  const collapsed = collapseRepeatedTrackSteps(steps, (step) => stepText(i18n, step));
  return collapsed.map((step) => {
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
      text:
        step.repeatCount > 1 ? (
          <span className="inline-flex flex-wrap items-baseline gap-1.5">
            <span>{step.resolvedText}</span>
            <span
              data-repeat-count={step.repeatCount}
              aria-label={i18n.t('guest.track.repeat_count_label', { count: step.repeatCount })}
              className="inline-flex items-center rounded-full border border-border/80 bg-surface-sunken px-1.5 py-0.5 font-code text-[11px] leading-none font-semibold text-text-muted tabular-nums"
            >
              {i18n.t('guest.track.repeat_count', { count: step.repeatCount })}
            </span>
          </span>
        ) : (
          step.resolvedText
        ),
      extra: hasExtra ? (
        <>
          {extras.map((extra) => (
            <span key={extra} className="font-code text-xs text-text-muted">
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

/** Apple Wallet-style copyable goodwill voucher card rendered ONLY once a benefit is actually issued. */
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
      className="relative mt-3.5 overflow-hidden rounded-2xl border border-success/30 bg-surface-sunken/65 shadow-raised"
    >
      <span aria-hidden="true" className="block h-1 w-full bg-success" />
      <div className="p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="font-code text-[26px] leading-none font-semibold tracking-[-0.025em] text-text tabular-nums">
            {formatMoney(benefit.value, locale)}
          </span>
          <Badge variant="success" className="font-semibold">
            {t(benefit.kind === 'discount' ? 'guest.track.benefit.kind.discount' : 'guest.track.benefit.kind.coupon')}
          </Badge>
        </div>

        {benefit.code && (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-dashed border-border-strong bg-surface-raised py-1.5 pr-1.5 pl-3.5 shadow-2xs">
            <span className="min-w-0 truncate font-code text-sm font-semibold tracking-[0.06em] text-text select-all">
              {benefit.code}
            </span>
            <button
              type="button"
              onClick={() => void copyCode()}
              aria-label={t('guest.track.benefit.code', { code: benefit.code })}
              className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-surface-sunken px-2.5 text-xs font-semibold text-accent-text transition-colors duration-150 ease-standard hover:bg-accent hover:text-on-accent motion-reduce:transition-none"
            >
              {copied ? <CheckIcon className="size-4 text-success" /> : <CopyIcon className="size-4" />}
              {copied && <span role="status" className="sr-only">{t('guest.track.benefit.copied')}</span>}
            </button>
          </div>
        )}

        {(benefit.expiresAt || benefit.simulated) && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5 text-xs text-text-muted">
            {benefit.expiresAt && <span>{t('guest.track.benefit.expires', { date: formatDate(benefit.expiresAt, locale) })}</span>}
            {benefit.simulated && <SimulatedTag>{t('guest.simulated')}</SimulatedTag>}
          </div>
        )}
      </div>
    </div>
  );
}

interface CaseSummaryPassProps {
  readonly publicCase: PublicCase;
  readonly photos: readonly GuestCaseMediaItem[];
  readonly clockOffsetMs: number;
  readonly changed: boolean;
  readonly onSeen: () => void;
  readonly latestNotification: GuestNotificationKind | null;
  readonly onRefresh: () => void;
  readonly onCase: (publicCase: PublicCase, serverTime?: string | null) => void;
  readonly onFocusChat?: () => void;
}

function CaseSummaryPass({
  publicCase,
  photos,
  clockOffsetMs,
  changed,
  onSeen,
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
      <PassHead
        title={
          <span className="inline-flex min-w-0 items-center gap-2">
            <TicketIcon className="size-4 shrink-0 text-accent-text" />
            <span className="min-w-0 break-words">{passTitle}</span>
          </span>
        }
        meta={publicCase.reference}
      />

      <PassSegment className="px-4 py-3 sm:px-6 sm:py-4">
        <StatusHero
          publicCase={publicCase}
          clockOffsetMs={clockOffsetMs}
          changed={changed}
          onSeen={onSeen}
          onRefresh={onRefresh}
          onTalkToPerson={canRequestHuman(publicCase) ? openTalk : undefined}
          onFocusChat={onFocusChat}
          announcement={combinedAnnouncement}
          headingRef={heroHeadingRef}
        />
      </PassSegment>

      <Perforation />

      <PassSegment className="px-4 py-4 sm:px-6">
        <StatusTrack
          title={
            <span className="inline-flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-accent-text"
              >
                <WrenchIcon className="size-3.5" />
              </span>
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

      <PassSegment className="px-4 py-4 sm:px-6">
        <StatusTrack
          title={
            <span className="inline-flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-agent-compensation-text"
              >
                <GiftIcon className="size-3.5" />
              </span>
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

      {photos.length > 0 && (
        <>
          <Perforation />
          <PassSegment className="px-4 py-4 sm:px-6">
            <GuestPhotoGallery api={apiClient} photos={photos} />
          </PassSegment>
        </>
      )}

      {showActions && (
        <>
          <Perforation />
          <PassSegment className="flex flex-col gap-3 px-4 py-4 sm:px-6">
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

      <PassSegment className="bg-surface-sunken/35 px-4 py-3.5 sm:px-6 sm:py-4">
        <button
          type="button"
          aria-expanded={detailsOpen}
          aria-controls="guest-pass-details"
          onClick={() => setDetailsOpen((open) => !open)}
          className="inline-flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 text-sm font-semibold text-accent-text hover:opacity-85 min-[1100px]:hidden"
        >
          <span>{t(detailsOpen ? 'guest.pass.details_hide' : 'guest.pass.details_show')}</span>
          <ChevronIcon
            className={cn(
              'size-4 transition-transform duration-150 ease-standard motion-reduce:transition-none',
              detailsOpen ? '-rotate-90' : 'rotate-90',
            )}
          />
        </button>
        <div id="guest-pass-details" className={cn(detailsOpen ? 'mt-3 block' : 'hidden', 'min-[1100px]:mt-0 min-[1100px]:block')}>
          <dl className="grid grid-cols-1 gap-y-3.5 min-[420px]:grid-cols-2 min-[420px]:gap-x-4">
            {publicCase.unitName && (
              <PassField className="min-[420px]:col-span-2" label={t('guest.pass.apartment')} value={publicCase.unitName} />
            )}
            <PassField label={t('guest.pass.issue')} value={categoryLabel(i18n, publicCase.category)} />
            <PassField label={t('guest.pass.detail')} value={subcategoryLabel(i18n, publicCase.category, publicCase.subcategory)} />
            <PassField className="min-[420px]:col-span-2" label={t('guest.pass.reference')} value={publicCase.reference} mono />
          </dl>
        </div>
      </PassSegment>
    </CasePass>
  );
}

interface MobileCaseStatusStripProps {
  readonly publicCase: PublicCase;
  readonly photoCount: number;
  readonly clockOffsetMs: number;
  readonly changed: boolean;
  readonly onSeen: () => void;
  readonly open: boolean;
  readonly onToggle: () => void;
}

/** Compact mobile summary above the chat so the conversation stays above the fold without hiding status. */
function MobileCaseStatusStrip({
  publicCase,
  photoCount,
  clockOffsetMs,
  changed,
  onSeen,
  open,
  onToggle,
}: MobileCaseStatusStripProps) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const chipLabel = t(heroChipKey(publicCase));
  const sentence = heroSentenceText(i18n, publicCase);
  const phase = nextUpdatePhase(publicCase, Date.now() + clockOffsetMs);
  const nextUpdateText =
    phase.kind === 'later' || phase.kind === 'soon' || phase.kind === 'under_minute'
      ? t('guest.hero.next_update_by', { time: formatTime(phase.at, locale) })
      : phase.kind === 'overdue'
        ? t('guest.hero.next_update_overdue', { time: formatTime(phase.at, locale) })
        : phase.kind === 'checking'
          ? t('guest.hero.next_update_checking')
          : null;

  return (
    <div
      data-mobile-status-strip
      className="flex flex-col gap-1 rounded-2xl border border-border/90 bg-surface-raised px-3 py-1.5 shadow-raised min-[1100px]:hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Chip tone={changed ? 'changed' : heroTone(publicCase)}>
            {changed && <span className="sr-only">{t('guest.changed')}: </span>}
            {chipLabel}
          </Chip>
          {changed && (
            <button
              type="button"
              onClick={onSeen}
              className="relative inline-flex h-7 cursor-pointer items-center rounded-full border border-border-strong bg-surface-raised px-2.5 text-xs font-semibold text-text shadow-2xs transition-colors duration-150 hover:bg-surface-sunken before:absolute before:-inset-y-2 before:inset-x-0 before:content-[''] motion-reduce:transition-none"
            >
              {t('guest.seen')}
            </button>
          )}
          {nextUpdateText && (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-code text-[11px] font-medium tabular-nums',
                phase.kind === 'overdue'
                  ? 'bg-blocked text-on-blocked'
                  : 'border border-border/80 bg-surface-sunken/70 text-text-muted',
              )}
            >
              <Clock className="size-3 shrink-0" aria-hidden="true" />
              <span>{nextUpdateText}</span>
            </span>
          )}
          {photoCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-border/80 bg-surface-sunken/70 px-2 py-0.5 font-code text-[11px] font-medium text-text-muted tabular-nums">
              <Camera className="size-3 shrink-0" aria-hidden="true" />
              <span>{photoCount}</span>
            </span>
          )}
        </div>

        <button
          type="button"
          aria-expanded={open}
          aria-controls="guest-case-pass-region"
          onClick={onToggle}
          className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1 rounded-xl px-2 text-xs font-semibold text-accent-text transition-colors duration-150 hover:bg-surface-sunken/70 motion-reduce:transition-none"
        >
          <span>{t(open ? 'guest.pass.mobile_toggle_close' : 'guest.pass.mobile_toggle_open')}</span>
          <ChevronIcon
            className={cn(
              'size-3.5 shrink-0 transition-transform duration-150 ease-standard motion-reduce:transition-none',
              open ? '-rotate-90' : 'rotate-90',
            )}
          />
        </button>
      </div>

      {!open && (
        <p className="line-clamp-1 text-xs leading-snug text-text-muted">{sentence}</p>
      )}
    </div>
  );
}

/** /guest/case/:id — live Concierge chat, Browser Call, and sticky luxury Case Pass tracker. */
export function GuestCaseView({ caseId }: { readonly caseId: string }) {
  const { apiClient, supabase } = useAuth();
  const i18n = useI18n();
  const { t, tDynamic, locale } = i18n;
  const [searchParams] = useSearchParams();
  const { load, feedStatus, retry, refresh, applyCase, stale, latestNotification } = useGuestCase(apiClient, caseId, supabase);
  const online = useOnlineStatus();
  const voiceRequested = searchParams.get('channel') === 'voice';
  const [callBarOpen, setCallBarOpen] = useState(() => voiceRequested);
  const [mobilePassOpen, setMobilePassOpen] = useState(false);
  const [photos, setPhotos] = useState<readonly GuestCaseMediaItem[]>([]);
  const [photoTick, setPhotoTick] = useState(0);
  const [liveTranscript, setLiveTranscript] = useState<readonly LiveTranscriptEntry[]>([]);
  const reduceMotion = useReducedMotion();
  const chatRef = useRef<HTMLDivElement | null>(null);

  const readyCase = load.status === 'ready' ? load.publicCase : null;
  const readyCaseVersion = readyCase ? readyCase.version : null;
  const readyTimelineCount = readyCase ? (readyCase.timeline?.length ?? 0) : 0;
  const readySeenSig = readyCase ? seenSignature(readyCase, compensationSummary(readyCase)) : null;
  const { changed, markSeen } = useSeenStatus(caseId, readySeenSig);

  useEffect(() => {
    if (readyCaseVersion === null) return;
    const controller = new AbortController();
    apiClient
      .listGuestCaseMedia(caseId, controller.signal)
      .then((res) => setPhotos(res.photos))
      .catch(() => {
        // Keep last loaded thumbnails if media list fails transiently; case view stays usable.
      });
    return () => controller.abort();
  }, [apiClient, caseId, readyCaseVersion, readyTimelineCount, photoTick]);

  const back = (
    <Link
      to="/guest"
      aria-label={t('guest.case.back_to_portal')}
      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-border/80 bg-surface-sunken/70 px-2.5 text-[13px] font-semibold text-text transition-colors duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken motion-reduce:transition-none sm:px-3.5 sm:text-sm"
    >
      <ArrowLeftIcon className="size-4 shrink-0 text-text-muted" />
      <span className="hidden truncate sm:inline">{t('guest.case.back_to_portal')}</span>
    </Link>
  );

  if (load.status === 'loading') {
    return (
      <MotionConfig reducedMotion="user">
        <div className="mx-auto w-full max-w-[1200px]">
          <StatePanel kind="loading" title={t('guest.casepage.loading')} />
        </div>
      </MotionConfig>
    );
  }
  if (load.status === 'not_found') {
    return (
      <MotionConfig reducedMotion="user">
        <div className="mx-auto w-full max-w-[1200px]">
          <StatePanel kind="empty" title={t('guest.casepage.not_found_title')} body={t('guest.casepage.not_found_body')} action={back} />
        </div>
      </MotionConfig>
    );
  }
  if (load.status === 'error') {
    return (
      <MotionConfig reducedMotion="user">
        <div className="mx-auto w-full max-w-[1200px]">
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
        </div>
      </MotionConfig>
    );
  }

  const { publicCase, conversationId, clockOffsetMs, syncedAt } = load;
  const waitingLine = honestWaitingLine(i18n, publicCase);
  const lastMessage = publicCase.messages[publicCase.messages.length - 1] ?? null;
  const activeProcessing =
    !publicCase.humanInControl &&
    (publicCase.triage.state === 'pending' ||
      publicCase.status === 'triaging' ||
      (publicCase.handling?.state === 'in_progress' && lastMessage?.author === 'guest'));
  const offline = !online || stale || feedStatus === 'reconnecting' || feedStatus === 'error';
  const firstReplyBy = publicCase.handling?.firstReplyAt ? null : (publicCase.handling?.nextUpdateBy ?? null);
  const emptyNotice = firstReplyBy
    ? t('guest.chat.empty_case_by', { reference: publicCase.reference, time: formatTime(firstReplyBy, locale) })
    : t('guest.chat.empty_case', { reference: publicCase.reference });

  /** Bring the chat into view on narrow screens and collapse any expanded mobile status sheet. */
  const scrollToChat = () => {
    if (typeof window === 'undefined' || !window.matchMedia?.('(max-width: 1099px)').matches) return;
    requestAnimationFrame(() => chatRef.current?.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' }));
  };

  const openChat = () => {
    setCallBarOpen(false);
    setMobilePassOpen(false);
    if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 1099px)').matches) {
      window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    }
  };

  const openCall = () => {
    setCallBarOpen(true);
    setMobilePassOpen(false);
    scrollToChat();
  };

  const segmentClass = (active: boolean) =>
    cn(
      'inline-flex min-h-11 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-full px-3 text-center text-[13px] leading-tight font-semibold tracking-[-0.01em] transition-[background-color,color,box-shadow] duration-150 ease-standard motion-reduce:transition-none min-[1100px]:px-4 min-[1100px]:text-sm',
      active
        ? 'bg-segmented-active text-text shadow-xs ring-1 ring-border/60'
        : 'text-text-muted hover:text-text',
    );

  const isLive = !offline && feedStatus === 'live';
  const feedStatusKey = offline ? 'reconnecting' : feedStatus;

  return (
    <MotionConfig reducedMotion="user">
      <div
        className={cn(
          'mx-auto flex w-full max-w-[1200px] flex-col gap-1.5 min-[1100px]:h-auto min-[1100px]:gap-4',
          !mobilePassOpen && 'max-[1099px]:h-[calc(100dvh-4.75rem)] max-[1099px]:min-h-[34rem]',
        )}
      >
        {/* Compact context bar: pills wrap cleanly and use concise mobile copy so nothing truncates at 390–430px. */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-2xl border border-border/90 bg-surface-raised px-2.5 py-1.5 shadow-raised sm:gap-2 sm:px-4 sm:py-2.5 min-[1100px]:gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2 min-[1100px]:flex-nowrap min-[1100px]:gap-2.5">
            {back}
            <span aria-hidden="true" className="hidden h-5 w-px bg-border min-[1100px]:inline-block" />
            <div className="flex min-w-0 items-center gap-2">
              <Badge variant="default" className="px-2 py-0.5 font-code text-xs font-semibold text-text tabular-nums sm:px-2.5">
                {publicCase.reference}
              </Badge>
              <span className="hidden truncate text-sm font-medium text-text-muted min-[1100px]:inline">
                {categoryLabel(i18n, publicCase.category) ?? publicCase.category}
              </span>
            </div>
          </div>

          {/* Live connection badge: concise on narrow screens, full copy on desktop, never clipped mid-word. */}
          <p
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium whitespace-nowrap sm:px-3 sm:py-1.5',
              isLive
                ? 'border-success/25 bg-success-tint text-success'
                : 'border-border/80 bg-surface-sunken/80 text-text-muted',
              offline && 'max-[1099px]:hidden',
            )}
            title={t(`feed.status.${feedStatusKey}`)}
            data-feed-status={offline ? 'offline' : feedStatus}
          >
            <span className="relative flex size-2 shrink-0" aria-hidden="true">
              {isLive && (
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-55 motion-reduce:hidden" />
              )}
              <span
                className={
                  isLive
                    ? 'relative inline-flex size-2 rounded-full bg-success'
                    : 'relative inline-flex size-2 rounded-full border border-border-strong'
                }
              />
            </span>
            <span className="sm:hidden">{t(`feed.status.short.${feedStatusKey}`)}</span>
            <span className="hidden sm:inline">{t(`feed.status.${feedStatusKey}`)}</span>
          </p>

          {/* Segmented Control: Chat | Call in browser */}
          <div
            role="group"
            aria-label={t('guest.intake.step.channel')}
            data-channel-toggle
            className="order-last grid w-full grid-cols-[auto_minmax(0,1fr)] gap-1 rounded-full bg-segmented-track p-1 min-[1100px]:order-none min-[1100px]:inline-flex min-[1100px]:w-auto"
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
        </div>

        {offline && <OfflineBanner syncedAt={syncedAt} onRefresh={refresh} />}

        {/* Mobile compact status strip above the chat: expands full CaseSummaryPass on demand. */}
        <MobileCaseStatusStrip
          publicCase={publicCase}
          photoCount={photos.length}
          clockOffsetMs={clockOffsetMs}
          changed={changed}
          onSeen={markSeen}
          open={mobilePassOpen}
          onToggle={() => setMobilePassOpen((open) => !open)}
        />

        {/* Desktop: Concierge chat left, sticky 396px Case Pass right. Mobile: chat fills remaining viewport cleanly, full pass collapsible above it. */}
        <div
          className={cn(
            'grid items-start gap-3 min-[1100px]:flex-initial min-[1100px]:grid-cols-[minmax(0,1fr)_396px] min-[1100px]:gap-6',
            !mobilePassOpen && 'max-[1099px]:flex max-[1099px]:min-h-0 max-[1099px]:flex-1 max-[1099px]:flex-col',
          )}
        >
          <div
            ref={chatRef}
            className={cn(
              'min-w-0 scroll-mt-3',
              !mobilePassOpen && 'max-[1099px]:flex max-[1099px]:min-h-0 max-[1099px]:w-full max-[1099px]:flex-1 max-[1099px]:flex-col',
            )}
          >
            <ConversationPanel
              key={conversationId}
              api={apiClient}
              caseId={publicCase.id}
              conversationId={conversationId}
              messages={publicCase.messages}
              humanInControl={publicCase.humanInControl}
              existingPhotoCount={photos.length}
              liveTranscript={liveTranscript}
              waitingStatus={waitingLine}
              activeProcessing={activeProcessing}
              emptyNotice={emptyNotice}
              callBar={
                callBarOpen ? (
                  <BrowserCallBar
                    api={apiClient}
                    conversationId={conversationId}
                    onClose={() => {
                      setCallBarOpen(false);
                      setLiveTranscript([]);
                      refresh();
                    }}
                    onLiveTranscriptChange={setLiveTranscript}
                    onFinalTranscript={refresh}
                  />
                ) : null
              }
              onSent={refresh}
              onPhotosUploaded={() => setPhotoTick((n) => n + 1)}
            />
          </div>

          <div
            id="guest-case-pass-region"
            className={cn(
              'min-w-0 min-[1100px]:sticky min-[1100px]:top-22 min-[1100px]:order-none min-[1100px]:block',
              mobilePassOpen ? 'order-first block' : 'hidden',
            )}
          >
            <CaseSummaryPass
              publicCase={publicCase}
              photos={photos}
              clockOffsetMs={clockOffsetMs}
              changed={changed}
              onSeen={markSeen}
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
