import { describe, expect, it } from 'vitest';
import { ApiClientError } from '../../../lib/api-client';
import type { ServerVoiceMessage } from '../../../lib/voice-types';
import {
  CALL_ERROR_KIND,
  CALL_PHASE,
  INITIAL_CALL_STATE,
  callReducer,
  classifyApiCallError,
  classifyMediaError,
  formatCallDuration,
  type CallAction,
  type CallState,
} from './call-model';

function applyActions(initial: CallState, actions: readonly CallAction[]): CallState {
  return actions.reduce(callReducer, initial);
}

const READY_MSG: ServerVoiceMessage = {
  type: 'ready',
  callSessionId: 'call-1',
  conversationId: 'conv-1',
  provider: 'gradium',
  language: 'en',
  inputAudio: { encoding: 'pcm_s16le', sampleRate: 24000, channels: 1 },
  outputAudio: { encoding: 'pcm_s16le', sampleRate: 48000, channels: 1 },
  audioOutputMode: 'binary',
};

describe('call-model reducer', () => {
  it('transitions cleanly through pre_call -> connecting -> listening -> processing -> speaking -> listening', () => {
    let state = INITIAL_CALL_STATE;
    expect(state.phase).toBe(CALL_PHASE.PRE_CALL);

    state = callReducer(state, { type: 'start_connecting' });
    expect(state.phase).toBe(CALL_PHASE.CONNECTING);

    state = callReducer(state, { type: 'server_message', message: READY_MSG });
    expect(state.phase).toBe(CALL_PHASE.LISTENING);
    expect(state.callSessionId).toBe('call-1');
    expect(state.provider).toBe('gradium');
    expect(state.outputSampleRate).toBe(48000);

    state = callReducer(state, {
      type: 'server_message',
      message: { type: 'state', status: 'processing' },
    });
    expect(state.phase).toBe(CALL_PHASE.PROCESSING);

    state = callReducer(state, {
      type: 'server_message',
      message: {
        type: 'tts_start',
        turnId: 'turn-1',
        sampleRate: 48000,
        channels: 1,
        encoding: 'pcm_s16le',
      },
    });
    expect(state.phase).toBe(CALL_PHASE.SPEAKING);
    expect(state.activeTtsTurnId).toBe('turn-1');

    state = callReducer(state, {
      type: 'server_message',
      message: { type: 'tts_end', turnId: 'turn-1', interrupted: false },
    });
    expect(state.phase).toBe(CALL_PHASE.LISTENING);
    expect(state.activeTtsTurnId).toBeNull();
  });

  it('handles barge-in by clearing active TTS, incrementing playbackEpoch, and returning to listening', () => {
    const speaking = applyActions(INITIAL_CALL_STATE, [
      { type: 'start_connecting' },
      { type: 'server_message', message: READY_MSG },
      {
        type: 'server_message',
        message: {
          type: 'tts_start',
          turnId: 'turn-2',
          sampleRate: 48000,
          channels: 1,
          encoding: 'pcm_s16le',
        },
      },
    ]);

    expect(speaking.phase).toBe(CALL_PHASE.SPEAKING);
    expect(speaking.activeTtsTurnId).toBe('turn-2');
    const prevEpoch = speaking.playbackEpoch;

    const afterBargeIn = callReducer(speaking, { type: 'barge_in' });
    expect(afterBargeIn.phase).toBe(CALL_PHASE.LISTENING);
    expect(afterBargeIn.activeTtsTurnId).toBeNull();
    expect(afterBargeIn.playbackEpoch).toBe(prevEpoch + 1);
  });

  it('toggles mute and unmute both locally and from server state messages', () => {
    let state = applyActions(INITIAL_CALL_STATE, [
      { type: 'start_connecting' },
      { type: 'ws_ready', callSessionId: 'call-1', provider: 'gradium', language: 'en' },
    ]);
    expect(state.muted).toBe(false);

    state = callReducer(state, { type: 'toggle_mute' });
    expect(state.muted).toBe(true);

    state = callReducer(state, { type: 'toggle_mute' });
    expect(state.muted).toBe(false);

    state = callReducer(state, {
      type: 'server_message',
      message: { type: 'state', status: 'muted' },
    });
    expect(state.muted).toBe(true);

    state = callReducer(state, {
      type: 'server_message',
      message: { type: 'state', status: 'active' },
    });
    expect(state.muted).toBe(false);
  });

  it('merges partial guest transcripts and replaces them with the final persisted transcript', () => {
    const t0 = '2026-11-29T10:00:00.000Z';
    const t1 = '2026-11-29T10:00:01.000Z';
    const t2 = '2026-11-29T10:00:02.000Z';

    const state = applyActions(INITIAL_CALL_STATE, [
      { type: 'start_connecting' },
      { type: 'server_message', message: READY_MSG },
      {
        type: 'server_message',
        receivedAt: t0,
        message: {
          type: 'transcript',
          turnId: 'live',
          speaker: 'guest',
          final: false,
          text: 'The heating',
        },
      },
      {
        type: 'server_message',
        receivedAt: t1,
        message: {
          type: 'transcript',
          turnId: 'live',
          speaker: 'guest',
          final: false,
          text: 'The heating is not working',
        },
      },
      {
        type: 'server_message',
        receivedAt: t2,
        message: {
          type: 'transcript',
          turnId: 'turn-uuid-1',
          speaker: 'guest',
          final: true,
          text: 'The heating is not working.',
          messageId: 'msg-100',
        },
      },
    ]);

    expect(state.liveEntries).toHaveLength(1);
    expect(state.liveEntries[0]).toMatchObject({
      turnId: 'turn-uuid-1',
      speaker: 'guest',
      final: true,
      text: 'The heating is not working.',
      messageId: 'msg-100',
    });
  });

  it('captures AI disclosure greeting and safety emergency banner text', () => {
    const state = applyActions(INITIAL_CALL_STATE, [
      { type: 'start_connecting' },
      { type: 'server_message', message: READY_MSG },
      {
        type: 'server_message',
        message: {
          type: 'transcript',
          turnId: 'greeting:call-1',
          speaker: 'concierge',
          final: true,
          text: "Hi, I'm Arbio's AI Concierge. How can I help?",
          messageId: 'msg-greet',
        },
      },
      {
        type: 'server_message',
        message: {
          type: 'transcript',
          turnId: 'turn-safe',
          speaker: 'concierge',
          final: true,
          text: 'Please leave the apartment immediately and call 112.',
          messageId: 'msg-safe',
          safetyEmergency: true,
        },
      },
    ]);

    expect(state.aiDisclosureText).toBe("Hi, I'm Arbio's AI Concierge. How can I help?");
    expect(state.safetyAlertText).toBe('Please leave the apartment immediately and call 112.');
    expect(state.liveEntries).toHaveLength(2);
    expect(state.liveEntries[1]?.safetyEmergency).toBe(true);
  });

  it('transitions to on_hold on human takeover and stays on_hold when server follows with ended(takeover)', () => {
    const state = applyActions(INITIAL_CALL_STATE, [
      { type: 'start_connecting' },
      { type: 'server_message', message: READY_MSG },
      {
        type: 'server_message',
        message: {
          type: 'takeover',
          reason: 'human_control',
          message: 'A specialist from Arbio is taking over in chat.',
        },
      },
      {
        type: 'server_message',
        message: {
          type: 'ended',
          reason: 'takeover',
          message: 'A specialist from Arbio is taking over in chat.',
        },
      },
      { type: 'ws_dropped' },
    ]);

    expect(state.phase).toBe(CALL_PHASE.ON_HOLD);
    expect(state.takeoverNotice).toBe('A specialist from Arbio is taking over in chat.');
    expect(state.endReason).toBe('takeover');
  });

  it('reconnects on unexpected WS drop until max retries are exhausted, then fails with connection_lost', () => {
    let state = applyActions(INITIAL_CALL_STATE, [
      { type: 'start_connecting' },
      { type: 'server_message', message: READY_MSG },
    ]);

    state = callReducer(state, { type: 'ws_dropped' });
    expect(state.phase).toBe(CALL_PHASE.RECONNECTING);
    expect(state.reconnectAttempt).toBe(1);

    state = callReducer(state, { type: 'ws_dropped' });
    expect(state.phase).toBe(CALL_PHASE.RECONNECTING);
    expect(state.reconnectAttempt).toBe(2);

    state = callReducer(state, { type: 'ws_dropped' });
    expect(state.phase).toBe(CALL_PHASE.RECONNECTING);
    expect(state.reconnectAttempt).toBe(3);

    state = callReducer(state, { type: 'ws_dropped' });
    expect(state.phase).toBe(CALL_PHASE.ERROR);
    expect(state.errorKind).toBe(CALL_ERROR_KIND.CONNECTION_LOST);
  });

  it('transitions to ended on hangup and ignores subsequent ws_dropped events', () => {
    const state = applyActions(INITIAL_CALL_STATE, [
      { type: 'start_connecting' },
      { type: 'server_message', message: READY_MSG },
      { type: 'tick_elapsed' },
      { type: 'tick_elapsed' },
      { type: 'hangup' },
      { type: 'ws_dropped' },
      { type: 'tick_elapsed' },
    ]);

    expect(state.phase).toBe(CALL_PHASE.ENDED);
    expect(state.endReason).toBe('hangup');
    expect(state.elapsedSec).toBe(2);
  });

  it('resets back to pre_call cleanly', () => {
    const state = applyActions(INITIAL_CALL_STATE, [
      { type: 'start_connecting' },
      { type: 'fail', errorKind: CALL_ERROR_KIND.PERMISSION_DENIED },
      { type: 'reset_pre_call' },
    ]);
    expect(state.phase).toBe(CALL_PHASE.PRE_CALL);
    expect(state.errorKind).toBeNull();
  });
});

describe('error classification & duration formatting', () => {
  it('classifies browser media errors accurately', () => {
    expect(classifyMediaError(new DOMException('denied', 'NotAllowedError'))).toBe(
      CALL_ERROR_KIND.PERMISSION_DENIED,
    );
    expect(classifyMediaError(new DOMException('missing', 'NotFoundError'))).toBe(
      CALL_ERROR_KIND.NO_MICROPHONE,
    );
    expect(classifyMediaError(new DOMException('busy', 'NotReadableError'))).toBe(
      CALL_ERROR_KIND.MIC_IN_USE,
    );
    expect(classifyMediaError(new TypeError('getUserMedia missing'))).toBe(
      CALL_ERROR_KIND.UNSUPPORTED_BROWSER,
    );
  });

  it('classifies API errors including config_missing and network drops', () => {
    const configMissing = new ApiClientError({
      status: 503,
      code: 'upstream_failed',
      messageKey: 'errors.config_missing',
      detail: 'config_missing: GRADIUM_API_KEY not set',
    });
    expect(classifyApiCallError(configMissing)).toBe(CALL_ERROR_KIND.VOICE_NOT_CONFIGURED);

    expect(classifyApiCallError({ code: 'config_missing' })).toBe(
      CALL_ERROR_KIND.VOICE_NOT_CONFIGURED,
    );

    const networkError = new ApiClientError({
      status: 0,
      code: 'upstream_failed',
      messageKey: 'errors.network',
      detail: 'Failed to fetch',
    });
    expect(classifyApiCallError(networkError)).toBe(CALL_ERROR_KIND.CONNECTION_LOST);

    const generic500 = new ApiClientError({
      status: 500,
      code: 'internal',
      messageKey: 'errors.internal',
      detail: 'boom',
    });
    expect(classifyApiCallError(generic500)).toBe(CALL_ERROR_KIND.SERVER_ERROR);
  });

  it('formats call durations in MM:SS', () => {
    expect(formatCallDuration(0)).toBe('00:00');
    expect(formatCallDuration(5)).toBe('00:05');
    expect(formatCallDuration(65)).toBe('01:05');
    expect(formatCallDuration(605)).toBe('10:05');
    expect(formatCallDuration(-3)).toBe('00:00');
  });
});
