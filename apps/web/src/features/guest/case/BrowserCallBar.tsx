import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { TRANSITION_ENTER, TRANSITION_INSTANT } from '../../../components/ui/motion';
import { useI18n } from '../../../i18n';
import { ApiClientError, type ApiClient } from '../../../lib/api-client';
import { cn } from '../../../lib/cn';
import { HeadphonesIcon, InfoIcon, MicIcon, MicOffIcon, PauseIcon, PhoneIcon, PhoneOffIcon } from '../intake/CategoryIcon';

const CALL_STATE = {
  IDLE: 'idle',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  ERROR: 'error',
} as const;

type CallState = (typeof CALL_STATE)[keyof typeof CALL_STATE];

const WAVE_HEIGHTS = [10, 20, 14, 24, 12, 22, 9, 18, 24, 14, 17, 22, 10, 19, 12, 24, 11, 18] as const;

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
 * Architectural frosted-obsidian audio call capsule docked at the top of the Concierge chat.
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
      className={cn(
        'mx-3 mt-3 rounded-2xl border border-current/15 px-4 py-3.5 shadow-lift backdrop-blur-xl sm:mx-4 sm:mt-4 sm:px-5',
        'bg-human/95 text-on-human',
        '[[data-theme="dark"]_&]:bg-board-high/95 [[data-theme="dark"]_&]:text-board-text',
        'dark:[:root:not([data-theme])_&]:bg-board-high/95 dark:[:root:not([data-theme])_&]:text-board-text',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-current/12"
          >
            <HeadphonesIcon className="size-3.5" />
          </span>
          <span className="relative flex size-2 shrink-0" aria-hidden="true">
            {callState === CALL_STATE.CONNECTED && !reduceMotion && (
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
            )}
            <span
              className={cn(
                'relative inline-flex size-2 rounded-full',
                callState === CALL_STATE.CONNECTED
                  ? 'bg-success'
                  : callState === CALL_STATE.CONNECTING
                    ? 'bg-accent'
                    : 'bg-current/35',
              )}
            />
          </span>
          <span className="text-[14.5px] font-semibold tracking-[-0.015em]">
            {callState === CALL_STATE.CONNECTED
              ? t('audit.event.call.started')
              : callState === CALL_STATE.CONNECTING
                ? t('feed.status.connecting')
                : t('guest.intake.channel_call')}
          </span>
        </div>

        {callState === CALL_STATE.CONNECTED && (
          <span className="rounded-full border border-current/15 bg-current/10 px-3 py-0.5 font-code text-xs font-semibold tabular-nums">
            {formatElapsed(elapsedSec)}
          </span>
        )}
      </div>

      {callState === CALL_STATE.IDLE && (
        <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-start gap-2 text-xs leading-relaxed text-current/75 sm:text-[13px]">
            <InfoIcon className="mt-0.5 size-4 shrink-0 text-current/70" />
            <span>{t('guest.intake.channel_call_hint')}</span>
          </p>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void startCall()}
              className="inline-flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-accent px-4.5 text-sm font-semibold text-on-accent shadow-xs transition-[background-color,transform] duration-150 ease-standard hover:bg-accent-hover active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 sm:flex-initial"
            >
              <PhoneIcon className="size-4" />
              <span>{t('guest.intake.channel_call')}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-xl border border-current/15 bg-current/10 px-4 text-sm font-medium text-current/85 transition-colors duration-150 ease-standard hover:bg-current/15 hover:text-current motion-reduce:transition-none"
            >
              {t('guest.human.cancel')}
            </button>
          </div>
        </div>
      )}

      {callState === CALL_STATE.CONNECTING && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-current/10 px-3.5 py-2.5">
          <div className="flex h-6 items-center gap-1" aria-hidden="true">
            {WAVE_HEIGHTS.slice(0, 12).map((height, index) => (
              <span
                // Static preview bars derived from constant tuple.
                // eslint-disable-next-line react/no-array-index-key
                key={index}
                className="w-[3px] rounded-full bg-current/55"
                style={{ height: `${Math.max(6, Math.round(height * 0.55))}px` }}
              />
            ))}
          </div>
          <button
            type="button"
            onClick={hangUp}
            className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-xl border border-current/15 bg-current/12 px-4 text-xs font-semibold hover:bg-current/20"
          >
            {t('guest.human.cancel')}
          </button>
        </div>
      )}

      {callState === CALL_STATE.ERROR && (
        <div
          role="alert"
          className="mt-3 flex flex-col gap-3 rounded-xl border border-current/15 bg-current/10 p-3.5 sm:flex-row sm:items-center sm:justify-between"
        >
          <p className="text-sm leading-snug">{tDynamic(errorKey ?? 'errors.upstream_failed')}</p>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void startCall()}
              className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-xl bg-accent px-4 text-xs font-semibold text-on-accent hover:bg-accent-hover"
            >
              {t('guest.portal.retry')}
            </button>
            <button
              type="button"
              onClick={hangUp}
              className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-xl border border-current/15 bg-current/12 px-4 text-xs font-semibold hover:bg-current/20"
            >
              {t('guest.human.cancel')}
            </button>
          </div>
        </div>
      )}

      {callState === CALL_STATE.CONNECTED && (
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex h-9 flex-1 items-center gap-1 rounded-xl bg-current/10 px-3.5" aria-hidden="true">
              {WAVE_HEIGHTS.map((height, index) => (
                <span
                  // Deterministic waveform bars from constant tuple.
                  // eslint-disable-next-line react/no-array-index-key
                  key={index}
                  className={cn(
                    'w-[3px] rounded-full bg-success transition-opacity duration-150 motion-reduce:transition-none',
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
                  'inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold transition-colors duration-150 ease-standard motion-reduce:transition-none',
                  muted
                    ? 'border-accent bg-accent text-on-accent'
                    : 'border-current/15 bg-current/12 hover:bg-current/20',
                )}
              >
                {muted ? <MicOffIcon className="size-4 shrink-0" /> : <MicIcon className="size-4 shrink-0" />}
                <span className="truncate">{t('guest.chat.via_voice')}</span>
              </button>

              <button
                type="button"
                aria-pressed={paused}
                onClick={() => setPaused((p) => !p)}
                className={cn(
                  'inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold transition-colors duration-150 ease-standard motion-reduce:transition-none',
                  paused
                    ? 'border-accent bg-accent text-on-accent'
                    : 'border-current/15 bg-current/12 hover:bg-current/20',
                )}
              >
                <PauseIcon className="size-4 shrink-0" />
                <span className="truncate">{t('agents.status.waiting')}</span>
              </button>

              <button
                type="button"
                onClick={hangUp}
                className={cn(
                  'inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-xl px-4 text-xs font-semibold shadow-xs transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100',
                  'bg-on-human text-human',
                  '[[data-theme="dark"]_&]:bg-board-text [[data-theme="dark"]_&]:text-surface',
                  'dark:[:root:not([data-theme])_&]:bg-board-text dark:[:root:not([data-theme])_&]:text-surface',
                )}
              >
                <PhoneOffIcon className="size-4 shrink-0" />
                <span className="truncate">{t('guest.human.cancel')}</span>
              </button>
            </div>
          </div>

          <p className="flex items-center gap-1.5 text-xs text-current/70">
            <InfoIcon className="size-3.5 shrink-0" />
            <span>{t('guest.intake.channel_call_hint')}</span>
          </p>
        </div>
      )}
    </motion.div>
  );
}
