import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { MotionConfig } from 'motion/react';
import { useAuth } from '../../auth/AuthProvider';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/Button';
import { Card, CardContent } from '../../components/ui/card';
import { OptionPill } from '../../components/ui/OptionPill';
import { StatePanel } from '../../components/ui/StatePanel';
import { useI18n } from '../../i18n';
import { ArrowUpRightIcon, TicketIcon } from './intake/CategoryIcon';
import { IntakeFlow } from './intake/IntakeFlow';
import { StayBand, formatStay } from './StayBand';
import { useGuestPortalData } from './use-guest-portal-data';

/** /guest — active residence banner, open cases pass list, guided luxury intake (WP-P2). */
export function GuestPortal() {
  const { apiClient, me } = useAuth();
  const { t, tDynamic, locale } = useI18n();
  const navigate = useNavigate();
  const data = useGuestPortalData(apiClient);
  const [selectedId, setSelectedId] = useState<string | null>(null);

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
    reference: data.cases.find((c) => c.id === caseId)?.reference ?? null,
  }));
  const catalog = data.catalog.status === 'ready' ? data.catalog.data : null;

  const guestDisplayName = reservation.guestFirstName ?? me?.displayName ?? null;

  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-5 sm:gap-6">
        <StayBand guestName={guestDisplayName} reservation={reservation} />

        {(reservations.length > 1 || openCases.length > 0) && (
          <div className="flex flex-col gap-4">
            {reservations.length > 1 && (
              <Card>
                <CardContent className="p-4 sm:p-5">
                  <fieldset className="flex flex-col gap-3">
                    <legend className="text-xs font-semibold tracking-[0.02em] text-text-muted">
                      {t('guest.portal.choose_stay')}
                    </legend>
                    <div className="flex flex-wrap gap-2">
                      {reservations.map((r) => (
                        <OptionPill
                          key={r.reservationId}
                          pressed={r.reservationId === reservation.reservationId}
                          onClick={() => setSelectedId(r.reservationId)}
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
              <Card>
                <section aria-labelledby="open-cases-title" className="flex flex-col gap-3.5 p-4 sm:p-5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        aria-hidden="true"
                        className="inline-flex size-8 shrink-0 items-center justify-center rounded-xl bg-surface-sunken text-accent-text"
                      >
                        <TicketIcon className="size-4" />
                      </span>
                      <h2
                        id="open-cases-title"
                        className="truncate text-[15px] font-semibold tracking-[-0.015em] text-text"
                      >
                        {t('guest.portal.open_cases_title')}
                      </h2>
                    </div>
                    <Badge variant="success" className="font-code tabular-nums">
                      {openCases.length}
                    </Badge>
                  </div>

                  <ul className="flex flex-wrap gap-2.5">
                    {openCases.map((c) => (
                      <li key={c.caseId}>
                        <Link
                          to={`/guest/case/${encodeURIComponent(c.caseId)}`}
                          className="group inline-flex min-h-11 items-center gap-2.5 rounded-xl border border-border/90 bg-surface-sunken/60 px-3.5 py-2 text-sm font-medium text-text shadow-2xs transition-[border-color,background-color,box-shadow,transform] duration-150 ease-standard hover:-translate-y-px hover:border-border-strong hover:bg-surface-raised hover:shadow-raised motion-reduce:transition-none motion-reduce:hover:translate-y-0"
                        >
                          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-success" />
                          <span className="font-code text-[13px] font-semibold tracking-[-0.01em] tabular-nums">
                            {t('guest.portal.open_case_link', { ref: c.reference ?? c.caseId.slice(0, 8) })}
                          </span>
                          <ArrowUpRightIcon className="size-4 text-text-muted transition-transform duration-150 ease-standard group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-accent-text motion-reduce:transition-none" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              </Card>
            )}
          </div>
        )}

        <IntakeFlow
          key={reservation.reservationId}
          api={apiClient}
          catalog={catalog}
          catalogFailed={data.catalog.status === 'error'}
          onRetryCatalog={data.reloadCatalog}
          reservation={reservation}
          guestName={guestDisplayName}
          onSubmitted={(response, channel) => {
            void navigate(`/guest/case/${encodeURIComponent(response.caseId)}${channel === 'voice' ? '?channel=voice' : ''}`);
          }}
        />
      </div>
    </MotionConfig>
  );
}
