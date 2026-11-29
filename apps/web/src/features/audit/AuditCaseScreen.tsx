import './audit.css';
import { Link } from 'react-router';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Building2,
  CalendarClock,
  Camera,
  CheckCircle2,
  Clock,
  CreditCard,
  Flag,
  Flame,
  GitCommitHorizontal,
  HelpCircle,
  Info,
  KeyRound,
  Receipt,
  ShieldAlert,
  Sparkles,
  Tag,
  User,
  UserCheck,
  Volume2,
  Wifi,
  Wrench,
} from 'lucide-react';
import { MotionConfig } from 'motion/react';
import type { IntakeCategory, Priority } from '@arbio/contracts';
import { Badge } from '../../components/ui/badge';
import { Card } from '../../components/ui/card';
import { Separator } from '../../components/ui/separator';
import { Skeleton } from '../../components/ui/skeleton';
import { useI18n } from '../../i18n';
import { cn } from '../../lib/cn';
import { formatDateTime, formatTime } from '../../lib/format';
import { TakeControlButton, ControlBanner, EscalatePanel } from './components/case/ControlPanels';
import { TaskList, Timeline, Transcript, TwoTracks } from './components/case/CaseRecords';
import { PhotoEvidencePanel, countPhotoEvidence } from './components/case/PhotoEvidencePanel';
import { DecisionPanel, ProposalPass } from './components/case/ProposalPanel';
import { ServiceResolutionPanel } from './components/case/ServiceResolutionPanel';
import { ErrorBlock, LoadingBlock } from './components/StateViews';
import { HandlingTimer, TriageInfo } from './components/TriageInfo';
import { useAuditCase } from './hooks/use-audit-case';
import { useCaseActions, type Notice } from './hooks/use-case-actions';
import { useNow } from './hooks/use-now';
import { useAuditExtrasI18n } from './lib/audit-extras-i18n';
import { isOverdue, slaDueAt } from './lib/board-model';
import { formatCountdownMmSs, hasLiveSlaClock, readHandlingWindow } from './lib/handling-timer';
import { keys, localizeCaseType } from './lib/labels';

const NOTICE_CLASS: Readonly<Record<Notice['tone'], string>> = {
  success: 'border-success/35 bg-success-tint text-text',
  info: 'border-border bg-surface-raised text-text',
  // A conflict means the proposal changed since you looked: the one legitimate use of the change hue.
  conflict: 'border-changed/40 bg-changed-tint text-changed-text',
  error: 'border-blocked/45 bg-surface-raised text-text',
};

const NOTICE_ICON = {
  success: CheckCircle2,
  info: Info,
  conflict: AlertTriangle,
  error: ShieldAlert,
} as const;

const CATEGORY_ICON: Readonly<Record<IntakeCategory, typeof Wrench>> = {
  apartment_equipment: Wrench,
  cleaning: Sparkles,
  payments: CreditCard,
  access_checkin: KeyRound,
  wifi: Wifi,
  booking_schedule: CalendarClock,
  noise: Volume2,
  other: HelpCircle,
};

function priorityBadgeVariant(priority: Priority) {
  if (priority === 'urgent') return 'blocked' as const;
  if (priority === 'high') return 'changed' as const;
  if (priority === 'medium') return 'accent' as const;
  return 'default' as const;
}

function BackLink() {
  const { t } = useI18n();
  return (
    <Link
      to="/audit"
      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-[13.5px] font-medium tracking-[-0.01em] text-text-muted transition-colors duration-150 ease-standard hover:bg-surface-sunken/85 hover:text-text motion-reduce:transition-none"
    >
      <ArrowLeft className="size-4 shrink-0" aria-hidden="true" />
      <span>{t('audit.case.back_to_board')}</span>
    </Link>
  );
}

/** /audit/case/:id — Case Decision & Inspector Workspace (WP-P5). */
export function AuditCaseScreen({ caseId }: { readonly caseId: string }) {
  const { t, tDynamic, locale } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const { data, status, errorKey, reload } = useAuditCase(caseId);
  const actions = useCaseActions(data, reload);
  const hasLiveTimer = Boolean(data && hasLiveSlaClock(data.card));
  const now = useNow(hasLiveTimer, 1000);

  if (status !== 'ready' || !data) {
    return (
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-[24px] leading-tight font-semibold tracking-[-0.025em] text-text">
            {t('audit.case.title', { id: caseId })}
          </h1>
          <BackLink />
        </div>
        {status === 'error' ? (
          <ErrorBlock
            title={t('audit.case.error_title')}
            message={tDynamic(errorKey ?? 'errors.unknown')}
            onRetry={reload}
          />
        ) : (
          <div className="flex flex-col gap-5">
            <LoadingBlock label={t('audit.case.loading')} />
            <Card aria-hidden="true" className="flex flex-col gap-4 p-6">
              <Skeleton className="h-7 w-56" />
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            </Card>
          </div>
        )}
      </div>
    );
  }

  const { card } = data;
  const c = card.case;
  const CategoryIcon = CATEGORY_ICON[c.category];
  const evidence = data.evidence ?? [];
  const photoCount = countPhotoEvidence(evidence);
  const pendingReviews = data.reviews
    .filter((r) => r.status === 'pending')
    .sort((a, b) => b.proposalVersion - a.proposalVersion);
  const pastReviews = data.reviews.filter((r) => r.status !== 'pending');
  const human = c.controlMode === 'human';
  const resolved = c.operationalStatus === 'resolved' || card.column === 'resolved';
  const takeControl =
    human || resolved ? null : (
      <TakeControlButton pending={actions.pending} onTake={() => void actions.takeover()} />
    );
  const due = slaDueAt(card);
  const handlingWindow = readHandlingWindow(card);
  const overdue = isOverdue(card, now);
  const slaPillLabel =
    !resolved && handlingWindow
      ? overdue
        ? t('audit.board.overdue')
        : formatCountdownMmSs(Math.max(0, handlingWindow.deadlineMs - now))
      : !resolved && due
        ? t('audit.board.due', { time: formatTime(due, locale) })
        : null;

  const NoticeIcon = actions.notice ? NOTICE_ICON[actions.notice.tone] : null;

  const metaFields = [
    { key: 'audit.case.guest_label', value: card.guestName, mono: false, tone: 'default' as const, Icon: User },
    { key: 'audit.case.unit_label', value: card.unitName, mono: false, tone: 'default' as const, Icon: Building2 },
    {
      key: 'audit.case.priority_label',
      value: t(keys.priority(c.priority)),
      mono: false,
      tone: c.priority === 'urgent' || c.priority === 'high' ? ('changed' as const) : ('default' as const),
      Icon: Flag,
    },
    { key: 'audit.case.status_label', value: t(keys.op(c.operationalStatus)), mono: false, tone: 'default' as const, Icon: Wrench },
    {
      key: 'audit.case.commercial_label',
      value: t(keys.com(c.commercialStatus)),
      mono: false,
      tone: c.commercialStatus === 'not_assessed' ? ('muted' as const) : ('default' as const),
      Icon: Receipt,
    },
    {
      key: 'audit.case.version_label',
      value: t('audit.case.version', { version: c.version }),
      mono: true,
      tone: 'default' as const,
      Icon: GitCommitHorizontal,
    },
    {
      key: 'audit.case.created_label',
      value: formatDateTime(c.createdAt, locale),
      mono: true,
      tone: 'default' as const,
      Icon: Clock,
    },
    {
      key: 'audit.case.case_type_label',
      value: c.caseType ? localizeCaseType(c.caseType, t) : '—',
      mono: false,
      tone: c.caseType ? ('accent' as const) : ('muted' as const),
      Icon: Tag,
    },
  ] as const;

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex flex-col gap-5">
        {/* Sticky Translucent Context Bar */}
        <header className="flex flex-col gap-4">
          <div className="apple-glass sticky top-[64px] z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/80 px-4 py-2.5 shadow-raised lg:top-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-2.5">
              <BackLink />
              <Separator orientation="vertical" className="hidden h-5 sm:block" />
              <Badge
                variant="secondary"
                className="border-border/80 px-3 py-1 font-code text-[13px] font-semibold tracking-[-0.01em] text-text tabular-nums"
              >
                {c.reference}
              </Badge>
              <Badge
                variant={
                  c.operationalStatus === 'resolved'
                    ? 'success'
                    : c.operationalStatus === 'awaiting_review' || c.operationalStatus === 'waiting_human'
                      ? 'changed'
                      : c.operationalStatus.startsWith('waiting')
                        ? 'waiting'
                        : 'default'
                }
                className="py-1 text-xs"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-1.5 shrink-0 rounded-full',
                    c.operationalStatus === 'resolved'
                      ? 'bg-success'
                      : c.operationalStatus === 'awaiting_review' || c.operationalStatus === 'waiting_human'
                        ? 'bg-changed'
                        : 'bg-accent',
                  )}
                />
                <span>{t(keys.op(c.operationalStatus))}</span>
              </Badge>
              {slaPillLabel && (
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-code text-xs leading-none font-semibold tabular-nums',
                    overdue
                      ? 'border-transparent bg-blocked text-on-blocked'
                      : 'border-changed/35 bg-changed-tint text-changed-text',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'size-1.5 shrink-0 rounded-full motion-reduce:animate-none',
                      overdue ? 'bg-on-blocked' : 'audit-live-dot bg-changed',
                    )}
                  />
                  <Clock className="size-3 shrink-0" aria-hidden="true" />
                  <span>{slaPillLabel}</span>
                </span>
              )}
            </div>

            <div className="shrink-0">
              {human ? (
                <Badge variant="solid" className="px-3 py-1.5 text-xs font-semibold">
                  <UserCheck className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{t('audit.board.human_control')}</span>
                </Badge>
              ) : resolved ? (
                <Badge variant="success" className="px-3 py-1.5 text-xs font-semibold">
                  <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{t('audit.resolve.resolved_title')}</span>
                </Badge>
              ) : (
                <TakeControlButton
                  prominent
                  pending={actions.pending}
                  onTake={() => void actions.takeover()}
                />
              )}
            </div>
          </div>

          {/* Bento Case Overview Card */}
          <Card className="flex flex-col gap-5 p-5 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3.5">
                <span
                  aria-hidden="true"
                  className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-border/80 bg-surface-sunken/70 text-accent-text shadow-2xs"
                >
                  <CategoryIcon className="size-5" />
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[11px] font-semibold tracking-[0.05em] text-text-muted uppercase">
                    {tx('case.overview_eyebrow')}
                  </span>
                  <h1 className="min-w-0 text-[24px] leading-[1.18] font-semibold tracking-[-0.025em] text-text">
                    {t(keys.category(c.category))}
                  </h1>
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {photoCount > 0 && (
                  <Badge variant="secondary" className="px-2.5 py-1 text-xs font-semibold">
                    <Camera className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
                    <span>
                      {tx(photoCount === 1 ? 'photo.header_badge_one' : 'photo.header_badge_many', {
                        count: photoCount,
                      })}
                    </span>
                  </Badge>
                )}
                <Badge variant={priorityBadgeVariant(c.priority)} className="px-2.5 py-1 text-xs font-semibold">
                  {c.priority === 'urgent' ? (
                    <Flame className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : c.priority === 'high' ? (
                    <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <Flag className="size-3 shrink-0" aria-hidden="true" />
                  )}
                  <span>{t(keys.priority(c.priority))}</span>
                </Badge>
              </div>
            </div>

            {/* Structured 4×2 Bento Metadata Grid */}
            <dl className="grid grid-cols-2 gap-x-5 gap-y-4 rounded-xl border border-border/75 bg-surface-sunken/55 p-4 text-sm sm:grid-cols-4">
              {metaFields.map(({ key, value, mono, tone, Icon }) => (
                <div key={key} className="min-w-0">
                  <dt className="inline-flex max-w-full items-center gap-1.5 text-[10.5px] font-semibold tracking-[0.04em] text-text-muted uppercase">
                    <Icon className="size-3 shrink-0 text-text-subtle" aria-hidden="true" />
                    <span className="truncate">{t(key)}</span>
                  </dt>
                  <dd
                    className={cn(
                      'mt-1 truncate',
                      mono
                        ? 'font-code text-[13px] font-medium tabular-nums'
                        : 'text-[14.5px] font-semibold tracking-[-0.01em]',
                      tone === 'changed'
                        ? 'text-changed-text'
                        : tone === 'accent'
                          ? 'text-accent-text'
                          : tone === 'muted'
                            ? 'text-text-muted'
                            : 'text-text',
                    )}
                    title={typeof value === 'string' ? value : undefined}
                  >
                    {value}
                  </dd>
                </div>
              ))}
            </dl>

            {/* Recessed Triage Policy Telemetry Box */}
            <div className="flex flex-col gap-3 rounded-xl border border-border/80 bg-surface-sunken/65 px-4 py-3.5 sm:flex-row sm:items-start sm:gap-6">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.04em] text-text-muted uppercase">
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
                  <Activity className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
                  <span>{t('audit.triage.label')}</span>
                </p>
                <TriageInfo card={card} now={now} surface="paper" detailed />
              </div>
              <div className="min-w-0 border-t border-border/70 pt-3 empty:hidden sm:w-72 sm:shrink-0 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-6">
                <HandlingTimer card={card} now={now} surface="paper" detailed />
              </div>
            </div>
          </Card>
        </header>

        {/* Action Feedback Notice */}
        {actions.notice && NoticeIcon && (
          <div
            role={actions.notice.tone === 'error' || actions.notice.tone === 'conflict' ? 'alert' : 'status'}
            data-notice={actions.notice.tone}
            className={cn(
              'flex items-start gap-3 rounded-2xl border px-5 py-3.5 text-[14.5px] shadow-raised',
              NOTICE_CLASS[actions.notice.tone],
            )}
          >
            <NoticeIcon
              aria-hidden="true"
              className={cn(
                'mt-0.5 size-4.5 shrink-0',
                actions.notice.tone === 'success' && 'text-success',
                actions.notice.tone === 'conflict' && 'text-changed-text',
                actions.notice.tone === 'info' && 'text-accent-text',
                actions.notice.tone === 'error' && 'text-text',
              )}
            />
            <div className="min-w-0 flex-1">
              <p className="font-semibold tracking-[-0.01em]">{actions.notice.text}</p>
              {actions.notice.detail && (
                <p className="mt-1 font-code text-[12.5px] opacity-90">{actions.notice.detail}</p>
              )}
            </div>
          </div>
        )}

        {/* Authoritative Human-in-Control Banner & Staff Composer */}
        {human && (
          <ControlBanner pending={actions.pending} onRelease={actions.release} onSend={actions.sendMessage} />
        )}

        {/* 2-Column Inspector Split */}
        <div className="grid grid-cols-1 items-start gap-5 min-[1080px]:grid-cols-[minmax(0,1fr)_clamp(300px,30%,380px)]">
          <div className="flex min-w-0 flex-col gap-5">
            {pendingReviews.length === 0 ? (
              <Card className="flex flex-wrap items-center gap-3 px-5 py-4.5">
                <CheckCircle2 className="size-4.5 shrink-0 text-text-subtle" aria-hidden="true" />
                <p className="text-[14.5px] text-text-muted">{t('audit.case.no_pending')}</p>
              </Card>
            ) : (
              pendingReviews.map((review) => (
                <div key={`${review.id}:${review.proposalVersion}`} className="flex flex-col gap-5">
                  <ProposalPass review={review} />
                  <DecisionPanel
                    review={review}
                    busy={actions.pending !== null}
                    onDecide={(decision, reason) => actions.decide(review, decision, reason)}
                    takeControl={takeControl}
                  />
                </div>
              ))
            )}
            <ServiceResolutionPanel
              caseRecord={c}
              serviceRequests={data.serviceRequests ?? []}
              pending={actions.pending}
              onServiceOutcome={actions.recordServiceOutcome}
              onResolveCase={actions.resolveCase}
            />
            <PhotoEvidencePanel evidence={evidence} />
            <EscalatePanel pending={actions.pending} onEscalate={actions.escalate} />
            <Transcript messages={data.messages} lockedComposer={!human && !resolved} />
            {pastReviews.length > 0 && (
              <section aria-labelledby="past-reviews" className="flex flex-col gap-3.5">
                <h2
                  id="past-reviews"
                  className="px-1 text-[14.5px] font-semibold tracking-[-0.015em] text-text-muted"
                >
                  {t('audit.case.past_reviews')}
                </h2>
                {pastReviews.map((review) => (
                  <ProposalPass key={`${review.id}:${review.proposalVersion}`} review={review} />
                ))}
              </section>
            )}
          </div>

          <aside className="flex min-w-0 flex-col gap-5 min-[1080px]:sticky min-[1080px]:top-20">
            <TwoTracks card={card} events={data.events} />
            <TaskList card={card} />
            <Timeline events={data.events} />
          </aside>
        </div>
      </div>
    </MotionConfig>
  );
}
