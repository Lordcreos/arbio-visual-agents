import { useRef, useState } from 'react';
import type { Channel, GuestCatalog, UiLocale } from '@arbio/contracts';
import { ApiClientError, type ApiClient, type SubmitIntakeResponseType } from '../../../lib/api-client';
import { buildConfirmedSummary, INITIAL_INTAKE_STATE, type IntakeState } from './intake-model';

/**
 * Draft + submit for the guided intake (WP-P2, AC23).
 * - intakeId is generated once per draft and survives reloads (sessionStorage).
 * - The draft is only re-saved when the summary actually changed (no version churn on retry).
 * - clientRequestId is stable for a given saved version, so a retried or double-clicked submit
 *   is replayed by the API instead of creating a second case; an in-flight guard stops the second
 *   click from even sending.
 */

export interface IntakeDraftMeta {
  readonly intakeId: string;
  readonly intakeVersion: number;
  readonly savedSignature: string | null;
  readonly clientRequestId: string | null;
}

interface StoredDraft {
  readonly meta: IntakeDraftMeta;
  readonly state: IntakeState;
}

const STORAGE_PREFIX = 'arbio.guest.intake.';

function storageKey(reservationId: string): string {
  return `${STORAGE_PREFIX}${reservationId}`;
}

function newId(): string {
  return globalThis.crypto.randomUUID();
}

export function readStoredDraft(reservationId: string): StoredDraft | null {
  try {
    const raw = window.sessionStorage.getItem(storageKey(reservationId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredDraft>;
    if (!parsed.meta || typeof parsed.meta.intakeId !== 'string' || !parsed.state) return null;
    return { meta: parsed.meta, state: { ...INITIAL_INTAKE_STATE, ...parsed.state } };
  } catch {
    return null;
  }
}

export function writeStoredDraft(reservationId: string, draft: StoredDraft): void {
  try {
    window.sessionStorage.setItem(storageKey(reservationId), JSON.stringify(draft));
  } catch {
    // Storage may be unavailable (private mode). The flow still works without draft recovery.
  }
}

export function clearStoredDraft(reservationId: string): void {
  try {
    window.sessionStorage.removeItem(storageKey(reservationId));
  } catch {
    // ignore
  }
}

export type SubmissionStatus = 'idle' | 'saving' | 'submitting' | 'error';

export interface UseIntakeSubmissionOptions {
  readonly api: ApiClient;
  readonly reservationId: string;
  readonly locale: UiLocale;
  readonly catalog: GuestCatalog | null;
  readonly initialMeta?: IntakeDraftMeta | null;
}

export interface UseIntakeSubmissionResult {
  readonly status: SubmissionStatus;
  /** API error messageKey (e.g. errors.network), when the failure came from the API. */
  readonly errorKey: string | null;
  readonly failedAction: 'save' | 'submit' | null;
  readonly pendingChannel: Channel | null;
  readonly meta: () => IntakeDraftMeta;
  /** Saves the draft if it changed. Resolves true on success. */
  readonly saveDraft: (state: IntakeState) => Promise<boolean>;
  readonly submit: (state: IntakeState, channel: Channel) => Promise<SubmitIntakeResponseType | null>;
}

export function useIntakeSubmission({
  api,
  reservationId,
  locale,
  catalog,
  initialMeta,
}: UseIntakeSubmissionOptions): UseIntakeSubmissionResult {
  const metaRef = useRef<IntakeDraftMeta>(
    initialMeta ?? { intakeId: newId(), intakeVersion: 0, savedSignature: null, clientRequestId: null },
  );
  const inFlightRef = useRef(false);
  const [status, setStatus] = useState<SubmissionStatus>('idle');
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [pendingChannel, setPendingChannel] = useState<Channel | null>(null);
  const [failedAction, setFailedAction] = useState<'save' | 'submit' | null>(null);

  function persist(state: IntakeState): void {
    writeStoredDraft(reservationId, { meta: metaRef.current, state });
  }

  async function ensureSaved(state: IntakeState): Promise<number> {
    const summary = buildConfirmedSummary(state, catalog);
    const reportedUrgency = state.urgent ? 'urgent' : 'normal';
    const signature = JSON.stringify({ summary, reportedUrgency, locale });
    const meta = metaRef.current;
    if (meta.savedSignature === signature && meta.intakeVersion > 0) {
      return meta.intakeVersion;
    }
    const response = await api.saveIntakeDraft(meta.intakeId, {
      reservationId,
      summary,
      reportedUrgency,
      preferredLanguage: locale,
      intakeVersion: meta.intakeVersion,
    });
    metaRef.current = {
      intakeId: response.intakeId,
      intakeVersion: response.intakeVersion,
      savedSignature: signature,
      // A new saved version is a new request: the previous key belonged to another summary.
      clientRequestId: null,
    };
    persist(state);
    return response.intakeVersion;
  }

  function fail(err: unknown, action: 'save' | 'submit'): void {
    setFailedAction(action);
    setErrorKey(err instanceof ApiClientError ? err.messageKey : null);
    setStatus('error');
  }

  const saveDraft = async (state: IntakeState): Promise<boolean> => {
    if (inFlightRef.current) return false;
    inFlightRef.current = true;
    setStatus('saving');
    setErrorKey(null);
    setFailedAction(null);
    try {
      await ensureSaved(state);
      setStatus('idle');
      return true;
    } catch (err) {
      fail(err, 'save');
      return false;
    } finally {
      inFlightRef.current = false;
    }
  };

  const submit = async (state: IntakeState, channel: Channel): Promise<SubmitIntakeResponseType | null> => {
    // Double click / double tap guard: only one submit can be in flight.
    if (inFlightRef.current) return null;
    inFlightRef.current = true;
    setPendingChannel(channel);
    setStatus('submitting');
    setErrorKey(null);
    setFailedAction(null);
    try {
      const intakeVersion = await ensureSaved(state);
      const clientRequestId = metaRef.current.clientRequestId ?? newId();
      metaRef.current = { ...metaRef.current, clientRequestId };
      persist(state);
      const response = await api.submitIntake(metaRef.current.intakeId, {
        channel,
        intakeVersion,
        clientRequestId,
      });
      clearStoredDraft(reservationId);
      setStatus('idle');
      return response;
    } catch (err) {
      fail(err, 'submit');
      return null;
    } finally {
      inFlightRef.current = false;
      setPendingChannel(null);
    }
  };

  return {
    status,
    errorKey,
    failedAction,
    pendingChannel,
    meta: () => metaRef.current,
    saveDraft,
    submit,
  };
}
