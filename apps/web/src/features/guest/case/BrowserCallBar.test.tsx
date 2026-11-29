import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UiLocale } from '@arbio/contracts';
import { I18nProvider } from '../../../i18n';
import { ApiClientError, type ApiClient } from '../../../lib/api-client';
import { BrowserCallBar } from './BrowserCallBar';
import {
  decodeBase64ToUint8Array,
  float32ToPcm16,
  pcm16ToFloat32,
} from './use-voice-call';

const CONVERSATION_ID = '11111111-1111-4111-8111-111111111111';
const CALL_SESSION_ID = '22222222-2222-4222-8222-222222222222';
const WS_URL = 'ws://localhost:8787/api/voice/ws?token=test-ticket-123';

// ---------------------------------------------------------------------------
// Deterministic WebSocket + Web Audio + getUserMedia mocks
// ---------------------------------------------------------------------------

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  readonly url: string;
  binaryType: BinaryType = 'blob';
  readyState = MockWebSocket.CONNECTING;
  sent: Array<string | ArrayBuffer> = [];
  closeCalls: Array<{ code?: number; reason?: string }> = [];

  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string | ArrayBuffer) {
    this.sent.push(data);
  }

  close(code?: number, reason?: string) {
    this.closeCalls.push({ ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) });
    this.readyState = MockWebSocket.CLOSED;
  }

  emitOpen() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  emitJson(payload: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(payload) }));
  }

  emitBinary(buffer: ArrayBuffer) {
    this.onmessage?.(new MessageEvent('message', { data: buffer }));
  }

  emitError() {
    this.onerror?.(new Event('error'));
  }

  emitClose(code = 1006) {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code } as CloseEvent);
  }

  parsedJsonMessages(): Array<Record<string, unknown>> {
    return this.sent
      .filter((item): item is string => typeof item === 'string')
      .map((item) => JSON.parse(item) as Record<string, unknown>);
  }

  binaryMessages(): ArrayBuffer[] {
    return this.sent.filter((item): item is ArrayBuffer => item instanceof ArrayBuffer);
  }
}

interface MockBufferSource {
  buffer: MockAudioBuffer | null;
  onended: (() => void) | null;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

interface MockAudioBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly duration: number;
  readonly data: Float32Array;
  copyToChannel: ReturnType<typeof vi.fn>;
  getChannelData: ReturnType<typeof vi.fn>;
}

interface MockScriptProcessor {
  onaudioprocess: ((ev: { inputBuffer: { getChannelData: (ch: number) => Float32Array } }) => void) | null;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

class MockAudioContext {
  static instances: MockAudioContext[] = [];

  sampleRate = 48000;
  currentTime = 1.0;
  state: AudioContextState = 'running';
  destination = {} as AudioDestinationNode;

  readonly createdBuffers: MockAudioBuffer[] = [];
  readonly createdSources: MockBufferSource[] = [];
  scriptProcessor: MockScriptProcessor | null = null;
  readonly resume = vi.fn().mockImplementation(async () => {
    this.state = 'running';
  });
  readonly close = vi.fn().mockImplementation(async () => {
    this.state = 'closed';
  });

  constructor() {
    MockAudioContext.instances.push(this);
  }

  createMediaStreamSource = vi.fn().mockReturnValue({
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  createGain = vi.fn().mockReturnValue({
    gain: { value: 1 },
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  createScriptProcessor = vi.fn().mockImplementation(() => {
    const processor: MockScriptProcessor = {
      onaudioprocess: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    this.scriptProcessor = processor;
    return processor;
  });

  createBuffer = vi.fn().mockImplementation((channels: number, length: number, sampleRate: number) => {
    const data = new Float32Array(length);
    const buffer: MockAudioBuffer = {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      data,
      copyToChannel: vi.fn((source: Float32Array) => {
        data.set(source);
      }),
      getChannelData: vi.fn(() => data),
    };
    this.createdBuffers.push(buffer);
    return buffer;
  });

  createBufferSource = vi.fn().mockImplementation(() => {
    const source: MockBufferSource = {
      buffer: null,
      onended: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    this.createdSources.push(source);
    return source;
  });
}

function makeMockStream() {
  const track = {
    kind: 'audio',
    enabled: true,
    stop: vi.fn(),
  };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, track };
}

function makeApi(overrides: Partial<ApiClient> = {}): ApiClient {
  return {
    createVoiceSession: vi.fn().mockResolvedValue({
      callSessionId: CALL_SESSION_ID,
      provider: 'gradium',
      websocketUrl: WS_URL,
      expiresAt: '2026-11-29T12:00:00.000Z',
    }),
    ...overrides,
  } as unknown as ApiClient;
}

function makePcm16Buffer(samples: readonly number[]): ArrayBuffer {
  const buf = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buf);
  samples.forEach((value, idx) => {
    view.setInt16(idx * 2, value, true);
  });
  return buf;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

interface InstalledBrowserMocks {
  readonly getUserMedia: ReturnType<typeof vi.fn>;
  readonly track: { enabled: boolean; stop: ReturnType<typeof vi.fn> };
  readonly restore: () => void;
}

function installBrowserVoiceMocks(options: { rejectMic?: Error } = {}): InstalledBrowserMocks {
  MockWebSocket.instances = [];
  MockAudioContext.instances = [];
  const { stream, track } = makeMockStream();

  const getUserMedia = options.rejectMic
    ? vi.fn().mockRejectedValue(options.rejectMic)
    : vi.fn().mockResolvedValue(stream);

  const origMediaDevices = navigator.mediaDevices;
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });

  const origWebSocket = globalThis.WebSocket;
  vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);

  const origAudioContext = (window as unknown as { AudioContext?: typeof AudioContext }).AudioContext;
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    value: MockAudioContext,
  });

  return {
    getUserMedia,
    track,
    restore: () => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: origMediaDevices,
      });
      vi.stubGlobal('WebSocket', origWebSocket);
      Object.defineProperty(window, 'AudioContext', {
        configurable: true,
        value: origAudioContext,
      });
    },
  };
}

function renderBar(props: {
  api?: ApiClient;
  onClose?: () => void;
  onActivity?: () => void;
  locale?: UiLocale;
} = {}) {
  const api = props.api ?? makeApi();
  const onClose = props.onClose ?? vi.fn();
  const onActivity = props.onActivity ?? vi.fn();
  const result = render(
    <I18nProvider initialLocale={props.locale ?? 'en'}>
      <BrowserCallBar
        api={api}
        conversationId={CONVERSATION_ID}
        onClose={onClose}
        onActivity={onActivity}
      />
    </I18nProvider>,
  );
  return { ...result, api, onClose, onActivity };
}

let activeRestore: (() => void) | null = null;

afterEach(() => {
  activeRestore?.();
  activeRestore = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// 1. Pure PCM16 + RMS helper tests
// ---------------------------------------------------------------------------

describe('PCM16 audio conversion helpers', () => {
  it('converts Float32 samples to little-endian Int16 PCM with accurate RMS and round-trips', () => {
    const input = new Float32Array([0, 0.5, -0.5, 1.5, -1.5]);
    const { buffer, rms } = float32ToPcm16(input);

    expect(buffer.byteLength).toBe(10);
    const view = new DataView(buffer);
    expect(view.getInt16(0, true)).toBe(0);
    expect(view.getInt16(2, true)).toBe(16384);
    expect(view.getInt16(4, true)).toBe(-16384);
    // Clamped to [-1, 1]
    expect(view.getInt16(6, true)).toBe(32767);
    expect(view.getInt16(8, true)).toBe(-32768);
    expect(rms).toBeCloseTo(Math.sqrt((0 + 0.25 + 0.25 + 1 + 1) / 5), 4);

    const roundTripped = pcm16ToFloat32(buffer);
    expect(roundTripped.length).toBe(5);
    expect(roundTripped[1]).toBeCloseTo(0.5, 3);
    expect(roundTripped[2]).toBeCloseTo(-0.5, 3);
    expect(roundTripped[4]).toBe(-1);
  });

  it('decodes base64 PCM16 payloads cleanly', () => {
    const pcm = makePcm16Buffer([1234, -5678]);
    const decoded = decodeBase64ToUint8Array(arrayBufferToBase64(pcm));
    const floats = pcm16ToFloat32(decoded);
    expect(floats[0]).toBeCloseTo(1234 / 32768, 4);
    expect(floats[1]).toBeCloseTo(-5678 / 32768, 4);
  });
});

// ---------------------------------------------------------------------------
// 2. Full BrowserCallBar + Gradium WS integration tests
// ---------------------------------------------------------------------------

describe('BrowserCallBar (Gradium real-time voice)', () => {
  it('connects on explicit tap, configures binary PCM16, streams mic audio, and displays ready + metrics', async () => {
    const mocks = installBrowserVoiceMocks();
    activeRestore = mocks.restore;
    const user = userEvent.setup();
    const { api } = renderBar();

    const bar = document.querySelector('[data-browser-call-bar]') as HTMLElement;
    expect(bar).toHaveAttribute('data-call-state', 'idle');
    expect(mocks.getUserMedia).not.toHaveBeenCalled();

    await user.click(within(bar).getByRole('button', { name: 'Call in the browser' }));

    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    expect(mocks.getUserMedia).toHaveBeenCalledWith({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    expect(api.createVoiceSession).toHaveBeenCalledWith(CONVERSATION_ID, expect.any(AbortSignal));

    const ws = MockWebSocket.instances[0]!;
    expect(ws.url).toBe(WS_URL);
    expect(ws.binaryType).toBe('arraybuffer');

    act(() => {
      ws.emitOpen();
    });

    expect(ws.parsedJsonMessages()).toContainEqual({
      type: 'config',
      audioOutputMode: 'binary',
      inputSampleRate: 48000,
      language: 'en',
    });

    act(() => {
      ws.emitJson({
        type: 'ready',
        callSessionId: CALL_SESSION_ID,
        conversationId: CONVERSATION_ID,
        provider: 'gradium',
        language: 'en',
        inputAudio: { encoding: 'pcm_s16le', sampleRate: 24000, channels: 1 },
        outputAudio: { encoding: 'pcm_s16le', sampleRate: 48000, channels: 1 },
        audioOutputMode: 'binary',
      });
      ws.emitJson({ type: 'state', status: 'listening' });
    });

    expect(bar).toHaveAttribute('data-call-state', 'connected');
    expect(bar).toHaveAttribute('data-voice-phase', 'listening');
    expect(within(bar).getByText('Gradium Live')).toBeInTheDocument();
    expect(within(bar).getByText('Listening')).toBeInTheDocument();

    // Simulate mic PCM capture frame -> binary PCM16 chunk sent over WS
    const ctx = MockAudioContext.instances[0]!;
    await waitFor(() => expect(ctx.scriptProcessor).not.toBeNull());
    act(() => {
      ctx.scriptProcessor!.onaudioprocess?.({
        inputBuffer: { getChannelData: () => new Float32Array([0.25, -0.25, 0.5, -0.5]) },
      });
    });

    const binaryFrames = ws.binaryMessages();
    expect(binaryFrames).toHaveLength(1);
    expect(binaryFrames[0]!.byteLength).toBe(8);

    // Emit latency metrics -> renders mono latency pill
    act(() => {
      ws.emitJson({
        type: 'metrics',
        turnId: 'turn-1',
        sttMs: 120,
        pipelineMs: 185,
        ttsFirstAudioMs: 80,
        ttsTotalMs: 410,
        firstAudibleMs: 385,
      });
    });
    expect(within(bar).getByText('385 ms')).toBeInTheDocument();
  });

  it('renders streaming partial and final transcripts cleanly and notifies onActivity', async () => {
    const mocks = installBrowserVoiceMocks();
    activeRestore = mocks.restore;
    const user = userEvent.setup();
    const onActivity = vi.fn();
    renderBar({ onActivity });

    await user.click(screen.getByRole('button', { name: 'Call in the browser' }));
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const ws = MockWebSocket.instances[0]!;

    act(() => {
      ws.emitOpen();
      ws.emitJson({
        type: 'ready',
        callSessionId: CALL_SESSION_ID,
        conversationId: CONVERSATION_ID,
        provider: 'gradium',
        language: 'en',
        inputAudio: { encoding: 'pcm_s16le', sampleRate: 24000, channels: 1 },
        outputAudio: { encoding: 'pcm_s16le', sampleRate: 48000, channels: 1 },
        audioOutputMode: 'binary',
      });
      ws.emitJson({
        type: 'transcript',
        turnId: 'live',
        speaker: 'guest',
        final: false,
        text: 'No hot water in',
      });
    });

    const log = screen.getByRole('log', { name: 'Live voice transcript' });
    expect(within(log).getByText('No hot water in')).toBeInTheDocument();
    expect(within(log).getByText('Live')).toBeInTheDocument();
    expect(onActivity).not.toHaveBeenCalled();

    // Final guest transcript replaces live partial without duplicating
    act(() => {
      ws.emitJson({
        type: 'transcript',
        turnId: 'turn-42',
        speaker: 'guest',
        final: true,
        text: 'No hot water in the shower.',
      });
      ws.emitJson({
        type: 'transcript',
        turnId: 'turn-42',
        speaker: 'concierge',
        final: true,
        text: 'I am checking the boiler right now and notifying our technician.',
      });
    });

    expect(within(log).queryByText('No hot water in')).toBeNull();
    expect(within(log).getByText('No hot water in the shower.')).toBeInTheDocument();
    expect(within(log).getByText('You')).toBeInTheDocument();
    expect(within(log).getByText('Concierge')).toBeInTheDocument();
    expect(
      within(log).getByText('I am checking the boiler right now and notifying our technician.'),
    ).toBeInTheDocument();
    expect(onActivity).toHaveBeenCalledTimes(2);
  });

  it('plays binary PCM16 and base64 fallback TTS gaplessly and stops instantly on barge-in', async () => {
    const mocks = installBrowserVoiceMocks();
    activeRestore = mocks.restore;
    const user = userEvent.setup();
    renderBar();

    await user.click(screen.getByRole('button', { name: 'Call in the browser' }));
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const ws = MockWebSocket.instances[0]!;
    const ctx = MockAudioContext.instances[0]!;

    act(() => {
      ws.emitOpen();
      ws.emitJson({
        type: 'ready',
        callSessionId: CALL_SESSION_ID,
        conversationId: CONVERSATION_ID,
        provider: 'gradium',
        language: 'en',
        inputAudio: { encoding: 'pcm_s16le', sampleRate: 24000, channels: 1 },
        outputAudio: { encoding: 'pcm_s16le', sampleRate: 48000, channels: 1 },
        audioOutputMode: 'binary',
      });
      ws.emitJson({
        type: 'tts_start',
        turnId: 'turn-tts',
        sampleRate: 48000,
        channels: 1,
        encoding: 'pcm_s16le',
      });
      ws.emitBinary(makePcm16Buffer([4000, -4000, 8000, -8000]));
      ws.emitJson({
        type: 'tts_audio',
        turnId: 'turn-tts',
        sampleRate: 48000,
        data: arrayBufferToBase64(makePcm16Buffer([2000, -2000, 1000, -1000])),
      });
    });

    expect(ctx.createdBuffers).toHaveLength(2);
    expect(ctx.createdBuffers[0]!.sampleRate).toBe(48000);
    expect(ctx.createdSources).toHaveLength(2);

    const firstStart = ctx.createdSources[0]!.start.mock.calls[0]![0] as number;
    const secondStart = ctx.createdSources[1]!.start.mock.calls[0]![0] as number;
    expect(secondStart).toBeCloseTo(firstStart + 4 / 48000, 6);

    // Click Interrupt -> stops all scheduled AudioBufferSourceNodes and sends barge_in
    await user.click(screen.getByRole('button', { name: 'Interrupt' }));

    expect(ctx.createdSources[0]!.stop).toHaveBeenCalledTimes(1);
    expect(ctx.createdSources[1]!.stop).toHaveBeenCalledTimes(1);
    expect(ws.parsedJsonMessages()).toContainEqual({ type: 'barge_in' });

    // Stale trailing binary frame before next tts_start must be ignored
    act(() => {
      ws.emitBinary(makePcm16Buffer([9000, -9000]));
    });
    expect(ctx.createdSources).toHaveLength(2);

    // Next tts_start re-enables playback; server tts_interrupted also stops it
    act(() => {
      ws.emitJson({
        type: 'tts_start',
        turnId: 'turn-tts-2',
        sampleRate: 48000,
        channels: 1,
        encoding: 'pcm_s16le',
      });
      ws.emitBinary(makePcm16Buffer([5000, -5000]));
    });
    expect(ctx.createdSources).toHaveLength(3);

    act(() => {
      ws.emitJson({ type: 'tts_interrupted', turnId: 'turn-tts-2', reason: 'barge_in' });
    });
    expect(ctx.createdSources[2]!.stop).toHaveBeenCalledTimes(1);
  });

  it('toggles mute on mic track + WS, flushes end_of_speech, and cleans up fully on hangup', async () => {
    const mocks = installBrowserVoiceMocks();
    activeRestore = mocks.restore;
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderBar({ onClose });

    await user.click(screen.getByRole('button', { name: 'Call in the browser' }));
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const ws = MockWebSocket.instances[0]!;
    const ctx = MockAudioContext.instances[0]!;

    act(() => {
      ws.emitOpen();
      ws.emitJson({
        type: 'ready',
        callSessionId: CALL_SESSION_ID,
        conversationId: CONVERSATION_ID,
        provider: 'gradium',
        language: 'en',
        inputAudio: { encoding: 'pcm_s16le', sampleRate: 24000, channels: 1 },
        outputAudio: { encoding: 'pcm_s16le', sampleRate: 48000, channels: 1 },
        audioOutputMode: 'binary',
      });
      ws.emitJson({ type: 'state', status: 'listening' });
    });

    // Send turn (end_of_speech)
    await user.click(screen.getByRole('button', { name: 'Send turn' }));
    expect(ws.parsedJsonMessages()).toContainEqual({ type: 'end_of_speech' });

    // Mute
    await user.click(screen.getByRole('button', { name: 'Mute' }));
    expect(mocks.track.enabled).toBe(false);
    expect(ws.parsedJsonMessages()).toContainEqual({ type: 'mute', muted: true });

    // Mic audio captured while muted is NOT sent
    const prevBinaryCount = ws.binaryMessages().length;
    await waitFor(() => expect(ctx.scriptProcessor).not.toBeNull());
    act(() => {
      ctx.scriptProcessor!.onaudioprocess?.({
        inputBuffer: { getChannelData: () => new Float32Array([0.3, -0.3]) },
      });
    });
    expect(ws.binaryMessages().length).toBe(prevBinaryCount);

    // Unmute
    await user.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(mocks.track.enabled).toBe(true);
    expect(ws.parsedJsonMessages()).toContainEqual({ type: 'mute', muted: false });

    // Hang up -> sends hangup, closes WS, stops track, closes AudioContext, calls onClose
    await user.click(screen.getByRole('button', { name: 'Hang up' }));
    expect(ws.parsedJsonMessages()).toContainEqual({ type: 'hangup' });
    expect(ws.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect(mocks.track.stop).toHaveBeenCalledTimes(1);
    expect(ctx.close).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('handles human takeover by stopping audio, preserving transcript, and showing takeover banner', async () => {
    const mocks = installBrowserVoiceMocks();
    activeRestore = mocks.restore;
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderBar({ onClose });

    await user.click(screen.getByRole('button', { name: 'Call in the browser' }));
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const ws = MockWebSocket.instances[0]!;
    const ctx = MockAudioContext.instances[0]!;

    act(() => {
      ws.emitOpen();
      ws.emitJson({
        type: 'ready',
        callSessionId: CALL_SESSION_ID,
        conversationId: CONVERSATION_ID,
        provider: 'gradium',
        language: 'en',
        inputAudio: { encoding: 'pcm_s16le', sampleRate: 24000, channels: 1 },
        outputAudio: { encoding: 'pcm_s16le', sampleRate: 48000, channels: 1 },
        audioOutputMode: 'binary',
      });
      ws.emitJson({
        type: 'transcript',
        turnId: 't1',
        speaker: 'guest',
        final: true,
        text: 'Can I speak to a manager please?',
      });
      ws.emitJson({
        type: 'tts_start',
        turnId: 't1',
        sampleRate: 48000,
        channels: 1,
        encoding: 'pcm_s16le',
      });
      ws.emitBinary(makePcm16Buffer([3000, -3000]));
      ws.emitJson({
        type: 'takeover',
        reason: 'human_control',
        message: 'A human team member has joined your conversation in chat.',
      });
      // Server follows takeover with ended(reason: 'takeover')
      ws.emitJson({
        type: 'ended',
        reason: 'takeover',
        message: 'A human team member has joined your conversation in chat.',
      });
    });

    const bar = document.querySelector('[data-browser-call-bar]') as HTMLElement;
    expect(bar).toHaveAttribute('data-call-state', 'takeover');
    expect(ctx.createdSources[0]!.stop).toHaveBeenCalledTimes(1);
    expect(mocks.track.stop).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText('A human team member has joined your conversation in chat.'),
    ).toBeInTheDocument();
    // Transcript preserved
    expect(screen.getByText('Can I speak to a manager please?')).toBeInTheDocument();
    // Does not forcibly unmount until guest taps Close
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows localized mic denied error without calling createVoiceSession when permission is rejected', async () => {
    const deniedErr = new DOMException('Permission denied', 'NotAllowedError');
    const mocks = installBrowserVoiceMocks({ rejectMic: deniedErr });
    activeRestore = mocks.restore;
    const user = userEvent.setup();
    const { api } = renderBar();

    await user.click(screen.getByRole('button', { name: 'Call in the browser' }));

    const bar = document.querySelector('[data-browser-call-bar]') as HTMLElement;
    await waitFor(() => expect(bar).toHaveAttribute('data-call-state', 'error'));
    expect(api.createVoiceSession).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Microphone permission was denied. Allow mic access in your browser settings to call, or continue typing in chat.',
    );
  });

  it('surfaces API errors cleanly and supports Spanish & German localized controls', async () => {
    const mocks = installBrowserVoiceMocks();
    activeRestore = mocks.restore;
    const user = userEvent.setup();
    const api = makeApi({
      createVoiceSession: vi.fn().mockRejectedValueOnce(
        new ApiClientError({
          status: 503,
          code: 'config_missing',
          messageKey: 'errors.upstream_failed',
          detail: 'Voice not configured',
        }),
      ),
    });

    renderBar({ api, locale: 'es' });
    await user.click(screen.getByRole('button', { name: 'Llamar desde el navegador' }));

    const bar = document.querySelector('[data-browser-call-bar]') as HTMLElement;
    await waitFor(() => expect(bar).toHaveAttribute('data-call-state', 'error'));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(mocks.track.stop).toHaveBeenCalledTimes(1);
  });

  it('keeps call active on recoverable error and allows dismissing notice', async () => {
    const mocks = installBrowserVoiceMocks();
    activeRestore = mocks.restore;
    const user = userEvent.setup();
    renderBar({ locale: 'de' });

    await user.click(screen.getByRole('button', { name: 'Im Browser anrufen' }));
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const ws = MockWebSocket.instances[0]!;

    act(() => {
      ws.emitOpen();
      ws.emitJson({
        type: 'ready',
        callSessionId: CALL_SESSION_ID,
        conversationId: CONVERSATION_ID,
        provider: 'gradium',
        language: 'de',
        inputAudio: { encoding: 'pcm_s16le', sampleRate: 24000, channels: 1 },
        outputAudio: { encoding: 'pcm_s16le', sampleRate: 48000, channels: 1 },
        audioOutputMode: 'binary',
      });
      ws.emitJson({
        type: 'error',
        code: 'tts_failed',
        message: 'Voice synthesis failed for this reply; transcript is still available in chat.',
        recoverable: true,
      });
    });

    const bar = document.querySelector('[data-browser-call-bar]') as HTMLElement;
    expect(bar).toHaveAttribute('data-call-state', 'connected');
    expect(screen.getByRole('button', { name: 'Stumm' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unterbrechen' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Auflegen' })).toBeInTheDocument();
    expect(
      screen.getByText('Voice synthesis failed for this reply; transcript is still available in chat.'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Hinweis schließen' }));
    expect(
      screen.queryByText(
        'Voice synthesis failed for this reply; transcript is still available in chat.',
      ),
    ).toBeNull();
  });

  it('preserves mute state across barge-in and handles unexpected socket drop & unmount cleanup', async () => {
    const mocks = installBrowserVoiceMocks();
    activeRestore = mocks.restore;
    const user = userEvent.setup();
    const { unmount } = renderBar();

    await user.click(screen.getByRole('button', { name: 'Call in the browser' }));
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    const ws = MockWebSocket.instances[0]!;
    const ctx = MockAudioContext.instances[0]!;

    act(() => {
      ws.emitOpen();
      ws.emitJson({
        type: 'ready',
        callSessionId: CALL_SESSION_ID,
        conversationId: CONVERSATION_ID,
        provider: 'gradium',
        language: 'en',
        inputAudio: { encoding: 'pcm_s16le', sampleRate: 24000, channels: 1 },
        outputAudio: { encoding: 'pcm_s16le', sampleRate: 48000, channels: 1 },
        audioOutputMode: 'binary',
      });
    });

    // Mute, then server emits tts_interrupted + state:listening after barge_in -> mute stays active
    await user.click(screen.getByRole('button', { name: 'Mute' }));
    expect(mocks.track.enabled).toBe(false);
    act(() => {
      ws.emitJson({ type: 'tts_interrupted', turnId: 't1', reason: 'barge_in' });
      ws.emitJson({ type: 'state', status: 'listening' });
    });
    expect(screen.getByRole('button', { name: 'Unmute' })).toHaveAttribute('aria-pressed', 'true');
    expect(mocks.track.enabled).toBe(false);

    // Unexpected socket drop -> surfaces localized connection lost error & cleans up media
    act(() => {
      ws.emitClose(1006);
    });
    const bar = document.querySelector('[data-browser-call-bar]') as HTMLElement;
    expect(bar).toHaveAttribute('data-call-state', 'error');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Voice connection closed unexpectedly. Your transcript is saved in chat.',
    );
    expect(mocks.track.stop).toHaveBeenCalledTimes(1);
    expect(ctx.close).toHaveBeenCalledTimes(1);

    unmount();
  });
});
