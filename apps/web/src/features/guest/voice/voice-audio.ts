import {
  VOICE_INPUT_SAMPLE_RATE,
  VOICE_OUTPUT_SAMPLE_RATE,
  computeFloat32Rms,
  float32ToPcm16Le,
  pcm16LeToFloat32,
  resampleFloat32,
} from '../../../lib/voice-types';

type WebkitAudioWindow = Window & {
  webkitAudioContext?: typeof AudioContext;
};

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const ctor =
    window.AudioContext ?? (window as WebkitAudioWindow).webkitAudioContext ?? null;
  return typeof ctor === 'function' ? ctor : null;
}

/** Returns true when this browser supports getUserMedia, Web Audio, and WebSockets. */
export function isVoiceBrowserSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (typeof WebSocket === 'undefined') return false;
  if (typeof navigator.mediaDevices?.getUserMedia !== 'function') return false;
  return getAudioContextConstructor() !== null;
}

const PCM_CAPTURE_PROCESSOR_NAME = 'arbio-pcm-capture-processor';

function buildWorkletProcessorSource(chunkDurationMs: number): string {
  return `
class ArbioPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._targetFrames = Math.max(128, Math.round((sampleRate * ${chunkDurationMs}) / 1000));
    this._buffer = new Float32Array(this._targetFrames);
    this._offset = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channel = input[0];
    if (!channel || channel.length === 0) return true;

    let readIndex = 0;
    while (readIndex < channel.length) {
      const remaining = this._targetFrames - this._offset;
      const toCopy = Math.min(remaining, channel.length - readIndex);
      this._buffer.set(channel.subarray(readIndex, readIndex + toCopy), this._offset);
      this._offset += toCopy;
      readIndex += toCopy;

      if (this._offset >= this._targetFrames) {
        const chunk = this._buffer;
        this.port.postMessage(chunk, [chunk.buffer]);
        this._buffer = new Float32Array(this._targetFrames);
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('${PCM_CAPTURE_PROCESSOR_NAME}', ArbioPcmCaptureProcessor);
`;
}

export interface AudioCaptureOptions {
  readonly targetSampleRate?: number;
  readonly chunkDurationMs?: number;
  readonly onAudioChunk: (pcmBuffer: ArrayBuffer, rmsLevel: number) => void;
}

/**
 * Captures mono microphone audio via `getUserMedia`, buffers ~80ms chunks in an inline
 * `AudioWorkletNode` (with `ScriptProcessorNode` fallback), resamples to 24000 Hz, and
 * emits little-endian 16-bit signed PCM (`pcm_s16le`) frames with RMS metering.
 */
export class AudioCaptureController {
  private readonly targetSampleRate: number;
  private readonly chunkDurationMs: number;
  private readonly onAudioChunk: (pcmBuffer: ArrayBuffer, rmsLevel: number) => void;

  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private muted = false;
  private stopped = false;

  constructor(options: AudioCaptureOptions) {
    this.targetSampleRate = options.targetSampleRate ?? VOICE_INPUT_SAMPLE_RATE;
    this.chunkDurationMs = options.chunkDurationMs ?? 80;
    this.onAudioChunk = options.onAudioChunk;
  }

  async start(): Promise<void> {
    this.stopped = false;
    const AudioCtx = getAudioContextConstructor();
    if (!AudioCtx || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new TypeError('Browser audio capture is not supported.');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    if (this.stopped) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    this.stream = stream;
    for (const track of stream.getAudioTracks()) {
      track.enabled = !this.muted;
    }

    let ctx: AudioContext;
    try {
      ctx = new AudioCtx({ sampleRate: this.targetSampleRate });
    } catch {
      ctx = new AudioCtx();
    }

    if (this.stopped) {
      await ctx.close().catch(() => undefined);
      for (const track of stream.getTracks()) track.stop();
      this.stream = null;
      return;
    }

    this.context = ctx;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => undefined);
    }

    const source = ctx.createMediaStreamSource(stream);
    this.sourceNode = source;

    // Silent sink keeps AudioWorklet / ScriptProcessor pulling without echoing mic audio.
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    silentGain.connect(ctx.destination);
    this.silentGain = silentGain;

    const attachedWorklet = await this.tryAttachWorklet(ctx, source, silentGain);
    if (!attachedWorklet && !this.stopped) {
      this.attachScriptProcessorFallback(ctx, source, silentGain);
    }
  }

  private async tryAttachWorklet(
    ctx: AudioContext,
    source: MediaStreamAudioSourceNode,
    sink: GainNode,
  ): Promise<boolean> {
    if (
      typeof AudioWorkletNode === 'undefined' ||
      typeof ctx.audioWorklet?.addModule !== 'function' ||
      typeof Blob === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      return false;
    }

    const blob = new Blob([buildWorkletProcessorSource(this.chunkDurationMs)], {
      type: 'application/javascript',
    });
    const url = URL.createObjectURL(blob);

    try {
      await ctx.audioWorklet.addModule(url);
      if (this.stopped) return true;

      const node = new AudioWorkletNode(ctx, PCM_CAPTURE_PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
      });
      node.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (this.stopped || this.muted) return;
        const samples = event.data;
        if (samples instanceof Float32Array && samples.length > 0) {
          this.emitFloat32Chunk(samples, ctx.sampleRate);
        }
      };

      source.connect(node);
      node.connect(sink);
      this.workletNode = node;
      return true;
    } catch {
      return false;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  private attachScriptProcessorFallback(
    ctx: AudioContext,
    source: MediaStreamAudioSourceNode,
    sink: GainNode,
  ): void {
    if (typeof ctx.createScriptProcessor !== 'function') return;

    const targetFrames = Math.max(
      128,
      Math.round((ctx.sampleRate * this.chunkDurationMs) / 1000),
    );
    let pending = new Float32Array(targetFrames);
    let offset = 0;

    const processor = ctx.createScriptProcessor(2048, 1, 1);
    processor.onaudioprocess = (event: AudioProcessingEvent) => {
      if (this.stopped || this.muted) return;
      const input = event.inputBuffer.getChannelData(0);
      let readIndex = 0;
      while (readIndex < input.length) {
        const remaining = targetFrames - offset;
        const toCopy = Math.min(remaining, input.length - readIndex);
        pending.set(input.subarray(readIndex, readIndex + toCopy), offset);
        offset += toCopy;
        readIndex += toCopy;

        if (offset >= targetFrames) {
          this.emitFloat32Chunk(pending, ctx.sampleRate);
          pending = new Float32Array(targetFrames);
          offset = 0;
        }
      }
    };

    source.connect(processor);
    processor.connect(sink);
    this.scriptNode = processor;
  }

  private emitFloat32Chunk(samples: Float32Array, sourceRate: number): void {
    const rms = computeFloat32Rms(samples);
    const resampled =
      sourceRate === this.targetSampleRate
        ? samples
        : resampleFloat32(samples, sourceRate, this.targetSampleRate);
    const pcmBuffer = float32ToPcm16Le(resampled);
    this.onAudioChunk(pcmBuffer, rms);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
  }

  isRunning(): boolean {
    return !this.stopped && this.stream !== null;
  }

  async stop(): Promise<void> {
    this.stopped = true;

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      try {
        this.workletNode.disconnect();
      } catch {
        // ignore disconnect errors
      }
      this.workletNode = null;
    }

    if (this.scriptNode) {
      this.scriptNode.onaudioprocess = null;
      try {
        this.scriptNode.disconnect();
      } catch {
        // ignore disconnect errors
      }
      this.scriptNode = null;
    }

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore disconnect errors
      }
      this.sourceNode = null;
    }

    if (this.silentGain) {
      try {
        this.silentGain.disconnect();
      } catch {
        // ignore disconnect errors
      }
      this.silentGain = null;
    }

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }

    if (this.context) {
      const ctx = this.context;
      this.context = null;
      if (ctx.state !== 'closed') {
        await ctx.close().catch(() => undefined);
      }
    }
  }
}

/**
 * Gapless streaming PCM s16le playback queue backed by Web Audio `AudioBufferSourceNode`.
 * Tracks every scheduled source in a `Set` so `stopAll()` cancels playback instantaneously
 * on guest barge-in, takeover, or hang-up.
 */
export class PcmPlaybackQueue {
  private context: AudioContext | null = null;
  private readonly activeSources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private closed = false;

  /** Pre-warms and resumes AudioContext inside a user gesture to satisfy browser autoplay rules. */
  ensureReady(sampleRate = VOICE_OUTPUT_SAMPLE_RATE): void {
    if (this.closed) {
      this.closed = false;
    }
    const ctx = this.getOrCreateContext(sampleRate);
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
  }

  private getOrCreateContext(sampleRate: number): AudioContext | null {
    if (this.context && this.context.state !== 'closed') {
      return this.context;
    }
    const AudioCtx = getAudioContextConstructor();
    if (!AudioCtx) return null;

    try {
      this.context = new AudioCtx({ sampleRate });
    } catch {
      this.context = new AudioCtx();
    }
    return this.context;
  }

  enqueue(pcmBuffer: ArrayBuffer, sampleRate = VOICE_OUTPUT_SAMPLE_RATE): void {
    if (this.closed || pcmBuffer.byteLength < 2) return;
    const ctx = this.getOrCreateContext(sampleRate);
    if (!ctx) return;

    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    const samples = pcm16LeToFloat32(pcmBuffer);
    if (samples.length === 0) return;

    const audioBuffer = ctx.createBuffer(1, samples.length, sampleRate);
    audioBuffer.getChannelData(0).set(samples);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    const startAt = Math.max(ctx.currentTime + 0.005, this.nextStartTime);
    this.nextStartTime = startAt + audioBuffer.duration;

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
      try {
        source.disconnect();
      } catch {
        // ignore disconnect errors
      }
    };

    try {
      source.start(startAt);
    } catch {
      this.activeSources.delete(source);
    }
  }

  stopAll(): void {
    for (const source of Array.from(this.activeSources)) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Source may already have ended.
      }
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
    }
    this.activeSources.clear();
    this.nextStartTime = 0;
  }

  async close(): Promise<void> {
    this.stopAll();
    this.closed = true;
    if (this.context) {
      const ctx = this.context;
      this.context = null;
      if (ctx.state !== 'closed') {
        await ctx.close().catch(() => undefined);
      }
    }
  }
}
