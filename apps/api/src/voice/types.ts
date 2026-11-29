/**
 * Voice adapter & WebSocket protocol contracts (`apps/api/src/voice/**`, WP-B9).
 *
 * Provider secrets stay strictly server-side; the browser speaks ONLY to our
 * authenticated WebSocket proxy using the typed message protocol defined here.
 */
import { z } from 'zod';

export type VoiceProviderName = 'gradium';

/** Dedicated WebSocket close code sent when a voice call reaches its hard maximum duration. */
export const VOICE_WS_CLOSE_MAX_DURATION = 4008;
export const DEFAULT_VOICE_MAX_CALL_DURATION_MS = 15 * 60 * 1000; // 15 minutes
export const DEFAULT_VOICE_MAX_CONCURRENT_PER_USER = 2;
export const DEFAULT_VOICE_MAX_CONCURRENT_GLOBAL = 100;
export const DEFAULT_VOICE_MAX_FALLBACK_BUFFER_BYTES = 4 * 1024 * 1024; // 4 MiB (~87 s @ 24kHz PCM16)
export const DEFAULT_VOICE_MAX_TRANSCRIPT_CHARS = 4_000;

export interface AudioFormatSpec {
  encoding: 'pcm_s16le';
  sampleRate: number;
  channels: 1;
}

export interface TranscribeOptions {
  /** Optional ISO-639-1 language hint (e.g. 'en', 'de', 'es', 'fr', 'pt'). */
  language?: string;
  /** Input PCM sample rate in Hz (default 24000; auto-resampled to provider rate if different). */
  sampleRate?: number;
  /** Abort signal to cancel an in-flight transcription. */
  signal?: AbortSignal;
}

export interface TranscribeResult {
  text: string;
  language: string | null;
  /** Total elapsed wall time from request start to final transcript. */
  latencyMs: number;
  /** Time from audio-end (end_of_stream) to final transcript (tail latency). */
  tailLatencyMs: number;
  /** Time to first partial text token, if emitted. */
  firstTokenMs: number | null;
  provider: string;
}

export interface SynthesizeOptions {
  /** Target language code (BCP-47 or ISO-639-1, e.g. 'en', 'de', 'es', 'it', 'fr'). */
  language: string;
  /** Optional explicit provider voice id override. */
  voice?: string;
  /** Abort signal for immediate barge-in cancellation. */
  signal?: AbortSignal;
}

export interface SynthesizeChunk {
  pcm: Buffer;
  sampleRate: number;
  channels: 1;
  encoding: 'pcm_s16le';
}

export interface SynthesizeResult {
  pcm: Buffer;
  sampleRate: number;
  channels: 1;
  encoding: 'pcm_s16le';
  /** Time from TTS start to first playable PCM chunk. */
  firstChunkMs: number | null;
  /** Total time from TTS start to end_of_stream. */
  totalMs: number;
  provider: string;
  voiceId: string;
  /** True when synthesis was cancelled mid-stream (e.g., guest barge-in). */
  aborted: boolean;
}

export interface LiveSttCallbacks {
  onReady?: (info: { sampleRate: number; frameSize: number }) => void;
  onPartialText?: (delta: string, accumulated: string) => void;
  onVadStep?: (inactivityProb: number) => void;
  onSpeechEnd?: (
    transcript: string,
    meta: { reason: 'provider_vad' | 'end_of_stream' | 'silence_timeout'; sttMs: number },
  ) => void;
  onError?: (err: Error) => void;
}

export interface LiveSttSession {
  readonly sampleRate: number;
  readonly frameSize: number;
  /** Streams raw PCM s16le chunks (at `inputSampleRate`, resampled to provider rate if needed). */
  sendAudio(pcmChunk: Buffer, inputSampleRate?: number): void;
  /** Ends the current utterance/stream, waits for trailing words, and returns final transcript. */
  flush(): Promise<{ transcript: string; sttMs: number }>;
  /** Immediately closes upstream STT socket without waiting. */
  close(): void;
}

/**
 * Provider-agnostic voice adapter interface.
 * Concrete providers (e.g. Gradium) sit strictly behind this interface.
 */
export interface VoiceProvider {
  readonly name: VoiceProviderName | string;
  /** Transcribes a complete PCM buffer or an async stream of PCM chunks. */
  transcribe(
    audio: Buffer | AsyncIterable<Buffer>,
    options?: TranscribeOptions,
  ): Promise<TranscribeResult>;
  /** Synthesizes text into a complete PCM buffer + latency telemetry. */
  synthesize(text: string, options: SynthesizeOptions): Promise<SynthesizeResult>;
  /**
   * Streams synthesized PCM chunks incrementally as the provider emits them (TTFB ~150-300 ms).
   * Respects `options.signal` for immediate barge-in cancellation.
   */
  synthesizeStream(
    text: string,
    options: SynthesizeOptions,
  ): AsyncGenerator<SynthesizeChunk, SynthesizeResult, void>;
  /**
   * Opens a persistent real-time STT stream with semantic VAD turn detection.
   * Optional; sessions fall back to energy-VAD + `transcribe()` when omitted.
   */
  openLiveStt?(options: TranscribeOptions, callbacks: LiveSttCallbacks): Promise<LiveSttSession>;
}

// ---------------------------------------------------------------------------
// Browser <-> API WebSocket Protocol (strict Zod schemas)
// ---------------------------------------------------------------------------

export const ClientVoiceControlMessage = z.discriminatedUnion('type', [
  /** Optional audio chunk encoded as base64 PCM s16le (binary frames are preferred for lower overhead). */
  z.object({
    type: z.literal('audio'),
    data: z.string().min(1),
    sampleRate: z.number().int().min(8000).max(96000).optional(),
  }),
  /** Explicit end-of-speech signal (push-to-talk or client-side VAD flush). */
  z.object({
    type: z.literal('end_of_speech'),
  }),
  /** Toggle guest microphone mute (server drops incoming audio and updates call_sessions.status). */
  z.object({
    type: z.literal('mute'),
    muted: z.boolean(),
  }),
  /** Guest interrupts Concierge playback (immediately aborts active TTS stream). */
  z.object({
    type: z.literal('barge_in'),
  }),
  /** Guest hangs up cleanly. */
  z.object({
    type: z.literal('hangup'),
  }),
  /** Client requests audio output encoding mode ('binary' raw PCM frames or 'json' base64 frames). */
  z.object({
    type: z.literal('config'),
    audioOutputMode: z.enum(['binary', 'json']).optional(),
    inputSampleRate: z.number().int().min(8000).max(96000).optional(),
    language: z.string().min(2).max(12).optional(),
  }),
  /** Keepalive ping. */
  z.object({
    type: z.literal('ping'),
  }),
]);
export type ClientVoiceControlMessage = z.infer<typeof ClientVoiceControlMessage>;

export type ServerVoiceMessage =
  | {
      type: 'ready';
      callSessionId: string;
      conversationId: string;
      provider: string;
      language: string;
      inputAudio: AudioFormatSpec;
      outputAudio: AudioFormatSpec;
      audioOutputMode: 'binary' | 'json';
    }
  | {
      type: 'state';
      status: 'active' | 'muted' | 'listening' | 'processing' | 'speaking' | 'ended';
    }
  | {
      type: 'transcript';
      turnId: string;
      speaker: 'guest' | 'concierge';
      final: boolean;
      text: string;
      messageId?: string | null;
      caseId?: string | null;
      caseReference?: string | null;
      language?: string;
      safetyEmergency?: boolean;
    }
  | {
      type: 'tts_start';
      turnId: string;
      sampleRate: number;
      channels: 1;
      encoding: 'pcm_s16le';
      messageId?: string | null;
    }
  | {
      type: 'tts_audio';
      turnId: string;
      /** Base64 PCM s16le chunk (sent only when audioOutputMode === 'json'; default mode uses binary WS frames). */
      data: string;
      sampleRate: number;
    }
  | {
      type: 'tts_end';
      turnId: string;
      interrupted: boolean;
    }
  | {
      type: 'tts_interrupted';
      turnId: string;
      reason: 'barge_in' | 'hangup' | 'takeover';
    }
  | {
      type: 'metrics';
      turnId: string;
      sttMs: number;
      pipelineMs: number;
      ttsFirstAudioMs: number | null;
      ttsTotalMs: number;
      firstAudibleMs: number;
    }
  | {
      type: 'takeover';
      reason: 'human_control';
      message: string;
    }
  | {
      type: 'ended';
      reason: 'hangup' | 'error' | 'takeover' | 'timeout' | 'max_duration';
      message?: string;
    }
  | {
      type: 'error';
      code: string;
      message: string;
      recoverable: boolean;
    }
  | {
      type: 'pong';
    };
