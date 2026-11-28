import { useEffect, useState } from 'react';
import type { GuestCatalog, PublicCase } from '@arbio/contracts';
import { ApiClientError, type ApiClient } from '../../lib/api-client';
import type { GuestReservation } from './StayBand';

type Load<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly data: T }
  | { readonly status: 'error'; readonly errorKey: string };

export interface GuestPortalData {
  readonly reservations: Load<readonly GuestReservation[]>;
  readonly catalog: Load<GuestCatalog>;
  /** Optional enrichment for "Your open cases"; failure only hides references. */
  readonly cases: readonly PublicCase[];
  readonly reload: () => void;
  readonly reloadCatalog: () => void;
}

function errorKeyOf(err: unknown): string {
  return err instanceof ApiClientError ? err.messageKey : 'errors.unknown';
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

/** Loads everything the guest portal needs from the typed API client. No fallbacks to fake data. */
export function useGuestPortalData(api: ApiClient): GuestPortalData {
  const [attempt, setAttempt] = useState(0);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [reservations, setReservations] = useState<Load<readonly GuestReservation[]>>({ status: 'loading' });
  const [catalog, setCatalog] = useState<Load<GuestCatalog>>({ status: 'loading' });
  const [cases, setCases] = useState<readonly PublicCase[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    setReservations({ status: 'loading' });
    api
      .getGuestReservations(controller.signal)
      .then((response) => setReservations({ status: 'ready', data: response.reservations }))
      .catch((err: unknown) => {
        if (!isAbort(err)) setReservations({ status: 'error', errorKey: errorKeyOf(err) });
      });
    api
      .getGuestCases(controller.signal)
      .then((response) => setCases(response.cases))
      .catch(() => setCases([]));
    return () => controller.abort();
  }, [api, attempt]);

  useEffect(() => {
    const controller = new AbortController();
    setCatalog({ status: 'loading' });
    api
      .getGuestCatalog(controller.signal)
      .then((data) => setCatalog({ status: 'ready', data }))
      .catch((err: unknown) => {
        if (!isAbort(err)) setCatalog({ status: 'error', errorKey: errorKeyOf(err) });
      });
    return () => controller.abort();
  }, [api, attempt, catalogAttempt]);

  return {
    reservations,
    catalog,
    cases,
    reload: () => setAttempt((n) => n + 1),
    reloadCatalog: () => setCatalogAttempt((n) => n + 1),
  };
}
