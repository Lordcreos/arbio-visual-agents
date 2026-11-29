import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { MotionConfig } from 'motion/react';
import type { IntakeCategory, PublicCase, PublicCaseStatus } from '@arbio/contracts';
import { useAuth } from '../../auth/AuthProvider';
import { Badge, type BadgeProps } from '../../components/ui/badge';
import { Button } from '../../components/ui/Button';
import { Card, CardContent } from '../../components/ui/card';
import { OptionPill } from '../../components/ui/OptionPill';
import { StatePanel } from '../../components/ui/StatePanel';
import { useI18n } from '../../i18n';
import { formatDateTime } from '../../lib/format';
import { categoryLabel, subcategoryLabel } from './guest-labels';
import { getHelpCenterCopy } from './help-guides';
import {
  HelpAssistantSheet,
  HelpLauncherButton,
  type HelpAssistantTab,
} from './HelpAssistantSheet';
import { HelpCenterHub } from './HelpCenterHub';
import {
  ArrowUpRightIcon,
  CategoryIcon,
  ClockIcon,
  TicketIcon,
  UserCheckIcon,
} from './intake/CategoryIcon';
import { createIntakeReducer, INITIAL_INTAKE_STATE } from './intake/intake-model';
import { writeStoredDraft } from './intake/use-intake-submission';
import { StayBand, formatStay } from './StayBand';
import { useGuestPortalData } from './use-guest-portal-data';

function statusBadgeVariant(status: PublicCaseStatus): BadgeProps['variant'] {
  switch (status) {
    case 'resolved':
    case 'service_confirmed':
      return 'success';
    case 'human_agent':
      return 'solid';
    case 'reopened':
      return 'changed';
    case 'waiting_on_you':
    case 'being_handled':
    case 'verifying':
      return 'accent';
    case 'received':
    case 'triaging':
    case 'service_requested':
    case 'awaiting_staff_review':
    case 'escalated_to_team':
      return 'waiting';
  }
}

function OpenCaseCard({
  caseId,
  publicCase,
}: {
  readonly caseId: string;
  readonly publicCase: PublicCase | null;
}) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const copy = getHelpCenterCopy(locale);

  const reference = publicCase?.reference ?? caseId.slice(0, 8);
  const categoryTitle = publicCase ? categoryLabel(i18n, publicCase.category) : null;
  const subTitle = publicCase ? subcategoryLabel(i18n, publicCase.category, publicCase.subcategory) : null;
  const primaryTitle = subTitle ?? categoryTitle ?? t('guest.portal.open_case_link', { ref: reference });

  const statusLabel = publicCase
    ? publicCase.humanInControl
      ? copy.humanActiveBadge
      : t(`guest.status.${publicCase.status}`)
    : null;
  const badgeVariant: BadgeProps['variant'] = publicCase
    ? publicCase.humanInControl
      ? 'solid'
      : statusBadgeVariant(publicCase.status)
    : 'default';

  const handlerLabel = publicCase
    ? publicCase.humanInControl
      ? t('guest.status.human_agent')
      : publicCase.triage.handledBy
        ? t(`guest.triage.${publicCase.triage.handledBy}`)
        : t('guest.triage.pending')
    : null;

  return (
    <Link
      to={`/guest/case/${encodeURIComponent(caseId)}`}
      className="group flex min-h-[126px] flex-col justify-between gap-3 rounded-2xl border border-border bg-surface-raised p-4 text-text shadow-raised transition-[border-color,background-color,box-shadow,transform] duration-150 ease-standard hover:-translate-y-0.5 hover:border-border-strong hover:bg-surface-sunken/30 hover:shadow-lift motion-reduce:transition-none motion-reduce:hover:translate-y-0 sm:p-4.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-sunken text-accent-text"
          >
            {publicCase ? (
              <CategoryIcon category={publicCase.category} className="size-4.5" />
            ) : (
              <TicketIcon className="size-4.5" />
            )}
          </span>
          <span className="font-code text-[13px] font-semibold tracking-[-0.01em] text-text tabular-nums">
            {reference}
          </span>
        </div>

        {statusLabel && (
          <Badge variant={badgeVariant} className="gap-1.5 px-2.5 py-0.5 text-[11.5px] font-semibold">
            {publicCase?.humanInControl && <UserCheckIcon className="size-3.5 shrink-0" />}
            <span>{statusLabel}</span>
          </Badge>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-1">
        <p className="truncate text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-text">
          {primaryTitle}
        </p>
        {subTitle && categoryTitle && (
          <p className="truncate text-[13px] font-medium text-text-muted">{categoryTitle}</p>
        )}
        {handlerLabel && (
          <p className="truncate text-[12.5px] text-text-subtle">{handlerLabel}</p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 pt-2.5">
        {publicCase ? (
          <span className="inline-flex items-center gap-1.5 font-code text-xs text-text-muted tabular-nums">
            <ClockIcon className="size-3.5 shrink-0 text-text-subtle" />
            <time dateTime={publicCase.updatedAt}>
              {t('guest.pass.updated', { time: formatDateTime(publicCase.updatedAt, locale) })}
            </time>
          </span>
        ) : (
          <span className="text-xs text-text-muted">{t('guest.portal.open_case_link', { ref: reference })}</span>
        )}

        <span className="inline-flex items-center gap-1 text-xs font-semibold text-accent-text">
          <span>{copy.viewCaseCta}</span>
          <ArrowUpRightIcon className="size-3.5 transition-transform duration-150 ease-standard group-hover:translate-x-0.5 group-hover:-translate-y-0.5 motion-reduce:transition-none" />
        </span>
      </div>
    </Link>
  );
}

/**
 * /guest — Guest Stay & Help Center:
 * Active stay hero with primary/urgent CTAs, rich open case cards, searchable self-service
 * stay guides & topics, floating persistent Help launcher, and interactive Help Assistant
 * sheet (Guided Assistant + Direct Quick Chat).
 */
export function GuestPortal() {
  const { apiClient, me } = useAuth();
  const { t, tDynamic, locale } = useI18n();
  const navigate = useNavigate();
  const data = useGuestPortalData(apiClient);
  const copy = getHelpCenterCopy(locale);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantTab, setAssistantTab] = useState<HelpAssistantTab>('guided');
  const [intakeFlowKey, setIntakeFlowKey] = useState(0);
  const [initialCategory, setInitialCategory] = useState<IntakeCategory | null>(null);
  const [quickChatPrefill, setQuickChatPrefill] = useState('');
  const [quickChatUrgent, setQuickChatUrgent] = useState(false);

  if (data.reservations.status === 'loading') {
    return (
      <MotionConfig reducedMotion="user">
        <div className="mx-auto w-full max-w-[1160px]">
          <StatePanel kind="loading" title={t('guest.portal.loading')} />
        </div>
      </MotionConfig>
    );
  }

  if (data.reservations.status === 'error') {
    return (
      <MotionConfig reducedMotion="user">
        <div className="mx-auto w-full max-w-[1160px]">
          <StatePanel
            kind="error"
            title={t('guest.portal.error_title')}
            body={tDynamic(data.reservations.errorKey)}
            action={
              <Button variant="secondary" onClick={data.reload}>
                {t('guest.portal.retry')}
              </Button>
            }
          />
        </div>
      </MotionConfig>
    );
  }

  const reservations = data.reservations.data;
  const reservation = reservations.find((r) => r.reservationId === selectedId) ?? reservations[0];

  if (!reservation) {
    return (
      <MotionConfig reducedMotion="user">
        <div className="mx-auto w-full max-w-[1160px]">
          <StatePanel kind="empty" title={t('guest.portal.no_reservation_title')} body={t('guest.portal.no_reservation_body')} />
        </div>
      </MotionConfig>
    );
  }

  const openCases = reservation.openCaseIds.map((caseId) => ({
    caseId,
    publicCase: data.cases.find((c) => c.id === caseId) ?? null,
  }));
  const catalog = data.catalog.status === 'ready' ? data.catalog.data : null;
  const guestDisplayName = reservation.guestFirstName ?? me?.displayName ?? null;

  const openAssistant = (options?: {
    readonly tab?: HelpAssistantTab;
    readonly category?: IntakeCategory;
    readonly urgent?: boolean;
    readonly quickChatText?: string;
  }) => {
    const nextTab: HelpAssistantTab = options?.tab ?? 'guided';
    setAssistantTab(nextTab);
    setQuickChatPrefill(options?.quickChatText ?? '');
    setQuickChatUrgent(Boolean(options?.urgent));

    if (nextTab === 'guided') {
      if (options?.urgent) {
        setInitialCategory(null);
        const reducer = createIntakeReducer(catalog);
        const nextState = reducer(INITIAL_INTAKE_STATE, { type: 'urgent' });
        writeStoredDraft(reservation.reservationId, {
          meta: {
            intakeId: globalThis.crypto.randomUUID(),
            intakeVersion: 0,
            savedSignature: null,
            clientRequestId: null,
          },
          state: nextState,
        });
        setIntakeFlowKey((k) => k + 1);
      } else if (options?.category) {
        setInitialCategory(options.category);
        setIntakeFlowKey((k) => k + 1);
      } else {
        setInitialCategory(null);
      }
    } else {
      setInitialCategory(null);
    }

    setAssistantOpen(true);
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-6 pb-28 sm:gap-7">
        <StayBand
          guestName={guestDisplayName}
          reservation={reservation}
          openCaseCount={openCases.length}
          onGetHelp={() => openAssistant({ tab: 'guided' })}
          onUrgentHelp={() => openAssistant({ tab: 'guided', urgent: true })}
        />

        {reservations.length > 1 && (
          <Card>
            <CardContent className="p-4 sm:p-5">
              <fieldset className="flex flex-col gap-3">
                <legend className="text-xs font-semibold tracking-[0.02em] text-text-muted">
                  {t('guest.portal.choose_stay')}
                </legend>
                <div className="-mx-1 flex flex-nowrap gap-2 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {reservations.map((r) => (
                    <OptionPill
                      key={r.reservationId}
                      pressed={r.reservationId === reservation.reservationId}
                      className="shrink-0 whitespace-nowrap px-4 text-[13px] sm:px-5 sm:text-[14px]"
                      onClick={() => {
                        setSelectedId(r.reservationId);
                        setInitialCategory(null);
                        setAssistantOpen(false);
                      }}
                    >
                      {r.unitName} · {formatStay(r, locale, t)}
                    </OptionPill>
                  ))}
                </div>
              </fieldset>
            </CardContent>
          </Card>
        )}

        {openCases.length > 0 && (
          <section aria-labelledby="open-cases-title" className="flex flex-col gap-3.5">
            <div className="flex flex-nowrap items-start justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <span
                  aria-hidden="true"
                  className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-raised text-accent-text shadow-2xs"
                >
                  <TicketIcon className="size-4.5" />
                </span>
                <div className="flex min-w-0 flex-col">
                  <h2
                    id="open-cases-title"
                    className="truncate text-[16px] font-semibold tracking-[-0.015em] text-text sm:text-[17px]"
                  >
                    {t('guest.portal.open_cases_title')}
                  </h2>
                  <p className="text-[13px] text-text-muted">{copy.openCasesSubtitle}</p>
                </div>
              </div>
              <Badge variant="success" className="mt-0.5 shrink-0 font-code text-xs font-semibold tabular-nums">
                {openCases.length}
              </Badge>
            </div>

            <ul className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              {openCases.map((c) => (
                <li key={c.caseId} className="min-w-0">
                  <OpenCaseCard caseId={c.caseId} publicCase={c.publicCase} />
                </li>
              ))}
            </ul>
          </section>
        )}

        <HelpCenterHub
          catalog={catalog}
          onOpenGuideSupport={(guide) =>
            openAssistant({
              tab: 'guided',
              category: guide.urgent ? undefined : guide.category,
              urgent: guide.urgent,
            })
          }
          onOpenTopic={(category) => openAssistant({ tab: 'guided', category })}
          onOpenQuickChat={(prefill, urgent) =>
            openAssistant({ tab: 'quick-chat', quickChatText: prefill, urgent })
          }
          onOpenAssistant={() => openAssistant({ tab: 'guided' })}
        />
      </div>

      <HelpLauncherButton
        open={assistantOpen}
        onClick={() => openAssistant({ tab: 'guided' })}
      />

      <HelpAssistantSheet
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        activeTab={assistantTab}
        onTabChange={(nextTab) => {
          setAssistantTab(nextTab);
          if (nextTab === 'quick-chat') {
            setInitialCategory(null);
          }
        }}
        api={apiClient}
        catalog={catalog}
        catalogFailed={data.catalog.status === 'error'}
        onRetryCatalog={data.reloadCatalog}
        reservation={reservation}
        guestName={guestDisplayName}
        intakeFlowKey={intakeFlowKey}
        initialCategory={initialCategory}
        initialQuickChatText={quickChatPrefill}
        initialQuickChatUrgent={quickChatUrgent}
        onIntakeSubmitted={(response, channel) => {
          setInitialCategory(null);
          setAssistantOpen(false);
          void navigate(
            `/guest/case/${encodeURIComponent(response.caseId)}${channel === 'voice' ? '?channel=voice' : ''}`,
          );
        }}
        onQuickChatStarted={(caseId) => {
          setInitialCategory(null);
          setAssistantOpen(false);
          void navigate(`/guest/case/${encodeURIComponent(caseId)}`);
        }}
      />
    </MotionConfig>
  );
}
