/**
 * Gradium realtime VoiceProvider adapter (STT + TTS over native WebSockets).
 *
 * Verified against live Gradium EU endpoints (2026-11-28):
 * - Auth: HTTP header `x-api-key: <GRADIUM_API_KEY>` (never in URL, never logged)
 * - TTS:  `wss://eu.api.gradium.ai/api/speech/tts` -> 48 kHz mono pcm_s16le, ~150-200 ms TTFB
 * - STT:  `wss://eu.api.gradium.ai/api/speech/asr` -> 24 kHz mono pcm_s16le, 80 ms (1920-sample) frames,
 *         semantic VAD (`step.vad[].inactivity_prob`) + incremental `text` frames.
 */
import WebSocket, { type ClientOptions, type RawData } from 'ws';
import { createSilencePcm16, resamplePcm16 } from './pcm.js';
import type {
  LiveSttCallbacks,
  LiveSttSession,
  SynthesizeChunk,
  SynthesizeOptions,
  SynthesizeResult,
  TranscribeOptions,
  TranscribeResult,
  VoiceProvider,
} from './types.js';

/** Minimal socket contract so unit tests can inject deterministic fixture sockets without network. */
export interface VoiceWsLike {
  readonly readyState: number;
  send(data: string | Buffer): void;
  close(code?: number, reason?: string): void;
  on(event: 'open', listener: () => void): this;
  on(event: 'message', listener: (data: RawData) => void): this;
  on(event: 'error', listener: (err: Error) => void): this;
  on(event: 'close', listener: (code: number, reason: Buffer) => void): this;
  off?(event: string, listener: (...args: unknown[]) => void): this;
}

export type WebSocketFactory = (url: string, options: ClientOptions) => VoiceWsLike;

const WS_OPEN = 1;

/**
 * Verified catalog voice UIDs returned by `GET https://eu.api.gradium.ai/api/voices/?include_catalog=true`.
 * Each language maps to a natural, high-rank catalog voice; unsupported locales fall back to EN.
 */
export const GRADIUM_DEFAULT_VOICES: Readonly<Record<string, string>> = {
  en: 'vjFyp2BcCyTlUmYb', // Everly (en)
  de: 'KTGOT2zKx4qk7BbF', // Carlotta (de)
  es: 'EQcQFGkYfMn5YJgx', // Nerea (es)
  fr: 'm8gFF1h4OyN25fRO', // Clémence (fr)
  pt: 'WjnxM1AxQlo3QnLZ', // Carolina (pt)
};

/** Languages natively accepted by Gradium ASR `json_config.language`. */
const GRADIUM_STT_LANGUAGES = new Set(['en', 'de', 'es', 'fr', 'pt']);

export interface GradiumProviderConfig {
  apiKey: string;
  /** Base WebSocket URL (default `wss://eu.api.gradium.ai`). */
  wsBaseUrl?: string;
  /** Optional per-language voice ID overrides. */
  voicesByLanguage?: Readonly<Record<string, string>>;
  /** Timeout for establishing and completing one-shot TTS/STT calls (default 20_000 ms). */
  timeoutMs?: number;
  /** Semantic VAD inactivity probability threshold for end-of-speech (default 0.78). */
  vadInactivityThreshold?: number;
  /** Consecutive `step` frames (~80 ms each) above threshold before emitting speech end (default 7 = 560 ms). */
  vadEndSteps?: number;
  /** Optional WebSocket factory for unit testing with recorded fixtures. */
  createWebSocket?: WebSocketFactory;
}

function normalizeWsBaseUrl(raw?: string): string {
  const value = (raw ?? 'wss://eu.api.gradium.ai').trim().replace(/\/+$/, '');
  if (value.startsWith('https://')) return `wss://${value.slice('https://'.length)}`;
  if (value.startsWith('http://')) return `ws://${value.slice('http://'.length)}`;
  return value;
}

function baseLanguage(lang?: string): string {
  const clean = (lang ?? 'en').trim().toLowerCase().split(/[-_]/)[0] ?? 'en';
  return /^[a-z]{2,3}$/.test(clean) ? clean : 'en';
}

function resolveGradiumVoiceId(
  language: string,
  explicitVoice?: string,
  overrides?: Readonly<Record<string, string>>,
): string {
  if (explicitVoice && explicitVoice.trim().length > 0) return explicitVoice.trim();
  const base = baseLanguage(language);
  return overrides?.[base] ?? GRADIUM_DEFAULT_VOICES[base] ?? GRADIUM_DEFAULT_VOICES['en']!;
}

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function joinTranscriptTokens(tokens: readonly string[]): string {
  return tokens
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .join(' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();
}

function openWs(
  factory: WebSocketFactory,
  url: string,
  apiKey: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<VoiceWsLike> {
  if (signal?.aborted) {
    return Promise.reject(new Error('Voice operation aborted before connect'));
  }

  return new Promise((resolve, reject) => {
    const ws = factory(url, { headers: { 'x-api-key': apiKey } });
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore close errors during timeout
      }
      reject(new Error(`Gradium WebSocket connect timeout after ${timeoutMs}ms (${url})`));
    }, timeoutMs);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error('Voice operation aborted during connect'));
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    ws.on('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(ws);
    });

    ws.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
  });
}

export function createGradiumVoiceProvider(config: GradiumProviderConfig): VoiceProvider {
  const apiKey = config.apiKey.trim();
  if (!apiKey) {
    throw new Error(
      'GRADIUM_API_KEY is required to initialize the Gradium voice provider (no demo/mock fallback).',
    );
  }

  const wsBaseUrl = normalizeWsBaseUrl(config.wsBaseUrl);
  const timeoutMs = config.timeoutMs ?? 20_000;
  const vadInactivityThreshold = config.vadInactivityThreshold ?? 0.78;
  const vadEndSteps = config.vadEndSteps ?? 7;
  const createWebSocket: WebSocketFactory =
    config.createWebSocket ?? ((url, opts) => new WebSocket(url, opts));

  async function* synthesizeStream(
    text: string,
    options: SynthesizeOptions,
  ): AsyncGenerator<SynthesizeChunk, SynthesizeResult, void> {
    const cleanText = text.trim();
    const voiceId = resolveGradiumVoiceId(options.language, options.voice, config.voicesByLanguage);
    if (!cleanText) {
      return {
        pcm: Buffer.alloc(0),
        sampleRate: 48000,
        channels: 1,
        encoding: 'pcm_s16le',
        firstChunkMs: null,
        totalMs: 0,
        provider: 'gradium',
        voiceId,
        aborted: false,
      };
    }

    const startedAt = performance.now();
    const ttsUrl = `${wsBaseUrl}/api/speech/tts`;
    const ws = await openWs(createWebSocket, ttsUrl, apiKey, timeoutMs, options.signal);

    let sampleRate = 48000;
    let firstChunkMs: number | null = null;
    let aborted = false;
    let done = false;
    let fatalError: Error | null = null;
    const allChunks: Buffer[] = [];
    const pendingQueue: SynthesizeChunk[] = [];
    let notifyNext: (() => void) | null = null;

    const wake = () => {
      const fn = notifyNext;
      notifyNext = null;
      fn?.();
    };

    const timer = setTimeout(() => {
      if (!done) {
        fatalError = new Error(`Gradium TTS timed out after ${timeoutMs}ms`);
        done = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        wake();
      }
    }, timeoutMs);

    const onAbort = () => {
      if (done) return;
      aborted = true;
      done = true;
      clearTimeout(timer);
      try {
        ws.close(1000, 'barge_in');
      } catch {
        // ignore
      }
      wake();
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    ws.on('message', (raw) => {
      if (done) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawDataToString(raw)) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = msg['type'];
      if (type === 'ready') {
        if (typeof msg['sample_rate'] === 'number' && msg['sample_rate'] > 0) {
          sampleRate = msg['sample_rate'];
        }
        if (ws.readyState === WS_OPEN) {
          ws.send(JSON.stringify({ type: 'text', text: cleanText }));
          ws.send(JSON.stringify({ type: 'end_of_stream' }));
        }
      } else if (type === 'audio') {
        const b64 = typeof msg['audio'] === 'string' ? msg['audio'] : typeof msg['data'] === 'string' ? msg['data'] : null;
        if (!b64) return;
        const pcm = Buffer.from(b64, 'base64');
        if (pcm.length === 0) return;
        if (firstChunkMs === null) {
          firstChunkMs = Math.round(performance.now() - startedAt);
        }
        allChunks.push(pcm);
        pendingQueue.push({ pcm, sampleRate, channels: 1, encoding: 'pcm_s16le' });
        wake();
      } else if (type === 'end_of_stream') {
        done = true;
        clearTimeout(timer);
        try {
          ws.close(1000, 'complete');
        } catch {
          // ignore
        }
        wake();
      } else if (type === 'error') {
        const detail = typeof msg['message'] === 'string' ? msg['message'] : JSON.stringify(msg);
        fatalError = new Error(`Gradium TTS error: ${detail}`);
        done = true;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {
          // ignore
        }
        wake();
      }
    });

    ws.on('error', (err) => {
      if (done) return;
      fatalError = err;
      done = true;
      clearTimeout(timer);
      wake();
    });

    ws.on('close', (code) => {
      if (done) return;
      clearTimeout(timer);
      if (allChunks.length === 0 && !aborted) {
        fatalError = new Error(`Gradium TTS closed before sending audio (code=${code})`);
      }
      done = true;
      wake();
    });

    // Kick off Gradium setup handshake
    ws.send(
      JSON.stringify({
        type: 'setup',
        model_name: 'default',
        voice_id: voiceId,
        output_format: 'pcm',
      }),
    );

    try {
      while (!done || pendingQueue.length > 0) {
        while (pendingQueue.length > 0) {
          if (options.signal?.aborted) {
            aborted = true;
            break;
          }
          const nextChunk = pendingQueue.shift()!;
          yield nextChunk;
        }
        if (aborted) break;
        if (done) break;
        await new Promise<void>((r) => {
          notifyNext = r;
        });
      }

      if (fatalError && !aborted) {
        throw fatalError;
      }

      return {
        pcm: Buffer.concat(allChunks),
        sampleRate,
        channels: 1,
        encoding: 'pcm_s16le',
        firstChunkMs,
        totalMs: Math.round(performance.now() - startedAt),
        provider: 'gradium',
        voiceId,
        aborted,
      };
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (ws.readyState === WS_OPEN) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    }
  }

  async function synthesize(text: string, options: SynthesizeOptions): Promise<SynthesizeResult> {
    const gen = synthesizeStream(text, options);
    while (true) {
      const step = await gen.next();
      if (step.done) return step.value;
    }
  }

  async function openLiveStt(
    options: TranscribeOptions,
    callbacks: LiveSttCallbacks,
  ): Promise<LiveSttSession> {
    const sttUrl = `${wsBaseUrl}/api/speech/asr`;
    const ws = await openWs(createWebSocket, sttUrl, apiKey, timeoutMs, options.signal);

    let providerSampleRate = 24000;
    let providerFrameSize = 1920; // 80ms @ 24kHz
    let isReady = false;
    let closed = false;
    let turnStartedAt: number | null = null;
    let lastAudioAt: number | null = null;
    let pendingPcm: Buffer = Buffer.alloc(0);
    const queuedBeforeReady: Array<{ chunk: Buffer; rate: number }> = [];
    const turnTokens: string[] = [];
    let consecutiveInactiveSteps = 0;

    let flushResolver: ((res: { transcript: string; sttMs: number }) => void) | null = null;
    let flushRejecter: ((err: Error) => void) | null = null;
    let flushStartedAt: number | null = null;

    const sendFramedPcm = (pcm24k: Buffer) => {
      if (closed || ws.readyState !== WS_OPEN || pcm24k.length === 0) return;
      pendingPcm = pendingPcm.length > 0 ? Buffer.concat([pendingPcm, pcm24k]) : pcm24k;
      const frameBytes = providerFrameSize * 2;
      while (pendingPcm.length >= frameBytes) {
        const frame = pendingPcm.subarray(0, frameBytes);
        pendingPcm = pendingPcm.subarray(frameBytes);
        ws.send(JSON.stringify({ type: 'audio', audio: frame.toString('base64') }));
      }
    };

    const emitTurnComplete = (reason: 'provider_vad' | 'end_of_stream' | 'silence_timeout') => {
      const transcript = joinTranscriptTokens(turnTokens);
      const refTime = flushStartedAt ?? lastAudioAt ?? turnStartedAt ?? performance.now();
      const sttMs = Math.max(0, Math.round(performance.now() - refTime));
      turnTokens.length = 0;
      consecutiveInactiveSteps = 0;
      turnStartedAt = null;
      if (transcript.length > 0 && reason !== 'end_of_stream') {
        callbacks.onSpeechEnd?.(transcript, { reason, sttMs });
      }
      return { transcript, sttMs };
    };

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawDataToString(raw)) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = msg['type'];
      if (type === 'ready') {
        if (typeof msg['sample_rate'] === 'number' && msg['sample_rate'] > 0) {
          providerSampleRate = msg['sample_rate'];
        }
        if (typeof msg['frame_size'] === 'number' && msg['frame_size'] > 0) {
          providerFrameSize = msg['frame_size'];
        }
        isReady = true;
        callbacks.onReady?.({ sampleRate: providerSampleRate, frameSize: providerFrameSize });
        for (const item of queuedBeforeReady) {
          const resampled = resamplePcm16(item.chunk, item.rate, providerSampleRate);
          sendFramedPcm(resampled);
        }
        queuedBeforeReady.length = 0;
      } else if (type === 'text') {
        const delta = typeof msg['text'] === 'string' ? msg['text'] : '';
        if (delta.trim().length > 0) {
          if (turnStartedAt === null) turnStartedAt = performance.now();
          turnTokens.push(delta);
          consecutiveInactiveSteps = 0;
          callbacks.onPartialText?.(delta, joinTranscriptTokens(turnTokens));
        }
      } else if (type === 'step') {
        const vad = msg['vad'];
        if (Array.isArray(vad) && vad.length > 0) {
          const lastHorizon = vad[vad.length - 1] as Record<string, unknown> | undefined;
          const inactivityProb =
            typeof lastHorizon?.['inactivity_prob'] === 'number' ? lastHorizon['inactivity_prob'] : 0;
          callbacks.onVadStep?.(inactivityProb);

          if (callbacks.onSpeechEnd && turnTokens.length > 0 && !flushResolver) {
            if (inactivityProb >= vadInactivityThreshold) {
              consecutiveInactiveSteps += 1;
              if (consecutiveInactiveSteps >= vadEndSteps) {
                emitTurnComplete('provider_vad');
              }
            } else {
              consecutiveInactiveSteps = 0;
            }
          }
        }
      } else if (type === 'end_of_stream') {
        const result = emitTurnComplete('end_of_stream');
        if (flushResolver) {
          const resolve = flushResolver;
          flushResolver = null;
          flushRejecter = null;
          resolve(result);
        }
        closed = true;
        try {
          ws.close(1000, 'complete');
        } catch {
          // ignore
        }
      } else if (type === 'error') {
        const detail = typeof msg['message'] === 'string' ? msg['message'] : JSON.stringify(msg);
        const err = new Error(`Gradium STT error: ${detail}`);
        callbacks.onError?.(err);
        if (flushRejecter) {
          const reject = flushRejecter;
          flushResolver = null;
          flushRejecter = null;
          reject(err);
        }
      }
    });

    ws.on('error', (err) => {
      callbacks.onError?.(err);
      if (flushRejecter) {
        const reject = flushRejecter;
        flushResolver = null;
        flushRejecter = null;
        reject(err);
      }
    });

    ws.on('close', () => {
      closed = true;
      if (flushResolver) {
        const result = emitTurnComplete('end_of_stream');
        const resolve = flushResolver;
        flushResolver = null;
        flushRejecter = null;
        resolve(result);
      }
    });

    // Send Gradium ASR setup message
    const langHint = options.language ? baseLanguage(options.language) : undefined;
    const jsonConfig: Record<string, unknown> = {};
    if (langHint && GRADIUM_STT_LANGUAGES.has(langHint)) {
      jsonConfig['language'] = langHint;
    }
    ws.send(
      JSON.stringify({
        type: 'setup',
        model_name: 'default',
        input_format: 'pcm',
        ...(Object.keys(jsonConfig).length > 0 ? { json_config: jsonConfig } : {}),
      }),
    );

    return {
      get sampleRate() {
        return providerSampleRate;
      },
      get frameSize() {
        return providerFrameSize;
      },
      sendAudio(pcmChunk: Buffer, inputSampleRate = 24000) {
        if (closed || pcmChunk.length === 0) return;
        lastAudioAt = performance.now();
        if (!isReady) {
          queuedBeforeReady.push({ chunk: Buffer.from(pcmChunk), rate: inputSampleRate });
          return;
        }
        const resampled = resamplePcm16(pcmChunk, inputSampleRate, providerSampleRate);
        sendFramedPcm(resampled);
      },
      flush() {
        if (closed) {
          return Promise.resolve(emitTurnComplete('end_of_stream'));
        }
        flushStartedAt = performance.now();
        return new Promise((resolve, reject) => {
          const flushTimer = setTimeout(() => {
            if (flushResolver) {
              const partial = emitTurnComplete('end_of_stream');
              flushResolver = null;
              flushRejecter = null;
              try {
                ws.close();
              } catch {
                // ignore
              }
              resolve(partial);
            }
          }, timeoutMs);

          flushResolver = (res) => {
            clearTimeout(flushTimer);
            resolve(res);
          };
          flushRejecter = (err) => {
            clearTimeout(flushTimer);
            reject(err);
          };

          const finishStream = () => {
            if (closed || ws.readyState !== WS_OPEN) return;
            // Pad remaining bytes + 640 ms trailing silence so ASR flushes final phonemes cleanly
            const silence = createSilencePcm16(640, providerSampleRate);
            sendFramedPcm(silence);
            if (pendingPcm.length > 0) {
              const frameBytes = providerFrameSize * 2;
              const padded = Buffer.alloc(frameBytes);
              pendingPcm.copy(padded);
              pendingPcm = Buffer.alloc(0);
              ws.send(JSON.stringify({ type: 'audio', audio: padded.toString('base64') }));
            }
            ws.send(JSON.stringify({ type: 'end_of_stream' }));
          };

          if (isReady) {
            finishStream();
          } else {
            const origReady = callbacks.onReady;
            callbacks.onReady = (info) => {
              origReady?.(info);
              finishStream();
            };
          }
        });
      },
      close() {
        closed = true;
        if (ws.readyState === WS_OPEN) {
          try {
            ws.close(1000, 'client_closed');
          } catch {
            // ignore
          }
        }
      },
    };
  }

  async function transcribe(
    audio: Buffer | AsyncIterable<Buffer>,
    options: TranscribeOptions = {},
  ): Promise<TranscribeResult> {
    const startedAt = performance.now();
    const inputSampleRate = options.sampleRate ?? 24000;
    let firstTokenMs: number | null = null;
    let sessionError: Error | null = null;

    const session = await openLiveStt(options, {
      onPartialText: () => {
        if (firstTokenMs === null) {
          firstTokenMs = Math.round(performance.now() - startedAt);
        }
      },
      onError: (err) => {
        sessionError = err;
      },
    });

    try {
      if (Buffer.isBuffer(audio)) {
        session.sendAudio(audio, inputSampleRate);
      } else {
        for await (const chunk of audio) {
          if (options.signal?.aborted) {
            session.close();
            throw new Error('Voice transcription aborted');
          }
          session.sendAudio(chunk, inputSampleRate);
        }
      }

      const { transcript, sttMs } = await session.flush();
      if (sessionError) {
        throw sessionError;
      }

      return {
        text: transcript,
        language: options.language ? baseLanguage(options.language) : null,
        latencyMs: Math.round(performance.now() - startedAt),
        tailLatencyMs: sttMs,
        firstTokenMs,
        provider: 'gradium',
      };
    } finally {
      session.close();
    }
  }

  return {
    name: 'gradium',
    transcribe,
    synthesize,
    synthesizeStream,
    openLiveStt,
  };
}
