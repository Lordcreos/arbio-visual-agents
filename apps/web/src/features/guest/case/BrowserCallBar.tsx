import { useEffect, useRef } from 'react';
import { VolumeX, X } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import type { UiLocale } from '@arbio/contracts';
import { TRANSITION_ENTER, TRANSITION_INSTANT } from '../../../components/ui/motion';
import { useI18n } from '../../../i18n';
import type { ApiClient } from '../../../lib/api-client';
import { cn } from '../../../lib/cn';
import {
  HeadphonesIcon,
  InfoIcon,
  MicIcon,
  MicOffIcon,
  PhoneIcon,
  PhoneOffIcon,
  SendIcon,
  UserCheckIcon,
} from '../intake/CategoryIcon';
import { tCaseExtra } from './case-extras-i18n';
import {
  useVoiceCall,
  VOICE_CALL_STATUS,
  VOICE_END_REASON,
  VOICE_ERROR_SOURCE,
  VOICE_PHASE,
  VOICE_SPEAKER,
  type VoiceCallError,
  type VoiceCallStatus,
  type VoiceEndReason,
  type VoicePhase,
  type VoiceTranscriptEntry,
} from './use-voice-call';

/** 20-bar symmetric bell-curve envelope for real mic/playback waveform rendering. */
const WAVE_ENVELOPE = [
  0.24, 0.38, 0.54, 0.66, 0.48, 0.82, 0.94, 0.68, 1.0, 0.78,
  0.86, 1.0, 0.64, 0.92, 0.76, 0.52, 0.68, 0.46, 0.34, 0.22,
] as const;

const CONNECTING_BARS = [0.35, 0.55, 0.42, 0.7, 0.48, 0.65, 0.38, 0.6, 0.5, 0.4, 0.58, 0.34] as const;

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatProviderName(provider: string): string {
  const trimmed = provider.trim();
  if (!trimmed) return 'Gradium';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function resolveStatusLabel(
  locale: UiLocale,
  callStatus: VoiceCallStatus,
  phase: VoicePhase,
  idleLabel: string,
): string {
  switch (callStatus) {
    case VOICE_CALL_STATUS.IDLE:
      return idleLabel;
    case VOICE_CALL_STATUS.CONNECTING:
      return tCaseExtra(locale, 'voice.status.connecting');
    case VOICE_CALL_STATUS.TAKEOVER:
      return tCaseExtra(locale, 'voice.status.takeover');
    case VOICE_CALL_STATUS.ENDED:
      return tCaseExtra(locale, 'voice.status.ended');
    case VOICE_CALL_STATUS.ERROR:
      return idleLabel;
    case VOICE_CALL_STATUS.CONNECTED: {
      switch (phase) {
        case VOICE_PHASE.LISTENING:
          return tCaseExtra(locale, 'voice.status.listening');
        case VOICE_PHASE.PROCESSING:
          return tCaseExtra(locale, 'voice.status.processing');
        case VOICE_PHASE.SPEAKING:
          return tCaseExtra(locale, 'voice.status.speaking');
        case VOICE_PHASE.MUTED:
          return tCaseExtra(locale, 'voice.status.muted');
        case VOICE_PHASE.ENDED:
          return tCaseExtra(locale, 'voice.status.ended');
        case VOICE_PHASE.ACTIVE:
        default:
          return tCaseExtra(locale, 'voice.status.active');
      }
    }
  }
}

function resolveEndedText(
  locale: UiLocale,
  reason: VoiceEndReason | null,
  serverMessage: string | null,
): string {
  if (serverMessage && serverMessage.trim().length > 0) return serverMessage;
  switch (reason) {
    case VOICE_END_REASON.TIMEOUT:
      return tCaseExtra(locale, 'voice.ended.timeout');
    case VOICE_END_REASON.MAX_DURATION:
      return tCaseExtra(locale, 'voice.ended.max_duration');
    default:
      return tCaseExtra(locale, 'voice.ended.hangup');
  }
}

function resolveErrorText(
  locale: UiLocale,
  error: VoiceCallError | null,
  tDynamic: (key: string) => string,
): string {
  if (!error) return tDynamic('errors.upstream_failed');
  if (error.source === VOICE_ERROR_SOURCE.EXTRA && error.extraKey) {
    return tCaseExtra(locale, error.extraKey);
  }
  if (error.source === VOICE_ERROR_SOURCE.RAW && error.message) {
    return error.message;
  }
  return tDynamic(error.i18nKey ?? 'errors.upstream_failed');
}

interface LiveTranscriptPanelProps {
  readonly locale: UiLocale;
  readonly entries: readonly VoiceTranscriptEntry[];
  readonly activeCall: boolean;
  readonly reduceMotion: boolean;
}

function LiveTranscriptPanel({
  locale,
  entries,
  activeCall,
  reduceMotion,
}: LiveTranscriptPanelProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [entries]);

  return (
    <div
      ref={scrollRef}
      role="log"
      aria-live="polite"
      aria-label={tCaseExtra(locale, 'voice.transcript.region_label')}
      data-voice-transcript
      className="max-h-40 overflow-y-auto rounded-xl border border-current/12 bg-current/8 px-3 py-2.5"
    >
      {entries.length === 0 ? (
        <p className="text-xs leading-relaxed text-current/65">
          {activeCall ? tCaseExtra(locale, 'voice.transcript.empty') : ''}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {entries.map((entry) => {
            const isConcierge = entry.speaker === VOICE_SPEAKER.CONCIERGE;
            return (
              <li
                key={entry.id}
                data-transcript-speaker={entry.speaker}
                data-transcript-final={entry.final ? 'true' : 'false'}
                className={cn(
                  'flex items-start gap-2 text-xs leading-relaxed sm:text-[13px]',
                  !entry.final && 'opacity-80 italic',
                )}
              >
                <span
                  className={cn(
                    'mt-0.5 shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold tracking-wide uppercase not-italic',
                    isConcierge ? 'bg-accent text-on-accent' : 'bg-current/16 text-current',
                  )}
                >
                  {isConcierge
                    ? tCaseExtra(locale, 'voice.transcript.speaker_concierge')
                    : tCaseExtra(locale, 'voice.transcript.speaker_guest')}
                </span>
                <span className="min-w-0 flex-1 break-words">{entry.text}</span>
                {!entry.final && (
                  <span
                    className={cn(
                      'mt-0.5 shrink-0 rounded-full border border-current/20 bg-current/10 px-1.5 py-0.5 text-[10px] font-medium not-italic',
                      !reduceMotion && 'animate-pulse',
                    )}
                  >
                    {tCaseExtra(locale, 'voice.transcript.live_badge')}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export interface BrowserCallBarProps {
  readonly api: ApiClient;
  readonly conversationId: string;
  readonly onClose: () => void;
  readonly onActivity?: () => void;
}

/**
 * Architectural frosted-obsidian real-time Gradium audio call capsule docked at the top of the
 * Concierge chat. Microphone permission is requested ONLY after an explicit guest tap; failure
 * stays in the same case chat without faking a connection.
 */
export function BrowserCallBar({
  api,
  conversationId,
  onClose,
  onActivity,
}: BrowserCallBarProps) {
  const { locale, t, tDynamic } = useI18n();
  const reduceMotion = Boolean(useReducedMotion());

  const {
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
  } = useVoiceCall({
    api,
    conversationId,
    locale,
    onClose,
    ...(onActivity ? { onActivity } : {}),
  });

  const isConnected = callStatus === VOICE_CALL_STATUS.CONNECTED;
  const isSpeaking = isConnected && phase === VOICE_PHASE.SPEAKING;
  const isProcessing = isConnected && phase === VOICE_PHASE.PROCESSING;
  const statusLabel = resolveStatusLabel(
    locale,
    callStatus,
    phase,
    t('guest.intake.channel_call'),
  );

  const dotColorClass =
    callStatus === VOICE_CALL_STATUS.TAKEOVER || isProcessing
      ? 'bg-changed'
      : isSpeaking || callStatus === VOICE_CALL_STATUS.CONNECTING
        ? 'bg-accent'
        : isConnected && !muted
          ? 'bg-success'
          : 'bg-current/35';

  const shouldPingDot =
    !reduceMotion &&
    isConnected &&
    !muted &&
    (phase === VOICE_PHASE.LISTENING ||
      phase === VOICE_PHASE.SPEAKING ||
      phase === VOICE_PHASE.ACTIVE);

  return (
    <motion.div
      data-browser-call-bar
      data-call-state={callStatus}
      data-voice-phase={phase}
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
      {/* Header Row: status pill, provider badge, latency badge, mono timer */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex min-w-0 flex-wrap items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-current/12"
          >
            <HeadphonesIcon className="size-3.5" />
          </span>

          <span className="relative flex size-2 shrink-0" aria-hidden="true">
            {shouldPingDot && (
              <span
                className={cn(
                  'absolute inline-flex size-full animate-ping rounded-full opacity-60',
                  dotColorClass,
                )}
              />
            )}
            <span className={cn('relative inline-flex size-2 rounded-full', dotColorClass)} />
          </span>

          <span className="text-[14.5px] font-semibold tracking-[-0.015em]">{statusLabel}</span>

          {isConnected && provider && (
            <span
              data-voice-provider={provider}
              className="rounded-full border border-current/15 bg-current/10 px-2.5 py-0.5 text-[11px] font-semibold tracking-wide"
            >
              {tCaseExtra(locale, 'voice.provider_live', {
                provider: formatProviderName(provider),
              })}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {metrics && (
            <span
              data-voice-latency
              aria-label={tCaseExtra(locale, 'voice.metrics.latency_aria', {
                ms: Math.round(metrics.firstAudibleMs),
              })}
              className="rounded-full border border-current/15 bg-current/10 px-2.5 py-0.5 font-code text-[11px] font-medium tabular-nums text-current/85"
            >
              {tCaseExtra(locale, 'voice.metrics.latency', {
                ms: Math.round(metrics.firstAudibleMs),
              })}
            </span>
          )}

          {(isConnected ||
            ((callStatus === VOICE_CALL_STATUS.ENDED ||
              callStatus === VOICE_CALL_STATUS.TAKEOVER) &&
              elapsedSec > 0)) && (
            <span
              data-voice-timer
              className="rounded-full border border-current/15 bg-current/10 px-3 py-0.5 font-code text-xs font-semibold tabular-nums"
            >
              {formatElapsed(elapsedSec)}
            </span>
          )}
        </div>
      </div>

      {/* IDLE */}
      {callStatus === VOICE_CALL_STATUS.IDLE && (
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

      {/* CONNECTING */}
      {callStatus === VOICE_CALL_STATUS.CONNECTING && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-current/10 px-3.5 py-2.5">
          <div className="flex h-6 items-center gap-1" aria-hidden="true">
            {CONNECTING_BARS.map((weight, index) => (
              <span
                // Deterministic connecting preview bars from constant tuple.
                // eslint-disable-next-line react/no-array-index-key
                key={index}
                className={cn(
                  'w-[3px] rounded-full bg-current/55',
                  !reduceMotion && 'animate-pulse',
                )}
                style={{ height: `${Math.max(5, Math.round(weight * 20))}px` }}
              />
            ))}
          </div>
          <button
            type="button"
            onClick={hangUp}
            className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-xl border border-current/15 bg-current/12 px-4 text-xs font-semibold transition-colors duration-150 hover:bg-current/20 motion-reduce:transition-none"
          >
            {t('guest.human.cancel')}
          </button>
        </div>
      )}

      {/* CONNECTED: live waveform + controls + recoverable notice + live transcript */}
      {isConnected && (
        <div className="mt-3 flex flex-col gap-3">
          {notice && (
            <div
              role="status"
              className="flex items-center justify-between gap-2 rounded-xl border border-changed/40 bg-changed-tint px-3 py-2 text-xs leading-snug"
            >
              <span className="min-w-0 flex-1">{notice}</span>
              <button
                type="button"
                onClick={dismissNotice}
                aria-label={tCaseExtra(locale, 'voice.dismiss_notice')}
                className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg hover:bg-current/15"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* Waveform + Action Buttons */}
          <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
            <div
              role="img"
              aria-label={tCaseExtra(locale, 'voice.waveform_label')}
              data-voice-waveform
              className="flex h-11 flex-1 items-center justify-center gap-1 rounded-xl bg-current/10 px-3.5"
            >
              {WAVE_ENVELOPE.map((weight, index) => {
                // Static calm profile when prefers-reduced-motion is enabled
                const activeScale = muted
                  ? 0.16
                  : reduceMotion
                    ? Math.max(0.24, weight * 0.6)
                    : isProcessing
                      ? 0.22 + weight * 0.24
                      : Math.min(1, 0.18 + audioLevel * weight * 0.92 + (index % 3) * 0.03 * audioLevel);
                return (
                  <span
                    // Deterministic waveform bars from constant tuple.
                    // eslint-disable-next-line react/no-array-index-key
                    key={index}
                    className={cn(
                      'h-7 w-[3px] origin-center rounded-full transition-transform duration-75 ease-out motion-reduce:transition-none',
                      muted
                        ? 'bg-current/35'
                        : isSpeaking
                          ? 'bg-accent'
                          : isProcessing
                            ? 'bg-changed'
                            : 'bg-success',
                    )}
                    style={{ transform: `scaleY(${activeScale.toFixed(3)})` }}
                  />
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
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
                {muted ? (
                  <MicOffIcon className="size-4 shrink-0" />
                ) : (
                  <MicIcon className="size-4 shrink-0" />
                )}
                <span className="truncate">
                  {muted
                    ? tCaseExtra(locale, 'voice.controls.unmute')
                    : tCaseExtra(locale, 'voice.controls.mute')}
                </span>
              </button>

              <button
                type="button"
                onClick={interrupt}
                className={cn(
                  'inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold transition-colors duration-150 ease-standard motion-reduce:transition-none',
                  isSpeaking
                    ? 'border-accent bg-accent text-on-accent hover:bg-accent-hover'
                    : 'border-current/15 bg-current/12 hover:bg-current/20',
                )}
              >
                <VolumeX className="size-4 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {tCaseExtra(locale, 'voice.controls.interrupt')}
                </span>
              </button>

              <button
                type="button"
                onClick={endOfSpeech}
                disabled={muted || isSpeaking || isProcessing}
                className={cn(
                  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-current/15 bg-current/12 px-3.5 text-xs font-semibold transition-colors duration-150 ease-standard motion-reduce:transition-none',
                  muted || isSpeaking || isProcessing
                    ? 'cursor-not-allowed opacity-45'
                    : 'cursor-pointer hover:bg-current/20',
                )}
              >
                <SendIcon className="size-3.5 shrink-0" />
                <span className="truncate">
                  {tCaseExtra(locale, 'voice.controls.done_speaking')}
                </span>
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
                <span className="truncate">
                  {tCaseExtra(locale, 'voice.controls.hangup')}
                </span>
              </button>
            </div>
          </div>

          <LiveTranscriptPanel
            locale={locale}
            entries={transcript}
            activeCall
            reduceMotion={reduceMotion}
          />
        </div>
      )}

      {/* HUMAN TAKEOVER */}
      {callStatus === VOICE_CALL_STATUS.TAKEOVER && (
        <div className="mt-3 flex flex-col gap-3">
          <div
            role="status"
            data-voice-takeover
            className="flex flex-col gap-2 rounded-xl border border-changed/45 bg-changed-tint p-3.5 sm:flex-row sm:items-start sm:justify-between"
          >
            <div className="flex items-start gap-2.5">
              <UserCheckIcon className="mt-0.5 size-4 shrink-0 text-changed" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-semibold tracking-wide uppercase">
                  {tCaseExtra(locale, 'voice.takeover.title')}
                </p>
                {takeoverMessage && (
                  <p className="text-sm leading-snug">{takeoverMessage}</p>
                )}
                <p className="text-xs text-current/75">
                  {tCaseExtra(locale, 'voice.takeover.hint')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-current/20 bg-current/12 px-4 text-xs font-semibold hover:bg-current/20"
            >
              {tCaseExtra(locale, 'voice.controls.close')}
            </button>
          </div>

          {transcript.length > 0 && (
            <LiveTranscriptPanel
              locale={locale}
              entries={transcript}
              activeCall={false}
              reduceMotion={reduceMotion}
            />
          )}
        </div>
      )}

      {/* ENDED */}
      {callStatus === VOICE_CALL_STATUS.ENDED && (
        <div className="mt-3 flex flex-col gap-3">
          <div
            role="status"
            className="flex flex-col gap-3 rounded-xl border border-current/15 bg-current/10 p-3.5 sm:flex-row sm:items-center sm:justify-between"
          >
            <p className="text-sm leading-snug">
              {resolveEndedText(locale, endReason, endMessage)}
            </p>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void startCall()}
                className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-accent px-4 text-xs font-semibold text-on-accent hover:bg-accent-hover"
              >
                <PhoneIcon className="size-3.5" />
                <span>{tCaseExtra(locale, 'voice.controls.call_again')}</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-xl border border-current/15 bg-current/12 px-4 text-xs font-semibold hover:bg-current/20"
              >
                {tCaseExtra(locale, 'voice.controls.close')}
              </button>
            </div>
          </div>

          {transcript.length > 0 && (
            <LiveTranscriptPanel
              locale={locale}
              entries={transcript}
              activeCall={false}
              reduceMotion={reduceMotion}
            />
          )}
        </div>
      )}

      {/* ERROR */}
      {callStatus === VOICE_CALL_STATUS.ERROR && (
        <div className="mt-3 flex flex-col gap-3">
          <div
            role="alert"
            className="flex flex-col gap-3 rounded-xl border border-current/15 bg-current/10 p-3.5 sm:flex-row sm:items-center sm:justify-between"
          >
            <p className="text-sm leading-snug">{resolveErrorText(locale, error, tDynamic)}</p>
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

          {transcript.length > 0 && (
            <LiveTranscriptPanel
              locale={locale}
              entries={transcript}
              activeCall={false}
              reduceMotion={reduceMotion}
            />
          )}
        </div>
      )}
    </motion.div>
  );
}
