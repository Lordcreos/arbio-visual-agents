/**
 * Unit tests for WP-B9 Voice module (adapter with recorded Gradium fixtures,
 * provider factory fail-loud, PCM/speech helpers, session store, and WS proxy
 * lifecycle including auth/origin, barge-in, mute, takeover, and hang-up cleanup).
 */
import { EventEmitter } from 'node:events';
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../app.js';
import type { AuthClient } from '../auth/supabase-auth.js';
import type { DatabaseSql } from '../db.js';
import { loadEnv } from '../env.js';
import { createLogger } from '../logger.js';
import {
  attachVoiceWebSocketServer,
  computeRmsEnergy,
  createGradiumVoiceProvider,
  createSilencePcm16,
  createVoiceProviderFromEnv,
  createVoiceSessionStore,
  decodeWav,
  encodeWav,
  GRADIUM_DEFAULT_VOICES,
  prepareConciergeTextForSpeech,
  resamplePcm16,
  type ServerVoiceMessage,
  type VoicePipeline,
  type VoiceProvider,
  type VoiceWsLike,
} from './index.js';

/** Generates a mono 16-bit sine wave buffer (audible energy for RMS/barge-in tests). */
function createTonePcm16(durationMs: number, sampleRate: number, freqHz = 440, amplitude = 0.5): Buffer {
  const samples = Math.max(1, Math.round((durationMs / 1000) * sampleRate));
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amplitude * 32767);
    buf.writeInt16LE(val, i * 2);
  }
  return buf;
}

/**
 * Fake upstream WebSocket reproducing exact wire frames recorded from live Gradium EU endpoints
 * (`wss://eu.api.gradium.ai/api/speech/tts` and `wss://eu.api.gradium.ai/api/speech/asr`).
 */
class RecordedGradiumSocket extends EventEmitter implements VoiceWsLike {
  readyState = 0; // CONNECTING
  sentMessages: Array<Record<string, unknown>> = [];
  closed = false;

  constructor(
    private readonly onClientMessage: (msg: Record<string, unknown>, sock: RecordedGradiumSocket) => void,
  ) {
    super();
    queueMicrotask(() => {
      if (this.closed) return;
      this.readyState = 1; // OPEN
      this.emit('open');
    });
  }

  send(data: string | Buffer): void {
    const text = typeof data === 'string' ? data : data.toString('utf8');
    const parsed = JSON.parse(text) as Record<string, unknown>;
    this.sentMessages.push(parsed);
    this.onClientMessage(parsed, this);
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3; // CLOSED
    this.emit('close', code, Buffer.from(reason));
  }

  emitServerJson(payload: Record<string, unknown>): void {
    if (this.closed) return;
    this.emit('message', Buffer.from(JSON.stringify(payload)));
  }
}

describe('Voice PCM & Speech Helpers', () => {
  it('round-trips WAV encode/decode and resamples 48kHz -> 24kHz cleanly', () => {
    const pcm48 = createTonePcm16(100, 48000, 440, 0.4);
    const wav = encodeWav(pcm48, 48000, 1);
    const decoded = decodeWav(wav);
    expect(decoded.sampleRate).toBe(48000);
    expect(decoded.channels).toBe(1);
    expect(decoded.pcm.equals(pcm48)).toBe(true);

    const pcm24 = resamplePcm16(pcm48, 48000, 24000);
    expect(pcm24.length).toBe(Math.floor(pcm48.length / 2));
    expect(computeRmsEnergy(pcm24)).toBeGreaterThan(0.2);
    expect(computeRmsEnergy(createSilencePcm16(80, 24000))).toBe(0);
  });

  it('strips markdown and duplicate AI disclosure without dropping safety instructions or facts', () => {
    const chatReply =
      "I am Arbio's AI assistant. I can help you right away.\n\n**Case ARB-1042**: We have requested maintenance for your shower. Next update by 14:30.";
    const spoken = prepareConciergeTextForSpeech(chatReply, { aiAlreadyDisclosedInCall: true });
    expect(spoken).not.toContain('AI assistant');
    expect(spoken).not.toContain('**');
    expect(spoken).toContain('Case ARB-1042');
    expect(spoken).toContain('14:30');

    const safetyReply =
      'Please leave the apartment immediately and call emergency services (112) right away. Do not touch light switches. Our on-call team is being alerted now (reference: ARB-9999).';
    const spokenSafety = prepareConciergeTextForSpeech(safetyReply, {
      aiAlreadyDisclosedInCall: true,
      isSafetyEmergency: true,
    });
    expect(spokenSafety).toContain('112');
    expect(spokenSafety).toContain('ARB-9999');
    expect(spokenSafety).toContain('leave the apartment immediately');
  });
});

describe('VoiceProvider Config & Factory (fail-loud)', () => {
  it('fails loudly when GRADIUM_API_KEY is missing or VOICE_PROVIDER is unsupported', () => {
    expect(() => createVoiceProviderFromEnv({})).toThrow(/GRADIUM_API_KEY/);
    expect(() => createVoiceProviderFromEnv({ VOICE_PROVIDER: 'gradium', GRADIUM_API_KEY: '   ' })).toThrow(
      /GRADIUM_API_KEY/,
    );
    expect(() => createVoiceProviderFromEnv({ VOICE_PROVIDER: 'nonexistent', GRADIUM_API_KEY: 'x' })).toThrow(
      /Unsupported VOICE_PROVIDER/,
    );

    expect(() =>
      loadEnv({
        WEB_ORIGIN: 'http://localhost:5173',
        SUPABASE_URL: 'http://127.0.0.1:56321',
        SUPABASE_ANON_KEY: 'anon',
        SUPABASE_SERVICE_ROLE_KEY: 'srv',
        DATABASE_URL: 'postgresql://localhost/test',
        GOOGLE_GENERATIVE_AI_API_KEY: 'g-key',
        AGENT_MODEL: 'gemini-2.5-flash',
        TRIAGE_MODEL: 'gemini-2.5-flash',
        VOICE_PROVIDER: 'gradium',
      }),
    ).toThrow(/GRADIUM_API_KEY/);
  });
});

describe('Gradium VoiceProvider Adapter (recorded wire-frame fixtures)', () => {
  it('authenticates via x-api-key header and streams TTS PCM chunks in EN and DE', async () => {
    const capturedUrls: string[] = [];
    const capturedHeaders: Array<Record<string, string> | undefined> = [];
    const sentSetups: Array<Record<string, unknown>> = [];
    const sampleChunk = createTonePcm16(80, 48000, 440, 0.3);

    const provider = createGradiumVoiceProvider({
      apiKey: 'gsk_test_secret_key_12345',
      wsBaseUrl: 'wss://eu.api.gradium.ai',
      createWebSocket: (url, opts) => {
        capturedUrls.push(url);
        capturedHeaders.push(opts.headers as Record<string, string> | undefined);
        return new RecordedGradiumSocket((msg, sock) => {
          if (msg['type'] === 'setup') {
            sentSetups.push(msg);
            // Recorded Gradium EU TTS ready frame
            sock.emitServerJson({
              type: 'ready',
              request_id: 'LkMIbGGRqjY',
              model_name: '6cb9e493@10',
              residency: 'best-effort; zone=eu',
              sample_rate: 48000,
              frame_size: 3840,
            });
          } else if (msg['type'] === 'end_of_stream') {
            sock.emitServerJson({ type: 'audio', audio: sampleChunk.toString('base64') });
            sock.emitServerJson({ type: 'text', text: 'Hello', start_s: 0.0, stop_s: 0.32 });
            sock.emitServerJson({ type: 'audio', audio: sampleChunk.toString('base64') });
            sock.emitServerJson({ type: 'end_of_stream' });
          }
        });
      },
    });

    const enRes = await provider.synthesize('Hello from Arbio.', { language: 'en' });
    const deRes = await provider.synthesize('Hallo von Arbio.', { language: 'de' });

    expect(capturedUrls[0]).toBe('wss://eu.api.gradium.ai/api/speech/tts');
    expect(capturedUrls[0]).not.toContain('gsk_test_secret_key_12345');
    expect(capturedHeaders[0]?.['x-api-key']).toBe('gsk_test_secret_key_12345');
    expect(sentSetups[0]?.['voice_id']).toBe(GRADIUM_DEFAULT_VOICES['en']);
    expect(sentSetups[1]?.['voice_id']).toBe(GRADIUM_DEFAULT_VOICES['de']);
    expect(enRes.sampleRate).toBe(48000);
    expect(enRes.pcm.length).toBe(sampleChunk.length * 2);
    expect(enRes.aborted).toBe(false);
    expect(deRes.voiceId).toBe(GRADIUM_DEFAULT_VOICES['de']);
  });

  it('aborts streaming TTS immediately on AbortSignal (barge-in)', async () => {
    const chunk = createTonePcm16(80, 48000, 440, 0.3);
    let activeSock: RecordedGradiumSocket | null = null;

    const provider = createGradiumVoiceProvider({
      apiKey: 'gsk_test_key',
      createWebSocket: () => {
        activeSock = new RecordedGradiumSocket((msg, sock) => {
          if (msg['type'] === 'setup') {
            sock.emitServerJson({ type: 'ready', sample_rate: 48000, frame_size: 3840 });
          } else if (msg['type'] === 'end_of_stream') {
            sock.emitServerJson({ type: 'audio', audio: chunk.toString('base64') });
            // Simulate long stream that would emit more chunks later
            setTimeout(() => {
              sock.emitServerJson({ type: 'audio', audio: chunk.toString('base64') });
              sock.emitServerJson({ type: 'end_of_stream' });
            }, 500);
          }
        });
        return activeSock;
      },
    });

    const abort = new AbortController();
    const received: Buffer[] = [];
    const gen = provider.synthesizeStream('A longer spoken response.', {
      language: 'en',
      signal: abort.signal,
    });

    let finalResult;
    while (true) {
      const step = await gen.next();
      if (step.done) {
        finalResult = step.value;
        break;
      }
      received.push(step.value.pcm);
      abort.abort(); // Guest interrupts right after chunk 1
    }

    expect(received.length).toBe(1);
    expect(finalResult.aborted).toBe(true);
    expect(activeSock!.closed).toBe(true);
  });

  it('transcribes Buffer and AsyncIterable<Buffer> with recorded Gradium ASR frames & semantic VAD', async () => {
    const recordedSttTokens = ['There', 'is', 'no', 'hot', 'water', 'in', 'the', 'shower.'];
    let audioFramesReceived = 0;

    const provider = createGradiumVoiceProvider({
      apiKey: 'gsk_test_key',
      vadInactivityThreshold: 0.75,
      vadEndSteps: 3,
      createWebSocket: () =>
        new RecordedGradiumSocket((msg, sock) => {
          if (msg['type'] === 'setup') {
            sock.emitServerJson({
              type: 'ready',
              request_id: '4Jcg2sf25wg',
              model_name: '933b5345@150',
              residency: 'best-effort; zone=eu',
              sample_rate: 24000,
              frame_size: 1920,
              delay_in_frames: 10,
            });
          } else if (msg['type'] === 'audio') {
            audioFramesReceived += 1;
            if (audioFramesReceived === 1) {
              for (const token of recordedSttTokens) {
                sock.emitServerJson({ type: 'text', text: token });
              }
            }
            if (audioFramesReceived >= 2) {
              sock.emitServerJson({
                type: 'step',
                vad: [
                  { horizon_s: 0.5, inactivity_prob: 0.91 },
                  { horizon_s: 1.0, inactivity_prob: 0.96 },
                ],
              });
            }
          } else if (msg['type'] === 'end_of_stream') {
            sock.emitServerJson({ type: 'end_of_stream' });
          }
        }),
    });

    // 1. One-shot transcribe with 48kHz input (verifies auto-resampling to 24kHz)
    const audio48k = createTonePcm16(320, 48000);
    const res = await provider.transcribe(audio48k, { language: 'en', sampleRate: 48000 });
    expect(res.text).toBe('There is no hot water in the shower.');
    expect(res.provider).toBe('gradium');

    // 2. Live STT semantic VAD auto-turn trigger
    audioFramesReceived = 0;
    const speechEnded: string[] = [];
    const live = await provider.openLiveStt!(
      { language: 'en', sampleRate: 24000 },
      {
        onSpeechEnd: (transcript) => speechEnded.push(transcript),
      },
    );
    await new Promise((r) => setTimeout(r, 15));
    const frame24k = createTonePcm16(80, 24000);
    for (let i = 0; i < 5; i++) {
      live.sendAudio(frame24k, 24000);
    }
    await new Promise((r) => setTimeout(r, 25));
    expect(speechEnded).toEqual(['There is no hot water in the shower.']);
    live.close();
  });
});

describe('Voice Session Ticket Store', () => {
  it('enforces single-use and expiration', () => {
    let clock = 1_000_000;
    const store = createVoiceSessionStore({ ttlMs: 60_000, now: () => clock });
    const ticket = store.issue({
      callSessionId: '00000000-0000-4000-a000-000000000010',
      conversationId: '00000000-0000-4000-a000-000000000011',
      organizationId: '00000000-0000-4000-a000-000000000001',
      userId: '00000000-0000-4000-a000-000000000099',
      language: 'en',
      provider: 'gradium',
    });

    expect(store.consume(ticket.token)?.callSessionId).toBe(ticket.callSessionId);
    expect(store.consume(ticket.token)).toBeNull(); // Replay rejected

    const expiring = store.issue({
      callSessionId: '00000000-0000-4000-a000-000000000012',
      conversationId: '00000000-0000-4000-a000-000000000011',
      organizationId: '00000000-0000-4000-a000-000000000001',
      userId: '00000000-0000-4000-a000-000000000099',
      language: 'de',
      provider: 'gradium',
    });
    clock += 60_001;
    expect(store.consume(expiring.token)).toBeNull();
  });
});

describe('Voice WebSocket Proxy Lifecycle (auth, barge-in, mute, takeover, hang-up)', () => {
  let httpServer: Server | null = null;
  let wsClose: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (wsClose) {
      await wsClose();
      wsClose = null;
    }
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
      httpServer = null;
    }
  });

  async function startTestVoiceServer(overrides?: {
    pipeline?: Partial<VoicePipeline>;
    provider?: Partial<VoiceProvider>;
    slowTtsChunkDelayMs?: number;
    idleTimeoutMs?: number;
    maxCallDurationMs?: number;
    maxConcurrentCallsPerUser?: number;
    maxConcurrentCallsGlobal?: number;
    maxFallbackBufferBytes?: number;
    maxTranscriptChars?: number;
  }) {
    const statusUpdates: Array<{ status: string; endReason?: string | null }> = [];
    const utterancesReceived: string[] = [];
    const chunk = createTonePcm16(80, 48000, 520, 0.3);

    const provider: VoiceProvider = {
      name: 'gradium',
      async transcribe() {
        return {
          text: 'The shower has no hot water.',
          language: 'en',
          latencyMs: 35,
          tailLatencyMs: 20,
          firstTokenMs: 10,
          provider: 'gradium',
        };
      },
      async synthesize(text, options) {
        return {
          pcm: chunk,
          sampleRate: 48000,
          channels: 1,
          encoding: 'pcm_s16le',
          firstChunkMs: 10,
          totalMs: 25,
          provider: 'gradium',
          voiceId: options.voice ?? 'test',
          aborted: false,
        };
      },
      async *synthesizeStream(_text, options) {
        const delay = overrides?.slowTtsChunkDelayMs ?? 5;
        for (let i = 0; i < 6; i++) {
          if (options.signal?.aborted) {
            return {
              pcm: chunk,
              sampleRate: 48000,
              channels: 1,
              encoding: 'pcm_s16le',
              firstChunkMs: 5,
              totalMs: 15,
              provider: 'gradium',
              voiceId: 'test',
              aborted: true,
            };
          }
          await new Promise((r) => setTimeout(r, delay));
          if (options.signal?.aborted) {
            return {
              pcm: chunk,
              sampleRate: 48000,
              channels: 1,
              encoding: 'pcm_s16le',
              firstChunkMs: 5,
              totalMs: 15,
              provider: 'gradium',
              voiceId: 'test',
              aborted: true,
            };
          }
          yield { pcm: chunk, sampleRate: 48000, channels: 1, encoding: 'pcm_s16le' };
        }
        return {
          pcm: Buffer.concat(Array.from({ length: 6 }, () => chunk)),
          sampleRate: 48000,
          channels: 1,
          encoding: 'pcm_s16le',
          firstChunkMs: delay,
          totalMs: delay * 6,
          provider: 'gradium',
          voiceId: 'test',
          aborted: false,
        };
      },
      ...overrides?.provider,
    };

    const pipeline: VoicePipeline = {
      async prepareCallStart(params) {
        return {
          callSessionId: params.callSessionId,
          conversationId: params.conversationId,
          organizationId: params.organizationId,
          userId: params.userId,
          language: params.languageHint ?? 'en',
          organizationName: 'TestStay',
          openingDisclosureText: "I am TestStay's AI assistant. How can I help you today?",
          openingMessageId: '00000000-0000-4000-a000-000000000101',
          openingMessageSeq: 1,
          isUnderHumanTakeover: false,
        };
      },
      async handleUtterance(params) {
        utterancesReceived.push(params.transcript);
        return {
          guestMessageId: '00000000-0000-4000-a000-000000000102',
          guestMessageSeq: 2,
          caseId: '00000000-0000-4000-a000-000000000201',
          caseReference: 'ARB-1001',
          conciergeMessageId: '00000000-0000-4000-a000-000000000103',
          conciergeMessageSeq: 3,
          replyText: 'I opened case ARB-1001 and requested maintenance for the hot water.',
          language: 'en',
          safetyEmergency: false,
          takeover: false,
          pipelineMs: 42,
        };
      },
      async isConversationUnderTakeover() {
        return false;
      },
      async updateCallSessionStatus(params) {
        statusUpdates.push({ status: params.status, endReason: params.endReason });
      },
      ...overrides?.pipeline,
    };

    const store = createVoiceSessionStore();
    httpServer = createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    const handle = attachVoiceWebSocketServer(httpServer, {
      provider,
      sessionStore: store,
      pipeline,
      webOrigin: 'http://localhost:5173',
      logger: createLogger(() => undefined),
      bargeInFramesRequired: 2,
      bargeInRmsThreshold: 0.05,
      takeoverPollMs: 60_000,
      ...(overrides?.idleTimeoutMs !== undefined ? { idleTimeoutMs: overrides.idleTimeoutMs } : {}),
      ...(overrides?.maxCallDurationMs !== undefined
        ? { maxCallDurationMs: overrides.maxCallDurationMs }
        : {}),
      ...(overrides?.maxConcurrentCallsPerUser !== undefined
        ? { maxConcurrentCallsPerUser: overrides.maxConcurrentCallsPerUser }
        : {}),
      ...(overrides?.maxConcurrentCallsGlobal !== undefined
        ? { maxConcurrentCallsGlobal: overrides.maxConcurrentCallsGlobal }
        : {}),
      ...(overrides?.maxFallbackBufferBytes !== undefined
        ? { maxFallbackBufferBytes: overrides.maxFallbackBufferBytes }
        : {}),
      ...(overrides?.maxTranscriptChars !== undefined
        ? { maxTranscriptChars: overrides.maxTranscriptChars }
        : {}),
    });
    wsClose = () => handle.close();

    await new Promise<void>((resolve) => httpServer!.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    return { port, store, statusUpdates, utterancesReceived };
  }

  it('rejects bad Origin (403) and invalid/reused tokens (401)', async () => {
    const { port, store } = await startTestVoiceServer();
    const ticket = store.issue({
      callSessionId: '00000000-0000-4000-a000-000000000010',
      conversationId: '00000000-0000-4000-a000-000000000011',
      organizationId: '00000000-0000-4000-a000-000000000001',
      userId: '00000000-0000-4000-a000-000000000099',
      language: 'en',
      provider: 'gradium',
    });

    const badOriginStatus = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/ws?token=${ticket.token}`, {
        headers: { Origin: 'https://evil.example' },
      });
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    });
    expect(badOriginStatus).toBe(403);

    const badTokenStatus = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/ws?token=invalid-token-123456`, {
        headers: { Origin: 'http://localhost:5173' },
      });
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    });
    expect(badTokenStatus).toBe(401);
  });

  it('handles AI greeting, guest turn, mute, barge-in interruption, and hang-up cleanup', async () => {
    const { port, store, statusUpdates, utterancesReceived } = await startTestVoiceServer({
      slowTtsChunkDelayMs: 30,
    });
    const ticket = store.issue({
      callSessionId: '00000000-0000-4000-a000-000000000020',
      conversationId: '00000000-0000-4000-a000-000000000021',
      organizationId: '00000000-0000-4000-a000-000000000001',
      userId: '00000000-0000-4000-a000-000000000099',
      language: 'en',
      provider: 'gradium',
    });

    const messages: ServerVoiceMessage[] = [];
    const binaryChunks: Buffer[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/ws?token=${ticket.token}`, {
      headers: { Origin: 'http://localhost:5173' },
    });

    const waitFor = (predicate: () => boolean, timeoutMs = 4000) =>
      new Promise<void>((resolve, reject) => {
        const start = Date.now();
        const iv = setInterval(() => {
          if (predicate()) {
            clearInterval(iv);
            resolve();
          } else if (Date.now() - start > timeoutMs) {
            clearInterval(iv);
            reject(new Error(`Timeout waiting for WS condition; got=${JSON.stringify(messages.map((m) => m.type))}`));
          }
        }, 15);
      });

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        binaryChunks.push(Buffer.from(data as Buffer));
      } else {
        messages.push(JSON.parse(data.toString()) as ServerVoiceMessage);
      }
    });

    // 1. Wait for ready + greeting tts_start, then interrupt greeting with barge_in!
    await waitFor(() => messages.some((m) => m.type === 'tts_start'));
    ws.send(JSON.stringify({ type: 'barge_in' }));
    await waitFor(() => messages.some((m) => m.type === 'tts_interrupted'));

    expect(messages.some((m) => m.type === 'ready')).toBe(true);
    expect(
      messages.some(
        (m) => m.type === 'transcript' && m.speaker === 'concierge' && m.text.includes('AI assistant'),
      ),
    ).toBe(true);

    // 2. Mute drops audio, unmute resumes
    ws.send(JSON.stringify({ type: 'mute', muted: true }));
    await waitFor(() => messages.some((m) => m.type === 'state' && m.status === 'muted'));
    ws.send(createTonePcm16(80, 24000), { binary: true });
    ws.send(JSON.stringify({ type: 'mute', muted: false }));
    await waitFor(() => messages.some((m) => m.type === 'state' && m.status === 'active'));

    // 3. Send guest speech + end_of_speech -> Concierge reply + TTS + metrics
    ws.send(createTonePcm16(160, 24000), { binary: true });
    ws.send(JSON.stringify({ type: 'end_of_speech' }));

    await waitFor(() => messages.some((m) => m.type === 'metrics'));
    expect(utterancesReceived).toEqual(['The shower has no hot water.']);
    expect(binaryChunks.length).toBeGreaterThan(0);
    expect(
      messages.some(
        (m) => m.type === 'transcript' && m.speaker === 'concierge' && m.text.includes('ARB-1001'),
      ),
    ).toBe(true);

    // 4. Hangup cleanly updates call_sessions
    ws.send(JSON.stringify({ type: 'hangup' }));
    await waitFor(() => messages.some((m) => m.type === 'ended' && m.reason === 'hangup'));
    await vi.waitFor(() => {
      expect(statusUpdates.some((u) => u.status === 'ended' && u.endReason === 'hangup')).toBe(true);
    });
  });

  it('cuts automated voice cleanly on human takeover', async () => {
    const { port, store, statusUpdates } = await startTestVoiceServer({
      pipeline: {
        async handleUtterance() {
          return {
            guestMessageId: '00000000-0000-4000-a000-000000000105',
            guestMessageSeq: 2,
            caseId: '00000000-0000-4000-a000-000000000201',
            caseReference: 'ARB-1001',
            conciergeMessageId: null,
            conciergeMessageSeq: null,
            replyText: null,
            language: 'en',
            safetyEmergency: false,
            takeover: true,
            pipelineMs: 12,
          };
        },
      },
    });

    const ticket = store.issue({
      callSessionId: '00000000-0000-4000-a000-000000000030',
      conversationId: '00000000-0000-4000-a000-000000000031',
      organizationId: '00000000-0000-4000-a000-000000000001',
      userId: '00000000-0000-4000-a000-000000000099',
      language: 'en',
      provider: 'gradium',
    });

    const messages: ServerVoiceMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/ws?token=${ticket.token}`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    ws.on('message', (data, isBinary) => {
      if (!isBinary) messages.push(JSON.parse(data.toString()) as ServerVoiceMessage);
    });

    await vi.waitFor(() => {
      expect(messages.some((m) => m.type === 'tts_end')).toBe(true);
    });
    ws.send(createTonePcm16(120, 24000), { binary: true });
    ws.send(JSON.stringify({ type: 'end_of_speech' }));

    await vi.waitFor(() => {
      expect(messages.some((m) => m.type === 'takeover')).toBe(true);
      expect(messages.some((m) => m.type === 'ended' && m.reason === 'takeover')).toBe(true);
      expect(statusUpdates.some((u) => u.status === 'ended' && u.endReason === 'takeover')).toBe(true);
    });
  });

  it('does not reset the idle timer on ping frames', async () => {
    const { port, store } = await startTestVoiceServer({ idleTimeoutMs: 120 });
    const ticket = store.issue({
      callSessionId: '00000000-0000-4000-a000-000000000040',
      conversationId: '00000000-0000-4000-a000-000000000041',
      organizationId: '00000000-0000-4000-a000-000000000001',
      userId: '00000000-0000-4000-a000-000000000099',
      language: 'en',
      provider: 'gradium',
    });

    const messages: ServerVoiceMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/ws?token=${ticket.token}`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    ws.on('message', (data, isBinary) => {
      if (!isBinary) messages.push(JSON.parse(data.toString()) as ServerVoiceMessage);
    });

    await vi.waitFor(() => expect(messages.some((m) => m.type === 'ready')).toBe(true));

    // Send pings every 30ms — if pings reset the 120ms idle timer, the call would stay open past 400ms.
    const pingInterval = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, 30);

    try {
      await vi.waitFor(
        () => {
          expect(messages.some((m) => m.type === 'ended' && m.reason === 'timeout')).toBe(true);
        },
        { timeout: 600 },
      );
    } finally {
      clearInterval(pingInterval);
      ws.close();
    }
  });

  it('enforces hard maximum call duration even while audio frames keep arriving', async () => {
    const { port, store, statusUpdates } = await startTestVoiceServer({
      idleTimeoutMs: 5_000,
      maxCallDurationMs: 150,
    });
    const ticket = store.issue({
      callSessionId: '00000000-0000-4000-a000-000000000050',
      conversationId: '00000000-0000-4000-a000-000000000051',
      organizationId: '00000000-0000-4000-a000-000000000001',
      userId: '00000000-0000-4000-a000-000000000099',
      language: 'en',
      provider: 'gradium',
    });

    const messages: ServerVoiceMessage[] = [];
    let closeCode: number | null = null;
    let closeReason = '';
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/ws?token=${ticket.token}`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    ws.on('message', (data, isBinary) => {
      if (!isBinary) messages.push(JSON.parse(data.toString()) as ServerVoiceMessage);
    });
    ws.on('close', (code, reason) => {
      closeCode = code;
      closeReason = reason.toString('utf8');
    });

    await vi.waitFor(() => expect(messages.some((m) => m.type === 'ready')).toBe(true));

    const audioInterval = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(createSilencePcm16(40, 24000), { binary: true });
      }
    }, 30);

    try {
      await vi.waitFor(
        () => {
          expect(messages.some((m) => m.type === 'ended' && m.reason === 'max_duration')).toBe(true);
          expect(closeCode).toBe(4008);
          expect(closeReason).toBe('max_duration');
          // DB check constraint maps max_duration to 'timeout'
          expect(statusUpdates.some((u) => u.status === 'ended' && u.endReason === 'timeout')).toBe(true);
        },
        { timeout: 1_500 },
      );
    } finally {
      clearInterval(audioInterval);
      ws.close();
    }
  });

  it('enforces per-user and global concurrency caps with typed 429 upgrade errors', async () => {
    const { port, store } = await startTestVoiceServer({
      maxConcurrentCallsPerUser: 2,
      maxConcurrentCallsGlobal: 3,
      idleTimeoutMs: 10_000,
    });

    const issueFor = (userId: string, idx: number) =>
      store.issue({
        callSessionId: `00000000-0000-4000-a000-00000000006${idx}`,
        conversationId: `00000000-0000-4000-a000-00000000007${idx}`,
        organizationId: '00000000-0000-4000-a000-000000000001',
        userId,
        language: 'en',
        provider: 'gradium',
      });

    const openSocket = (token: string) =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/ws?token=${token}`, {
          headers: { Origin: 'http://localhost:5173' },
        });
        ws.once('open', () => resolve(ws));
        ws.once('unexpected-response', (_req, res) => reject(new Error(`Unexpected ${res.statusCode}`)));
      });

    const expectRejected = (token: string) =>
      new Promise<{ statusCode: number; body: Record<string, unknown> }>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/ws?token=${token}`, {
          headers: { Origin: 'http://localhost:5173' },
        });
        ws.once('open', () => {
          ws.close();
          reject(new Error('Expected upgrade rejection but socket opened'));
        });
        ws.once('unexpected-response', (_req, res) => {
          const chunks: Buffer[] = [];
          res.on('data', (d) => chunks.push(Buffer.from(d)));
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode ?? 0,
              body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
            });
          });
        });
      });

    const userA = '00000000-0000-4000-a000-0000000000a1';
    const userB = '00000000-0000-4000-a000-0000000000b1';
    const sockets: WebSocket[] = [];
    try {
      sockets.push(await openSocket(issueFor(userA, 1).token));
      sockets.push(await openSocket(issueFor(userA, 2).token));

      // 3rd concurrent call for User A -> refused with typed 429 error
      const userCapReject = await expectRejected(issueFor(userA, 3).token);
      expect(userCapReject.statusCode).toBe(429);
      expect((userCapReject.body['error'] as { code: string; messageKey: string }).code).toBe(
        'rate_limited',
      );
      expect((userCapReject.body['error'] as { messageKey: string }).messageKey).toBe(
        'errors.voice_concurrency_limit',
      );

      // User B takes the 3rd global slot -> allowed
      sockets.push(await openSocket(issueFor(userB, 4).token));

      // 4th global call (even for User B who only has 1) -> refused by global cap
      const globalCapReject = await expectRejected(issueFor(userB, 5).token);
      expect(globalCapReject.statusCode).toBe(429);
      expect((globalCapReject.body['error'] as { code: string; messageKey: string }).code).toBe(
        'rate_limited',
      );
      expect((globalCapReject.body['error'] as { messageKey: string }).messageKey).toBe(
        'errors.voice_capacity_exceeded',
      );
    } finally {
      for (const s of sockets) s.close();
    }
  });

  it('bounds the fallback audio buffer and caps transcript length before the case pipeline', async () => {
    const transcribedSizes: number[] = [];
    const hugeTranscript = 'A'.repeat(2_000);
    const { port, store, utterancesReceived } = await startTestVoiceServer({
      maxFallbackBufferBytes: 1_024,
      maxTranscriptChars: 120,
      provider: {
        async transcribe(audio) {
          const buf = Buffer.isBuffer(audio) ? audio : Buffer.alloc(0);
          transcribedSizes.push(buf.length);
          return {
            text: hugeTranscript,
            language: 'en',
            latencyMs: 10,
            tailLatencyMs: 5,
            firstTokenMs: 5,
            provider: 'gradium',
          };
        },
      },
    });

    const ticket = store.issue({
      callSessionId: '00000000-0000-4000-a000-000000000080',
      conversationId: '00000000-0000-4000-a000-000000000081',
      organizationId: '00000000-0000-4000-a000-000000000001',
      userId: '00000000-0000-4000-a000-000000000099',
      language: 'en',
      provider: 'gradium',
    });

    const messages: ServerVoiceMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/voice/ws?token=${ticket.token}`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    ws.on('message', (data, isBinary) => {
      if (!isBinary) messages.push(JSON.parse(data.toString()) as ServerVoiceMessage);
    });

    try {
      await vi.waitFor(() => expect(messages.some((m) => m.type === 'ready')).toBe(true));

      // Send 3 x 600-byte frames (1800 > 1024 cap) without end_of_speech
      for (let i = 0; i < 3; i += 1) {
        ws.send(Buffer.alloc(600, 0x11), { binary: true });
      }

      await vi.waitFor(() => {
        expect(messages.some((m) => m.type === 'error' && m.code === 'audio_buffer_limit')).toBe(true);
        expect(utterancesReceived.length).toBeGreaterThanOrEqual(1);
      });

      expect(transcribedSizes.length).toBeGreaterThanOrEqual(1);
      for (const size of transcribedSizes) {
        expect(size).toBeLessThanOrEqual(1_024);
      }
      expect(utterancesReceived[0]!.length).toBeLessThanOrEqual(120);
    } finally {
      ws.close();
    }
  });

  it('does not expose missing environment variable names in 503 voice route detail', async () => {
    const guestAuth: AuthClient = {
      async verifyToken() {
        return { userId: '00000000-0000-4000-a000-000000000099' };
      },
      async requestEmailOtp() {
        return { kind: 'ok' };
      },
      async verifyEmailOtp() {
        return { kind: 'invalid' };
      },
    };
    const app = createApp({
      webOrigin: 'http://localhost:5173',
      getClientIp: () => '203.0.113.10',
      authClient: guestAuth,
      loadProfile: async () => ({
        userId: '00000000-0000-4000-a000-000000000099',
        organizationId: '00000000-0000-4000-a000-000000000001',
        role: 'guest',
        displayName: 'Test Guest',
        uiLocale: 'en',
      }),
      logger: createLogger(() => undefined),
      voice: {
        sql: {} as DatabaseSql,
        sessionStore: createVoiceSessionStore(),
        provider: null,
      },
    });

    const res = await app.request(
      '/api/guest/conversations/00000000-0000-4000-a000-000000000011/voice-session',
      {
        method: 'POST',
        headers: { Authorization: 'Bearer guest-token' },
      },
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { code: string; detail: string | null } };
    expect(body.error.code).toBe('config_missing');
    expect(body.error.detail ?? '').not.toMatch(/GRADIUM_API_KEY|API_KEY|ENV/i);
  });
});
