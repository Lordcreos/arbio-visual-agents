import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Camera } from 'lucide-react';
import { MotionConfig, useReducedMotion } from 'motion/react';
import type { GuestNotificationKind, PublicCase } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/Button';
import { CasePass, PassField, PassSegment, Perforation } from '../../../components/ui/CasePass';
import { Chip, SimulatedTag } from '../../../components/ui/Chip';
import { StatePanel } from '../../../components/ui/StatePanel';
import { StatusTrack, type TrackStep } from '../../../components/ui/StatusTrack';
import { useI18n, type I18nContextValue } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { formatDate, formatDateTime, formatMoney, formatTime } from '../../../lib/format';
import { MAX_PHOTOS_PER_TARGET, PhotoGallery, type GuestCaseMediaItemType } from '../../media';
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
import { BrowserCallBar } from './BrowserCallBar';
import {
  getCaseGalleryLabels,
  getCaseLightboxLabels,
  tCaseExtra,
  translateExtraTimelineKey,
} from './case-extras-i18n';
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
  let base: string;
  if (step.text.dynamicKey) {
    base =
      translateExtraTimelineKey(i18n, step.text.dynamicKey, step.text.params) ??
      summaryText(i18n, step.text.dynamicKey, step.text.params);
  } else {
    const params: Record<string, string> = {};
    for (const [name, key] of Object.entries(step.text.keyParams ?? {})) params[name] = i18n.t(key);
    if (step.text.money) params.amount = formatMoney(step.text.money, i18n.locale);
    if (step.text.dateTime) params.time = formatDateTime(step.text.dateTime, i18n.locale);
    base = i18n.t(step.text.key, params);
  }

  if (step.repeatCount && step.repeatCount > 1) {
    return tCaseExtra(i18n.locale, 'timeline.repeat_count', { text: base, count: step.repeatCount });
  }
  return base;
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
  readonly clockOffsetMs: number;
  readonly latestNotification: GuestNotificationKind | null;
  readonly photos: readonly GuestCaseMediaItemType[];
  readonly onRefreshPhotoUrl: (attachmentId: string) => Promise<string | void>;
  readonly onRefresh: () => void;
  readonly onCase: (publicCase: PublicCase, serverTime?: string | null) => void;
  readonly onFocusChat?: () => void;
}

function CaseSummaryPass({
  publicCase,
  clockOffsetMs,
  latestNotification,
  photos,
  onRefreshPhotoUrl,
  onRefresh,
  onCase,
  onFocusChat,
}: CaseSummaryPassProps) {
  const i18n = useI18n();
  const { t, locale } = i18n;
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

  return (
    <CasePass label={t('guest.pass.label')} reveal>
      {/* Overflow-safe header: apartment name wraps cleanly below title and never collides with the reference pill. */}
      <header
        data-case-pass-header
        className={cn(
          'flex justify-between gap-3 border-b border-border/80 bg-surface-raised px-4 py-3.5 text-text sm:px-6 sm:py-4',
          publicCase.unitName ? 'items-start' : 'items-center',
        )}
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span
            aria-hidden="true"
            className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-accent-text"
          >
            <TicketIcon className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[16px] leading-snug font-semibold tracking-[-0.02em] text-text sm:text-[17px]">
              {t('guest.pass.title')}
            </h2>
            {publicCase.unitName && (
              <p
                className="mt-0.5 line-clamp-2 text-[13px] leading-snug font-medium break-words text-text-muted"
                title={publicCase.unitName}
              >
                {publicCase.unitName}
              </p>
            )}
          </div>
        </div>
        <span className="mt-0.5 shrink-0 rounded-full border border-border bg-surface-sunken px-2.5 py-0.5 text-right font-code text-xs font-medium text-text-muted tabular-nums">
          {publicCase.reference}
        </span>
      </header>

      <PassSegment className="px-4 py-3 sm:px-6 sm:py-4">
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
            <section
              aria-labelledby="case-photos-heading"
              data-case-photo-gallery
              className="flex flex-col gap-3"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border/75 pb-2.5">
                <h3
                  id="case-photos-heading"
                  className="inline-flex items-center gap-2 text-[15px] font-semibold tracking-[-0.015em] text-text"
                >
                  <span
                    aria-hidden="true"
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-accent-text"
                  >
                    <Camera className="size-3.5" />
                  </span>
                  <span>{tCaseExtra(locale, 'gallery.title')}</span>
                </h3>
                <span className="rounded-full border border-border/80 bg-surface-sunken px-2.5 py-0.5 font-code text-xs font-medium text-text-muted tabular-nums">
                  {tCaseExtra(locale, 'gallery.count', {
                    count: photos.length,
                    max: MAX_PHOTOS_PER_TARGET,
                  })}
                </span>
              </div>
              <PhotoGallery
                photos={photos}
                locale={locale}
                onRefreshUrl={onRefreshPhotoUrl}
                labels={getCaseGalleryLabels(locale)}
                lightboxLabels={getCaseLightboxLabels(locale)}
                className="grid-cols-2 gap-2.5 sm:grid-cols-3 min-[1100px]:grid-cols-2"
              />
            </section>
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
  const [casePhotos, setCasePhotos] = useState<readonly GuestCaseMediaItemType[]>([]);
  const [mediaRefreshTick, setMediaRefreshTick] = useState(0);
  const reduceMotion = useReducedMotion();
  const chatRef = useRef<HTMLDivElement | null>(null);

  const isCaseReady = load.status === 'ready';
  const caseSyncedAt = load.status === 'ready' ? load.syncedAt : 0;

  useEffect(() => {
    setCasePhotos([]);
  }, [caseId]);

  useEffect(() => {
    if (!isCaseReady) return;
    const controller = new AbortController();
    apiClient
      .listGuestCaseMedia(caseId, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) {
          setCasePhotos(response.photos);
        }
      })
      .catch(() => {
        // Degrade gracefully when media lookup fails or is unavailable so the case page stays usable.
      });
    return () => controller.abort();
  }, [apiClient, caseId, isCaseReady, caseSyncedAt, mediaRefreshTick]);

  const refreshPhotos = () => setMediaRefreshTick((n) => n + 1);

  const refreshPhotoUrl = async (attachmentId: string): Promise<string | void> => {
    try {
      const response = await apiClient.getGuestMediaUrl(attachmentId);
      return response.signedUrl;
    } catch {
      return undefined;
    }
  };

  const back = (
    <Link
      to="/guest"
      className="inline-flex min-h-11 min-w-0 items-center gap-1.5 rounded-xl border border-border/80 bg-surface-sunken/70 px-3 text-[13px] font-semibold text-text transition-colors duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken motion-reduce:transition-none sm:px-3.5 sm:text-sm"
    >
      <ArrowLeftIcon className="size-4 shrink-0 text-text-muted" />
      <span className="truncate">{t('guest.case.back_to_portal')}</span>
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

  /** On narrow screens the chat sits below the Case Summary: bring it into view without hiding the summary. */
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
      'inline-flex min-h-11 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-full px-3 text-center text-[13px] leading-tight font-semibold tracking-[-0.01em] transition-[background-color,color,box-shadow] duration-150 ease-standard motion-reduce:transition-none min-[1100px]:px-4 min-[1100px]:text-sm',
      active
        ? 'bg-segmented-active text-text shadow-xs ring-1 ring-border/60'
        : 'text-text-muted hover:text-text',
    );

  const isLive = !offline && feedStatus === 'live';

  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-2.5 min-[1100px]:gap-4">
        {/* Compact luxury context strip: stays tight on mobile so StatusHero fits cleanly inside 390x844 (UX-AC01). */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border/90 bg-surface-raised px-3 py-2 shadow-raised sm:px-4 sm:py-2.5 min-[1100px]:gap-3">
          <div className="flex min-w-0 flex-[1_1_0%] items-center gap-2.5 min-[1100px]:flex-initial">
            {back}
            <span aria-hidden="true" className="hidden h-5 w-px bg-border min-[1100px]:inline-block" />
            <div className="hidden min-w-0 items-center gap-2 min-[1100px]:flex">
              <Badge variant="default" className="px-2.5 py-0.5 font-code text-xs font-semibold text-text tabular-nums">
                {publicCase.reference}
              </Badge>
              <span className="truncate text-sm font-medium text-text-muted">
                {categoryLabel(i18n, publicCase.category) ?? publicCase.category}
              </span>
            </div>
          </div>

          {/* Segmented Control: Chat | Call in browser (never truncates in EN/ES/DE at 360px/390px). */}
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

          {/* Live emerald connection badge */}
          <p
            className={cn(
              'inline-flex max-w-[50%] min-w-0 items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium min-[1100px]:max-w-none',
              isLive
                ? 'border-success/25 bg-success-tint text-success'
                : 'border-border/80 bg-surface-sunken/80 text-text-muted',
              // The offline banner already states the reconnecting status on mobile; keep the bar compact.
              offline && 'max-[1099px]:hidden',
            )}
            title={t(offline ? 'feed.status.reconnecting' : `feed.status.${feedStatus}`)}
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
            <span className="truncate">{t(offline ? 'feed.status.reconnecting' : `feed.status.${feedStatus}`)}</span>
          </p>
        </div>

        {offline && <OfflineBanner syncedAt={syncedAt} onRefresh={refresh} />}

        {/* Desktop: Concierge chat left, sticky 396px Case Pass right. Mobile: Case Pass (StatusHero) above always-visible chat. */}
        <div className="grid items-start gap-4 min-[1100px]:grid-cols-[minmax(0,1fr)_396px] min-[1100px]:gap-6">
          <div ref={chatRef} className="min-w-0 scroll-mt-3">
            <ConversationPanel
              key={conversationId}
              api={apiClient}
              caseId={publicCase.id}
              conversationId={conversationId}
              messages={publicCase.messages}
              humanInControl={publicCase.humanInControl}
              isCaseOpen={publicCase.status !== 'resolved'}
              existingPhotoCount={casePhotos.length}
              waitingStatus={waitingLine}
              activeProcessing={activeProcessing}
              emptyNotice={emptyNotice}
              callBar={
                callBarOpen ? (
                  <BrowserCallBar api={apiClient} conversationId={conversationId} onClose={() => setCallBarOpen(false)} />
                ) : null
              }
              onSent={refresh}
              onPhotosUploaded={refreshPhotos}
            />
          </div>

          <div className="order-first min-w-0 min-[1100px]:sticky min-[1100px]:top-22 min-[1100px]:order-none">
            <CaseSummaryPass
              publicCase={publicCase}
              clockOffsetMs={clockOffsetMs}
              latestNotification={latestNotification}
              photos={casePhotos}
              onRefreshPhotoUrl={refreshPhotoUrl}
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
