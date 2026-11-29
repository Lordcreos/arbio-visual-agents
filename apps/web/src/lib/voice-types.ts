/**
 * Local Zod schemas & PCM/protocol helpers mirroring `apps/api/src/voice/types.ts`.
 *
 * TODO: Promote the WebSocket voice protocol schemas (`AudioFormatSpec`, `ClientVoiceControlMessage`,
 * `ServerVoiceMessage`) and reservation voice-session route to `@arbio/contracts`.
 */
import { z } from 'zod';

export const VOICE_INPUT_SAMPLE_RATE = 24000;
export const VOICE_OUTPUT_SAMPLE_RATE = 48000;
export const VOICE_AUDIO_CHANNELS = 1;
export const VOICE_PCM_ENCODING = 'pcm_s16le' as const;

export const AudioFormatSpec = z.object({
  encoding: z.literal('pcm_s16le'),
  sampleRate: z.number().int().min(8000).max(96000),
  channels: z.literal(1),
});
export type AudioFormatSpec = z.infer<typeof AudioFormatSpec>;

export const ClientVoiceControlMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('audio'),
    data: z.string().min(1),
    sampleRate: z.number().int().min(8000).max(96000).optional(),
  }),
  z.object({
    type: z.literal('end_of_speech'),
  }),
  z.object({
    type: z.literal('mute'),
    muted: z.boolean(),
  }),
  z.object({
    type: z.literal('barge_in'),
  }),
  z.object({
    type: z.literal('hangup'),
  }),
  z.object({
    type: z.literal('config'),
    audioOutputMode: z.enum(['binary', 'json']).optional(),
    inputSampleRate: z.number().int().min(8000).max(96000).optional(),
    language: z.string().min(2).max(12).optional(),
  }),
  z.object({
    type: z.literal('ping'),
  }),
]);
export type ClientVoiceControlMessage = z.infer<typeof ClientVoiceControlMessage>;

export const VOICE_SERVER_STATES = [
  'active',
  'muted',
  'listening',
  'processing',
  'speaking',
  'ended',
] as const;
export const VoiceServerState = z.enum(VOICE_SERVER_STATES);
export type VoiceServerState = z.infer<typeof VoiceServerState>;

export const VOICE_END_REASONS = ['hangup', 'error', 'takeover', 'timeout'] as const;
export const VoiceEndReason = z.enum(VOICE_END_REASONS);
export type VoiceEndReason = z.infer<typeof VoiceEndReason>;

export const ServerVoiceMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ready'),
    callSessionId: z.string().min(1),
    conversationId: z.string().min(1),
    provider: z.string().min(1),
    language: z.string().min(2),
    inputAudio: AudioFormatSpec,
    outputAudio: AudioFormatSpec,
    audioOutputMode: z.enum(['binary', 'json']),
  }),
  z.object({
    type: z.literal('state'),
    status: VoiceServerState,
  }),
  z.object({
    type: z.literal('transcript'),
    turnId: z.string().min(1),
    speaker: z.enum(['guest', 'concierge']),
    final: z.boolean(),
    text: z.string(),
    messageId: z.string().nullable().optional(),
    caseId: z.string().nullable().optional(),
    caseReference: z.string().nullable().optional(),
    language: z.string().optional(),
    safetyEmergency: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('tts_start'),
    turnId: z.string().min(1),
    sampleRate: z.number().int().min(8000).max(96000),
    channels: z.literal(1),
    encoding: z.literal('pcm_s16le'),
    messageId: z.string().nullable().optional(),
  }),
  z.object({
    type: z.literal('tts_audio'),
    turnId: z.string().min(1),
    data: z.string().min(1),
    sampleRate: z.number().int().min(8000).max(96000),
  }),
  z.object({
    type: z.literal('tts_end'),
    turnId: z.string().min(1),
    interrupted: z.boolean(),
  }),
  z.object({
    type: z.literal('tts_interrupted'),
    turnId: z.string().min(1),
    reason: z.enum(['barge_in', 'hangup', 'takeover']),
  }),
  z.object({
    type: z.literal('metrics'),
    turnId: z.string().min(1),
    sttMs: z.number().nonnegative(),
    pipelineMs: z.number().nonnegative(),
    ttsFirstAudioMs: z.number().nonnegative().nullable(),
    ttsTotalMs: z.number().nonnegative(),
    firstAudibleMs: z.number().nonnegative(),
  }),
  z.object({
    type: z.literal('takeover'),
    reason: z.literal('human_control'),
    message: z.string(),
  }),
  z.object({
    type: z.literal('ended'),
    reason: VoiceEndReason,
    message: z.string().optional(),
  }),
  z.object({
    type: z.literal('error'),
    code: z.string().min(1),
    message: z.string(),
    recoverable: z.boolean(),
  }),
  z.object({
    type: z.literal('pong'),
  }),
]);
export type ServerVoiceMessage = z.infer<typeof ServerVoiceMessage>;

/** Validates and encodes a browser -> API voice control message as JSON. */
export function encodeClientVoiceMessage(message: ClientVoiceControlMessage): string {
  return JSON.stringify(ClientVoiceControlMessage.parse(message));
}

/** Parses and validates an API -> browser JSON voice protocol frame. Returns null on invalid payloads. */
export function decodeServerVoiceMessage(raw: string): ServerVoiceMessage | null {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = ServerVoiceMessage.safeParse(parsedJson);
  return result.success ? result.data : null;
}

/** Linearly resamples mono Float32 PCM between sample rates (e.g. 48000 Hz -> 24000 Hz). */
export function resampleFloat32(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (input.length === 0 || fromRate === toRate || fromRate <= 0 || toRate <= 0) {
    return input;
  }
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const srcIndex = i * ratio;
    const low = Math.floor(srcIndex);
    const high = Math.min(low + 1, input.length - 1);
    const frac = srcIndex - low;
    const a = input[low] ?? 0;
    const b = input[high] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

/** Converts normalized mono Float32 [-1, 1] samples into little-endian 16-bit signed PCM (`pcm_s16le`). */
export function float32ToPcm16Le(samples: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(i * 2, int16, true);
  }
  return buffer;
}

/** Converts little-endian 16-bit signed PCM (`pcm_s16le`) bytes into normalized mono Float32 [-1, 1] samples. */
export function pcm16LeToFloat32(buffer: ArrayBuffer): Float32Array {
  const sampleCount = Math.floor(buffer.byteLength / 2);
  const out = new Float32Array(sampleCount);
  const view = new DataView(buffer);
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

/** Computes root-mean-square energy [0, 1] of Float32 PCM samples for waveform metering. */
export function computeFloat32Rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i] ?? 0;
    sumSq += s * s;
  }
  return Math.min(1, Math.sqrt(sumSq / samples.length));
}

export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = globalThis.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return globalThis.btoa(binary);
}
