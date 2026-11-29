/**
 * Authenticated WebSocket proxy for browser voice calls (`/api/voice/ws`, WP-B9).
 *
 * Responsibilities:
 * - Strict Origin verification + single-use opaque session ticket validation on HTTP upgrade.
 * - Real-time audio uplink (binary PCM s16le or JSON base64 `audio`) -> provider live STT.
 * - End-of-speech turn-taking (provider semantic VAD, silence timeout fallback, or client `end_of_speech`).
 * - Barge-in interruption (client `barge_in` OR sustained guest speech energy immediately aborts TTS).
 * - Mute, hang-up, human takeover detection, and full cleanup of upstream sockets & `call_sessions`.
 * - Speaks EU AI Act Art. 50 disclosure ONCE at start of call; all turns go through the exact same
 *   Concierge pipeline as chat and persist with `channel = 'voice'`.
 */
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import type { Logger } from '../logger.js';
import { computeRmsEnergy } from './pcm.js';
import { localizedTakeoverNotice, type VoicePipeline } from './pipeline.js';
import type { VoiceSessionStore, VoiceSessionTicket } from './session-store.js';
import { prepareConciergeTextForSpeech } from './speech-format.js';
import {
  ClientVoiceControlMessage,
  DEFAULT_VOICE_MAX_CALL_DURATION_MS,
  DEFAULT_VOICE_MAX_CONCURRENT_GLOBAL,
  DEFAULT_VOICE_MAX_CONCURRENT_PER_USER,
  DEFAULT_VOICE_MAX_FALLBACK_BUFFER_BYTES,
  DEFAULT_VOICE_MAX_TRANSCRIPT_CHARS,
  VOICE_WS_CLOSE_MAX_DURATION,
  type LiveSttSession,
  type ServerVoiceMessage,
  type VoiceProvider,
} from './types.js';

/** Minimal HTTP server interface matching `@hono/node-server`'s `ServerType` and `node:http.Server`. */
export interface UpgradeableHttpServer {
  on(event: 'upgrade', listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void): unknown;
}

export interface VoiceWsServerDeps {
  provider: VoiceProvider;
  sessionStore: VoiceSessionStore;
  pipeline: VoicePipeline;
  webOrigin: string;
  logger: Logger;
  /** Allow requests without an Origin header (e.g. Node E2E clients). Defaults to true; browsers always send Origin. */
  allowMissingOrigin?: boolean;
  /** RMS threshold above which guest audio counts as active speech for barge-in & fallback VAD (default 0.035). */
  bargeInRmsThreshold?: number;
  /** Consecutive active speech chunks required to trigger barge-in (default 3). */
  bargeInFramesRequired?: number;
  /** Fallback silence duration after speech before flushing STT if provider VAD did not fire (default 1400 ms). */
  silenceTimeoutMs?: number;
  /** Max call idle timeout with zero audio frames (default 180_000 ms). */
  idleTimeoutMs?: number;
  /** Hard maximum call duration regardless of activity (default 900_000 ms / 15 min). */
  maxCallDurationMs?: number;
  /** Maximum concurrent active voice WebSocket calls per user (default 2). */
  maxConcurrentCallsPerUser?: number;
  /** Maximum concurrent active voice WebSocket calls across the server (default 100). */
  maxConcurrentCallsGlobal?: number;
  /** Maximum bytes buffered in fallback (non-streaming) STT audio buffer (default 4 MiB). */
  maxFallbackBufferBytes?: number;
  /** Maximum transcript characters forwarded into the case pipeline (default 4000). */
  maxTranscriptChars?: number;
  /** How often to check for live auditor human takeover during an active call (default 1500 ms). */
  takeoverPollMs?: number;
}

export interface VoiceWsServerHandle {
  readonly wss: WebSocketServer;
  activeConnectionCount(): number;
  close(): Promise<void>;
}

const WS_OPEN = 1;
const VOICE_WS_PATH = '/api/voice/ws';

function rejectUpgrade(socket: Duplex, statusCode: number, reason: string): void {
  const statusText =
    statusCode === 401
      ? 'Unauthorized'
      : statusCode === 403
        ? 'Forbidden'
        : statusCode === 429
          ? 'Too Many Requests'
          : 'Not Found';
  socket.write(
    `HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${reason}`,
  );
  socket.destroy();
}

function rejectUpgradeJson(
  socket: Duplex,
  statusCode: number,
  error: { code: string; messageKey: string; detail: string },
): void {
  const statusText =
    statusCode === 401
      ? 'Unauthorized'
      : statusCode === 403
        ? 'Forbidden'
        : statusCode === 429
          ? 'Too Many Requests'
          : 'Bad Request';
  const body = JSON.stringify({ error });
  socket.write(
    `HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
  socket.destroy();
}

function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw || raw.trim().length === 0) return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function sendJson(ws: WebSocket, msg: ServerVoiceMessage): void {
  if (ws.readyState !== WS_OPEN) return;
  ws.send(JSON.stringify(msg));
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

export function attachVoiceWebSocketServer(
  httpServer: UpgradeableHttpServer,
  deps: VoiceWsServerDeps,
): VoiceWsServerHandle {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const activeSockets = new Set<WebSocket>();
  let activeGlobalCount = 0;
  const activeCountByUser = new Map<string, number>();
  const allowMissingOrigin = deps.allowMissingOrigin ?? true;
  const bargeInRmsThreshold = deps.bargeInRmsThreshold ?? 0.035;
  const bargeInFramesRequired = deps.bargeInFramesRequired ?? 3;
  const silenceTimeoutMs = deps.silenceTimeoutMs ?? 1400;
  const idleTimeoutMs = deps.idleTimeoutMs ?? 180_000;
  const maxCallDurationMs =
    deps.maxCallDurationMs ??
    readPositiveIntEnv('VOICE_MAX_CALL_DURATION_MS', DEFAULT_VOICE_MAX_CALL_DURATION_MS);
  const maxConcurrentCallsPerUser =
    deps.maxConcurrentCallsPerUser ??
    readPositiveIntEnv('VOICE_MAX_CONCURRENT_CALLS_PER_USER', DEFAULT_VOICE_MAX_CONCURRENT_PER_USER);
  const maxConcurrentCallsGlobal =
    deps.maxConcurrentCallsGlobal ??
    readPositiveIntEnv('VOICE_MAX_CONCURRENT_CALLS_GLOBAL', DEFAULT_VOICE_MAX_CONCURRENT_GLOBAL);
  const maxFallbackBufferBytes =
    deps.maxFallbackBufferBytes ?? DEFAULT_VOICE_MAX_FALLBACK_BUFFER_BYTES;
  const maxTranscriptChars = deps.maxTranscriptChars ?? DEFAULT_VOICE_MAX_TRANSCRIPT_CHARS;
  const takeoverPollMs = deps.takeoverPollMs ?? 1500;

  httpServer.on('upgrade', (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      rejectUpgrade(socket, 404, 'Not found');
      return;
    }

    if (url.pathname !== VOICE_WS_PATH) {
      // Do not interfere with any non-voice upgrade path
      return;
    }

    // Strict CORS / Origin validation (same policy as HTTP CORS)
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (origin !== deps.webOrigin) {
        deps.logger.warn('voice.ws_origin_rejected', { origin });
        rejectUpgrade(socket, 403, 'Origin not allowed');
        return;
      }
    } else if (!allowMissingOrigin) {
      rejectUpgrade(socket, 403, 'Origin header required');
      return;
    }

    const token = url.searchParams.get('token') ?? '';
    const ticket = deps.sessionStore.consume(token);
    if (!ticket) {
      deps.logger.warn('voice.ws_token_rejected', {});
      rejectUpgrade(socket, 401, 'Invalid or expired voice session token');
      return;
    }

    // Reserve concurrency capacity synchronously before handleUpgrade so concurrent upgrades cannot race past caps
    const userCount = activeCountByUser.get(ticket.userId) ?? 0;
    if (activeGlobalCount >= maxConcurrentCallsGlobal) {
      deps.logger.warn('voice.ws_global_cap_rejected', {
        callSessionId: ticket.callSessionId,
        activeGlobalCount,
        maxConcurrentCallsGlobal,
      });
      void deps.pipeline
        .updateCallSessionStatus({
          callSessionId: ticket.callSessionId,
          organizationId: ticket.organizationId,
          status: 'failed',
          endReason: 'error',
        })
        .catch(() => undefined);
      rejectUpgradeJson(socket, 429, {
        code: 'rate_limited',
        messageKey: 'errors.voice_capacity_exceeded',
        detail: 'Server voice call capacity reached. Please try again later.',
      });
      return;
    }
    if (userCount >= maxConcurrentCallsPerUser) {
      deps.logger.warn('voice.ws_user_cap_rejected', {
        callSessionId: ticket.callSessionId,
        userId: ticket.userId,
        userCount,
        maxConcurrentCallsPerUser,
      });
      void deps.pipeline
        .updateCallSessionStatus({
          callSessionId: ticket.callSessionId,
          organizationId: ticket.organizationId,
          status: 'failed',
          endReason: 'error',
        })
        .catch(() => undefined);
      rejectUpgradeJson(socket, 429, {
        code: 'rate_limited',
        messageKey: 'errors.voice_concurrency_limit',
        detail: `Maximum concurrent voice calls per user (${maxConcurrentCallsPerUser}) reached.`,
      });
      return;
    }

    activeGlobalCount += 1;
    activeCountByUser.set(ticket.userId, userCount + 1);
    let slotReleased = false;
    const releaseSlot = () => {
      if (slotReleased) return;
      slotReleased = true;
      activeGlobalCount = Math.max(0, activeGlobalCount - 1);
      const next = (activeCountByUser.get(ticket.userId) ?? 1) - 1;
      if (next <= 0) {
        activeCountByUser.delete(ticket.userId);
      } else {
        activeCountByUser.set(ticket.userId, next);
      }
    };

    try {
      wss.handleUpgrade(req, socket, head, (ws) => {
        activeSockets.add(ws);
        ws.once('close', () => {
          activeSockets.delete(ws);
          releaseSlot();
        });
        void handleVoiceConnection(ws, ticket).finally(() => {
          activeSockets.delete(ws);
          releaseSlot();
        });
      });
    } catch {
      releaseSlot();
      socket.destroy();
    }
  });

  async function handleVoiceConnection(ws: WebSocket, ticket: VoiceSessionTicket): Promise<void> {
    let closed = false;
    let muted = false;
    let audioOutputMode: 'binary' | 'json' = 'binary';
    let inputSampleRate = 24000;
    let activeLanguage = ticket.language || 'en';
    let lastDeliveredSeq = 0;
    let aiDisclosedInCall = false;

    let activeTtsAbort: AbortController | null = null;
    let activeTtsTurnId: string | null = null;
    let liveStt: LiveSttSession | null = null;
    let liveSttOpening: Promise<LiveSttSession | null> | null = null;
    let bufferedFallbackChunks: Buffer[] = [];
    let bufferedFallbackBytes = 0;
    let fallbackFlushInFlight = false;
    let hasSpeechInCurrentTurn = false;
    let consecutiveBargeInFrames = 0;
    let silenceTimer: NodeJS.Timeout | null = null;
    let idleTimer: NodeJS.Timeout | null = null;
    let maxDurationTimer: NodeJS.Timeout | null = null;
    let takeoverTimer: NodeJS.Timeout | null = null;

    // Serialize utterance turn processing so rapid utterances never race
    let turnQueue: Promise<void> = Promise.resolve();

    const clearSilenceTimer = () => {
      if (silenceTimer) {
        clearTimeout(silenceTimer);
        silenceTimer = null;
      }
    };

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        void terminate('timeout', 'Call ended due to inactivity.');
      }, idleTimeoutMs);
      idleTimer.unref?.();
    };

    const closeLiveStt = () => {
      const current = liveStt;
      liveStt = null;
      liveSttOpening = null;
      if (current) {
        try {
          current.close();
        } catch {
          // ignore
        }
      }
    };

    const interruptTts = (reason: 'barge_in' | 'hangup' | 'takeover') => {
      if (!activeTtsAbort) return;
      const turnId = activeTtsTurnId ?? 'unknown';
      const controller = activeTtsAbort;
      activeTtsAbort = null;
      activeTtsTurnId = null;
      controller.abort();
      if (reason === 'barge_in') {
        sendJson(ws, { type: 'tts_interrupted', turnId, reason });
        sendJson(ws, { type: 'state', status: 'listening' });
      }
    };

    const terminate = async (
      reason: 'hangup' | 'error' | 'takeover' | 'timeout' | 'max_duration',
      message?: string,
    ) => {
      if (closed) return;
      closed = true;
      clearSilenceTimer();
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (maxDurationTimer) {
        clearTimeout(maxDurationTimer);
        maxDurationTimer = null;
      }
      if (takeoverTimer) {
        clearInterval(takeoverTimer);
        takeoverTimer = null;
      }
      bufferedFallbackChunks = [];
      bufferedFallbackBytes = 0;

      interruptTts(reason === 'takeover' ? 'takeover' : 'hangup');
      closeLiveStt();

      if (reason === 'takeover' && message) {
        sendJson(ws, { type: 'takeover', reason: 'human_control', message });
      }
      sendJson(ws, { type: 'ended', reason, ...(message ? { message } : {}) });

      // Persist DB-safe end_reason (`call_sessions.end_reason` CHECK allows hangup|error|takeover|timeout)
      const dbEndReason = reason === 'max_duration' ? 'timeout' : reason;
      try {
        await deps.pipeline.updateCallSessionStatus({
          callSessionId: ticket.callSessionId,
          organizationId: ticket.organizationId,
          status: reason === 'error' ? 'failed' : 'ended',
          endReason: dbEndReason,
        });
      } catch (err) {
        deps.logger.warn('voice.call_session_finalize_failed', {
          callSessionId: ticket.callSessionId,
          error: err instanceof Error ? err.message : String(err),
        });
      }

      if (ws.readyState === WS_OPEN) {
        try {
          const closeCode = reason === 'max_duration' ? VOICE_WS_CLOSE_MAX_DURATION : 1000;
          ws.close(closeCode, reason);
        } catch {
          // ignore
        }
      }
    };

    // Enforce hard maximum call duration from the moment the socket connects
    maxDurationTimer = setTimeout(() => {
      void terminate('max_duration', 'Maximum call duration reached.');
    }, maxCallDurationMs);
    maxDurationTimer.unref?.();

    async function speakText(params: {
      turnId: string;
      text: string;
      language: string;
      messageId?: string | null;
      sttMs?: number;
      pipelineMs?: number;
      turnEndOfSpeechAt?: number;
    }): Promise<{ firstAudioMs: number | null; totalTtsMs: number; interrupted: boolean }> {
      if (closed || !params.text.trim()) {
        return { firstAudioMs: null, totalTtsMs: 0, interrupted: false };
      }

      interruptTts('barge_in');
      const controller = new AbortController();
      activeTtsAbort = controller;
      activeTtsTurnId = params.turnId;
      consecutiveBargeInFrames = 0;

      sendJson(ws, { type: 'state', status: 'speaking' });

      let startedFrameSent = false;
      let firstAudioMs: number | null = null;
      let totalTtsMs = 0;
      let interrupted = false;
      const ttsStart = performance.now();

      try {
        const gen = deps.provider.synthesizeStream(params.text, {
          language: params.language,
          signal: controller.signal,
        });

        while (true) {
          const step = await gen.next();
          if (step.done) {
            firstAudioMs = step.value.firstChunkMs;
            totalTtsMs = step.value.totalMs;
            interrupted = step.value.aborted || controller.signal.aborted;
            break;
          }

          if (closed || controller.signal.aborted) {
            interrupted = true;
            break;
          }

          const chunk = step.value;
          if (!startedFrameSent) {
            startedFrameSent = true;
            if (firstAudioMs === null) {
              firstAudioMs = Math.round(performance.now() - ttsStart);
            }
            sendJson(ws, {
              type: 'tts_start',
              turnId: params.turnId,
              sampleRate: chunk.sampleRate,
              channels: 1,
              encoding: 'pcm_s16le',
              ...(params.messageId !== undefined ? { messageId: params.messageId } : {}),
            });
          }

          if (ws.readyState === WS_OPEN) {
            if (audioOutputMode === 'binary') {
              ws.send(chunk.pcm, { binary: true });
            } else {
              sendJson(ws, {
                type: 'tts_audio',
                turnId: params.turnId,
                data: chunk.pcm.toString('base64'),
                sampleRate: chunk.sampleRate,
              });
            }
          }
        }
      } catch (err) {
        if (controller.signal.aborted) {
          interrupted = true;
        } else {
          deps.logger.error('voice.tts_failed', {
            callSessionId: ticket.callSessionId,
            turnId: params.turnId,
            error: err instanceof Error ? err.message : String(err),
          });
          sendJson(ws, {
            type: 'error',
            code: 'tts_failed',
            message: 'Voice synthesis failed for this reply; transcript is still available in chat.',
            recoverable: true,
          });
        }
      } finally {
        if (activeTtsAbort === controller) {
          activeTtsAbort = null;
          activeTtsTurnId = null;
        }
        if (startedFrameSent && !closed) {
          sendJson(ws, { type: 'tts_end', turnId: params.turnId, interrupted });
        }
        if (!closed && !muted) {
          sendJson(ws, { type: 'state', status: 'listening' });
        }
      }

      if (
        params.sttMs !== undefined &&
        params.pipelineMs !== undefined &&
        !interrupted &&
        !closed
      ) {
        const firstAudibleMs =
          params.turnEndOfSpeechAt !== undefined && firstAudioMs !== null
            ? Math.round(params.sttMs + params.pipelineMs + firstAudioMs)
            : Math.round(params.sttMs + params.pipelineMs + (firstAudioMs ?? totalTtsMs));
        sendJson(ws, {
          type: 'metrics',
          turnId: params.turnId,
          sttMs: params.sttMs,
          pipelineMs: params.pipelineMs,
          ttsFirstAudioMs: firstAudioMs,
          ttsTotalMs: totalTtsMs,
          firstAudibleMs,
        });
      }

      return { firstAudioMs, totalTtsMs, interrupted };
    }

    async function processCompletedUtterance(transcript: string, sttMs: number): Promise<void> {
      const rawClean = transcript.trim();
      if (!rawClean || closed) return;
      const clean =
        rawClean.length > maxTranscriptChars
          ? rawClean.slice(0, maxTranscriptChars).trim()
          : rawClean;
      if (rawClean.length > maxTranscriptChars) {
        deps.logger.warn('voice.transcript_truncated', {
          callSessionId: ticket.callSessionId,
          originalChars: rawClean.length,
          maxTranscriptChars,
        });
      }
      if (!clean) return;

      const turnId = randomUUID();
      const endOfSpeechAt = performance.now();
      sendJson(ws, { type: 'state', status: 'processing' });

      try {
        const result = await deps.pipeline.handleUtterance({
          callSessionId: ticket.callSessionId,
          conversationId: ticket.conversationId,
          organizationId: ticket.organizationId,
          userId: ticket.userId,
          transcript: clean,
          lastDeliveredSeq,
        });

        activeLanguage = result.language || activeLanguage;
        if (result.conciergeMessageSeq !== null) {
          lastDeliveredSeq = Math.max(lastDeliveredSeq, result.conciergeMessageSeq);
        } else {
          lastDeliveredSeq = Math.max(lastDeliveredSeq, result.guestMessageSeq);
        }

        // Emit confirmed guest transcript segment with persisted messageId + caseId
        sendJson(ws, {
          type: 'transcript',
          turnId,
          speaker: 'guest',
          final: true,
          text: clean,
          messageId: result.guestMessageId,
          caseId: result.caseId,
          caseReference: result.caseReference,
          language: activeLanguage,
        });

        if (result.takeover) {
          await terminate('takeover', localizedTakeoverNotice(activeLanguage));
          return;
        }

        if (!result.replyText) {
          if (!closed && !muted) {
            sendJson(ws, { type: 'state', status: 'listening' });
          }
          return;
        }

        const spokenText = prepareConciergeTextForSpeech(result.replyText, {
          aiAlreadyDisclosedInCall: aiDisclosedInCall,
          isSafetyEmergency: result.safetyEmergency,
        });

        sendJson(ws, {
          type: 'transcript',
          turnId,
          speaker: 'concierge',
          final: true,
          text: result.replyText,
          messageId: result.conciergeMessageId,
          caseId: result.caseId,
          caseReference: result.caseReference,
          language: activeLanguage,
          safetyEmergency: result.safetyEmergency,
        });

        await speakText({
          turnId,
          text: spokenText,
          language: activeLanguage,
          messageId: result.conciergeMessageId,
          sttMs,
          pipelineMs: result.pipelineMs,
          turnEndOfSpeechAt: endOfSpeechAt,
        });
      } catch (err) {
        deps.logger.error('voice.utterance_pipeline_failed', {
          callSessionId: ticket.callSessionId,
          turnId,
          error: err instanceof Error ? err.message : String(err),
        });
        sendJson(ws, {
          type: 'error',
          code: 'pipeline_failed',
          message: 'Unable to process your message right now. Please try again or continue in chat.',
          recoverable: true,
        });
        if (!closed && !muted) {
          sendJson(ws, { type: 'state', status: 'listening' });
        }
      }
    }

    function enqueueUtterance(transcript: string, sttMs: number): void {
      turnQueue = turnQueue
        .then(() => processCompletedUtterance(transcript, sttMs))
        .catch((err) => {
          deps.logger.error('voice.turn_queue_error', {
            callSessionId: ticket.callSessionId,
            error: err instanceof Error ? err.message : String(err),
          });
        });
    }

    async function ensureLiveStt(): Promise<LiveSttSession | null> {
      if (closed || !deps.provider.openLiveStt) return null;
      if (liveStt) return liveStt;
      if (liveSttOpening) return liveSttOpening;

      liveSttOpening = deps.provider
        .openLiveStt(
          { language: activeLanguage, sampleRate: inputSampleRate },
          {
            onPartialText: (_delta, accumulated) => {
              if (closed || muted) return;
              hasSpeechInCurrentTurn = true;
              sendJson(ws, {
                type: 'transcript',
                turnId: 'live',
                speaker: 'guest',
                final: false,
                text: accumulated.slice(0, maxTranscriptChars),
                language: activeLanguage,
              });
            },
            onSpeechEnd: (transcript, meta) => {
              clearSilenceTimer();
              hasSpeechInCurrentTurn = false;
              enqueueUtterance(transcript, meta.sttMs);
            },
            onError: (err) => {
              deps.logger.warn('voice.live_stt_error', {
                callSessionId: ticket.callSessionId,
                error: err.message,
              });
              closeLiveStt();
            },
          },
        )
        .then((session) => {
          if (closed) {
            session.close();
            return null;
          }
          liveStt = session;
          return session;
        })
        .catch((err) => {
          deps.logger.warn('voice.live_stt_open_failed', {
            callSessionId: ticket.callSessionId,
            error: err instanceof Error ? err.message : String(err),
          });
          liveSttOpening = null;
          return null;
        });

      return liveSttOpening;
    }

    async function flushCurrentSpeech(): Promise<void> {
      clearSilenceTimer();
      hasSpeechInCurrentTurn = false;

      if (liveStt) {
        const session = liveStt;
        liveStt = null;
        liveSttOpening = null;
        try {
          const { transcript, sttMs } = await session.flush();
          if (transcript.trim().length > 0) {
            enqueueUtterance(transcript, sttMs);
          }
        } catch (err) {
          deps.logger.warn('voice.stt_flush_failed', {
            callSessionId: ticket.callSessionId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      if (bufferedFallbackChunks.length > 0 && !fallbackFlushInFlight) {
        const combined = Buffer.concat(bufferedFallbackChunks);
        bufferedFallbackChunks = [];
        bufferedFallbackBytes = 0;
        fallbackFlushInFlight = true;
        try {
          const res = await deps.provider.transcribe(combined, {
            language: activeLanguage,
            sampleRate: inputSampleRate,
          });
          if (res.text.trim().length > 0) {
            enqueueUtterance(res.text, res.tailLatencyMs);
          }
        } catch (err) {
          deps.logger.warn('voice.stt_buffered_failed', {
            callSessionId: ticket.callSessionId,
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          fallbackFlushInFlight = false;
        }
      }
    }

    function handleIncomingAudio(pcm: Buffer, chunkSampleRate: number): void {
      if (closed || muted || pcm.length === 0) return;
      resetIdleTimer();

      const rms = computeRmsEnergy(pcm);

      // Server-side barge-in: sustained guest speech interrupts active Concierge playback
      if (activeTtsAbort) {
        if (rms >= bargeInRmsThreshold) {
          consecutiveBargeInFrames += 1;
          if (consecutiveBargeInFrames >= bargeInFramesRequired) {
            consecutiveBargeInFrames = 0;
            interruptTts('barge_in');
          }
        } else {
          consecutiveBargeInFrames = 0;
        }
      }

      if (rms >= bargeInRmsThreshold) {
        hasSpeechInCurrentTurn = true;
        clearSilenceTimer();
      } else if (hasSpeechInCurrentTurn && !silenceTimer) {
        silenceTimer = setTimeout(() => {
          void flushCurrentSpeech();
        }, silenceTimeoutMs);
        silenceTimer.unref?.();
      }

      if (deps.provider.openLiveStt) {
        if (liveStt) {
          liveStt.sendAudio(pcm, chunkSampleRate);
        } else {
          void ensureLiveStt().then((session) => {
            if (session && !closed && !muted) {
              session.sendAudio(pcm, chunkSampleRate);
            }
          });
        }
      } else {
        if (bufferedFallbackBytes + pcm.length > maxFallbackBufferBytes) {
          const remaining = Math.max(0, maxFallbackBufferBytes - bufferedFallbackBytes);
          if (remaining > 0) {
            bufferedFallbackChunks.push(pcm.subarray(0, remaining));
            bufferedFallbackBytes += remaining;
          }
          sendJson(ws, {
            type: 'error',
            code: 'audio_buffer_limit',
            message: 'Audio buffer limit reached for this turn.',
            recoverable: true,
          });
          if (!fallbackFlushInFlight) {
            void flushCurrentSpeech();
          } else {
            bufferedFallbackChunks = [];
            bufferedFallbackBytes = 0;
          }
        } else {
          bufferedFallbackChunks.push(pcm);
          bufferedFallbackBytes += pcm.length;
        }
      }
    }

    // Wire socket handlers BEFORE async call-start work so no early frames are missed.
    // Idle timer is reset ONLY on incoming audio frames (not ping/control frames).
    ws.on('message', (raw, isBinary) => {
      if (closed) return;

      if (isBinary) {
        handleIncomingAudio(rawDataToBuffer(raw), inputSampleRate);
        return;
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawDataToBuffer(raw).toString('utf8'));
      } catch {
        sendJson(ws, {
          type: 'error',
          code: 'invalid_json',
          message: 'Control frames must be valid JSON.',
          recoverable: true,
        });
        return;
      }

      const parsed = ClientVoiceControlMessage.safeParse(parsedJson);
      if (!parsed.success) {
        sendJson(ws, {
          type: 'error',
          code: 'invalid_message',
          message: 'Unrecognized voice control message.',
          recoverable: true,
        });
        return;
      }

      const msg = parsed.data;
      switch (msg.type) {
        case 'audio': {
          const buf = Buffer.from(msg.data, 'base64');
          handleIncomingAudio(buf, msg.sampleRate ?? inputSampleRate);
          break;
        }
        case 'end_of_speech': {
          void flushCurrentSpeech();
          break;
        }
        case 'mute': {
          muted = msg.muted;
          if (muted) {
            clearSilenceTimer();
            consecutiveBargeInFrames = 0;
          }
          sendJson(ws, { type: 'state', status: muted ? 'muted' : 'active' });
          void deps.pipeline
            .updateCallSessionStatus({
              callSessionId: ticket.callSessionId,
              organizationId: ticket.organizationId,
              status: muted ? 'muted' : 'active',
            })
            .catch(() => undefined);
          break;
        }
        case 'barge_in': {
          interruptTts('barge_in');
          break;
        }
        case 'config': {
          if (msg.audioOutputMode) audioOutputMode = msg.audioOutputMode;
          if (msg.inputSampleRate) inputSampleRate = msg.inputSampleRate;
          if (msg.language) activeLanguage = msg.language.toLowerCase().slice(0, 2);
          break;
        }
        case 'ping': {
          sendJson(ws, { type: 'pong' });
          break;
        }
        case 'hangup': {
          void terminate('hangup');
          break;
        }
      }
    });

    ws.on('close', () => {
      void terminate('hangup');
    });

    ws.on('error', (err) => {
      deps.logger.warn('voice.ws_client_error', {
        callSessionId: ticket.callSessionId,
        error: err.message,
      });
      void terminate('error');
    });

    // Boot call session: mark active, emit ready, watch for human takeover, speak AI disclosure once
    try {
      await deps.pipeline.updateCallSessionStatus({
        callSessionId: ticket.callSessionId,
        organizationId: ticket.organizationId,
        status: 'active',
      });

      const callCtx = await deps.pipeline.prepareCallStart({
        callSessionId: ticket.callSessionId,
        conversationId: ticket.conversationId,
        organizationId: ticket.organizationId,
        userId: ticket.userId,
        languageHint: ticket.language,
      });
      activeLanguage = callCtx.language;
      lastDeliveredSeq = callCtx.openingMessageSeq;

      resetIdleTimer();

      sendJson(ws, {
        type: 'ready',
        callSessionId: ticket.callSessionId,
        conversationId: ticket.conversationId,
        provider: deps.provider.name,
        language: activeLanguage,
        inputAudio: { encoding: 'pcm_s16le', sampleRate: 24000, channels: 1 },
        outputAudio: { encoding: 'pcm_s16le', sampleRate: 48000, channels: 1 },
        audioOutputMode,
      });

      if (callCtx.isUnderHumanTakeover) {
        // Still inform guest honestly (and allow them to speak an emergency if needed, or cut to chat)
        sendJson(ws, {
          type: 'takeover',
          reason: 'human_control',
          message: callCtx.openingDisclosureText,
        });
      } else {
        // Speak mandatory EU AI Act Art. 50 disclosure ONCE at start of call
        aiDisclosedInCall = true;
        const greetingTurnId = `greeting:${ticket.callSessionId}`;
        sendJson(ws, {
          type: 'transcript',
          turnId: greetingTurnId,
          speaker: 'concierge',
          final: true,
          text: callCtx.openingDisclosureText,
          messageId: callCtx.openingMessageId,
          language: activeLanguage,
        });
        await speakText({
          turnId: greetingTurnId,
          text: callCtx.openingDisclosureText,
          language: activeLanguage,
          messageId: callCtx.openingMessageId,
        });
      }

      // Background watcher for live auditor takeover during the call (AC16 / WP-B9)
      if (!closed && !callCtx.isUnderHumanTakeover) {
        takeoverTimer = setInterval(() => {
          if (closed) return;
          void deps.pipeline
            .isConversationUnderTakeover({
              conversationId: ticket.conversationId,
              organizationId: ticket.organizationId,
            })
            .then((takenOver) => {
              if (takenOver && !closed) {
                void terminate('takeover', localizedTakeoverNotice(activeLanguage));
              }
            })
            .catch(() => undefined);
        }, takeoverPollMs);
        takeoverTimer.unref?.();
      }
    } catch (err) {
      deps.logger.error('voice.call_start_failed', {
        callSessionId: ticket.callSessionId,
        error: err instanceof Error ? err.message : String(err),
      });
      await terminate('error', 'Failed to initialize voice session.');
    }
  }

  return {
    wss,
    activeConnectionCount: () => activeSockets.size,
    async close() {
      for (const ws of activeSockets) {
        try {
          ws.close(1001, 'server_shutdown');
        } catch {
          // ignore
        }
      }
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    },
  };
}
