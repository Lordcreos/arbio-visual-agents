import { describe, expect, it, vi } from 'vitest';
import { ApiClientError, createApiClient } from './api-client';

const SAMPLE_USER_ID = '11111111-1111-4111-8111-111111111111';
const SAMPLE_ORG_ID = '22222222-2222-4222-8222-222222222222';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('typed API client', () => {
  it('attaches Bearer token and validates GET /api/me against MeResponse schema', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        userId: SAMPLE_USER_ID,
        organizationId: SAMPLE_ORG_ID,
        role: 'guest',
        displayName: 'Alex Guest',
        uiLocale: 'en',
        home: '/guest',
      }),
    );

    const client = createApiClient({
      baseUrl: 'http://localhost:8787/',
      getAccessToken: () => 'jwt-token-123',
      fetchImpl: fetchMock,
    });

    const me = await client.getMe();
    expect(me.role).toBe('guest');
    expect(me.displayName).toBe('Alex Guest');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8787/api/me',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          Authorization: 'Bearer jwt-token-123',
        }),
      }),
    );
  });

  it('fails loudly when the API returns a payload that breaks the zod contract', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        userId: 'not-a-uuid',
        role: 'superuser',
      }),
    );

    const client = createApiClient({
      baseUrl: 'http://localhost:8787',
      getAccessToken: () => 'jwt-token-123',
      fetchImpl: fetchMock,
    });

    await expect(client.getMe()).rejects.toMatchObject({
      name: 'ApiClientError',
      code: 'invalid',
      messageKey: 'errors.invalid_response',
    });
  });

  it('parses structured ApiError responses including currentVersion on conflict', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'conflict',
            messageKey: 'errors.conflict',
            detail: 'Stale case version',
            currentVersion: 7,
          },
        },
        409,
      ),
    );

    const client = createApiClient({
      baseUrl: 'http://localhost:8787',
      getAccessToken: () => 'jwt-token-123',
      fetchImpl: fetchMock,
    });

    try {
      await client.getAuditEvents(5);
      expect.fail('Expected ApiClientError');
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.status).toBe(409);
      expect(apiErr.code).toBe('conflict');
      expect(apiErr.messageKey).toBe('errors.conflict');
      expect(apiErr.currentVersion).toBe(7);
    }
  });

  it('rejects requests loudly when no access token is present', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createApiClient({
      baseUrl: 'http://localhost:8787',
      getAccessToken: () => null,
      fetchImpl: fetchMock,
    });

    await expect(client.getMe()).rejects.toMatchObject({
      code: 'unauthorized',
      messageKey: 'errors.unauthorized',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('calls public server OTP routes without a Bearer token and surfaces retryAfterSeconds on otp_locked', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ ok: true, messageKey: 'auth.otp.sent_if_registered' }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'otp_locked',
              messageKey: 'errors.otp_locked',
              detail: 'Too many attempts',
              retryAfterSeconds: 45,
            },
          },
          429,
        ),
      );

    const client = createApiClient({
      baseUrl: 'http://localhost:8787',
      getAccessToken: () => null,
      fetchImpl: fetchMock,
    });

    const reqRes = await client.requestOtp({ email: 'guest@arbio.test' });
    expect(reqRes.ok).toBe(true);
    const reqInit = fetchMock.mock.calls[0]?.[1];
    expect((reqInit?.headers as Record<string, string>)?.Authorization).toBeUndefined();

    await expect(client.verifyOtp({ email: 'guest@arbio.test', code: '123456' })).rejects.toMatchObject({
      code: 'otp_locked',
      messageKey: 'errors.otp_locked',
      retryAfterSeconds: 45,
    });
  });

  it('validates GuestUpdatesResponse on getGuestUpdates and calls PUT markCaseSeen', async () => {
    const caseId = '7c1e2a44-0d3b-4a51-9c7e-3f8a1b2c3d02';
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          updates: [
            {
              id: 'a0415d77-3061-4d84-8fa1-6cbd4e5f6a05',
              seq: 3,
              kind: 'case_changed',
              at: '2026-11-28T10:00:00.000Z',
            },
          ],
          nextAfterSeq: 3,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          seen: {
            caseId,
            auditorUserId: SAMPLE_USER_ID,
            seenCaseVersion: 4,
            seenEventSeq: 12,
            seenAt: '2026-11-28T10:01:00.000Z',
          },
        }),
      );

    const client = createApiClient({
      baseUrl: 'http://localhost:8787',
      getAccessToken: () => 'jwt-token-123',
      fetchImpl: fetchMock,
    });

    const updates = await client.getGuestUpdates(caseId, 0);
    expect(updates.updates).toHaveLength(1);
    expect(updates.nextAfterSeq).toBe(3);

    const seen = await client.markCaseSeen(caseId, { seenCaseVersion: 4, seenEventSeq: 12 });
    expect(seen.seen.seenCaseVersion).toBe(4);
    expect(fetchMock).toHaveBeenLastCalledWith(
      `http://localhost:8787/api/audit/cases/${caseId}/seen`,
      expect.objectContaining({ method: 'PUT' }),
    );
  });

  it('validates both ConversationControlOutput and full ConversationControl + replayed payloads on takeover and release (F-02)', async () => {
    const conversationId = '33333333-3333-4333-8333-333333333333';
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          mode: 'human',
          controlVersion: 3,
          ownerUserId: SAMPLE_USER_ID,
          replayed: false,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          mode: 'agents',
          controlVersion: 4,
          ownerUserId: null,
          replayed: false,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          conversationId,
          organizationId: SAMPLE_ORG_ID,
          mode: 'human',
          ownerUserId: SAMPLE_USER_ID,
          controlVersion: 5,
          leaseExpiresAt: '2026-11-28T21:51:44.768Z',
          handbackSummary: null,
          updatedAt: '2026-11-28T21:21:44.762Z',
          replayed: false,
        }),
      );

    const client = createApiClient({
      baseUrl: 'http://localhost:8787',
      getAccessToken: () => 'jwt-token-123',
      fetchImpl: fetchMock,
    });

    const taken = await client.takeoverConversation(conversationId, { idempotencyKey: 'takeover-key-1' });
    expect(taken).toEqual({
      mode: 'human',
      controlVersion: 3,
      ownerUserId: SAMPLE_USER_ID,
      replayed: false,
    });

    const released = await client.releaseConversation(conversationId, {
      handbackSummary: 'Guest confirmed technician visit.',
      idempotencyKey: 'release-key-1',
    });
    expect(released).toEqual({
      mode: 'agents',
      controlVersion: 4,
      ownerUserId: null,
      replayed: false,
    });

    const fullRow = await client.takeoverConversation(conversationId, { idempotencyKey: 'takeover-key-2' });
    expect(fullRow.mode).toBe('human');
    expect(fullRow.controlVersion).toBe(5);
    expect('conversationId' in fullRow && fullRow.conversationId).toBe(conversationId);
  });

  it('validates real API tool-output payloads on review decision, escalate, and service acceptance', async () => {
    const requestId = '44444444-4444-4444-8444-444444444444';
    const caseId = '55555555-5555-4555-8555-555555555555';
    const humanTaskId = '66666666-6666-4666-8666-666666666666';
    const serviceRequestId = '77777777-7777-4777-8777-777777777777';
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          requestStatus: 'approved',
          executed: true,
          proposalVersion: 2,
          executedAction: 'request_refund',
          executionRefId: '88888888-8888-4888-8888-888888888888',
          caseVersion: 14,
          replayed: false,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          humanTaskId,
          caseVersion: 15,
          replayed: false,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          serviceRequestId,
          status: 'accepted',
          caseVersion: 16,
          replayed: false,
        }),
      );

    const client = createApiClient({
      baseUrl: 'http://localhost:8787',
      getAccessToken: () => 'jwt-token-123',
      fetchImpl: fetchMock,
    });

    const decision = await client.submitReviewDecision(requestId, {
      requestId,
      decision: 'approve',
      reason: null,
      expectedProposalVersion: 2,
      idempotencyKey: 'decision-key-1',
    });
    expect('requestStatus' in decision && decision.requestStatus).toBe('approved');
    expect('executed' in decision && decision.executed).toBe(true);

    const escalated = await client.escalateCase(caseId, {
      queue: 'ops_lead',
      reason: 'Needs manual vendor dispatch',
      expectedCaseVersion: 14,
      idempotencyKey: 'escalate-key-1',
    });
    expect('humanTaskId' in escalated && escalated.humanTaskId).toBe(humanTaskId);

    const accepted = await client.recordServiceAcceptance(serviceRequestId, {
      outcome: 'accepted',
      scheduledFor: '2026-11-29T10:00:00.000Z',
      note: 'Technician confirmed',
      idempotencyKey: 'service-key-1',
    });
    expect('serviceRequestId' in accepted && accepted.serviceRequestId).toBe(serviceRequestId);
    expect(accepted.status).toBe('accepted');
  });

  it('sends multipart FormData with Bearer header on uploadGuestMedia and validates MultipartUploadResponse', async () => {
    const attachmentId = '11111111-1111-4111-8111-111111111111';
    const targetId = '22222222-2222-4222-8222-222222222222';
    const messageId = '33333333-3333-4333-8333-333333333333';
    const evidenceId = '44444444-4444-4444-8444-444444444444';
    const sha256 = 'b'.repeat(64);

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          attachments: [
            {
              attachmentId,
              targetType: 'case',
              targetId,
              messageId,
              status: 'finalized',
              mimeType: 'image/jpeg',
              byteSize: 4096,
              sha256,
              exifStripped: true,
              createdAt: '2026-11-28T10:00:00.000Z',
            },
          ],
          evidenceIds: [evidenceId],
          replayed: false,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          attachments: [{ attachmentId: 'bad-uuid', exifStripped: false }],
          evidenceIds: [],
          replayed: false,
        }),
      );

    const client = createApiClient({
      baseUrl: 'http://localhost:8787',
      getAccessToken: () => 'jwt-token-123',
      fetchImpl: fetchMock,
    });

    const photo = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'leak.jpg', { type: 'image/jpeg' });
    const onProgress = vi.fn();

    const uploaded = await client.uploadGuestMedia({
      targetType: 'case',
      targetId,
      messageId,
      clientUploadId: 'photo:upload-1',
      files: [photo],
      onProgress,
    });

    expect(uploaded.attachments).toHaveLength(1);
    expect(uploaded.attachments[0]?.attachmentId).toBe(attachmentId);
    expect(onProgress).toHaveBeenCalledWith(100);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('http://localhost:8787/api/guest/media/upload');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      Accept: 'application/json',
      Authorization: 'Bearer jwt-token-123',
    });
    expect(init?.body).toBeInstanceOf(FormData);
    const body = init?.body as FormData;
    expect(body.get('targetType')).toBe('case');
    expect(body.get('targetId')).toBe(targetId);
    expect(body.get('messageId')).toBe(messageId);
    expect(body.get('clientUploadId')).toBe('photo:upload-1');
    const sentPhotos = body.getAll('photos');
    expect(sentPhotos).toHaveLength(1);
    expect((sentPhotos[0] as File).name).toBe('leak.jpg');

    await expect(
      client.uploadGuestMedia({
        targetType: 'case',
        targetId,
        clientUploadId: 'photo:upload-2',
        files: [photo],
      }),
    ).rejects.toMatchObject({
      name: 'ApiClientError',
      code: 'invalid',
      messageKey: 'errors.invalid_response',
    });
  });

  it('validates Zod schemas on listGuestCaseMedia and getAuditMediaReadUrl', async () => {
    const caseId = '55555555-5555-4555-8555-555555555555';
    const attachmentId = '66666666-6666-4666-8666-666666666666';

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          caseId,
          photos: [
            {
              attachmentId,
              signedUrl: 'https://storage.arbio.local/signed/1.jpg',
              expiresAt: '2026-11-28T10:15:00.000Z',
              mimeType: 'image/jpeg',
              byteSize: 8192,
              createdAt: '2026-11-28T10:00:00.000Z',
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          caseId,
          photos: [{ attachmentId: 'not-a-uuid', signedUrl: 'bad-url' }],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          attachmentId,
          signedUrl: 'https://storage.arbio.local/audit/1.webp',
          expiresAt: '2026-11-28T10:15:00.000Z',
          expiresInSeconds: 900,
          mimeType: 'image/webp',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          attachmentId,
          signedUrl: 'https://storage.arbio.local/audit/1.webp',
          expiresAt: '2026-11-28T10:15:00.000Z',
          expiresInSeconds: -5,
          mimeType: 'image/webp',
        }),
      );

    const client = createApiClient({
      baseUrl: 'http://localhost:8787',
      getAccessToken: () => 'jwt-token-123',
      fetchImpl: fetchMock,
    });

    const listed = await client.listGuestCaseMedia(caseId);
    expect(listed.caseId).toBe(caseId);
    expect(listed.photos).toHaveLength(1);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `http://localhost:8787/api/guest/media/cases/${caseId}`,
      expect.objectContaining({ method: 'GET' }),
    );

    await expect(client.listGuestCaseMedia(caseId)).rejects.toMatchObject({
      name: 'ApiClientError',
      code: 'invalid',
      messageKey: 'errors.invalid_response',
    });

    const readUrl = await client.getAuditMediaReadUrl(attachmentId);
    expect(readUrl.attachmentId).toBe(attachmentId);
    expect(readUrl.expiresInSeconds).toBe(900);
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      `http://localhost:8787/api/audit/media/${attachmentId}/url`,
      expect.objectContaining({ method: 'GET' }),
    );

    await expect(client.getAuditMediaReadUrl(attachmentId)).rejects.toMatchObject({
      name: 'ApiClientError',
      code: 'invalid',
      messageKey: 'errors.invalid_response',
    });
  });
});
