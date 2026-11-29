import { useEffect, useRef, useState } from 'react';
import type { UiLocale } from '@arbio/contracts';
import { ApiClientError, type ApiClient } from '../../../lib/api-client';
import type { CaseExtraKey } from './case-extras-i18n';

export const VOICE_CALL_STATUS = {
  IDLE: 'idle',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  TAKEOVER: 'takeover',
  ENDED: 'ended',
  ERROR: 'error',
} as const;
export type VoiceCallStatus = (typeof VOICE_CALL_STATUS)[keyof typeof VOICE_CALL_STATUS];

export const VOICE_PHASE = {
  ACTIVE: 'active',
  LISTENING: 'listening',
  PROCESSING: 'processing',
  SPEAKING: 'speaking',
  MUTED: 'muted',
  ENDED: 'ended',
} as const;
export type VoicePhase = (typeof VOICE_PHASE)[keyof typeof VOICE_PHASE];

export const VOICE_SPEAKER = {
  GUEST: 'guest',
  CONCIERGE: 'concierge',
} as const;
export type VoiceSpeaker = (typeof VOICE_SPEAKER)[keyof typeof VOICE_SPEAKER];

export const VOICE_ERROR_SOURCE = {
  EXTRA: 'extra',
  I18N: 'i18n',
  RAW: 'raw',
} as const;
export type VoiceErrorSource = (typeof VOICE_ERROR_SOURCE)[keyof typeof VOICE_ERROR_SOURCE];

export const VOICE_END_REASON = {
  HANGUP: 'hangup',
  ERROR: 'error',
  TAKEOVER: 'takeover',
  TIMEOUT: 'timeout',
  MAX_DURATION: 'max_duration',
} as const;
export type VoiceEndReason = (typeof VOICE_END_REASON)[keyof typeof VOICE_END_REASON];

export interface VoiceTranscriptEntry {
  readonly id: string;
  readonly turnId: string;
  readonly speaker: VoiceSpeaker;
  readonly text: string;
  readonly final: boolean;
  readonly safetyEmergency: boolean;
}

export interface VoiceLatencyMetrics {
  readonly turnId: string;
  readonly sttMs: number;
  readonly pipelineMs: number;
  readonly ttsFirstAudioMs: number | null;
  readonly ttsTotalMs: number;
  readonly firstAudibleMs: number;
}

export interface VoiceCallError {
  readonly source: VoiceErrorSource;
  readonly extraKey?: CaseExtraKey;
  readonly i18nKey?: string;
  readonly message?: string;
  readonly recoverable: boolean;
}

export interface UseVoiceCallOptions {
  readonly api: ApiClient;
  readonly conversationId: string;
  readonly locale: UiLocale;
  readonly onClose: () => void;
  readonly onActivity?: () => void;
}

export interface UseVoiceCallResult {
  readonly callStatus: VoiceCallStatus;
  readonly phase: VoicePhase;
  readonly provider: string | null;
  readonly muted: boolean;
  readonly elapsedSec: number;
  readonly audioLevel: number;
  readonly transcript: readonly VoiceTranscriptEntry[];
  readonly metrics: VoiceLatencyMetrics | null;
  readonly takeoverMessage: string | null;
  readonly endReason: VoiceEndReason | null;
  readonly endMessage: string | null;
  readonly error: VoiceCallError | null;
  readonly notice: string | null;
  readonly startCall: () => Promise<void>;
  readonly toggleMute: () => void;
  readonly interrupt: () => void;
  readonly endOfSpeech: () => void;
  readonly hangUp: () => void;
  readonly dismissNotice: () => void;
}

// ---------------------------------------------------------------------------
// Server protocol message types (mirrors apps/api/src/voice/types.ts)
// ---------------------------------------------------------------------------

interface AudioFormatSpec {
  readonly encoding: 'pcm_s16le';
  readonly sampleRate: number;
  readonly channels: 1;
}

type ServerVoiceMessage =
  | {
      readonly type: 'ready';
      readonly callSessionId: string;
      readonly conversationId: string;
      readonly provider: string;
      readonly language: string;
      readonly inputAudio: AudioFormatSpec;
      readonly outputAudio: AudioFormatSpec;
      readonly audioOutputMode: 'binary' | 'json';
    }
  | {
      readonly type: 'state';
      readonly status: VoicePhase;
    }
  | {
      readonly type: 'transcript';
      readonly turnId: string;
      readonly speaker: VoiceSpeaker;
      readonly final: boolean;
      readonly text: string;
      readonly messageId?: string | null;
      readonly caseId?: string | null;
      readonly caseReference?: string | null;
      readonly language?: string;
      readonly safetyEmergency?: boolean;
    }
  | {
      readonly type: 'tts_start';
      readonly turnId: string;
      readonly sampleRate: number;
      readonly channels: 1;
      readonly encoding: 'pcm_s16le';
      readonly messageId?: string | null;
    }
  | {
      readonly type: 'tts_audio';
      readonly turnId: string;
      readonly data: string;
      readonly sampleRate: number;
    }
  | {
      readonly type: 'tts_end';
      readonly turnId: string;
      readonly interrupted: boolean;
    }
  | {
      readonly type: 'tts_interrupted';
      readonly turnId: string;
      readonly reason: 'barge_in' | 'hangup' | 'takeover';
    }
  | {
      readonly type: 'metrics';
      readonly turnId: string;
      readonly sttMs: number;
      readonly pipelineMs: number;
      readonly ttsFirstAudioMs: number | null;
      readonly ttsTotalMs: number;
      readonly firstAudibleMs: number;
    }
  | {
      readonly type: 'takeover';
      readonly reason: 'human_control';
      readonly message: string;
    }
  | {
      readonly type: 'ended';
      readonly reason: VoiceEndReason;
      readonly message?: string;
    }
  | {
      readonly type: 'error';
      readonly code: string;
      readonly message: string;
      readonly recoverable: boolean;
    }
  | {
      readonly type: 'pong';
    };

const VALID_PHASES: ReadonlySet<string> = new Set(Object.values(VOICE_PHASE));
const VALID_SPEAKERS: ReadonlySet<string> = new Set(Object.values(VOICE_SPEAKER));
const VALID_END_REASONS: ReadonlySet<string> = new Set(Object.values(VOICE_END_REASON));

const DEFAULT_OUTPUT_SAMPLE_RATE = 48000;
const MIN_SAMPLE_RATE = 8000;
const MAX_SAMPLE_RATE = 96000;
const PLAYBACK_LEAD_SECONDS = 0.02;
const LEVEL_THROTTLE_MS = 55;
const SCRIPT_PROCESSOR_BUFFER_SIZE = 4096;
const WORKLET_PROCESSOR_NAME = 'arbio-pcm-capture';

const CAPTURE_WORKLET_SOURCE = `
class ArbioPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._chunks = [];
    this._buffered = 0;
    this._targetSamples = Math.max(512, Math.round(sampleRate * 0.08));
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || channel.length === 0) return true;
    const copy = new Float32Array(channel.length);
    copy.set(channel);
    this._chunks.push(copy);
    this._buffered += copy.length;
    if (this._buffered >= this._targetSamples) {
      const merged = new Float32Array(this._buffered);
      let offset = 0;
      for (const chunk of this._chunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }
      this._chunks = [];
      this._buffered = 0;
      this.port.postMessage(merged, [merged.buffer]);
    }
    return true;
  }
}
registerProcessor('${WORKLET_PROCESSOR_NAME}', ArbioPcmCaptureProcessor);
`;

// ---------------------------------------------------------------------------
// Pure PCM16 + RMS helpers (exported for unit tests)
// ---------------------------------------------------------------------------

export interface Pcm16ConversionResult {
  readonly buffer: ArrayBuffer;
  readonly rms: number;
}

/**
 * Converts mono Float32 samples in [-1, 1] to little-endian signed 16-bit PCM (`pcm_s16le`)
 * and returns the normalized RMS energy in [0, 1].
 */
export function float32ToPcm16(input: Float32Array): Pcm16ConversionResult {
  const len = input.length;
  const buffer = new ArrayBuffer(len * 2);
  if (len === 0) {
    return { buffer, rms: 0 };
  }
  const view = new DataView(buffer);
  let sumSquares = 0;

  for (let i = 0; i < len; i += 1) {
    const raw = input[i] ?? 0;
    const clamped = raw < -1 ? -1 : raw > 1 ? 1 : raw;
    sumSquares += clamped * clamped;
    const sample = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(i * 2, sample, true);
  }

  const rms = Math.min(1, Math.sqrt(sumSquares / len));
  return { buffer, rms };
}

/**
 * Decodes little-endian signed 16-bit PCM (`pcm_s16le`) bytes into Float32 samples in [-1, 1].
 * Safe for odd byte offsets and trailing odd bytes.
 */
export function pcm16ToFloat32(pcmBytes: ArrayBuffer | Uint8Array): Float32Array<ArrayBuffer> {
  const bytes = pcmBytes instanceof Uint8Array ? pcmBytes : new Uint8Array(pcmBytes);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const output = new Float32Array(sampleCount);
  if (sampleCount === 0) return output;

  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  for (let i = 0; i < sampleCount; i += 1) {
    output[i] = view.getInt16(i * 2, true) / 0x8000;
  }
  return output;
}

/** Decodes a base64-encoded PCM16 payload into raw bytes (JSON `tts_audio` fallback). */
export function decodeBase64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function clampSampleRate(rate: number | undefined, fallback: number): number {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return fallback;
  return Math.min(MAX_SAMPLE_RATE, Math.max(MIN_SAMPLE_RATE, Math.round(rate)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseServerVoiceMessage(raw: string): ServerVoiceMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.type !== 'string') return null;

  switch (parsed.type) {
    case 'ready': {
      const outputAudio = isRecord(parsed.outputAudio) ? parsed.outputAudio : null;
      const inputAudio = isRecord(parsed.inputAudio) ? parsed.inputAudio : null;
      return {
        type: 'ready',
        callSessionId: typeof parsed.callSessionId === 'string' ? parsed.callSessionId : '',
        conversationId: typeof parsed.conversationId === 'string' ? parsed.conversationId : '',
        provider: typeof parsed.provider === 'string' ? parsed.provider : 'gradium',
        language: typeof parsed.language === 'string' ? parsed.language : 'en',
        inputAudio: {
          encoding: 'pcm_s16le',
          sampleRate: clampSampleRate(
            typeof inputAudio?.sampleRate === 'number' ? inputAudio.sampleRate : undefined,
            24000,
          ),
          channels: 1,
        },
        outputAudio: {
          encoding: 'pcm_s16le',
          sampleRate: clampSampleRate(
            typeof outputAudio?.sampleRate === 'number' ? outputAudio.sampleRate : undefined,
            DEFAULT_OUTPUT_SAMPLE_RATE,
          ),
          channels: 1,
        },
        audioOutputMode: parsed.audioOutputMode === 'json' ? 'json' : 'binary',
      };
    }
    case 'state': {
      if (typeof parsed.status !== 'string' || !VALID_PHASES.has(parsed.status)) return null;
      return { type: 'state', status: parsed.status as VoicePhase };
    }
    case 'transcript': {
      if (
        typeof parsed.turnId !== 'string' ||
        typeof parsed.speaker !== 'string' ||
        !VALID_SPEAKERS.has(parsed.speaker) ||
        typeof parsed.text !== 'string'
      ) {
        return null;
      }
      return {
        type: 'transcript',
        turnId: parsed.turnId,
        speaker: parsed.speaker as VoiceSpeaker,
        final: Boolean(parsed.final),
        text: parsed.text,
        messageId: typeof parsed.messageId === 'string' ? parsed.messageId : null,
        caseId: typeof parsed.caseId === 'string' ? parsed.caseId : null,
        caseReference: typeof parsed.caseReference === 'string' ? parsed.caseReference : null,
        ...(typeof parsed.language === 'string' ? { language: parsed.language } : {}),
        ...(typeof parsed.safetyEmergency === 'boolean'
          ? { safetyEmergency: parsed.safetyEmergency }
          : {}),
      };
    }
    case 'tts_start': {
      if (typeof parsed.turnId !== 'string') return null;
      return {
        type: 'tts_start',
        turnId: parsed.turnId,
        sampleRate: clampSampleRate(
          typeof parsed.sampleRate === 'number' ? parsed.sampleRate : undefined,
          DEFAULT_OUTPUT_SAMPLE_RATE,
        ),
        channels: 1,
        encoding: 'pcm_s16le',
        messageId: typeof parsed.messageId === 'string' ? parsed.messageId : null,
      };
    }
    case 'tts_audio': {
      if (typeof parsed.turnId !== 'string' || typeof parsed.data !== 'string') return null;
      return {
        type: 'tts_audio',
        turnId: parsed.turnId,
        data: parsed.data,
        sampleRate: clampSampleRate(
          typeof parsed.sampleRate === 'number' ? parsed.sampleRate : undefined,
          DEFAULT_OUTPUT_SAMPLE_RATE,
        ),
      };
    }
    case 'tts_end': {
      if (typeof parsed.turnId !== 'string') return null;
      return {
        type: 'tts_end',
        turnId: parsed.turnId,
        interrupted: Boolean(parsed.interrupted),
      };
    }
    case 'tts_interrupted': {
      if (typeof parsed.turnId !== 'string') return null;
      const reason =
        parsed.reason === 'hangup' || parsed.reason === 'takeover' ? parsed.reason : 'barge_in';
      return {
        type: 'tts_interrupted',
        turnId: parsed.turnId,
        reason,
      };
    }
    case 'metrics': {
      if (typeof parsed.turnId !== 'string' || typeof parsed.firstAudibleMs !== 'number') {
        return null;
      }
      return {
        type: 'metrics',
        turnId: parsed.turnId,
        sttMs: typeof parsed.sttMs === 'number' ? parsed.sttMs : 0,
        pipelineMs: typeof parsed.pipelineMs === 'number' ? parsed.pipelineMs : 0,
        ttsFirstAudioMs: typeof parsed.ttsFirstAudioMs === 'number' ? parsed.ttsFirstAudioMs : null,
        ttsTotalMs: typeof parsed.ttsTotalMs === 'number' ? parsed.ttsTotalMs : 0,
        firstAudibleMs: parsed.firstAudibleMs,
      };
    }
    case 'takeover': {
      if (typeof parsed.message !== 'string') return null;
      return {
        type: 'takeover',
        reason: 'human_control',
        message: parsed.message,
      };
    }
    case 'ended': {
      const reason =
        typeof parsed.reason === 'string' && VALID_END_REASONS.has(parsed.reason)
          ? (parsed.reason as VoiceEndReason)
          : VOICE_END_REASON.HANGUP;
      return {
        type: 'ended',
        reason,
        ...(typeof parsed.message === 'string' ? { message: parsed.message } : {}),
      };
    }
    case 'error': {
      if (typeof parsed.message !== 'string') return null;
      return {
        type: 'error',
        code: typeof parsed.code === 'string' ? parsed.code : 'voice_error',
        message: parsed.message,
        recoverable: Boolean(parsed.recoverable),
      };
    }
    case 'pong':
      return { type: 'pong' };
    default:
      return null;
  }
}

function classifyMicError(err: unknown): VoiceCallError {
  const name =
    err instanceof DOMException || err instanceof Error ? err.name : '';
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'NotReadableError' ||
    name === 'OverconstrainedError'
  ) {
    return {
      source: VOICE_ERROR_SOURCE.EXTRA,
      extraKey: 'voice.mic_unavailable',
      recoverable: false,
    };
  }
  return {
    source: VOICE_ERROR_SOURCE.EXTRA,
    extraKey: 'voice.mic_denied',
    recoverable: false,
  };
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === 'AbortError'
    : err instanceof Error && err.name === 'AbortError';
}

type AudioContextCtor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function upsertTranscriptEntry(
  prev: readonly VoiceTranscriptEntry[],
  next: {
    readonly turnId: string;
    readonly speaker: VoiceSpeaker;
    readonly final: boolean;
    readonly text: string;
    readonly safetyEmergency: boolean;
  },
): VoiceTranscriptEntry[] {
  const cleanText = next.text.trim();
  if (!cleanText) return [...prev];

  if (!next.final) {
    const existingIdx = prev.findIndex(
      (entry) => !entry.final && entry.speaker === next.speaker,
    );
    const partialEntry: VoiceTranscriptEntry = {
      id: `${next.speaker}:${next.turnId}:partial`,
      turnId: next.turnId,
      speaker: next.speaker,
      text: cleanText,
      final: false,
      safetyEmergency: next.safetyEmergency,
    };
    if (existingIdx >= 0) {
      const updated = [...prev];
      updated[existingIdx] = partialEntry;
      return updated;
    }
    return [...prev, partialEntry];
  }

  // Final transcript: replace any live partial line from the same speaker, deduplicate by final id
  const finalId = `${next.speaker}:${next.turnId}:final`;
  const finalEntry: VoiceTranscriptEntry = {
    id: finalId,
    turnId: next.turnId,
    speaker: next.speaker,
    text: cleanText,
    final: true,
    safetyEmergency: next.safetyEmergency,
  };

  const withoutPartial = prev.filter(
    (entry) => !(entry.speaker === next.speaker && !entry.final),
  );
  const existingFinalIdx = withoutPartial.findIndex((entry) => entry.id === finalId);
  if (existingFinalIdx >= 0) {
    const updated = [...withoutPartial];
    updated[existingFinalIdx] = finalEntry;
    return updated;
  }
  return [...withoutPartial, finalEntry];
}

// ---------------------------------------------------------------------------
// Main Hook: Bidirectional Gradium WebSocket + Web Audio PCM16 Pipeline
// ---------------------------------------------------------------------------

export function useVoiceCall({
  api,
  conversationId,
  locale,
  onClose,
  onActivity,
}: UseVoiceCallOptions): UseVoiceCallResult {
  const [callStatus, setCallStatus] = useState<VoiceCallStatus>(VOICE_CALL_STATUS.IDLE);
  const [phase, setPhase] = useState<VoicePhase>(VOICE_PHASE.ACTIVE);
  const [provider, setProvider] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [transcript, setTranscript] = useState<VoiceTranscriptEntry[]>([]);
  const [metrics, setMetrics] = useState<VoiceLatencyMetrics | null>(null);
  const [takeoverMessage, setTakeoverMessage] = useState<string | null>(null);
  const [endReason, setEndReason] = useState<VoiceEndReason | null>(null);
  const [endMessage, setEndMessage] = useState<string | null>(null);
  const [error, setError] = useState<VoiceCallError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Refs for real-time audio & socket callbacks (never stale inside closures)
  const localeRef = useRef<UiLocale>(locale);
  localeRef.current = locale;
  const onActivityRef = useRef(onActivity);
  onActivityRef.current = onActivity;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const callStatusRef = useRef<VoiceCallStatus>(callStatus);
  callStatusRef.current = callStatus;
  const mutedRef = useRef(false);
  const hadActivityRef = useRef(false);
  const intentionalCloseRef = useRef(false);
  const serverEndedRef = useRef(false);
  const readyReceivedRef = useRef(false);

  const abortRef = useRef<AbortController | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const captureNodeRef = useRef<AudioNode | null>(null);
  const silentGainRef = useRef<GainNode | null>(null);

  // Playback scheduler state
  const ttsSampleRateRef = useRef<number>(DEFAULT_OUTPUT_SAMPLE_RATE);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const suppressTtsAudioRef = useRef<boolean>(false);
  const lastLevelEmitRef = useRef<number>(0);

  const emitAudioLevel = (nextLevel: number) => {
    const now = performance.now();
    if (nextLevel === 0 || now - lastLevelEmitRef.current >= LEVEL_THROTTLE_MS) {
      lastLevelEmitRef.current = now;
      setAudioLevel(Math.max(0, Math.min(1, nextLevel)));
    }
  };

  const stopAllPlayback = () => {
    for (const source of activeSourcesRef.current) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Ignore if source already ended.
      }
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
    }
    activeSourcesRef.current.clear();
    nextPlayTimeRef.current = 0;
  };

  const stopCaptureNodes = () => {
    if (captureNodeRef.current) {
      if ('port' in captureNodeRef.current) {
        (captureNodeRef.current as AudioWorkletNode).port.onmessage = null;
      }
      if ('onaudioprocess' in captureNodeRef.current) {
        (captureNodeRef.current as ScriptProcessorNode).onaudioprocess = null;
      }
      try {
        captureNodeRef.current.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      captureNodeRef.current = null;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      sourceNodeRef.current = null;
    }
    if (silentGainRef.current) {
      try {
        silentGainRef.current.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      silentGainRef.current = null;
    }
  };

  const sendControl = (ws: WebSocket | null, payload: Record<string, unknown>) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore send failure during teardown.
    }
  };

  const cleanupResources = (sendHangupFrame: boolean) => {
    abortRef.current?.abort();
    abortRef.current = null;

    stopAllPlayback();
    stopCaptureNodes();

    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (sendHangupFrame && ws.readyState === WebSocket.OPEN) {
        sendControl(ws, { type: 'hangup' });
      }
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.close(1000, 'client_closed');
        } catch {
          // Ignore close errors.
        }
      }
    }

    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }

    const ctx = audioCtxRef.current;
    audioCtxRef.current = null;
    if (ctx && ctx.state !== 'closed' && typeof ctx.close === 'function') {
      void ctx.close().catch(() => undefined);
    }

    setAudioLevel(0);
  };

  const cleanupRef = useRef(cleanupResources);
  cleanupRef.current = cleanupResources;

  useEffect(() => {
    return () => {
      intentionalCloseRef.current = true;
      cleanupRef.current(true);
    };
  }, []);

  useEffect(() => {
    if (callStatus !== VOICE_CALL_STATUS.CONNECTED) return;
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [callStatus]);

  const enqueuePcm16Playback = (pcmBytes: ArrayBuffer | Uint8Array, sampleRate: number) => {
    if (suppressTtsAudioRef.current) return;
    const ctx = audioCtxRef.current;
    if (!ctx || ctx.state === 'closed') return;

    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      void ctx.resume().catch(() => undefined);
    }

    const float32 = pcm16ToFloat32(pcmBytes);
    if (float32.length === 0) return;

    // Drive waveform from playback energy while Concierge speaks
    let sumSquares = 0;
    for (let i = 0; i < float32.length; i += 1) {
      const s = float32[i] ?? 0;
      sumSquares += s * s;
    }
    const playbackRms = Math.sqrt(sumSquares / float32.length);
    emitAudioLevel(Math.min(1, playbackRms * 4.2));

    const safeRate = clampSampleRate(sampleRate, DEFAULT_OUTPUT_SAMPLE_RATE);
    const audioBuffer = ctx.createBuffer(1, float32.length, safeRate);
    if (typeof audioBuffer.copyToChannel === 'function') {
      audioBuffer.copyToChannel(float32, 0);
    } else {
      audioBuffer.getChannelData(0).set(float32);
    }

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt =
      nextPlayTimeRef.current > now ? nextPlayTimeRef.current : now + PLAYBACK_LEAD_SECONDS;
    const duration =
      typeof audioBuffer.duration === 'number' && Number.isFinite(audioBuffer.duration)
        ? audioBuffer.duration
        : float32.length / safeRate;
    nextPlayTimeRef.current = startAt + duration;

    activeSourcesRef.current.add(source);
    source.onended = () => {
      activeSourcesRef.current.delete(source);
      if (activeSourcesRef.current.size === 0) {
        emitAudioLevel(0);
      }
    };
    source.start(startAt);
  };

  const handleCapturedSamples = (ws: WebSocket, samples: Float32Array) => {
    if (wsRef.current !== ws || mutedRef.current) {
      if (mutedRef.current) emitAudioLevel(0);
      return;
    }
    const { buffer, rms } = float32ToPcm16(samples);
    // Boost natural speech RMS (~0.02-0.25) so the waveform responds expressively
    if (activeSourcesRef.current.size === 0) {
      emitAudioLevel(Math.min(1, rms * 4.5));
    }
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(buffer);
      } catch {
        // Socket may have closed between check and send.
      }
    }
  };

  const startMicCapture = async (ctx: AudioContext, stream: MediaStream, ws: WebSocket) => {
    if (wsRef.current !== ws) return;
    if (typeof ctx.createMediaStreamSource !== 'function') return;

    const mediaSource = ctx.createMediaStreamSource(stream);
    sourceNodeRef.current = mediaSource;

    // Silent sink keeps the audio processing graph pulled without echoing mic audio to speakers
    const silentGain = typeof ctx.createGain === 'function' ? ctx.createGain() : null;
    if (silentGain) {
      silentGain.gain.value = 0;
      silentGain.connect(ctx.destination);
      silentGainRef.current = silentGain;
    }
    const sink: AudioNode = silentGain ?? ctx.destination;

    // Prefer AudioWorkletNode; fall back cleanly to ScriptProcessorNode (headless Chromium / Safari / CSP)
    const canUseWorklet =
      typeof ctx.audioWorklet?.addModule === 'function' &&
      typeof AudioWorkletNode === 'function' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function';

    if (canUseWorklet) {
      let workletUrl: string | null = null;
      try {
        const blob = new Blob([CAPTURE_WORKLET_SOURCE], { type: 'application/javascript' });
        workletUrl = URL.createObjectURL(blob);
        await ctx.audioWorklet.addModule(workletUrl);
        if (wsRef.current !== ws) return;

        const workletNode = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
        });
        workletNode.port.onmessage = (event: MessageEvent<unknown>) => {
          if (event.data instanceof Float32Array) {
            handleCapturedSamples(ws, event.data);
          } else if (event.data instanceof ArrayBuffer) {
            handleCapturedSamples(ws, new Float32Array(event.data));
          }
        };
        mediaSource.connect(workletNode);
        workletNode.connect(sink);
        captureNodeRef.current = workletNode;
        return;
      } catch {
        // Fall through to ScriptProcessorNode below.
      } finally {
        if (workletUrl && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(workletUrl);
        }
      }
    }

    if (wsRef.current !== ws) return;
    if (typeof ctx.createScriptProcessor === 'function') {
      const scriptNode = ctx.createScriptProcessor(SCRIPT_PROCESSOR_BUFFER_SIZE, 1, 1);
      scriptNode.onaudioprocess = (event: AudioProcessingEvent) => {
        const channel = event.inputBuffer.getChannelData(0);
        handleCapturedSamples(ws, channel);
      };
      mediaSource.connect(scriptNode);
      scriptNode.connect(sink);
      captureNodeRef.current = scriptNode;
    }
  };

  const handleServerMessage = (ws: WebSocket, msg: ServerVoiceMessage) => {
    if (wsRef.current !== ws) return;

    switch (msg.type) {
      case 'ready': {
        readyReceivedRef.current = true;
        ttsSampleRateRef.current = msg.outputAudio.sampleRate;
        setProvider(msg.provider);
        setCallStatus(VOICE_CALL_STATUS.CONNECTED);
        setPhase(mutedRef.current ? VOICE_PHASE.MUTED : VOICE_PHASE.ACTIVE);
        break;
      }
      case 'state': {
        if (msg.status === VOICE_PHASE.MUTED) {
          mutedRef.current = true;
          setMuted(true);
          setPhase(VOICE_PHASE.MUTED);
          emitAudioLevel(0);
        } else if (
          mutedRef.current &&
          (msg.status === VOICE_PHASE.LISTENING || msg.status === VOICE_PHASE.ACTIVE)
        ) {
          // Preserve local mute state when server emits listening after barge-in while muted.
          setPhase(VOICE_PHASE.MUTED);
        } else {
          setPhase(msg.status);
        }
        break;
      }
      case 'transcript': {
        setTranscript((prev) =>
          upsertTranscriptEntry(prev, {
            turnId: msg.turnId,
            speaker: msg.speaker,
            final: msg.final,
            text: msg.text,
            safetyEmergency: Boolean(msg.safetyEmergency),
          }),
        );
        if (msg.final) {
          hadActivityRef.current = true;
          onActivityRef.current?.();
        }
        break;
      }
      case 'tts_start': {
        suppressTtsAudioRef.current = false;
        ttsSampleRateRef.current = msg.sampleRate;
        if (activeSourcesRef.current.size > 0) {
          stopAllPlayback();
        } else {
          nextPlayTimeRef.current = 0;
        }
        setPhase(VOICE_PHASE.SPEAKING);
        break;
      }
      case 'tts_audio': {
        const bytes = decodeBase64ToUint8Array(msg.data);
        enqueuePcm16Playback(bytes, msg.sampleRate || ttsSampleRateRef.current);
        break;
      }
      case 'tts_end': {
        if (msg.interrupted) {
          stopAllPlayback();
        }
        break;
      }
      case 'tts_interrupted': {
        suppressTtsAudioRef.current = true;
        stopAllPlayback();
        setPhase(mutedRef.current ? VOICE_PHASE.MUTED : VOICE_PHASE.LISTENING);
        emitAudioLevel(0);
        break;
      }
      case 'metrics': {
        setMetrics({
          turnId: msg.turnId,
          sttMs: msg.sttMs,
          pipelineMs: msg.pipelineMs,
          ttsFirstAudioMs: msg.ttsFirstAudioMs,
          ttsTotalMs: msg.ttsTotalMs,
          firstAudibleMs: msg.firstAudibleMs,
        });
        break;
      }
      case 'takeover': {
        serverEndedRef.current = true;
        suppressTtsAudioRef.current = true;
        setTakeoverMessage(msg.message);
        setCallStatus(VOICE_CALL_STATUS.TAKEOVER);
        setPhase(VOICE_PHASE.ENDED);
        cleanupResources(false);
        onActivityRef.current?.();
        break;
      }
      case 'ended': {
        serverEndedRef.current = true;
        // Preserve takeover banner if takeover message already arrived
        if (callStatusRef.current === VOICE_CALL_STATUS.TAKEOVER) {
          cleanupResources(false);
          break;
        }
        cleanupResources(false);
        setPhase(VOICE_PHASE.ENDED);
        setEndReason(msg.reason);
        setEndMessage(msg.message ?? null);
        if (msg.reason === VOICE_END_REASON.ERROR) {
          setError(
            msg.message
              ? { source: VOICE_ERROR_SOURCE.RAW, message: msg.message, recoverable: false }
              : {
                  source: VOICE_ERROR_SOURCE.EXTRA,
                  extraKey: 'voice.connection_lost',
                  recoverable: false,
                },
          );
          setCallStatus(VOICE_CALL_STATUS.ERROR);
        } else {
          setCallStatus(VOICE_CALL_STATUS.ENDED);
        }
        onActivityRef.current?.();
        break;
      }
      case 'error': {
        if (msg.recoverable) {
          setNotice(msg.message);
        } else {
          serverEndedRef.current = true;
          cleanupResources(false);
          setPhase(VOICE_PHASE.ENDED);
          setError({
            source: VOICE_ERROR_SOURCE.RAW,
            message: msg.message,
            recoverable: false,
          });
          setCallStatus(VOICE_CALL_STATUS.ERROR);
        }
        break;
      }
      case 'pong':
        break;
    }
  };

  const startCall = async () => {
    intentionalCloseRef.current = false;
    serverEndedRef.current = false;
    readyReceivedRef.current = false;
    suppressTtsAudioRef.current = false;
    hadActivityRef.current = false;
    mutedRef.current = false;
    cleanupResources(false);

    setCallStatus(VOICE_CALL_STATUS.CONNECTING);
    setPhase(VOICE_PHASE.ACTIVE);
    setProvider(null);
    setMuted(false);
    setElapsedSec(0);
    setAudioLevel(0);
    setTranscript([]);
    setMetrics(null);
    setTakeoverMessage(null);
    setEndReason(null);
    setEndMessage(null);
    setError(null);
    setNotice(null);

    const controller = new AbortController();
    abortRef.current = controller;

    // 1. Request microphone first when browser mediaDevices is present (preserves user gesture & avoids wasting tickets)
    const hasGetUserMedia =
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function';

    let stream: MediaStream | null = null;
    if (hasGetUserMedia) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        cleanupResources(false);
        setError(classifyMicError(err));
        setCallStatus(VOICE_CALL_STATUS.ERROR);
        return;
      }

      if (controller.signal.aborted) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      streamRef.current = stream;
    }

    // Create/resume AudioContext close to the explicit tap so autoplay policies permit TTS playback
    const AudioCtx = getAudioContextConstructor();
    let audioCtx: AudioContext | null = null;
    if (AudioCtx) {
      try {
        audioCtx = new AudioCtx();
        audioCtxRef.current = audioCtx;
        if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
          void audioCtx.resume().catch(() => undefined);
        }
      } catch {
        audioCtx = null;
      }
    }

    // 2. Request authenticated short-lived voice session URL from server
    let sessionUrl: string;
    let sessionProvider: string;
    try {
      const session = await api.createVoiceSession(conversationId, controller.signal);
      if (controller.signal.aborted) return;
      sessionUrl = session.websocketUrl;
      sessionProvider = session.provider;
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      cleanupResources(false);
      setError({
        source: VOICE_ERROR_SOURCE.I18N,
        i18nKey: err instanceof ApiClientError ? err.messageKey : 'errors.upstream_failed',
        recoverable: false,
      });
      setCallStatus(VOICE_CALL_STATUS.ERROR);
      return;
    }

    if (!stream) {
      cleanupResources(false);
      setError({
        source: VOICE_ERROR_SOURCE.EXTRA,
        extraKey: 'voice.mic_unavailable',
        recoverable: false,
      });
      setCallStatus(VOICE_CALL_STATUS.ERROR);
      return;
    }

    setProvider(sessionProvider);

    // 3. Open WebSocket to our backend Gradium proxy
    if (typeof WebSocket !== 'function') {
      cleanupResources(false);
      setError({
        source: VOICE_ERROR_SOURCE.EXTRA,
        extraKey: 'voice.ws_failed',
        recoverable: false,
      });
      setCallStatus(VOICE_CALL_STATUS.ERROR);
      return;
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(sessionUrl);
    } catch {
      cleanupResources(false);
      setError({
        source: VOICE_ERROR_SOURCE.EXTRA,
        extraKey: 'voice.ws_failed',
        recoverable: false,
      });
      setCallStatus(VOICE_CALL_STATUS.ERROR);
      return;
    }

    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;

    ws.onopen = () => {
      if (wsRef.current !== ws) return;

      let activeCtx = audioCtxRef.current;
      if (!activeCtx && AudioCtx) {
        try {
          activeCtx = new AudioCtx();
          audioCtxRef.current = activeCtx;
        } catch {
          activeCtx = null;
        }
      }
      if (activeCtx && activeCtx.state === 'suspended' && typeof activeCtx.resume === 'function') {
        void activeCtx.resume().catch(() => undefined);
      }

      const inputSampleRate = clampSampleRate(activeCtx?.sampleRate, 24000);
      sendControl(ws, {
        type: 'config',
        audioOutputMode: 'binary',
        inputSampleRate,
        language: localeRef.current,
      });

      if (activeCtx && streamRef.current) {
        void startMicCapture(activeCtx, streamRef.current, ws);
      }
    };

    ws.onmessage = (event: MessageEvent<unknown>) => {
      if (wsRef.current !== ws) return;

      if (event.data instanceof ArrayBuffer) {
        enqueuePcm16Playback(event.data, ttsSampleRateRef.current);
        return;
      }

      if (typeof Blob !== 'undefined' && event.data instanceof Blob) {
        void event.data.arrayBuffer().then((buf) => {
          if (wsRef.current === ws) {
            enqueuePcm16Playback(buf, ttsSampleRateRef.current);
          }
        });
        return;
      }

      if (ArrayBuffer.isView(event.data)) {
        const bytes = new Uint8Array(
          event.data.buffer,
          event.data.byteOffset,
          event.data.byteLength,
        );
        enqueuePcm16Playback(bytes, ttsSampleRateRef.current);
        return;
      }

      if (typeof event.data === 'string') {
        const msg = parseServerVoiceMessage(event.data);
        if (msg) {
          handleServerMessage(ws, msg);
        }
      }
    };

    ws.onerror = () => {
      if (wsRef.current !== ws || intentionalCloseRef.current || serverEndedRef.current) return;
      const key: CaseExtraKey = readyReceivedRef.current
        ? 'voice.connection_lost'
        : 'voice.ws_failed';
      cleanupResources(false);
      setPhase(VOICE_PHASE.ENDED);
      setError({
        source: VOICE_ERROR_SOURCE.EXTRA,
        extraKey: key,
        recoverable: false,
      });
      setCallStatus(VOICE_CALL_STATUS.ERROR);
    };

    ws.onclose = () => {
      if (wsRef.current !== ws) return;
      if (intentionalCloseRef.current || serverEndedRef.current) {
        cleanupResources(false);
        return;
      }
      const key: CaseExtraKey = readyReceivedRef.current
        ? 'voice.connection_lost'
        : 'voice.ws_failed';
      cleanupResources(false);
      setPhase(VOICE_PHASE.ENDED);
      setError({
        source: VOICE_ERROR_SOURCE.EXTRA,
        extraKey: key,
        recoverable: false,
      });
      setCallStatus(VOICE_CALL_STATUS.ERROR);
    };
  };

  const toggleMute = () => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);

    if (streamRef.current) {
      for (const track of streamRef.current.getAudioTracks()) {
        track.enabled = !next;
      }
    }

    sendControl(wsRef.current, { type: 'mute', muted: next });
    if (next) {
      setPhase(VOICE_PHASE.MUTED);
      emitAudioLevel(0);
    } else if (callStatusRef.current === VOICE_CALL_STATUS.CONNECTED) {
      setPhase(VOICE_PHASE.LISTENING);
    }
  };

  const interrupt = () => {
    suppressTtsAudioRef.current = true;
    stopAllPlayback();
    sendControl(wsRef.current, { type: 'barge_in' });
    if (callStatusRef.current === VOICE_CALL_STATUS.CONNECTED) {
      setPhase(mutedRef.current ? VOICE_PHASE.MUTED : VOICE_PHASE.LISTENING);
    }
    emitAudioLevel(0);
  };

  const endOfSpeech = () => {
    if (callStatusRef.current !== VOICE_CALL_STATUS.CONNECTED || mutedRef.current) return;
    sendControl(wsRef.current, { type: 'end_of_speech' });
    setPhase(VOICE_PHASE.PROCESSING);
  };

  const hangUp = () => {
    intentionalCloseRef.current = true;
    const hadActivity = hadActivityRef.current;
    cleanupResources(true);
    setCallStatus(VOICE_CALL_STATUS.IDLE);
    setPhase(VOICE_PHASE.ENDED);
    if (hadActivity) {
      onActivityRef.current?.();
    }
    onCloseRef.current();
  };

  const dismissNotice = () => {
    setNotice(null);
  };

  return {
    callStatus,
    phase,
    provider,
    muted,
    elapsedSec,
    audioLevel,
    transcript,
    metrics,
    takeoverMessage,
    endReason,
    endMessage,
    error,
    notice,
    startCall,
    toggleMute,
    interrupt,
    endOfSpeech,
    hangUp,
    dismissNotice,
  };
}
