import { motion, useReducedMotion } from 'motion/react';
import { TRANSITION_ENTER, TRANSITION_INSTANT } from '../../../components/ui/motion';
import { useI18n } from '../../../i18n';
import type { ApiClient } from '../../../lib/api-client';
import { cn } from '../../../lib/cn';
import {
  HeadphonesIcon,
  InfoIcon,
  MicIcon,
  MicOffIcon,
  PauseIcon,
  PhoneIcon,
  PhoneOffIcon,
  RefreshIcon,
  ShieldAlertIcon,
  UserCheckIcon,
} from '../intake/CategoryIcon';
import {
  CALL_ERROR_KIND,
  CALL_PHASE,
  formatCallDuration,
  isCallLivePhase,
  type CallErrorKind,
  type CallPhase,
  type LiveTranscriptEntry,
} from '../voice/call-model';
import { useVoiceCall } from '../voice/use-voice-call';

const WAVE_WEIGHTS = [
  0.38, 0.72, 0.52, 0.92, 0.44, 0.86, 0.34, 0.68, 0.96, 0.56, 0.66, 0.88, 0.4, 0.76, 0.48, 0.9,
  0.42, 0.7,
] as const;

const STATE_LABEL_KEY: Readonly<Record<CallPhase, `guest.call.state.${CallPhase}`>> = {
  pre_call: 'guest.call.state.pre_call',
  connecting: 'guest.call.state.connecting',
  listening: 'guest.call.state.listening',
  processing: 'guest.call.state.processing',
  speaking: 'guest.call.state.speaking',
  on_hold: 'guest.call.state.on_hold',
  reconnecting: 'guest.call.state.reconnecting',
  ended: 'guest.call.state.ended',
  error: 'guest.call.state.error',
};

const ERROR_MESSAGE_KEY: Readonly<Record<CallErrorKind, `guest.call.error.${CallErrorKind}`>> = {
  permission_denied: 'guest.call.error.permission_denied',
  no_microphone: 'guest.call.error.no_microphone',
  mic_in_use: 'guest.call.error.mic_in_use',
  unsupported_browser: 'guest.call.error.unsupported_browser',
  voice_not_configured: 'guest.call.error.voice_not_configured',
  connection_lost: 'guest.call.error.connection_lost',
  server_error: 'guest.call.error.server_error',
};

export interface BrowserCallBarProps {
  readonly api: ApiClient;
  readonly conversationId: string;
  readonly onClose: () => void;
  readonly onLiveTranscriptChange?: (entries: readonly LiveTranscriptEntry[]) => void;
  readonly onFinalTranscript?: () => void;
}

function barHeightPx(params: {
  readonly weight: number;
  readonly phase: CallPhase;
  readonly muted: boolean;
  readonly micLevel: number;
  readonly reduceMotion: boolean;
}): number {
  const { weight, phase, muted, micLevel, reduceMotion } = params;
  if (reduceMotion) {
    return muted ? 6 : Math.round(8 + weight * 12);
  }
  if (phase === CALL_PHASE.SPEAKING) {
    return Math.round(8 + weight * 18);
  }
  if (phase === CALL_PHASE.LISTENING && !muted) {
    const boosted = Math.min(1, micLevel * 5.5);
    return Math.round(6 + weight * (6 + boosted * 18));
  }
  if (phase === CALL_PHASE.PROCESSING || phase === CALL_PHASE.CONNECTING || phase === CALL_PHASE.RECONNECTING) {
    return Math.round(6 + weight * 8);
  }
  return 6;
}

/**
 * Architectural frosted-obsidian browser voice call capsule docked at the top of the Concierge chat.
 * Microphone permission is requested ONLY after an explicit guest tap on Start call (AC28).
 */
export function BrowserCallBar({
  api,
  conversationId,
  onClose,
  onLiveTranscriptChange,
  onFinalTranscript,
}: BrowserCallBarProps) {
  const { t, locale } = useI18n();
  const reduceMotion = Boolean(useReducedMotion());

  const { state, micLevel, startCall, toggleMute, interrupt, hangUp, reset } = useVoiceCall({
    api,
    conversationId,
    language: locale,
    onLiveTranscriptChange,
    onFinalTranscript,
  });

  const live = isCallLivePhase(state.phase);
  const canInterrupt = state.phase === CALL_PHASE.SPEAKING;
  const latestCaption =
    state.liveEntries.length > 0 ? (state.liveEntries[state.liveEntries.length - 1] ?? null) : null;

  const handleCloseToChat = () => {
    reset();
    onClose();
  };

  const statusDotClass =
    state.phase === CALL_PHASE.LISTENING || state.phase === CALL_PHASE.SPEAKING
      ? 'bg-success'
      : state.phase === CALL_PHASE.CONNECTING ||
          state.phase === CALL_PHASE.PROCESSING ||
          state.phase === CALL_PHASE.RECONNECTING
        ? 'bg-accent'
        : state.phase === CALL_PHASE.ON_HOLD
          ? 'bg-signal'
          : 'bg-current/40';

  const pulseDot =
    !reduceMotion &&
    (state.phase === CALL_PHASE.LISTENING ||
      state.phase === CALL_PHASE.SPEAKING ||
      state.phase === CALL_PHASE.RECONNECTING);

  const errorKey = ERROR_MESSAGE_KEY[state.errorKind ?? CALL_ERROR_KIND.SERVER_ERROR];

  return (
    <motion.div
      data-browser-call-bar
      data-call-phase={state.phase}
      data-call-state={state.phase === CALL_PHASE.PRE_CALL ? 'idle' : state.phase}
      initial={reduceMotion ? false : { opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduceMotion ? TRANSITION_INSTANT : TRANSITION_ENTER}
      className={cn(
        'mx-3 mt-3 rounded-2xl border border-current/15 px-3.5 py-3.5 shadow-lift backdrop-blur-xl sm:mx-4 sm:mt-4 sm:px-5',
        'bg-human/95 text-on-human',
        '[[data-theme="dark"]_&]:bg-board-high/95 [[data-theme="dark"]_&]:text-board-text',
        'dark:[:root:not([data-theme])_&]:bg-board-high/95 dark:[:root:not([data-theme])_&]:text-board-text',
      )}
    >
      {/* Top status bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-current/12"
          >
            <HeadphonesIcon className="size-3.5" />
          </span>
          <span className="relative flex size-2 shrink-0" aria-hidden="true">
            {pulseDot && (
              <span
                className={cn(
                  'absolute inline-flex size-full animate-ping rounded-full opacity-60',
                  statusDotClass,
                )}
              />
            )}
            <span className={cn('relative inline-flex size-2 rounded-full', statusDotClass)} />
          </span>
          <span className="truncate text-[14.5px] font-semibold tracking-[-0.015em]">
            {t(STATE_LABEL_KEY[state.phase])}
          </span>
        </div>

        {(live || state.phase === CALL_PHASE.ENDED) && (
          <span
            data-call-timer
            className="shrink-0 rounded-full border border-current/15 bg-current/10 px-3 py-0.5 font-code text-xs font-semibold tabular-nums"
          >
            {formatCallDuration(state.elapsedSec)}
          </span>
        )}
      </div>

      {/* Persistent safety emergency alert banner whenever a safety emergency is detected */}
      {state.safetyAlertText && (
        <div
          role="alert"
          data-call-safety-banner
          className="mt-3 flex items-start gap-2.5 rounded-xl border border-alert/60 bg-alert/15 px-3.5 py-3 text-sm leading-snug"
        >
          <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-alert" />
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-semibold tracking-[0.02em] uppercase">
              {t('guest.call.safety_heading')}
            </p>
            <p className="text-sm leading-relaxed">{state.safetyAlertText}</p>
          </div>
        </div>
      )}

      {/* 1. Pre-call screen (AC28: no mic access until Start call is pressed) */}
      {state.phase === CALL_PHASE.PRE_CALL && (
        <div className="mt-3 flex flex-col gap-3">
          <div className="space-y-1.5">
            <p className="text-sm font-semibold">{t('guest.call.precall_title')}</p>
            <p className="text-xs leading-relaxed text-current/80 sm:text-[13px]">
              {t('guest.call.precall_body')}
            </p>
            <p className="flex items-start gap-2 text-xs leading-relaxed text-current/70">
              <InfoIcon className="mt-0.5 size-3.5 shrink-0" />
              <span>{t('guest.call.precall_mic_note')}</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void startCall()}
              className="inline-flex min-h-12 flex-1 cursor-pointer items-center justify-center gap-2 rounded-full bg-accent px-5 text-sm font-semibold text-on-accent shadow-xs transition-[background-color,transform] duration-150 ease-standard hover:bg-accent-hover active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 sm:flex-initial"
            >
              <PhoneIcon className="size-4 shrink-0" />
              <span>{t('guest.call.start')}</span>
            </button>
            <button
              type="button"
              onClick={handleCloseToChat}
              className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-full border border-current/15 bg-current/10 px-4 text-sm font-medium text-current/85 transition-colors duration-150 ease-standard hover:bg-current/15 hover:text-current motion-reduce:transition-none"
            >
              {t('guest.human.cancel')}
            </button>
          </div>
        </div>
      )}

      {/* 2. Live call states (connecting, listening, processing, speaking, reconnecting) */}
      {live && (
        <div className="mt-3 flex flex-col gap-3">
          {state.phase === CALL_PHASE.RECONNECTING && (
            <p
              role="status"
              className="flex items-center gap-2 rounded-xl border border-current/15 bg-current/10 px-3 py-2 text-xs leading-snug"
            >
              <RefreshIcon className="size-3.5 shrink-0" />
              <span>
                {t('guest.call.reconnecting_detail', {
                  attempt: state.reconnectAttempt,
                  max: state.maxReconnectAttempts,
                })}
              </span>
            </p>
          )}

          {state.recoverableNotice && (
            <p
              role="status"
              className="rounded-xl border border-current/15 bg-current/10 px-3 py-2 text-xs leading-snug text-current/90"
            >
              {state.recoverableNotice}
            </p>
          )}

          {/* Live waveform driven by real mic RMS or speaking state (static under prefers-reduced-motion) */}
          <div
            data-call-waveform
            className="flex h-10 items-center justify-center gap-1 rounded-xl bg-current/10 px-3"
            aria-hidden="true"
          >
            {WAVE_WEIGHTS.map((weight, index) => {
              const height = barHeightPx({
                weight,
                phase: state.phase,
                muted: state.muted,
                micLevel,
                reduceMotion,
              });
              const activeBar =
                !state.muted &&
                (state.phase === CALL_PHASE.SPEAKING ||
                  (state.phase === CALL_PHASE.LISTENING && micLevel > 0.015));

              return (
                <span
                  // Deterministic static waveform slots derived from constant tuple.
                  // eslint-disable-next-line react/no-array-index-key
                  key={index}
                  className={cn(
                    'w-[3px] rounded-full transition-[height,opacity] duration-100 motion-reduce:transition-none',
                    state.phase === CALL_PHASE.SPEAKING
                      ? 'bg-accent'
                      : activeBar
                        ? 'bg-success opacity-95'
                        : 'bg-current/45 opacity-60',
                  )}
                  style={{ height: `${height}px` }}
                />
              );
            })}
          </div>

          {/* Compact live caption */}
          <div
            aria-live="polite"
            aria-label={t('guest.call.live_caption')}
            className="min-h-10 rounded-xl border border-current/10 bg-current/8 px-3 py-2 text-xs leading-relaxed"
          >
            {latestCaption ? (
              <p className="line-clamp-2">
                <span className="mr-1.5 font-semibold text-current/75">
                  {t(
                    latestCaption.speaker === 'guest'
                      ? 'guest.chat.author.guest'
                      : 'guest.chat.author.assistant',
                  )}
                  :
                </span>
                <span>{latestCaption.text}</span>
                {!latestCaption.final && (
                  <span className="ml-1.5 inline-block rounded-full bg-current/15 px-1.5 py-0.5 text-[10px] font-medium">
                    {t('guest.call.partial_badge')}
                  </span>
                )}
              </p>
            ) : (
              <p className="text-current/70">{t('guest.call.ai_disclosure')}</p>
            )}
          </div>

          {/* 56px pill controls row: Mute / Unmute, Interrupt (barge-in), Hang up */}
          <div className="grid grid-cols-3 gap-2 sm:flex sm:items-center">
            <button
              type="button"
              aria-pressed={state.muted}
              onClick={toggleMute}
              className={cn(
                'inline-flex min-h-14 min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-full border px-2 text-[11px] font-semibold transition-colors duration-150 ease-standard motion-reduce:transition-none sm:flex-1 sm:flex-row sm:gap-2 sm:px-4 sm:text-xs',
                state.muted
                  ? 'border-accent bg-accent text-on-accent'
                  : 'border-current/15 bg-current/12 hover:bg-current/20',
              )}
            >
              {state.muted ? (
                <MicOffIcon className="size-4 shrink-0" />
              ) : (
                <MicIcon className="size-4 shrink-0" />
              )}
              <span className="max-w-full truncate">
                {t(state.muted ? 'guest.call.unmute' : 'guest.call.mute')}
              </span>
            </button>

            <button
              type="button"
              disabled={!canInterrupt}
              onClick={interrupt}
              className={cn(
                'inline-flex min-h-14 min-w-0 items-center justify-center gap-0.5 rounded-full border px-2 text-[11px] font-semibold transition-colors duration-150 ease-standard motion-reduce:transition-none sm:flex-1 sm:flex-row sm:gap-2 sm:px-4 sm:text-xs flex-col',
                canInterrupt
                  ? 'cursor-pointer border-accent/60 bg-accent/20 text-current hover:bg-accent/30'
                  : 'cursor-not-allowed border-current/10 bg-current/6 text-current/40',
              )}
            >
              <PauseIcon className="size-4 shrink-0" />
              <span className="max-w-full truncate">{t('guest.call.interrupt')}</span>
            </button>

            <button
              type="button"
              onClick={hangUp}
              className={cn(
                'inline-flex min-h-14 min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-full px-2 text-[11px] font-semibold shadow-xs transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 sm:flex-1 sm:flex-row sm:gap-2 sm:px-4 sm:text-xs',
                'bg-on-human text-human',
                '[[data-theme="dark"]_&]:bg-board-text [[data-theme="dark"]_&]:text-surface',
                'dark:[:root:not([data-theme])_&]:bg-board-text dark:[:root:not([data-theme])_&]:text-surface',
              )}
            >
              <PhoneOffIcon className="size-4 shrink-0" />
              <span className="max-w-full truncate">{t('guest.call.hangup')}</span>
            </button>
          </div>

          {/* AI disclosure + honest microphone status */}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-current/70">
            <p className="flex items-center gap-1.5">
              <InfoIcon className="size-3.5 shrink-0" />
              <span>{t(state.muted ? 'guest.call.mic_off' : 'guest.call.mic_on')}</span>
            </p>
            <p className="text-current/65">{t('guest.call.ai_disclosure')}</p>
          </div>
        </div>
      )}

      {/* 3. On hold with a person (human takeover) */}
      {state.phase === CALL_PHASE.ON_HOLD && (
        <div
          role="status"
          className="mt-3 flex flex-col gap-3 rounded-xl border border-current/15 bg-current/10 p-3.5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <UserCheckIcon className="mt-0.5 size-4 shrink-0" />
            <div className="space-y-1">
              <p className="text-sm font-semibold">{t('guest.call.takeover_heading')}</p>
              <p className="text-xs leading-relaxed text-current/80">
                {state.takeoverNotice ?? t('guest.call.takeover_default')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleCloseToChat}
            className="inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-accent px-4 text-xs font-semibold text-on-accent hover:bg-accent-hover"
          >
            {t('guest.call.back_to_chat')}
          </button>
        </div>
      )}

      {/* 4. Ended state */}
      {state.phase === CALL_PHASE.ENDED && (
        <div className="mt-3 flex flex-col gap-3 rounded-xl border border-current/15 bg-current/10 p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm leading-snug">
            {t('guest.call.ended_summary', {
              duration: formatCallDuration(state.elapsedSec),
            })}
          </p>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void startCall()}
              className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-accent px-4 text-xs font-semibold text-on-accent hover:bg-accent-hover"
            >
              <PhoneIcon className="size-3.5 shrink-0" />
              <span>{t('guest.call.call_again')}</span>
            </button>
            <button
              type="button"
              onClick={handleCloseToChat}
              className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-full border border-current/15 bg-current/12 px-4 text-xs font-semibold hover:bg-current/20"
            >
              {t('guest.call.back_to_chat')}
            </button>
          </div>
        </div>
      )}

      {/* 5. Error state (honest, never fakes a connection) */}
      {state.phase === CALL_PHASE.ERROR && (
        <div
          role="alert"
          className="mt-3 flex flex-col gap-3 rounded-xl border border-current/15 bg-current/10 p-3.5 sm:flex-row sm:items-center sm:justify-between"
        >
          <p className="text-sm leading-snug">{t(errorKey)}</p>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void startCall()}
              className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-full bg-accent px-4 text-xs font-semibold text-on-accent hover:bg-accent-hover"
            >
              {t('guest.portal.retry')}
            </button>
            <button
              type="button"
              onClick={handleCloseToChat}
              className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-full border border-current/15 bg-current/12 px-4 text-xs font-semibold hover:bg-current/20"
            >
              {t('guest.call.back_to_chat')}
            </button>
          </div>
        </div>
      )}
    </motion.div>
  );
}
