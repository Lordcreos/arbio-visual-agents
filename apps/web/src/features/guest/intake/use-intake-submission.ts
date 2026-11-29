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

export const SUBMISSION_STATUSES = {
  IDLE: 'idle',
  SAVING: 'saving',
  UPLOADING_PHOTOS: 'uploading_photos',
  SUBMITTING: 'submitting',
  ERROR: 'error',
} as const;
export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[keyof typeof SUBMISSION_STATUSES];

export const SUBMISSION_FAILED_ACTIONS = {
  SAVE: 'save',
  UPLOAD_PHOTOS: 'upload_photos',
  SUBMIT: 'submit',
} as const;
export type SubmissionFailedAction =
  (typeof SUBMISSION_FAILED_ACTIONS)[keyof typeof SUBMISSION_FAILED_ACTIONS];

export interface SubmitIntakeOptions {
  readonly photos?: readonly File[];
}

interface PhotoUploadTracking {
  readonly intakeId: string;
  readonly signature: string;
  readonly clientUploadId: string;
  readonly uploaded: boolean;
}

function buildPhotosSignature(files: readonly File[]): string {
  return files
    .map((file) => `${file.name}:${file.size}:${file.lastModified}:${file.type}`)
    .join('|');
}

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
  readonly failedAction: SubmissionFailedAction | null;
  readonly failedChannel: Channel | null;
  readonly pendingChannel: Channel | null;
  readonly meta: () => IntakeDraftMeta;
  readonly clearError: () => void;
  /** Saves the draft if it changed. Resolves true on success. */
  readonly saveDraft: (state: IntakeState) => Promise<boolean>;
  readonly submit: (
    state: IntakeState,
    channel: Channel,
    options?: SubmitIntakeOptions,
  ) => Promise<SubmitIntakeResponseType | null>;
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
  const photoUploadRef = useRef<PhotoUploadTracking | null>(null);
  const inFlightRef = useRef(false);
  const [status, setStatus] = useState<SubmissionStatus>(SUBMISSION_STATUSES.IDLE);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [pendingChannel, setPendingChannel] = useState<Channel | null>(null);
  const [failedAction, setFailedAction] = useState<SubmissionFailedAction | null>(null);
  const [failedChannel, setFailedChannel] = useState<Channel | null>(null);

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

  function fail(err: unknown, action: SubmissionFailedAction, channel: Channel | null = null): void {
    setFailedAction(action);
    setFailedChannel(channel);
    setErrorKey(err instanceof ApiClientError ? err.messageKey : null);
    setStatus(SUBMISSION_STATUSES.ERROR);
  }

  const clearError = () => {
    setErrorKey(null);
    setFailedAction(null);
    setFailedChannel(null);
    setStatus((current) =>
      current === SUBMISSION_STATUSES.ERROR ? SUBMISSION_STATUSES.IDLE : current,
    );
  };

  const saveDraft = async (state: IntakeState): Promise<boolean> => {
    if (inFlightRef.current) return false;
    inFlightRef.current = true;
    setStatus(SUBMISSION_STATUSES.SAVING);
    setErrorKey(null);
    setFailedAction(null);
    setFailedChannel(null);
    try {
      await ensureSaved(state);
      setStatus(SUBMISSION_STATUSES.IDLE);
      return true;
    } catch (err) {
      fail(err, SUBMISSION_FAILED_ACTIONS.SAVE);
      return false;
    } finally {
      inFlightRef.current = false;
    }
  };

  const submit = async (
    state: IntakeState,
    channel: Channel,
    options?: SubmitIntakeOptions,
  ): Promise<SubmitIntakeResponseType | null> => {
    // Double click / double tap guard: only one submit can be in flight.
    if (inFlightRef.current) return null;
    inFlightRef.current = true;
    setPendingChannel(channel);
    setStatus(SUBMISSION_STATUSES.SUBMITTING);
    setErrorKey(null);
    setFailedAction(null);
    setFailedChannel(null);

    const photos = options?.photos ?? [];
    let currentPhase: SubmissionFailedAction = SUBMISSION_FAILED_ACTIONS.SUBMIT;

    try {
      const intakeVersion = await ensureSaved(state);

      if (photos.length > 0) {
        currentPhase = SUBMISSION_FAILED_ACTIONS.UPLOAD_PHOTOS;
        setStatus(SUBMISSION_STATUSES.UPLOADING_PHOTOS);

        const intakeId = metaRef.current.intakeId;
        const signature = buildPhotosSignature(photos);
        const tracked = photoUploadRef.current;
        const isSameBatch =
          tracked !== null && tracked.intakeId === intakeId && tracked.signature === signature;

        if (!isSameBatch || !tracked.uploaded) {
          const clientUploadId = isSameBatch ? tracked.clientUploadId : newId();
          photoUploadRef.current = {
            intakeId,
            signature,
            clientUploadId,
            uploaded: false,
          };

          await api.uploadGuestMedia({
            targetType: 'intake',
            targetId: intakeId,
            files: photos,
            clientUploadId,
          });

          photoUploadRef.current = {
            intakeId,
            signature,
            clientUploadId,
            uploaded: true,
          };
        }
      }

      currentPhase = SUBMISSION_FAILED_ACTIONS.SUBMIT;
      setStatus(SUBMISSION_STATUSES.SUBMITTING);
      const clientRequestId = metaRef.current.clientRequestId ?? newId();
      metaRef.current = { ...metaRef.current, clientRequestId };
      persist(state);
      const response = await api.submitIntake(metaRef.current.intakeId, {
        channel,
        intakeVersion,
        clientRequestId,
      });
      photoUploadRef.current = null;
      clearStoredDraft(reservationId);
      setStatus(SUBMISSION_STATUSES.IDLE);
      return response;
    } catch (err) {
      fail(err, currentPhase, channel);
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
    failedChannel,
    pendingChannel,
    meta: () => metaRef.current,
    clearError,
    saveDraft,
    submit,
  };
}
