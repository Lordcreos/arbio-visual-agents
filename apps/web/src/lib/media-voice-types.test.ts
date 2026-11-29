import { describe, expect, it } from 'vitest';
import {
  GuestCaseMediaListResponse,
  MAX_PHOTOS_PER_TARGET,
  MediaSignedUrlResponse,
  MultipartUploadResponse,
  StoredPhotoEvidenceData,
  parseStoredPhotoEvidenceData,
} from './media-types';
import {
  arrayBufferToBase64,
  base64ToArrayBuffer,
  computeFloat32Rms,
  decodeServerVoiceMessage,
  encodeClientVoiceMessage,
  float32ToPcm16Le,
  pcm16LeToFloat32,
  resampleFloat32,
  type ClientVoiceControlMessage,
} from './voice-types';

const SAMPLE_ATTACHMENT_ID = '11111111-1111-4111-8111-111111111111';
const SAMPLE_TARGET_ID = '22222222-2222-4222-8222-222222222222';
const SAMPLE_CASE_ID = '33333333-3333-4333-8333-333333333333';
const SAMPLE_EVIDENCE_ID = '44444444-4444-4444-8444-444444444444';
const SAMPLE_MESSAGE_ID = '55555555-5555-4555-8555-555555555555';
const SAMPLE_SHA256 = 'a'.repeat(64);
const SAMPLE_ISO = '2026-11-28T10:00:00.000Z';

function buildSummary(overrides: Record<string, unknown> = {}) {
  return {
    attachmentId: SAMPLE_ATTACHMENT_ID,
    targetType: 'intake',
    targetId: SAMPLE_TARGET_ID,
    messageId: null,
    status: 'finalized',
    mimeType: 'image/jpeg',
    byteSize: 24576,
    sha256: SAMPLE_SHA256,
    exifStripped: true,
    createdAt: SAMPLE_ISO,
    ...overrides,
  };
}

describe('media-types Zod schemas', () => {
  describe('MultipartUploadResponse', () => {
    it('accepts a valid multipart upload response', () => {
      const parsed = MultipartUploadResponse.parse({
        attachments: [buildSummary({ messageId: SAMPLE_MESSAGE_ID, status: 'analyzed', mimeType: 'image/webp' })],
        evidenceIds: [SAMPLE_EVIDENCE_ID],
        replayed: false,
      });

      expect(parsed.attachments).toHaveLength(1);
      expect(parsed.attachments[0]?.exifStripped).toBe(true);
      expect(parsed.evidenceIds).toEqual([SAMPLE_EVIDENCE_ID]);
      expect(parsed.replayed).toBe(false);
    });

    it('rejects empty attachments, > 5 attachments, unstripped EXIF, invalid sha256, and extra keys', () => {
      expect(
        MultipartUploadResponse.safeParse({
          attachments: [],
          evidenceIds: [],
          replayed: false,
        }).success,
      ).toBe(false);

      expect(
        MultipartUploadResponse.safeParse({
          attachments: Array.from({ length: MAX_PHOTOS_PER_TARGET + 1 }, () => buildSummary()),
          evidenceIds: [],
          replayed: false,
        }).success,
      ).toBe(false);

      expect(
        MultipartUploadResponse.safeParse({
          attachments: [buildSummary({ exifStripped: false })],
          evidenceIds: [],
          replayed: false,
        }).success,
      ).toBe(false);

      expect(
        MultipartUploadResponse.safeParse({
          attachments: [buildSummary({ sha256: 'not-a-sha256' })],
          evidenceIds: [],
          replayed: false,
        }).success,
      ).toBe(false);

      expect(
        MultipartUploadResponse.safeParse({
          attachments: [buildSummary({ unexpectedField: 'leak' })],
          evidenceIds: [],
          replayed: false,
        }).success,
      ).toBe(false);
    });
  });

  describe('GuestCaseMediaListResponse', () => {
    it('accepts valid case media lists (including empty)', () => {
      const valid = GuestCaseMediaListResponse.parse({
        caseId: SAMPLE_CASE_ID,
        photos: [
          {
            attachmentId: SAMPLE_ATTACHMENT_ID,
            signedUrl: 'https://storage.arbio.local/signed/photo-1.jpg',
            expiresAt: SAMPLE_ISO,
            mimeType: 'image/png',
            byteSize: 102400,
            createdAt: SAMPLE_ISO,
          },
        ],
      });
      expect(valid.caseId).toBe(SAMPLE_CASE_ID);
      expect(valid.photos).toHaveLength(1);

      const empty = GuestCaseMediaListResponse.parse({ caseId: SAMPLE_CASE_ID, photos: [] });
      expect(empty.photos).toEqual([]);
    });

    it('rejects malformed URLs, unsupported mime types, and extra fields on strict objects', () => {
      expect(
        GuestCaseMediaListResponse.safeParse({
          caseId: 'bad-id',
          photos: [],
        }).success,
      ).toBe(false);

      expect(
        GuestCaseMediaListResponse.safeParse({
          caseId: SAMPLE_CASE_ID,
          photos: [
            {
              attachmentId: SAMPLE_ATTACHMENT_ID,
              signedUrl: 'not-a-url',
              expiresAt: SAMPLE_ISO,
              mimeType: 'image/jpeg',
              byteSize: 1024,
              createdAt: SAMPLE_ISO,
            },
          ],
        }).success,
      ).toBe(false);

      expect(
        GuestCaseMediaListResponse.safeParse({
          caseId: SAMPLE_CASE_ID,
          photos: [
            {
              attachmentId: SAMPLE_ATTACHMENT_ID,
              signedUrl: 'https://storage.arbio.local/signed/photo-1.svg',
              expiresAt: SAMPLE_ISO,
              mimeType: 'image/svg+xml',
              byteSize: 1024,
              createdAt: SAMPLE_ISO,
            },
          ],
        }).success,
      ).toBe(false);

      expect(
        GuestCaseMediaListResponse.safeParse({
          caseId: SAMPLE_CASE_ID,
          photos: [],
          extra: true,
        }).success,
      ).toBe(false);
    });
  });

  describe('MediaSignedUrlResponse', () => {
    it('accepts a valid signed URL payload', () => {
      const parsed = MediaSignedUrlResponse.parse({
        attachmentId: SAMPLE_ATTACHMENT_ID,
        signedUrl: 'https://storage.arbio.local/object/sign/123',
        expiresAt: SAMPLE_ISO,
        expiresInSeconds: 300,
        mimeType: 'image/heic',
      });
      expect(parsed.expiresInSeconds).toBe(300);
      expect(parsed.mimeType).toBe('image/heic');
    });

    it('rejects non-positive TTL, invalid URL, or extra properties', () => {
      expect(
        MediaSignedUrlResponse.safeParse({
          attachmentId: SAMPLE_ATTACHMENT_ID,
          signedUrl: 'https://storage.arbio.local/object/sign/123',
          expiresAt: SAMPLE_ISO,
          expiresInSeconds: 0,
          mimeType: 'image/jpeg',
        }).success,
      ).toBe(false);

      expect(
        MediaSignedUrlResponse.safeParse({
          attachmentId: SAMPLE_ATTACHMENT_ID,
          signedUrl: 'relative/path.jpg',
          expiresAt: SAMPLE_ISO,
          expiresInSeconds: 60,
          mimeType: 'image/jpeg',
        }).success,
      ).toBe(false);

      expect(
        MediaSignedUrlResponse.safeParse({
          attachmentId: SAMPLE_ATTACHMENT_ID,
          signedUrl: 'https://storage.arbio.local/object/sign/123',
          expiresAt: SAMPLE_ISO,
          expiresInSeconds: 60,
          mimeType: 'image/jpeg',
          storagePath: 'secret/path',
        }).success,
      ).toBe(false);
    });
  });

  describe('StoredPhotoEvidenceData & parseStoredPhotoEvidenceData', () => {
    const validCompleted = {
      source: 'guest_photo',
      observedBy: 'model',
      verifiedFact: false,
      attachmentId: SAMPLE_ATTACHMENT_ID,
      sha256: SAMPLE_SHA256,
      mimeType: 'image/jpeg',
      byteSize: 81920,
      exifStripped: true,
      analysisStatus: 'completed',
      analysisModel: 'gemini-2.5-flash',
      analysisLatencyMs: 640,
      analyzedAt: SAMPLE_ISO,
      observation: {
        photoIndex: 0,
        sceneType: 'bathroom sink',
        observations: ['Standing water beneath the P-trap'],
        issuesDetected: [
          {
            type: 'water_leak',
            severity: 'high',
            description: 'Active drip under bathroom sink pipe.',
          },
        ],
        consistentWithGuestClaim: 'yes',
        safetyHazard: false,
        peopleVisible: false,
        textInImage: null,
        confidence: 0.91,
      },
      caseSummary: 'Visible water pooling under bathroom sink.',
      promptInjectionInImageDetected: false,
    } as const;

    it('parses valid pending and analyzed photo evidence payloads', () => {
      const completed = parseStoredPhotoEvidenceData(validCompleted);
      expect(completed).not.toBeNull();
      expect(completed?.verifiedFact).toBe(false);
      expect(completed?.observation?.issuesDetected[0]?.type).toBe('water_leak');

      const pending = StoredPhotoEvidenceData.parse({
        source: 'guest_photo',
        observedBy: 'guest',
        verifiedFact: false,
        attachmentId: SAMPLE_ATTACHMENT_ID,
        sha256: SAMPLE_SHA256,
        mimeType: 'image/png',
        byteSize: 4096,
        exifStripped: true,
        analysisStatus: 'pending',
      });
      expect(pending.analysisStatus).toBe('pending');
    });

    it('rejects verifiedFact=true, out-of-range confidence, invalid sha256, and non-object inputs', () => {
      expect(parseStoredPhotoEvidenceData({ ...validCompleted, verifiedFact: true })).toBeNull();
      expect(parseStoredPhotoEvidenceData({ ...validCompleted, exifStripped: false })).toBeNull();
      expect(parseStoredPhotoEvidenceData({ ...validCompleted, sha256: 'short' })).toBeNull();
      expect(
        parseStoredPhotoEvidenceData({
          ...validCompleted,
          observation: { ...validCompleted.observation, confidence: 1.5 },
        }),
      ).toBeNull();
      expect(parseStoredPhotoEvidenceData(null)).toBeNull();
      expect(parseStoredPhotoEvidenceData('not-an-object')).toBeNull();
    });
  });
});

describe('voice-types protocol codecs', () => {
  describe('encodeClientVoiceMessage', () => {
    it('encodes all valid client control message variants', () => {
      const messages: ClientVoiceControlMessage[] = [
        { type: 'audio', data: 'AAAA', sampleRate: 24000 },
        { type: 'audio', data: 'BBBB' },
        { type: 'end_of_speech' },
        { type: 'mute', muted: true },
        { type: 'mute', muted: false },
        { type: 'barge_in' },
        { type: 'hangup' },
        { type: 'config', audioOutputMode: 'binary', inputSampleRate: 24000, language: 'en' },
        { type: 'ping' },
      ];

      for (const msg of messages) {
        const encoded = encodeClientVoiceMessage(msg);
        expect(JSON.parse(encoded)).toEqual(msg);
      }
    });

    it('throws on invalid client payloads', () => {
      expect(() =>
        encodeClientVoiceMessage({ type: 'audio', data: '' } as unknown as ClientVoiceControlMessage),
      ).toThrow();
      expect(() =>
        encodeClientVoiceMessage({ type: 'audio', data: 'AA==', sampleRate: 1000 } as unknown as ClientVoiceControlMessage),
      ).toThrow();
      expect(() =>
        encodeClientVoiceMessage({ type: 'mute', muted: 'yes' } as unknown as ClientVoiceControlMessage),
      ).toThrow();
      expect(() =>
        encodeClientVoiceMessage({ type: 'unknown' } as unknown as ClientVoiceControlMessage),
      ).toThrow();
    });
  });

  describe('decodeServerVoiceMessage', () => {
    it('decodes every valid server voice frame variant', () => {
      const frames = [
        {
          type: 'ready',
          callSessionId: 'call-1',
          conversationId: 'conv-1',
          provider: 'gradium',
          language: 'en',
          inputAudio: { encoding: 'pcm_s16le', sampleRate: 24000, channels: 1 },
          outputAudio: { encoding: 'pcm_s16le', sampleRate: 48000, channels: 1 },
          audioOutputMode: 'binary',
        },
        { type: 'state', status: 'listening' },
        {
          type: 'transcript',
          turnId: 'turn-1',
          speaker: 'guest',
          final: false,
          text: 'There is no hot...',
        },
        {
          type: 'transcript',
          turnId: 'turn-1',
          speaker: 'guest',
          final: true,
          text: 'There is no hot water.',
          messageId: SAMPLE_MESSAGE_ID,
          caseId: SAMPLE_CASE_ID,
          caseReference: 'AV-2611-0281',
          language: 'en',
        },
        {
          type: 'transcript',
          turnId: 'turn-2',
          speaker: 'concierge',
          final: true,
          text: 'Please evacuate immediately and call 112.',
          safetyEmergency: true,
        },
        {
          type: 'tts_start',
          turnId: 'turn-2',
          sampleRate: 48000,
          channels: 1,
          encoding: 'pcm_s16le',
          messageId: SAMPLE_MESSAGE_ID,
        },
        {
          type: 'tts_audio',
          turnId: 'turn-2',
          data: 'AAECAw==',
          sampleRate: 48000,
        },
        { type: 'tts_end', turnId: 'turn-2', interrupted: false },
        { type: 'tts_interrupted', turnId: 'turn-2', reason: 'barge_in' },
        {
          type: 'metrics',
          turnId: 'turn-2',
          sttMs: 180,
          pipelineMs: 420,
          ttsFirstAudioMs: 95,
          ttsTotalMs: 620,
          firstAudibleMs: 695,
        },
        {
          type: 'takeover',
          reason: 'human_control',
          message: 'An Arbio specialist has joined your conversation.',
        },
        { type: 'ended', reason: 'hangup', message: 'Guest hung up' },
        { type: 'error', code: 'stt_timeout', message: 'STT timed out', recoverable: true },
        { type: 'pong' },
      ];

      for (const frame of frames) {
        expect(decodeServerVoiceMessage(JSON.stringify(frame))).toEqual(frame);
      }
    });

    it('returns null for malformed JSON, unknown message type, or schema violations', () => {
      expect(decodeServerVoiceMessage('{not-valid-json')).toBeNull();
      expect(decodeServerVoiceMessage(JSON.stringify({ type: 'mystery_event' }))).toBeNull();
      expect(decodeServerVoiceMessage(JSON.stringify({ type: 'state', status: 'invalid_state' }))).toBeNull();
      expect(
        decodeServerVoiceMessage(
          JSON.stringify({
            type: 'metrics',
            turnId: 'turn-1',
            sttMs: -5,
            pipelineMs: 100,
            ttsFirstAudioMs: null,
            ttsTotalMs: 200,
            firstAudibleMs: 300,
          }),
        ),
      ).toBeNull();
      expect(
        decodeServerVoiceMessage(
          JSON.stringify({
            type: 'takeover',
            reason: 'other_reason',
            message: 'nope',
          }),
        ),
      ).toBeNull();
    });
  });
});

describe('voice-types PCM & base64 helpers', () => {
  it('round-trips Float32 -> pcm_s16le -> Float32 and clamps values outside [-1, 1]', () => {
    const input = new Float32Array([-1, -0.5, 0, 0.25, 0.5, 1]);
    const pcm = float32ToPcm16Le(input);
    expect(pcm.byteLength).toBe(input.length * 2);

    const decoded = pcm16LeToFloat32(pcm);
    expect(decoded.length).toBe(input.length);
    for (let i = 0; i < input.length; i += 1) {
      expect(decoded[i]).toBeCloseTo(input[i]!, 3);
    }

    const outOfRange = new Float32Array([-2.5, -1.01, 1.01, 3.7]);
    const clampedPcm = float32ToPcm16Le(outOfRange);
    const view = new DataView(clampedPcm);
    expect(view.getInt16(0, true)).toBe(-32768);
    expect(view.getInt16(2, true)).toBe(-32768);
    expect(view.getInt16(4, true)).toBe(32767);
    expect(view.getInt16(6, true)).toBe(32767);

    const clampedFloat = pcm16LeToFloat32(clampedPcm);
    expect(clampedFloat[0]).toBe(-1);
    expect(clampedFloat[3]).toBeCloseTo(1, 3);
  });

  it('resamples 48000 Hz -> 24000 Hz preserving halved length and signal energy', () => {
    const sampleCount = 960; // 20 ms at 48 kHz
    const freq = 440;
    const input = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i += 1) {
      input[i] = 0.6 * Math.sin((2 * Math.PI * freq * i) / 48000);
    }

    const resampled = resampleFloat32(input, 48000, 24000);
    expect(resampled.length).toBe(480);

    const rmsIn = computeFloat32Rms(input);
    const rmsOut = computeFloat32Rms(resampled);
    expect(rmsOut).toBeCloseTo(rmsIn, 2);

    // Identity and empty edge cases
    expect(resampleFloat32(input, 24000, 24000)).toBe(input);
    const empty = new Float32Array(0);
    expect(resampleFloat32(empty, 48000, 24000)).toBe(empty);
  });

  it('computes Float32 RMS accurately and clamps to [0, 1]', () => {
    expect(computeFloat32Rms(new Float32Array(0))).toBe(0);
    expect(computeFloat32Rms(new Float32Array([0, 0, 0]))).toBe(0);
    expect(computeFloat32Rms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5, 6);
    expect(computeFloat32Rms(new Float32Array([2, -2]))).toBe(1);
  });

  it('round-trips ArrayBuffer <-> base64 for arbitrary binary payloads', () => {
    const bytes = new Uint8Array(256);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = i;
    }

    const encoded = arrayBufferToBase64(bytes.buffer);
    expect(typeof encoded).toBe('string');
    expect(encoded.length).toBeGreaterThan(0);

    const decoded = new Uint8Array(base64ToArrayBuffer(encoded));
    expect(decoded).toEqual(bytes);

    expect(new Uint8Array(base64ToArrayBuffer(arrayBufferToBase64(new ArrayBuffer(0))))).toEqual(new Uint8Array(0));
  });
});
