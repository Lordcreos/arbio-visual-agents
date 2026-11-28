/**
 * Pure PCM s16le / WAV utilities for voice streaming, resampling, VAD energy, and E2E audio files.
 * Zero external dependencies.
 */

/**
 * Resamples mono 16-bit signed little-endian PCM using linear interpolation.
 * Fast and clean for speech sample-rate conversions (e.g. 48 kHz <-> 24 kHz <-> 16 kHz).
 */
export function resamplePcm16(pcm: Buffer, fromRate: number, toRate: number): Buffer {
  if (fromRate <= 0 || toRate <= 0) {
    throw new Error(`Invalid sample rates: from=${fromRate}, to=${toRate}`);
  }
  if (fromRate === toRate || pcm.length < 2) {
    return pcm;
  }

  const inSamples = Math.floor(pcm.length / 2);
  const ratio = fromRate / toRate;
  const outSamples = Math.max(1, Math.floor(inSamples / ratio));
  const out = Buffer.allocUnsafe(outSamples * 2);

  for (let i = 0; i < outSamples; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.min(inSamples - 1, Math.floor(srcPos));
    const idx1 = Math.min(inSamples - 1, idx0 + 1);
    const frac = srcPos - idx0;
    const s0 = pcm.readInt16LE(idx0 * 2);
    const s1 = pcm.readInt16LE(idx1 * 2);
    const interp = Math.round(s0 + (s1 - s0) * frac);
    const clamped = Math.max(-32768, Math.min(32767, interp));
    out.writeInt16LE(clamped, i * 2);
  }
  return out;
}

/**
 * Computes normalized RMS energy in [0, 1] for mono 16-bit signed LE PCM.
 * Useful for server-side barge-in detection and fallback silence VAD.
 */
export function computeRmsEnergy(pcm: Buffer): number {
  const sampleCount = Math.floor(pcm.length / 2);
  if (sampleCount === 0) return 0;

  let sumSq = 0;
  for (let i = 0; i < sampleCount; i++) {
    const sample = pcm.readInt16LE(i * 2) / 32768;
    sumSq += sample * sample;
  }
  return Math.sqrt(sumSq / sampleCount);
}

/**
 * Wraps raw mono/stereo 16-bit signed LE PCM in a standard 44-byte RIFF/WAVE container.
 */
export function encodeWav(pcm: Buffer, sampleRate: number, channels = 1): Buffer {
  const bitsPerSample = 16;
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

/**
 * Decodes a standard uncompressed 16-bit PCM WAV buffer into raw PCM bytes + sampleRate.
 */
export function decodeWav(wav: Buffer): { pcm: Buffer; sampleRate: number; channels: number } {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Invalid WAV header');
  }
  let offset = 12;
  let sampleRate = 24000;
  let channels = 1;
  while (offset + 8 <= wav.length) {
    const chunkId = wav.toString('ascii', offset, offset + 4);
    const chunkSize = wav.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    if (chunkId === 'fmt ') {
      const audioFormat = wav.readUInt16LE(dataStart);
      if (audioFormat !== 1) {
        throw new Error(`Unsupported WAV audio format: ${audioFormat} (expected PCM=1)`);
      }
      channels = wav.readUInt16LE(dataStart + 2);
      sampleRate = wav.readUInt32LE(dataStart + 4);
    } else if (chunkId === 'data') {
      const pcm = wav.subarray(dataStart, Math.min(wav.length, dataStart + chunkSize));
      return { pcm: Buffer.from(pcm), sampleRate, channels };
    }
    offset = dataStart + chunkSize + (chunkSize % 2);
  }
  throw new Error('WAV missing data chunk');
}

/** Creates silent 16-bit PCM buffer of the requested duration in milliseconds. */
export function createSilencePcm16(durationMs: number, sampleRate: number): Buffer {
  const samples = Math.max(1, Math.round((durationMs / 1000) * sampleRate));
  return Buffer.alloc(samples * 2);
}
