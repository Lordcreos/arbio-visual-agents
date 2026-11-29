import { ApiClientError } from '../../../lib/api-client';
import {
  VOICE_OUTPUT_SAMPLE_RATE,
  type ServerVoiceMessage,
  type VoiceEndReason,
} from '../../../lib/voice-types';

export const CALL_PHASE = {
  PRE_CALL: 'pre_call',
  CONNECTING: 'connecting',
  LISTENING: 'listening',
  PROCESSING: 'processing',
  SPEAKING: 'speaking',
  ON_HOLD: 'on_hold',
  RECONNECTING: 'reconnecting',
  ENDED: 'ended',
  ERROR: 'error',
} as const;

export type CallPhase = (typeof CALL_PHASE)[keyof typeof CALL_PHASE];

export const CALL_ERROR_KIND = {
  PERMISSION_DENIED: 'permission_denied',
  NO_MICROPHONE: 'no_microphone',
  MIC_IN_USE: 'mic_in_use',
  UNSUPPORTED_BROWSER: 'unsupported_browser',
  VOICE_NOT_CONFIGURED: 'voice_not_configured',
  CONNECTION_LOST: 'connection_lost',
  SERVER_ERROR: 'server_error',
} as const;

export type CallErrorKind = (typeof CALL_ERROR_KIND)[keyof typeof CALL_ERROR_KIND];

export interface LiveTranscriptEntry {
  readonly key: string;
  readonly turnId: string;
  readonly speaker: 'guest' | 'concierge';
  readonly final: boolean;
  readonly text: string;
  readonly messageId: string | null;
  readonly safetyEmergency: boolean;
  readonly createdAt: string;
}

export const DEFAULT_MAX_RECONNECT_ATTEMPTS = 3;

export interface CallState {
  readonly phase: CallPhase;
  readonly callSessionId: string | null;
  readonly provider: string | null;
  readonly language: string | null;
  readonly muted: boolean;
  readonly elapsedSec: number;
  readonly outputSampleRate: number;
  readonly activeTtsTurnId: string | null;
  readonly playbackEpoch: number;
  readonly reconnectAttempt: number;
  readonly maxReconnectAttempts: number;
  readonly liveEntries: readonly LiveTranscriptEntry[];
  readonly aiDisclosureText: string | null;
  readonly safetyAlertText: string | null;
  readonly takeoverNotice: string | null;
  readonly endReason: VoiceEndReason | null;
  readonly errorKind: CallErrorKind | null;
  readonly errorDetail: string | null;
  readonly recoverableNotice: string | null;
}

export const INITIAL_CALL_STATE: CallState = {
  phase: CALL_PHASE.PRE_CALL,
  callSessionId: null,
  provider: null,
  language: null,
  muted: false,
  elapsedSec: 0,
  outputSampleRate: VOICE_OUTPUT_SAMPLE_RATE,
  activeTtsTurnId: null,
  playbackEpoch: 0,
  reconnectAttempt: 0,
  maxReconnectAttempts: DEFAULT_MAX_RECONNECT_ATTEMPTS,
  liveEntries: [],
  aiDisclosureText: null,
  safetyAlertText: null,
  takeoverNotice: null,
  endReason: null,
  errorKind: null,
  errorDetail: null,
  recoverableNotice: null,
};

export type CallAction =
  | { readonly type: 'start_connecting'; readonly isReconnect?: boolean }
  | {
      readonly type: 'ws_ready';
      readonly callSessionId: string;
      readonly provider: string;
      readonly language: string;
      readonly outputSampleRate?: number;
    }
  | {
      readonly type: 'server_message';
      readonly message: ServerVoiceMessage;
      readonly receivedAt?: string;
    }
  | { readonly type: 'toggle_mute'; readonly muted?: boolean }
  | { readonly type: 'barge_in' }
  | { readonly type: 'ws_dropped' }
  | { readonly type: 'tick_elapsed' }
  | { readonly type: 'hangup' }
  | {
      readonly type: 'fail';
      readonly errorKind: CallErrorKind;
      readonly detail?: string | null;
    }
  | { readonly type: 'reset_pre_call' };

/** True while a call session is live or actively attempting to stay connected. */
export function isCallLivePhase(phase: CallPhase): boolean {
  return (
    phase === CALL_PHASE.CONNECTING ||
    phase === CALL_PHASE.LISTENING ||
    phase === CALL_PHASE.PROCESSING ||
    phase === CALL_PHASE.SPEAKING ||
    phase === CALL_PHASE.RECONNECTING
  );
}

/** True when the elapsed timer should advance. */
export function shouldTickElapsed(phase: CallPhase): boolean {
  return (
    phase === CALL_PHASE.LISTENING ||
    phase === CALL_PHASE.PROCESSING ||
    phase === CALL_PHASE.SPEAKING ||
    phase === CALL_PHASE.RECONNECTING
  );
}

function isTerminalOrIdle(phase: CallPhase): boolean {
  return (
    phase === CALL_PHASE.PRE_CALL ||
    phase === CALL_PHASE.ENDED ||
    phase === CALL_PHASE.ON_HOLD ||
    phase === CALL_PHASE.ERROR
  );
}

function mergeTranscriptEntry(
  entries: readonly LiveTranscriptEntry[],
  message: Extract<ServerVoiceMessage, { type: 'transcript' }>,
  receivedAt: string,
): readonly LiveTranscriptEntry[] {
  const text = message.text.trim();
  if (!text) return entries;

  const messageId = message.messageId ?? null;
  const safetyEmergency = Boolean(message.safetyEmergency);

  if (!message.final) {
    const partialIndex = entries.findIndex(
      (entry) => !entry.final && entry.speaker === message.speaker,
    );
    const nextEntry: LiveTranscriptEntry = {
      key: `partial:${message.speaker}:${message.turnId}`,
      turnId: message.turnId,
      speaker: message.speaker,
      final: false,
      text,
      messageId,
      safetyEmergency,
      createdAt: partialIndex >= 0 ? (entries[partialIndex]?.createdAt ?? receivedAt) : receivedAt,
    };

    if (partialIndex >= 0) {
      return entries.map((entry, idx) => (idx === partialIndex ? nextEntry : entry));
    }
    return [...entries, nextEntry];
  }

  // Final transcript: replace any active partial for the same speaker, and deduplicate by messageId or speaker+turnId.
  const finalKey = messageId ? `msg:${messageId}` : `${message.speaker}:${message.turnId}`;
  const withoutSpeakerPartials = entries.filter(
    (entry) => entry.final || entry.speaker !== message.speaker,
  );
  const existingFinalIndex = withoutSpeakerPartials.findIndex(
    (entry) =>
      entry.final &&
      ((messageId !== null && entry.messageId === messageId) ||
        (entry.speaker === message.speaker && entry.turnId === message.turnId)),
  );

  const finalEntry: LiveTranscriptEntry = {
    key: finalKey,
    turnId: message.turnId,
    speaker: message.speaker,
    final: true,
    text,
    messageId,
    safetyEmergency,
    createdAt:
      existingFinalIndex >= 0
        ? (withoutSpeakerPartials[existingFinalIndex]?.createdAt ?? receivedAt)
        : receivedAt,
  };

  if (existingFinalIndex >= 0) {
    return withoutSpeakerPartials.map((entry, idx) =>
      idx === existingFinalIndex ? finalEntry : entry,
    );
  }
  return [...withoutSpeakerPartials, finalEntry];
}

function classifyServerErrorCode(code: string): CallErrorKind {
  const normalized = code.trim().toLowerCase();
  if (
    normalized === 'config_missing' ||
    normalized === 'voice_not_configured' ||
    normalized === 'provider_unconfigured'
  ) {
    return CALL_ERROR_KIND.VOICE_NOT_CONFIGURED;
  }
  if (normalized === 'connection_lost' || normalized === 'upstream_disconnected') {
    return CALL_ERROR_KIND.CONNECTION_LOST;
  }
  return CALL_ERROR_KIND.SERVER_ERROR;
}

function reduceServerMessage(
  state: CallState,
  message: ServerVoiceMessage,
  receivedAt: string,
): CallState {
  switch (message.type) {
    case 'ready': {
      if (
        state.phase === CALL_PHASE.ENDED ||
        state.phase === CALL_PHASE.ON_HOLD ||
        state.phase === CALL_PHASE.PRE_CALL
      ) {
        return state;
      }
      return {
        ...state,
        phase: CALL_PHASE.LISTENING,
        callSessionId: message.callSessionId,
        provider: message.provider,
        language: message.language,
        outputSampleRate: message.outputAudio.sampleRate,
        reconnectAttempt: 0,
        errorKind: null,
        errorDetail: null,
        recoverableNotice: null,
      };
    }

    case 'state': {
      if (isTerminalOrIdle(state.phase)) {
        return state;
      }
      switch (message.status) {
        case 'listening':
          return { ...state, phase: CALL_PHASE.LISTENING, recoverableNotice: null };
        case 'processing':
          return { ...state, phase: CALL_PHASE.PROCESSING };
        case 'speaking':
          return { ...state, phase: CALL_PHASE.SPEAKING };
        case 'muted':
          return {
            ...state,
            muted: true,
            phase:
              state.phase === CALL_PHASE.CONNECTING || state.phase === CALL_PHASE.RECONNECTING
                ? CALL_PHASE.LISTENING
                : state.phase,
          };
        case 'active':
          return {
            ...state,
            muted: false,
            phase:
              state.phase === CALL_PHASE.CONNECTING || state.phase === CALL_PHASE.RECONNECTING
                ? CALL_PHASE.LISTENING
                : state.phase,
          };
        case 'ended':
          return {
            ...state,
            phase: CALL_PHASE.ENDED,
            activeTtsTurnId: null,
          };
      }
    }

    case 'transcript': {
      const trimmed = message.text.trim();
      const nextEntries = mergeTranscriptEntry(state.liveEntries, message, receivedAt);
      const isGreetingDisclosure =
        message.speaker === 'concierge' &&
        (message.turnId.startsWith('greeting:') ||
          (!state.aiDisclosureText && message.final && state.liveEntries.length === 0));
      const nextDisclosure =
        isGreetingDisclosure && trimmed ? trimmed : state.aiDisclosureText;
      const nextSafety =
        message.safetyEmergency === true && trimmed ? trimmed : state.safetyAlertText;

      return {
        ...state,
        liveEntries: nextEntries,
        aiDisclosureText: nextDisclosure,
        safetyAlertText: nextSafety,
      };
    }

    case 'tts_start': {
      if (isTerminalOrIdle(state.phase)) {
        return state;
      }
      return {
        ...state,
        phase: CALL_PHASE.SPEAKING,
        activeTtsTurnId: message.turnId,
        outputSampleRate: message.sampleRate,
        recoverableNotice: null,
      };
    }

    case 'tts_end': {
      if (isTerminalOrIdle(state.phase)) {
        return state;
      }
      if (state.activeTtsTurnId !== null && state.activeTtsTurnId !== message.turnId) {
        return state;
      }
      return {
        ...state,
        activeTtsTurnId: null,
        phase: state.phase === CALL_PHASE.SPEAKING ? CALL_PHASE.LISTENING : state.phase,
      };
    }

    case 'tts_interrupted': {
      if (isTerminalOrIdle(state.phase)) {
        return state;
      }
      return {
        ...state,
        activeTtsTurnId: null,
        playbackEpoch: state.playbackEpoch + 1,
        phase:
          message.reason === 'barge_in' && state.phase === CALL_PHASE.SPEAKING
            ? CALL_PHASE.LISTENING
            : state.phase,
      };
    }

    case 'takeover': {
      return {
        ...state,
        phase: CALL_PHASE.ON_HOLD,
        takeoverNotice: message.message.trim() || state.takeoverNotice,
        activeTtsTurnId: null,
        playbackEpoch: state.playbackEpoch + 1,
        endReason: 'takeover',
        recoverableNotice: null,
      };
    }

    case 'ended': {
      if (message.reason === 'takeover' || state.phase === CALL_PHASE.ON_HOLD) {
        return {
          ...state,
          phase: CALL_PHASE.ON_HOLD,
          takeoverNotice: state.takeoverNotice ?? message.message ?? null,
          activeTtsTurnId: null,
          endReason: 'takeover',
        };
      }
      if (message.reason === 'error') {
        return {
          ...state,
          phase: CALL_PHASE.ERROR,
          errorKind: state.errorKind ?? CALL_ERROR_KIND.SERVER_ERROR,
          errorDetail: message.message ?? state.errorDetail,
          activeTtsTurnId: null,
          endReason: 'error',
        };
      }
      return {
        ...state,
        phase: CALL_PHASE.ENDED,
        endReason: message.reason,
        activeTtsTurnId: null,
        recoverableNotice: null,
      };
    }

    case 'error': {
      if (message.recoverable) {
        return {
          ...state,
          recoverableNotice: message.message,
        };
      }
      return {
        ...state,
        phase: CALL_PHASE.ERROR,
        errorKind: classifyServerErrorCode(message.code),
        errorDetail: message.message,
        activeTtsTurnId: null,
        playbackEpoch: state.playbackEpoch + 1,
      };
    }

    case 'tts_audio':
    case 'metrics':
    case 'pong':
      return state;
  }
}

export function callReducer(state: CallState, action: CallAction): CallState {
  switch (action.type) {
    case 'start_connecting': {
      if (action.isReconnect) {
        return {
          ...state,
          phase: CALL_PHASE.RECONNECTING,
          activeTtsTurnId: null,
          errorKind: null,
          errorDetail: null,
        };
      }
      return {
        ...INITIAL_CALL_STATE,
        phase: CALL_PHASE.CONNECTING,
        maxReconnectAttempts: state.maxReconnectAttempts,
        playbackEpoch: state.playbackEpoch + 1,
      };
    }

    case 'ws_ready': {
      if (
        state.phase === CALL_PHASE.ENDED ||
        state.phase === CALL_PHASE.ON_HOLD ||
        state.phase === CALL_PHASE.PRE_CALL
      ) {
        return state;
      }
      return {
        ...state,
        phase: CALL_PHASE.LISTENING,
        callSessionId: action.callSessionId,
        provider: action.provider,
        language: action.language,
        outputSampleRate: action.outputSampleRate ?? state.outputSampleRate,
        reconnectAttempt: 0,
        errorKind: null,
        errorDetail: null,
        recoverableNotice: null,
      };
    }

    case 'server_message': {
      return reduceServerMessage(
        state,
        action.message,
        action.receivedAt ?? new Date().toISOString(),
      );
    }

    case 'toggle_mute': {
      const nextMuted = action.muted ?? !state.muted;
      return {
        ...state,
        muted: nextMuted,
      };
    }

    case 'barge_in': {
      return {
        ...state,
        phase: state.phase === CALL_PHASE.SPEAKING ? CALL_PHASE.LISTENING : state.phase,
        activeTtsTurnId: null,
        playbackEpoch: state.playbackEpoch + 1,
      };
    }

    case 'ws_dropped': {
      if (isTerminalOrIdle(state.phase)) {
        return state;
      }
      if (state.reconnectAttempt < state.maxReconnectAttempts) {
        return {
          ...state,
          phase: CALL_PHASE.RECONNECTING,
          reconnectAttempt: state.reconnectAttempt + 1,
          activeTtsTurnId: null,
          playbackEpoch: state.playbackEpoch + 1,
        };
      }
      return {
        ...state,
        phase: CALL_PHASE.ERROR,
        errorKind: CALL_ERROR_KIND.CONNECTION_LOST,
        errorDetail: null,
        activeTtsTurnId: null,
        playbackEpoch: state.playbackEpoch + 1,
      };
    }

    case 'tick_elapsed': {
      if (!shouldTickElapsed(state.phase)) {
        return state;
      }
      return {
        ...state,
        elapsedSec: state.elapsedSec + 1,
      };
    }

    case 'hangup': {
      return {
        ...state,
        phase: CALL_PHASE.ENDED,
        endReason: 'hangup',
        activeTtsTurnId: null,
        playbackEpoch: state.playbackEpoch + 1,
        recoverableNotice: null,
      };
    }

    case 'fail': {
      return {
        ...state,
        phase: CALL_PHASE.ERROR,
        errorKind: action.errorKind,
        errorDetail: action.detail ?? null,
        activeTtsTurnId: null,
        playbackEpoch: state.playbackEpoch + 1,
      };
    }

    case 'reset_pre_call': {
      return {
        ...INITIAL_CALL_STATE,
        maxReconnectAttempts: state.maxReconnectAttempts,
        playbackEpoch: state.playbackEpoch + 1,
      };
    }
  }
}

/** Classifies browser `getUserMedia` / Web Audio errors into honest guest-facing error kinds. */
export function classifyMediaError(err: unknown): CallErrorKind {
  const name =
    err instanceof Error || (typeof err === 'object' && err !== null && 'name' in err)
      ? String((err as { name?: unknown }).name ?? '')
      : '';

  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return CALL_ERROR_KIND.PERMISSION_DENIED;
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
      return CALL_ERROR_KIND.NO_MICROPHONE;
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return CALL_ERROR_KIND.MIC_IN_USE;
    case 'TypeError':
    case 'NotSupportedError':
      return CALL_ERROR_KIND.UNSUPPORTED_BROWSER;
    default:
      return CALL_ERROR_KIND.SERVER_ERROR;
  }
}

/** Classifies `createVoiceSession` API errors into honest guest-facing error kinds. */
export function classifyApiCallError(err: unknown): CallErrorKind {
  if (err instanceof ApiClientError) {
    const code = String(err.code).toLowerCase();
    const messageKey = err.messageKey.toLowerCase();
    const detail = (err.detail ?? '').toLowerCase();

    if (
      code === 'config_missing' ||
      code === 'voice_not_configured' ||
      messageKey === 'errors.config_missing' ||
      messageKey === 'errors.voice_not_configured' ||
      detail.includes('config_missing') ||
      detail.includes('voice_not_configured') ||
      detail.includes('not configured')
    ) {
      return CALL_ERROR_KIND.VOICE_NOT_CONFIGURED;
    }

    if (err.status === 0 || messageKey === 'errors.network') {
      return CALL_ERROR_KIND.CONNECTION_LOST;
    }

    return CALL_ERROR_KIND.SERVER_ERROR;
  }

  if (typeof err === 'object' && err !== null) {
    const maybeCode = 'code' in err ? String((err as { code?: unknown }).code ?? '').toLowerCase() : '';
    if (maybeCode === 'config_missing' || maybeCode === 'voice_not_configured') {
      return CALL_ERROR_KIND.VOICE_NOT_CONFIGURED;
    }
  }

  return CALL_ERROR_KIND.SERVER_ERROR;
}

/** Formats elapsed seconds as `MM:SS` (tabular figures). */
export function formatCallDuration(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
