import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { ApiClient } from '../../../lib/api-client';
import {
  VOICE_INPUT_SAMPLE_RATE,
  VOICE_OUTPUT_SAMPLE_RATE,
  base64ToArrayBuffer,
  decodeServerVoiceMessage,
  encodeClientVoiceMessage,
} from '../../../lib/voice-types';
import {
  CALL_ERROR_KIND,
  CALL_PHASE,
  INITIAL_CALL_STATE,
  callReducer,
  classifyApiCallError,
  classifyMediaError,
  shouldTickElapsed,
  type CallState,
  type LiveTranscriptEntry,
} from './call-model';
import {
  AudioCaptureController,
  PcmPlaybackQueue,
  isVoiceBrowserSupported,
} from './voice-audio';

const KEEPALIVE_PING_MS = 25_000;
const RECONNECT_BASE_DELAY_MS = 1_000;

export interface UseVoiceCallOptions {
  readonly api: ApiClient;
  readonly conversationId: string;
  readonly language: string;
  readonly onLiveTranscriptChange?: (entries: readonly LiveTranscriptEntry[]) => void;
  readonly onFinalTranscript?: () => void;
}

export interface UseVoiceCallResult {
  readonly state: CallState;
  readonly micLevel: number;
  readonly startCall: () => Promise<void>;
  readonly toggleMute: () => void;
  readonly interrupt: () => void;
  readonly hangUp: () => void;
  readonly reset: () => void;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === 'AbortError'
    : err instanceof Error && err.name === 'AbortError';
}

/**
 * Orchestrates a real browser voice call over the authenticated WebSocket proxy:
 * - Requests microphone permission ONLY when `startCall()` is explicitly invoked (AC28).
 * - Acquires a fresh single-use ticket from `api.createVoiceSession()` on start and on each reconnect.
 * - Streams 24 kHz mono PCM s16le uplink and plays 48 kHz PCM s16le downlink with instant barge-in.
 */
export function useVoiceCall({
  api,
  conversationId,
  language,
  onLiveTranscriptChange,
  onFinalTranscript,
}: UseVoiceCallOptions): UseVoiceCallResult {
  const [state, dispatch] = useReducer(callReducer, INITIAL_CALL_STATE);
  const [micLevel, setMicLevel] = useState(0);

  const stateRef = useRef<CallState>(state);
  stateRef.current = state;

  const languageRef = useRef(language);
  languageRef.current = language;

  const onLiveTranscriptChangeRef = useRef(onLiveTranscriptChange);
  onLiveTranscriptChangeRef.current = onLiveTranscriptChange;

  const onFinalTranscriptRef = useRef(onFinalTranscript);
  onFinalTranscriptRef.current = onFinalTranscript;

  const wsRef = useRef<WebSocket | null>(null);
  const captureRef = useRef<AudioCaptureController | null>(null);
  const playbackRef = useRef<PcmPlaybackQueue | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const intentionalCloseRef = useRef(false);
  const acceptingAudioRef = useRef(false);
  const outputSampleRateRef = useRef<number>(VOICE_OUTPUT_SAMPLE_RATE);

  const clearPingTimer = useCallback(() => {
    if (pingTimerRef.current !== null) {
      window.clearInterval(pingTimerRef.current);
      pingTimerRef.current = null;
    }
  }, []);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const closeSocket = useCallback(
    (sendHangup: boolean) => {
      clearPingTimer();
      const ws = wsRef.current;
      wsRef.current = null;
      if (!ws) return;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        if (sendHangup && ws.readyState === WebSocket.OPEN) {
          ws.send(encodeClientVoiceMessage({ type: 'hangup' }));
        }
        if (
          ws.readyState === WebSocket.OPEN ||
          ws.readyState === WebSocket.CONNECTING
        ) {
          ws.close(1000, sendHangup ? 'hangup' : 'client_close');
        }
      } catch {
        // Ignore close races.
      }
    },
    [clearPingTimer],
  );

  const teardownAll = useCallback(
    (sendHangup: boolean) => {
      intentionalCloseRef.current = true;
      acceptingAudioRef.current = false;
      clearReconnectTimer();
      abortRef.current?.abort();
      abortRef.current = null;
      closeSocket(sendHangup);

      const capture = captureRef.current;
      captureRef.current = null;
      if (capture) {
        void capture.stop();
      }

      const playback = playbackRef.current;
      playbackRef.current = null;
      if (playback) {
        void playback.close();
      }

      setMicLevel(0);
    },
    [clearReconnectTimer, closeSocket],
  );

  const ensureCaptureRunning = useCallback(async () => {
    if (captureRef.current?.isRunning()) {
      captureRef.current.setMuted(stateRef.current.muted);
      return;
    }
    const controller = new AudioCaptureController({
      targetSampleRate: VOICE_INPUT_SAMPLE_RATE,
      chunkDurationMs: 80,
      onAudioChunk: (pcmBuffer, rmsLevel) => {
        setMicLevel(rmsLevel);
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(pcmBuffer);
        }
      },
    });
    controller.setMuted(stateRef.current.muted);
    captureRef.current = controller;
    await controller.start();
  }, []);

  const openSession = useCallback(
    async (isReconnect: boolean) => {
      clearReconnectTimer();
      closeSocket(false);
      abortRef.current?.abort();

      const abortController = new AbortController();
      abortRef.current = abortController;
      intentionalCloseRef.current = false;
      acceptingAudioRef.current = false;

      if (!isReconnect) {
        if (!playbackRef.current) {
          playbackRef.current = new PcmPlaybackQueue();
        }
        playbackRef.current.ensureReady(VOICE_OUTPUT_SAMPLE_RATE);
        dispatch({ type: 'start_connecting', isReconnect: false });
      } else {
        dispatch({ type: 'start_connecting', isReconnect: true });
      }

      // 1. Obtain a fresh single-use WebSocket ticket from the backend.
      let session: Awaited<ReturnType<ApiClient['createVoiceSession']>>;
      try {
        session = await api.createVoiceSession(conversationId, abortController.signal);
      } catch (err) {
        if (abortController.signal.aborted || isAbortError(err)) return;
        const kind = classifyApiCallError(err);
        if (isReconnect && kind !== CALL_ERROR_KIND.VOICE_NOT_CONFIGURED) {
          dispatch({ type: 'ws_dropped' });
          return;
        }
        teardownAll(false);
        dispatch({
          type: 'fail',
          errorKind: kind,
          detail: err instanceof Error ? err.message : null,
        });
        return;
      }

      if (abortController.signal.aborted) return;

      // 2. Verify browser audio/WS capability & acquire microphone AFTER explicit Start call.
      if (!isVoiceBrowserSupported()) {
        teardownAll(false);
        dispatch({ type: 'fail', errorKind: CALL_ERROR_KIND.UNSUPPORTED_BROWSER });
        return;
      }

      try {
        await ensureCaptureRunning();
      } catch (err) {
        if (abortController.signal.aborted) return;
        teardownAll(false);
        dispatch({
          type: 'fail',
          errorKind: classifyMediaError(err),
          detail: err instanceof Error ? err.message : null,
        });
        return;
      }

      if (abortController.signal.aborted) return;

      // 3. Connect WebSocket to the backend voice proxy.
      let ws: WebSocket;
      try {
        ws = new WebSocket(session.websocketUrl);
      } catch (err) {
        if (isReconnect) {
          dispatch({ type: 'ws_dropped' });
          return;
        }
        teardownAll(false);
        dispatch({
          type: 'fail',
          errorKind: CALL_ERROR_KIND.CONNECTION_LOST,
          detail: err instanceof Error ? err.message : null,
        });
        return;
      }

      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onopen = () => {
        if (wsRef.current !== ws) return;
        try {
          ws.send(
            encodeClientVoiceMessage({
              type: 'config',
              audioOutputMode: 'binary',
              inputSampleRate: VOICE_INPUT_SAMPLE_RATE,
              language: languageRef.current,
            }),
          );
          if (stateRef.current.muted) {
            ws.send(encodeClientVoiceMessage({ type: 'mute', muted: true }));
          }
        } catch {
          // Socket closed immediately; onclose handles recovery.
        }

        clearPingTimer();
        pingTimerRef.current = window.setInterval(() => {
          if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
            ws.send(encodeClientVoiceMessage({ type: 'ping' }));
          }
        }, KEEPALIVE_PING_MS);
      };

      ws.onmessage = (event: MessageEvent<unknown>) => {
        if (wsRef.current !== ws) return;

        if (event.data instanceof ArrayBuffer) {
          if (
            acceptingAudioRef.current &&
            stateRef.current.phase !== CALL_PHASE.ENDED &&
            stateRef.current.phase !== CALL_PHASE.ON_HOLD
          ) {
            playbackRef.current?.enqueue(event.data, outputSampleRateRef.current);
          }
          return;
        }

        if (typeof event.data !== 'string') return;
        const message = decodeServerVoiceMessage(event.data);
        if (!message) return;

        switch (message.type) {
          case 'ready':
            outputSampleRateRef.current = message.outputAudio.sampleRate;
            break;
          case 'tts_start':
            outputSampleRateRef.current = message.sampleRate;
            acceptingAudioRef.current = true;
            break;
          case 'tts_audio':
            if (acceptingAudioRef.current) {
              playbackRef.current?.enqueue(
                base64ToArrayBuffer(message.data),
                message.sampleRate,
              );
            }
            break;
          case 'tts_interrupted':
            acceptingAudioRef.current = false;
            playbackRef.current?.stopAll();
            break;
          case 'tts_end':
            acceptingAudioRef.current = false;
            if (message.interrupted) {
              playbackRef.current?.stopAll();
            }
            break;
          case 'takeover':
            intentionalCloseRef.current = true;
            acceptingAudioRef.current = false;
            playbackRef.current?.stopAll();
            if (captureRef.current) {
              const cap = captureRef.current;
              captureRef.current = null;
              void cap.stop();
            }
            setMicLevel(0);
            break;
          case 'ended':
            intentionalCloseRef.current = true;
            acceptingAudioRef.current = false;
            playbackRef.current?.stopAll();
            if (captureRef.current) {
              const cap = captureRef.current;
              captureRef.current = null;
              void cap.stop();
            }
            setMicLevel(0);
            break;
          case 'transcript':
            if (message.final) {
              onFinalTranscriptRef.current?.();
            }
            break;
          case 'error':
            if (!message.recoverable) {
              intentionalCloseRef.current = true;
              acceptingAudioRef.current = false;
              playbackRef.current?.stopAll();
              if (captureRef.current) {
                const cap = captureRef.current;
                captureRef.current = null;
                void cap.stop();
              }
              setMicLevel(0);
            }
            break;
          case 'state':
          case 'metrics':
          case 'pong':
            break;
        }

        dispatch({
          type: 'server_message',
          message,
          receivedAt: new Date().toISOString(),
        });
      };

      ws.onerror = () => {
        // Browser always fires `onclose` after `onerror`; let `onclose` drive reconnect/error.
      };

      ws.onclose = () => {
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        clearPingTimer();
        acceptingAudioRef.current = false;
        playbackRef.current?.stopAll();

        if (intentionalCloseRef.current) {
          return;
        }
        dispatch({ type: 'ws_dropped' });
      };
    },
    [
      api,
      clearPingTimer,
      clearReconnectTimer,
      closeSocket,
      conversationId,
      ensureCaptureRunning,
      teardownAll,
    ],
  );

  // Automatic exponential-backoff reconnection (1s, 2s, 4s) requesting a fresh single-use ticket.
  useEffect(() => {
    if (state.phase !== CALL_PHASE.RECONNECTING || state.reconnectAttempt <= 0) {
      return;
    }
    const delayMs = RECONNECT_BASE_DELAY_MS * 2 ** (state.reconnectAttempt - 1);
    const timer = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      void openSession(true);
    }, delayMs);
    reconnectTimerRef.current = timer;

    return () => {
      window.clearTimeout(timer);
      if (reconnectTimerRef.current === timer) {
        reconnectTimerRef.current = null;
      }
    };
  }, [openSession, state.phase, state.reconnectAttempt]);

  // Stop capture if reconnect attempts were exhausted into error.
  useEffect(() => {
    if (state.phase === CALL_PHASE.ERROR && captureRef.current) {
      const cap = captureRef.current;
      captureRef.current = null;
      void cap.stop();
      setMicLevel(0);
    }
  }, [state.phase]);

  // Elapsed call duration ticker.
  const tickActive = shouldTickElapsed(state.phase);
  useEffect(() => {
    if (!tickActive) return;
    const timer = window.setInterval(() => {
      dispatch({ type: 'tick_elapsed' });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [tickActive]);

  // Notify parent when live transcript entries update.
  useEffect(() => {
    onLiveTranscriptChangeRef.current?.(state.liveEntries);
  }, [state.liveEntries]);

  // Full cleanup on unmount.
  useEffect(() => {
    return () => {
      teardownAll(true);
    };
  }, [teardownAll]);

  const startCall = useCallback(async () => {
    await openSession(false);
  }, [openSession]);

  const toggleMute = useCallback(() => {
    const nextMuted = !stateRef.current.muted;
    captureRef.current?.setMuted(nextMuted);
    if (nextMuted) {
      setMicLevel(0);
    }
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(encodeClientVoiceMessage({ type: 'mute', muted: nextMuted }));
    }
    dispatch({ type: 'toggle_mute', muted: nextMuted });
  }, []);

  const interrupt = useCallback(() => {
    acceptingAudioRef.current = false;
    playbackRef.current?.stopAll();
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(encodeClientVoiceMessage({ type: 'barge_in' }));
    }
    dispatch({ type: 'barge_in' });
  }, []);

  const hangUp = useCallback(() => {
    teardownAll(true);
    dispatch({ type: 'hangup' });
  }, [teardownAll]);

  const reset = useCallback(() => {
    teardownAll(true);
    dispatch({ type: 'reset_pre_call' });
  }, [teardownAll]);

  return {
    state,
    micLevel,
    startCall,
    toggleMute,
    interrupt,
    hangUp,
    reset,
  };
}
