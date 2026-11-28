import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { TRANSITION_ENTER, TRANSITION_INSTANT } from '../../../components/ui/motion';
import { useI18n } from '../../../i18n';
import { ApiClientError, type ApiClient } from '../../../lib/api-client';
import { cn } from '../../../lib/cn';
import { InfoIcon, MicIcon, MicOffIcon, PauseIcon, PhoneIcon, PhoneOffIcon } from '../intake/CategoryIcon';

const CALL_STATE = {
  IDLE: 'idle',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  ERROR: 'error',
} as const;

type CallState = (typeof CALL_STATE)[keyof typeof CALL_STATE];

const WAVE_HEIGHTS = [10, 22, 16, 26, 14, 24, 9, 20, 25, 15, 18, 24, 11, 21, 13, 26, 12, 19] as const;

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export interface BrowserCallBarProps {
  readonly api: ApiClient;
  readonly conversationId: string;
  readonly onClose: () => void;
}

/**
 * Sleek night-blue Browser Call Bar docked at the top of the conversation panel (DESIGN.md › Call bar).
 * Microphone permission is requested ONLY after an explicit guest tap; failure stays in the same
 * case chat without faking a connection.
 */
export function BrowserCallBar({ api, conversationId, onClose }: BrowserCallBarProps) {
  const { t, tDynamic } = useI18n();
  const reduceMotion = useReducedMotion();
  const [callState, setCallState] = useState<CallState>(CALL_STATE.IDLE);
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const stopMedia = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
  };

  useEffect(() => {
    return () => stopMedia();
  }, []);

  useEffect(() => {
    if (callState !== CALL_STATE.CONNECTED) return;
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [callState]);

  const startCall = async () => {
    stopMedia();
    setCallState(CALL_STATE.CONNECTING);
    setErrorKey(null);
    setElapsedSec(0);
    setMuted(false);
    setPaused(false);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await api.createVoiceSession(conversationId, controller.signal);
      if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (controller.signal.aborted) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        streamRef.current = stream;
      }
      setCallState(CALL_STATE.CONNECTED);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      stopMedia();
      setErrorKey(err instanceof ApiClientError ? err.messageKey : 'errors.upstream_failed');
      setCallState(CALL_STATE.ERROR);
    }
  };

  const toggleMute = () => {
    setMuted((prev) => {
      const next = !prev;
      if (streamRef.current) {
        for (const track of streamRef.current.getAudioTracks()) track.enabled = !next;
      }
      return next;
    });
  };

  const hangUp = () => {
    stopMedia();
    setCallState(CALL_STATE.IDLE);
    onClose();
  };

  const waveActive = callState === CALL_STATE.CONNECTED && !muted && !paused && !reduceMotion;

  return (
    <motion.div
      data-browser-call-bar
      data-call-state={callState}
      initial={reduceMotion ? false : { opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduceMotion ? TRANSITION_INSTANT : TRANSITION_ENTER}
      className="border-b-2 border-board-border bg-board px-4 py-4 text-board-text sm:px-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className={cn(
              'size-2.5 shrink-0 rounded-full',
              callState === CALL_STATE.CONNECTED
                ? 'bg-success'
                : callState === CALL_STATE.CONNECTING
                  ? 'bg-signal'
                  : 'border border-board-border bg-board-high',
            )}
          />
          <span className="font-board text-base font-bold tracking-[0.08em] text-board-text uppercase">
            {callState === CALL_STATE.CONNECTED
              ? t('audit.event.call.started')
              : callState === CALL_STATE.CONNECTING
                ? t('feed.status.connecting')
                : t('guest.intake.channel_call')}
          </span>
        </div>

        {callState === CALL_STATE.CONNECTED && (
          <span className="rounded-xs border border-signal/30 bg-board-raised px-2.5 py-0.5 font-code text-sm font-semibold text-signal tabular-nums">
            {formatElapsed(elapsedSec)}
          </span>
        )}
      </div>

      {callState === CALL_STATE.IDLE && (
        <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-start gap-2 text-xs leading-relaxed text-board-text-muted sm:text-sm">
            <InfoIcon className="mt-0.5 size-4 shrink-0 text-signal" />
            <span>{t('guest.intake.channel_call_hint')}</span>
          </p>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void startCall()}
              className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-pill bg-signal px-5 text-sm font-bold text-on-signal transition-transform duration-[120ms] hover:opacity-95 active:scale-[.98] motion-reduce:transition-none motion-reduce:active:scale-100 sm:flex-initial"
            >
              <PhoneIcon className="size-4" />
              <span>{t('guest.intake.channel_call')}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-12 items-center justify-center rounded-pill border border-board-border bg-board-raised px-4 text-sm font-bold text-board-text-muted transition-colors duration-[180ms] hover:bg-board-high hover:text-board-text motion-reduce:transition-none"
            >
              {t('guest.human.cancel')}
            </button>
          </div>
        </div>
      )}

      {callState === CALL_STATE.CONNECTING && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-md bg-board-raised px-3.5 py-3">
          <div className="flex h-6 items-center gap-1" aria-hidden="true">
            {WAVE_HEIGHTS.slice(0, 12).map((height, index) => (
              <span
                // Static preview bars derived from constant tuple.
                // eslint-disable-next-line react/no-array-index-key
                key={index}
                className="w-[3px] rounded-xs bg-signal/55"
                style={{ height: `${Math.max(6, Math.round(height * 0.55))}px` }}
              />
            ))}
          </div>
          <button
            type="button"
            onClick={hangUp}
            className="inline-flex min-h-11 items-center justify-center rounded-pill border border-board-border bg-board-high px-4 text-xs font-bold text-board-text uppercase"
          >
            {t('guest.human.cancel')}
          </button>
        </div>
      )}

      {callState === CALL_STATE.ERROR && (
        <div role="alert" className="mt-3 flex flex-col gap-3 rounded-md border border-board-border bg-board-raised p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-board-text">{tDynamic(errorKey ?? 'errors.upstream_failed')}</p>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void startCall()}
              className="inline-flex min-h-11 items-center justify-center rounded-pill bg-signal px-4 text-xs font-bold text-on-signal uppercase"
            >
              {t('guest.portal.retry')}
            </button>
            <button
              type="button"
              onClick={hangUp}
              className="inline-flex min-h-11 items-center justify-center rounded-pill border border-board-border bg-board-high px-4 text-xs font-bold text-board-text uppercase"
            >
              {t('guest.human.cancel')}
            </button>
          </div>
        </div>
      )}

      {callState === CALL_STATE.CONNECTED && (
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex h-8 flex-1 items-center gap-1 rounded-md bg-board-raised px-3" aria-hidden="true">
              {WAVE_HEIGHTS.map((height, index) => (
                <span
                  // Deterministic waveform bars from constant tuple.
                  // eslint-disable-next-line react/no-array-index-key
                  key={index}
                  className={cn(
                    'w-[3px] rounded-xs bg-signal transition-opacity duration-[180ms] motion-reduce:transition-none',
                    waveActive ? 'animate-pulse opacity-90' : 'opacity-45',
                  )}
                  style={{ height: `${muted || paused ? 6 : height}px` }}
                />
              ))}
            </div>

            <div className="grid grid-cols-3 gap-2 sm:flex sm:items-center">
              <button
                type="button"
                aria-pressed={muted}
                onClick={toggleMute}
                className={cn(
                  'inline-flex min-h-12 items-center justify-center gap-1.5 rounded-pill border px-3.5 font-board text-sm font-bold tracking-[0.06em] uppercase transition-colors duration-[180ms] motion-reduce:transition-none',
                  muted
                    ? 'border-signal bg-board-high text-signal'
                    : 'border-board-border bg-board-raised text-board-text hover:bg-board-high',
                )}
              >
                {muted ? <MicOffIcon className="size-4" /> : <MicIcon className="size-4" />}
                <span className="truncate">{t('guest.chat.via_voice')}</span>
              </button>

              <button
                type="button"
                aria-pressed={paused}
                onClick={() => setPaused((p) => !p)}
                className={cn(
                  'inline-flex min-h-12 items-center justify-center gap-1.5 rounded-pill border px-3.5 font-board text-sm font-bold tracking-[0.06em] uppercase transition-colors duration-[180ms] motion-reduce:transition-none',
                  paused
                    ? 'border-signal bg-board-high text-signal'
                    : 'border-board-border bg-board-raised text-signal hover:bg-board-high',
                )}
              >
                <PauseIcon className="size-4" />
                <span className="truncate">{t('agents.status.waiting')}</span>
              </button>

              <button
                type="button"
                onClick={hangUp}
                className="inline-flex min-h-12 items-center justify-center gap-1.5 rounded-pill bg-board-text px-4 font-board text-sm font-bold tracking-[0.06em] text-board uppercase shadow-raised transition-transform duration-[120ms] hover:opacity-95 active:scale-[.98] motion-reduce:transition-none motion-reduce:active:scale-100"
              >
                <PhoneOffIcon className="size-4" />
                <span className="truncate">{t('guest.human.cancel')}</span>
              </button>
            </div>
          </div>

          <p className="flex items-center gap-1.5 text-xs text-board-text-muted">
            <InfoIcon className="size-3.5 shrink-0 text-signal" />
            <span>{t('guest.intake.channel_call_hint')}</span>
          </p>
        </div>
      )}
    </motion.div>
  );
}
