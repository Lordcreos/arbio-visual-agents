import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Bell, Camera, CheckCircle2, FolderOpen, ImagePlus, Loader2, X } from 'lucide-react';
import { AnimatePresence, motion, MotionConfig, useReducedMotion } from 'motion/react';
import type { GuestNotificationKind, PublicCase } from '@arbio/contracts';
import { useAuth } from '../../../auth/AuthProvider';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/Button';
import { CasePass, PassField, PassSegment, Perforation } from '../../../components/ui/CasePass';
import { Chip, SimulatedTag } from '../../../components/ui/Chip';
import { DURATION_ENTER_S, EASE_OUT, TRANSITION_EXIT, TRANSITION_INSTANT } from '../../../components/ui/motion';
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
import { ConversationPanel, type ConversationPanelActions } from './ConversationPanel';
import { deriveLiveProgress } from './LiveProgressRail';
import { OfflineBanner } from './OfflineBanner';
import { ResolutionFeedbackBar } from './ResolutionFeedbackBar';
import { ResolvedBanner } from './ResolvedBanner';
import { StatusHero, summaryText } from './StatusHero';
import {
  alreadyWithPerson,
  canConfirmResolution,
  canReopen,
  canRequestHuman,
  heroChipKey,
  isDelayed,
  serviceKindKey,
} from './status-model';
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
  readonly onUploadMore?: () => void;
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
  onUploadMore,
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
    setDetailsOpen(true);
    setTalkOpen(true);
    requestAnimationFrame(() => talkRef.current?.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' }));
  };
  const showTalk = canRequestHuman(publicCase) || alreadyWithPerson(publicCase);
  const showResolutionFeedback =
    canConfirmResolution(publicCase) || canReopen(publicCase) || publicCase.status === 'resolved';
  const showEvidenceSection = photos.length > 0 || publicCase.status !== 'resolved';
  const canUploadMorePhotos = Boolean(onUploadMore) && publicCase.status !== 'resolved' && photos.length < MAX_PHOTOS_PER_TARGET;
  const notificationAnnouncement = latestNotification ? t(`guest.notification.${latestNotification}`) : '';
  const combinedAnnouncement = trackAnnouncement || notificationAnnouncement;
  const photoCountBadge = tCaseExtra(
    locale,
    photos.length === 1 ? 'pass.details_drawer_photos_one' : 'pass.details_drawer_photos_many',
    { count: photos.length },
  );

  return (
    <CasePass label={t('guest.pass.label')} reveal>
      {/* Overflow-safe header: apartment name wraps cleanly below title and never collides with the reference pill. */}
      <header
        data-case-pass-header
        className={cn(
          'flex justify-between gap-2.5 border-b border-border/80 bg-surface-raised px-3.5 py-2 text-text min-[1100px]:gap-3 min-[1100px]:px-5 min-[1100px]:py-4',
          publicCase.unitName ? 'items-start' : 'items-center',
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 min-[1100px]:items-start min-[1100px]:gap-2.5">
          <span
            aria-hidden="true"
            className="inline-flex size-6.5 shrink-0 items-center justify-center rounded-lg border border-border/75 bg-surface-sunken text-accent-text min-[1100px]:mt-0.5 min-[1100px]:size-7"
          >
            <TicketIcon className="size-3.5 min-[1100px]:size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[14.5px] leading-snug font-semibold tracking-[-0.02em] text-text min-[1100px]:text-[16.5px]">
              {t('guest.pass.title')}
            </h2>
            {publicCase.unitName && (
              <p
                className="truncate text-[12.5px] leading-snug font-medium text-text-muted min-[1100px]:mt-0.5 min-[1100px]:line-clamp-2 min-[1100px]:whitespace-normal min-[1100px]:break-words min-[1100px]:text-[13px]"
                title={publicCase.unitName}
              >
                {publicCase.unitName}
              </p>
            )}
          </div>
        </div>
        <span className="mt-0.5 hidden shrink-0 rounded-lg border border-border/85 bg-surface-sunken px-2.5 py-1 text-right font-code text-xs font-semibold text-accent-text tabular-nums min-[1100px]:inline-block">
          {publicCase.reference}
        </span>
      </header>

      {/* Always-visible Status Hero + Guaranteed Next Update (compact on mobile <1100px, expanded on desktop) */}
      <PassSegment className="px-3.5 py-2.5 min-[1100px]:px-5 min-[1100px]:py-4">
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
          expandedOnMobile={detailsOpen}
        />

        {showResolutionFeedback && (
          <div className="mt-2.5 min-[1100px]:mt-3">
            <ResolutionFeedbackBar
              api={apiClient}
              publicCase={publicCase}
              onCase={onCase}
              hideReopen={publicCase.status === 'resolved'}
            />
          </div>
        )}
      </PassSegment>

      {/* Mobile collapsible trigger (Stitch 4b): collapsed by default < 1100px so Concierge Chat stays immediately visible */}
      <div className="px-3.5 pb-2.5 min-[1100px]:hidden">
        <button
          type="button"
          data-case-details-toggle
          aria-expanded={detailsOpen}
          aria-controls="case-details-content"
          onClick={() => setDetailsOpen((open) => !open)}
          className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl border border-border/80 bg-surface-sunken/75 px-3.5 py-2.5 text-left shadow-2xs transition-colors duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken motion-reduce:transition-none"
        >
          <span className="flex min-w-0 items-center gap-2">
            <FolderOpen className="size-4 shrink-0 text-accent-text" aria-hidden="true" />
            <span className="truncate text-[13px] font-semibold text-text">
              {tCaseExtra(locale, 'pass.details_drawer_title')}
            </span>
            <span className="shrink-0 rounded-full border border-border/80 bg-surface-raised px-2 py-0.5 font-code text-[11px] font-medium text-text-muted tabular-nums">
              {photoCountBadge}
            </span>
          </span>
          <ChevronIcon
            className={cn(
              'size-4 shrink-0 text-text-muted transition-transform duration-150 ease-standard motion-reduce:transition-none',
              detailsOpen ? '-rotate-90' : 'rotate-90',
            )}
          />
        </button>
      </div>

      {/* Collapsible body on < 1100px, always expanded on desktop >= 1100px */}
      <div
        id="case-details-content"
        data-case-details-drawer
        data-open={detailsOpen ? 'true' : 'false'}
        className={cn(detailsOpen ? 'block' : 'hidden', 'min-[1100px]:block')}
      >
        <Perforation />

        {/* Dual-Track Resolution Monitor: Track 1 (Repair) & Track 2 (Compensation) as two separated cards */}
        <PassSegment className="flex flex-col gap-3 px-4 py-4 sm:px-5">
          <div className="flex items-center justify-between gap-2">
            <p className="font-code text-[11px] font-semibold tracking-[0.06em] text-text-subtle uppercase">
              {tCaseExtra(locale, 'pass.tracks_heading')}
            </p>
          </div>

          <div
            data-track-card="repair"
            className="rounded-xl border border-border/80 bg-surface-sunken/45 p-3.5 shadow-2xs"
          >
            <StatusTrack
              title={
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg border border-border/75 bg-surface-raised text-accent-text"
                  >
                    <WrenchIcon className="size-3.5" />
                  </span>
                  <span aria-hidden="true" className="font-code text-xs font-medium text-text-muted">
                    {tCaseExtra(locale, 'pass.track_1_prefix')}
                  </span>
                  <span>{t('guest.track.repair')}</span>
                </span>
              }
              stateLabels={stateLabels}
              chip={<Chip tone={repairToneForCase(publicCase)}>{t(`guest.status.${publicCase.status}`)}</Chip>}
              steps={toTrackSteps(i18n, repairSteps(publicCase))}
              note={t('guest.track.repair_note')}
            />
          </div>

          <div
            data-track-card="compensation"
            className="rounded-xl border border-border/80 bg-surface-sunken/45 p-3.5 shadow-2xs"
          >
            <StatusTrack
              title={
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg border border-border/75 bg-surface-raised text-agent-compensation-text"
                  >
                    <GiftIcon className="size-3.5" />
                  </span>
                  <span aria-hidden="true" className="font-code text-xs font-medium text-text-muted">
                    {tCaseExtra(locale, 'pass.track_2_prefix')}
                  </span>
                  <span>{t('guest.track.compensation')}</span>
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
          </div>
        </PassSegment>

        {showEvidenceSection && (
          <>
            <Perforation />
            <PassSegment className="px-4 py-4 sm:px-5">
              <section
                aria-labelledby="case-photos-heading"
                data-case-photo-gallery
                className="flex flex-col gap-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3
                    id="case-photos-heading"
                    className="inline-flex min-w-0 items-center gap-2 font-code text-[11px] font-semibold tracking-[0.05em] text-text-subtle uppercase"
                  >
                    <span
                      aria-hidden="true"
                      className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg border border-border/75 bg-surface-sunken text-accent-text"
                    >
                      <Camera className="size-3.5" />
                    </span>
                    <span className="truncate">{tCaseExtra(locale, 'gallery.title')}</span>
                    <span className="shrink-0 rounded-full border border-border/80 bg-surface-sunken px-2 py-0.5 font-code text-[11px] font-medium tracking-normal text-text-muted normal-case tabular-nums">
                      {tCaseExtra(locale, 'gallery.count', {
                        count: photos.length,
                        max: MAX_PHOTOS_PER_TARGET,
                      })}
                    </span>
                  </h3>
                  {canUploadMorePhotos && (
                    <button
                      type="button"
                      data-upload-more-photos
                      onClick={onUploadMore}
                      className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-accent-text transition-colors duration-150 ease-standard hover:bg-accent/10 hover:underline motion-reduce:transition-none"
                    >
                      <ImagePlus className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>{tCaseExtra(locale, 'gallery.upload_more')}</span>
                    </button>
                  )}
                </div>
                <PhotoGallery
                  photos={photos}
                  locale={locale}
                  showEmptyState={photos.length === 0}
                  onRefreshUrl={onRefreshPhotoUrl}
                  labels={getCaseGalleryLabels(locale)}
                  lightboxLabels={getCaseLightboxLabels(locale)}
                  className="grid-cols-2 gap-2.5 sm:grid-cols-2 lg:grid-cols-2"
                />
              </section>
            </PassSegment>
          </>
        )}

        {showTalk && (
          <>
            <Perforation />
            <PassSegment className="px-4 py-4 sm:px-5">
              <div ref={talkRef}>
                <TalkToPersonAction
                  api={apiClient}
                  publicCase={publicCase}
                  open={talkOpen}
                  onOpenChange={setTalkOpen}
                  onCase={onCase}
                />
              </div>
            </PassSegment>
          </>
        )}

        <Perforation />

        <PassSegment className="bg-surface-sunken/35 px-4 py-3.5 sm:px-5 sm:py-4">
          <dl className="grid grid-cols-1 gap-y-3.5 min-[420px]:grid-cols-2 min-[420px]:gap-x-4">
            {publicCase.unitName && (
              <PassField className="min-[420px]:col-span-2" label={t('guest.pass.apartment')} value={publicCase.unitName} />
            )}
            <PassField label={t('guest.pass.issue')} value={categoryLabel(i18n, publicCase.category)} />
            <PassField label={t('guest.pass.detail')} value={subcategoryLabel(i18n, publicCase.category, publicCase.subcategory)} />
            <PassField className="min-[420px]:col-span-2" label={t('guest.pass.reference')} value={publicCase.reference} mono />
          </dl>
        </PassSegment>
      </div>
    </CasePass>
  );
}

function subBarStatusPillClasses(publicCase: PublicCase): { readonly pill: string; readonly dot: string } {
  if (isDelayed(publicCase) || publicCase.services.some((service) => service.status === 'unavailable')) {
    return {
      pill: 'border-blocked bg-blocked text-on-blocked',
      dot: 'bg-on-blocked',
    };
  }
  if (publicCase.status === 'resolved') {
    return {
      pill: 'border-success/25 bg-success-tint text-success',
      dot: 'bg-success',
    };
  }
  if (
    publicCase.humanInControl ||
    publicCase.status === 'escalated_to_team' ||
    publicCase.status === 'awaiting_staff_review' ||
    publicCase.status === 'human_agent'
  ) {
    return {
      pill: 'border-changed/35 bg-changed-tint text-changed-text',
      dot: 'bg-changed',
    };
  }
  return {
    pill: 'border-accent/25 bg-accent/10 text-accent-text',
    dot: 'bg-accent',
  };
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
  const [dismissedNotification, setDismissedNotification] = useState<GuestNotificationKind | null>(null);
  const reduceMotion = useReducedMotion();
  const chatRef = useRef<HTMLDivElement | null>(null);
  const conversationActionsRef = useRef<ConversationPanelActions | null>(null);

  const isCaseReady = load.status === 'ready';
  const caseSyncedAt = load.status === 'ready' ? load.syncedAt : 0;

  useEffect(() => {
    setCasePhotos([]);
    setDismissedNotification(null);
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
      aria-label={t('guest.case.back_to_portal')}
      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-border/80 bg-surface-sunken/75 px-2.5 text-[13px] font-semibold text-text transition-colors duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken motion-reduce:transition-none min-[1100px]:min-w-0 min-[1100px]:px-3.5"
    >
      <ArrowLeftIcon className="size-4 shrink-0 text-text-muted" />
      <span className="sr-only min-[1100px]:not-sr-only min-[1100px]:truncate">{t('guest.case.back_to_portal')}</span>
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

  const handleUploadMorePhotos = () => {
    setCallBarOpen(false);
    // Open the native photo picker synchronously inside the user gesture so browsers never block it.
    conversationActionsRef.current?.openPhotoPicker();
    requestAnimationFrame(() => {
      chatRef.current?.scrollIntoView?.({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
      conversationActionsRef.current?.focusComposer();
    });
  };

  const segmentClass = (active: boolean) =>
    cn(
      'inline-flex min-h-11 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-center text-[13px] leading-tight font-semibold tracking-[-0.01em] transition-[background-color,color,box-shadow] duration-150 ease-standard motion-reduce:transition-none min-[1100px]:px-3.5',
      active
        ? 'bg-accent text-on-accent shadow-xs'
        : 'text-text-muted hover:bg-surface-raised/60 hover:text-text',
    );

  const isLive = !offline && feedStatus === 'live';
  const statusPillStyle = subBarStatusPillClasses(publicCase);
  const liveProgress = deriveLiveProgress(publicCase);
  // Deduplicate green banners when resolved & hide stale human_joined when control is back with agents (W2-I6).
  const visibleNotification =
    latestNotification &&
    dismissedNotification !== latestNotification &&
    publicCase.status !== 'resolved' &&
    latestNotification !== 'case_resolved' &&
    !(latestNotification === 'human_joined' && !publicCase.humanInControl)
      ? latestNotification
      : null;
  const isSuccessNotification =
    visibleNotification === 'benefit_issued' ||
    visibleNotification === 'service_confirmed';
  const isChangedNotification =
    visibleNotification === 'human_joined' ||
    visibleNotification === 'handling_delayed' ||
    visibleNotification === 'resolution_check' ||
    visibleNotification === 'waiting_on_guest';

  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-2.5 min-[1100px]:gap-4">
        {/* Single sleek row at 390px/430px (← + #REF + Live dot + Call) with zero ellipsis; full bar on desktop */}
        <div
          data-case-subbar
          className="flex flex-nowrap items-center justify-between gap-1.5 rounded-2xl border border-border/90 bg-surface-raised px-2.5 py-1.5 shadow-raised sm:px-3.5 min-[1100px]:gap-3 min-[1100px]:px-4 min-[1100px]:py-2.5"
        >
          {/* Left: Back, monospace #ref pill, category label, and compact status pill */}
          <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2.5">
            {back}
            <span aria-hidden="true" className="hidden h-4 w-px shrink-0 bg-border min-[1100px]:inline-block" />
            <span
              data-subbar-ref
              className="inline-flex shrink-0 items-center rounded-lg border border-border/80 bg-surface-sunken px-2 py-1 font-code text-xs font-semibold tracking-tight text-accent-text tabular-nums sm:px-2.5"
            >
              <span aria-hidden="true" className="text-text-subtle">
                #
              </span>
              <span>{publicCase.reference}</span>
            </span>
            <span className="hidden min-w-0 truncate text-[13px] font-medium text-text-muted min-[1100px]:inline">
              {categoryLabel(i18n, publicCase.category) ?? publicCase.category}
            </span>
            <span
              data-subbar-status
              className={cn(
                'hidden shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap min-[1100px]:inline-flex',
                statusPillStyle.pill,
              )}
            >
              {liveProgress.showSpinner ? (
                <Loader2 className="size-3 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', statusPillStyle.dot)} />
              )}
              <span>{t(`guest.status.${publicCase.status}`)}</span>
            </span>
          </div>

          {/* Right: Emerald live status pill + compact Call button (<1100px) / segmented Chat|Call toggle (>=1100px) */}
          <div className="flex shrink-0 items-center gap-1.5 min-[1100px]:gap-2.5">
            <p
              className={cn(
                'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium whitespace-nowrap min-[1100px]:gap-2 min-[1100px]:px-3 min-[1100px]:py-1.5',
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
              <span aria-hidden="true" className="min-[1100px]:hidden">
                {t(isLive ? 'guest.case.live_short' : 'guest.case.connecting_short')}
              </span>
              <span className="hidden min-[1100px]:inline">
                {t(offline ? 'feed.status.reconnecting' : `feed.status.${feedStatus}`)}
              </span>
            </p>

            {/* Compact Call button on <1100px; full Chat | Call in the browser segmented control on >=1100px */}
            <div
              role="group"
              aria-label={t('guest.intake.step.channel')}
              data-channel-toggle
              className="inline-flex shrink-0 items-center gap-1 min-[1100px]:rounded-xl min-[1100px]:border min-[1100px]:border-border/75 min-[1100px]:bg-segmented-track min-[1100px]:p-1"
            >
              <button
                type="button"
                aria-pressed={!callBarOpen}
                onClick={openChat}
                className={cn(segmentClass(!callBarOpen), 'hidden min-[1100px]:inline-flex')}
              >
                <ChatIcon className="size-3.5 shrink-0" />
                <span>{t('guest.intake.channel_chat')}</span>
              </button>
              <button
                type="button"
                aria-pressed={callBarOpen}
                aria-label={t('guest.intake.channel_call')}
                onClick={() => (callBarOpen ? openChat() : openCall())}
                className={cn(
                  segmentClass(callBarOpen),
                  'px-2.5 whitespace-nowrap min-[1100px]:px-3.5',
                  !callBarOpen &&
                    'border border-border/80 bg-surface-sunken/75 text-text min-[1100px]:border-transparent min-[1100px]:bg-transparent min-[1100px]:text-text-muted',
                )}
              >
                <PhoneIcon className="size-3.5 shrink-0" />
                <span aria-hidden="true" className="min-[1100px]:hidden">
                  {t('guest.case.call_short')}
                </span>
                <span className="hidden min-[1100px]:inline">{t('guest.intake.channel_call')}</span>
              </button>
            </div>
          </div>
        </div>

        {offline && <OfflineBanner syncedAt={syncedAt} onRefresh={refresh} />}

        <AnimatePresence initial={false}>
          {visibleNotification && (
            <motion.div
              key={visibleNotification}
              role="status"
              aria-live="polite"
              data-live-notification={visibleNotification}
              initial={reduceMotion ? false : { opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={
                reduceMotion
                  ? { opacity: 0, transition: TRANSITION_INSTANT }
                  : { opacity: 0, y: -6, transition: TRANSITION_EXIT }
              }
              transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
              className={cn(
                'flex shrink-0 items-center justify-between gap-2.5 rounded-2xl border px-3.5 py-2 shadow-raised sm:px-4 sm:py-2.5',
                isSuccessNotification
                  ? 'border-success/30 bg-success-tint text-text'
                  : isChangedNotification
                    ? 'border-changed/35 bg-changed-tint text-text'
                    : 'border-accent/25 bg-accent/10 text-text',
              )}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className={cn(
                    'inline-flex size-8 shrink-0 items-center justify-center rounded-xl',
                    isSuccessNotification
                      ? 'bg-success text-on-accent'
                      : isChangedNotification
                        ? 'bg-changed/15 text-changed-text'
                        : 'bg-accent/15 text-accent-text',
                  )}
                >
                  {isSuccessNotification ? <CheckCircle2 className="size-4" /> : <Bell className="size-4" />}
                </span>
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold tracking-[0.04em] text-text-muted uppercase">
                    {t('guest.notification.banner_label')}
                  </p>
                  <p className="text-[13px] leading-snug font-semibold text-text sm:text-sm">
                    {t(`guest.notification.${visibleNotification}`)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDismissedNotification(visibleNotification)}
                aria-label={t('guest.notification.dismiss')}
                className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl text-text-muted transition-colors duration-150 hover:bg-surface-sunken/70 hover:text-text motion-reduce:transition-none"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {publicCase.status === 'resolved' && (
          <ResolvedBanner api={apiClient} publicCase={publicCase} onCase={applyCase} />
        )}

        {/* Desktop: Fluid Concierge chat left, sticky 396px Case Pass right. Mobile: compact StatusHero + collapsible drawer above Chat. */}
        <div className="grid items-start gap-2.5 min-[1100px]:grid-cols-[minmax(0,1fr)_396px] min-[1100px]:gap-6">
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
              actionsRef={conversationActionsRef}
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
              onUploadMore={handleUploadMorePhotos}
            />
          </div>
        </div>
      </div>
    </MotionConfig>
  );
}
