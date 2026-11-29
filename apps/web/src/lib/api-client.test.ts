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

  it('calls POST /api/guest/reservations/:reservationId/messages on startGuestConversation and validates response', async () => {
    const reservationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const conversationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const caseId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const messageId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const signalId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        {
          conversationId,
          caseId,
          caseReference: 'ARB-1099',
          message: {
            id: messageId,
            author: 'guest',
            channel: 'chat',
            body: 'The radiator in the bedroom is leaking.',
            seq: 1,
            createdAt: '2026-11-28T14:20:00.000Z',
          },
          replayed: false,
          signalId,
          linkedExistingCase: false,
          retriageQueued: false,
        },
        201,
      ),
    );

    const client = createApiClient({
      baseUrl: 'http://localhost:8787',
      getAccessToken: () => 'jwt-token-guest',
      fetchImpl: fetchMock,
    });

    const result = await client.startGuestConversation(reservationId, {
      body: 'The radiator in the bedroom is leaking.',
      channel: 'chat',
      preferredLanguage: 'en',
      clientMessageId: 'start-msg-key-1',
      reportedUrgency: 'urgent',
    });

    expect(result.caseId).toBe(caseId);
    expect(result.conversationId).toBe(conversationId);
    expect(result.caseReference).toBe('ARB-1099');
    expect(result.signalId).toBe(signalId);
    expect(result.message.id).toBe(messageId);
    expect(fetchMock).toHaveBeenCalledWith(
      `http://localhost:8787/api/guest/reservations/${reservationId}/messages`,
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer jwt-token-guest',
          'Content-Type': 'application/json',
          'X-Request-Id': expect.any(String),
        }),
      }),
    );
  });

  it('sends FormData without overriding Content-Type on uploadGuestMedia and validates MultipartUploadResponse', async () => {
    const caseId = '11111111-2222-4333-8444-555555555555';
    const messageId = '22222222-3333-4444-8555-666666666666';
    const attachmentId1 = '33333333-4444-4555-8666-777777777777';
    const attachmentId2 = '44444444-5555-4666-8777-888888888888';
    const evidenceId = '55555555-6666-4777-8888-999999999999';
    const sha256 = 'a'.repeat(64);

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        {
          attachments: [
            {
              attachmentId: attachmentId1,
              targetType: 'case',
              targetId: caseId,
              messageId,
              status: 'finalized',
              mimeType: 'image/jpeg',
              byteSize: 2048,
              sha256,
              exifStripped: true,
              createdAt: '2026-11-28T14:25:00.000Z',
            },
            {
              attachmentId: attachmentId2,
              targetType: 'case',
              targetId: caseId,
              messageId,
              status: 'analyzed',
              mimeType: 'image/png',
              byteSize: 4096,
              sha256,
              exifStripped: true,
              createdAt: '2026-11-28T14:25:01.000Z',
            },
          ],
          evidenceIds: [evidenceId],
          replayed: false,
        },
        201,
      ),
    );

    const client = createApiClient({
      baseUrl: 'http://localhost:8787',
      getAccessToken: () => 'jwt-token-media',
      fetchImpl: fetchMock,
    });

    const photo1 = new File(['jpeg-bytes'], 'leak-1.jpg', { type: 'image/jpeg' });
    const photo2 = new File(['png-bytes'], 'leak-2.png', { type: 'image/png' });

    const uploaded = await client.uploadGuestMedia({
      targetType: 'case',
      targetId: caseId,
      messageId,
      clientUploadId: 'upload-key-0001',
      files: [photo1, photo2],
    });

    expect(uploaded.attachments).toHaveLength(2);
    expect(uploaded.evidenceIds).toEqual([evidenceId]);
    expect(uploaded.replayed).toBe(false);

    const [calledUrl, init] = fetchMock.mock.calls[0] ?? [];
    expect(calledUrl).toBe('http://localhost:8787/api/guest/media/upload');
    expect(init?.method).toBe('POST');

    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer jwt-token-media');
    expect(headers['X-Request-Id']).toMatch(/^[A-Za-z0-9._-]{8,64}$/);
    expect(headers['Content-Type']).toBeUndefined();
    expect(headers['content-type']).toBeUndefined();

    expect(init?.body).toBeInstanceOf(FormData);
    const formData = init?.body as FormData;
    expect(formData.get('targetType')).toBe('case');
    expect(formData.get('targetId')).toBe(caseId);
    expect(formData.get('messageId')).toBe(messageId);
    expect(formData.get('clientUploadId')).toBe('upload-key-0001');
    const photos = formData.getAll('photos');
    expect(photos).toHaveLength(2);
    expect((photos[0] as File).name).toBe('leak-1.jpg');
    expect((photos[1] as File).name).toBe('leak-2.png');
  });

  it('parses 413, 400, and 429 uploadGuestMedia errors cleanly into ApiClientError', async () => {
    const caseId = '11111111-2222-4333-8444-555555555555';
    const photo = new File(['bytes'], 'oversize.jpg', { type: 'image/jpeg' });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'invalid',
              messageKey: 'errors.media_file_too_large',
              detail: 'File exceeds maximum allowed size of 8388608 bytes',
            },
          },
          413,
        ),
      )
      .mockResolvedValueOnce(new Response('Payload Too Large', { status: 413 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 'rate_limited',
              messageKey: 'errors.rate_limited',
              detail: 'Too many uploads',
            },
          }),
          {
            status: 429,
            headers: {
              'Content-Type': 'application/json',
              'Retry-After': '30',
            },
          },
        ),
      );

    const client = createApiClient({
      baseUrl: 'http://localhost:8787',
      getAccessToken: () => 'jwt-token-media',
      fetchImpl: fetchMock,
    });

    await expect(
      client.uploadGuestMedia({
        targetType: 'case',
        targetId: caseId,
        clientUploadId: 'upload-err-413-json',
        files: [photo],
      }),
    ).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 413,
      code: 'invalid',
      messageKey: 'errors.media_file_too_large',
    });

    await expect(
      client.uploadGuestMedia({
        targetType: 'case',
        targetId: caseId,
        clientUploadId: 'upload-err-413-plain',
        files: [photo],
      }),
    ).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 413,
      code: 'invalid',
      messageKey: 'errors.payload_too_large',
    });

    await expect(
      client.uploadGuestMedia({
        targetType: 'case',
        targetId: caseId,
        clientUploadId: 'upload-err-429',
        files: [photo],
      }),
    ).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 429,
      code: 'rate_limited',
      retryAfterSeconds: 30,
    });
  });

  it('calls guest & audit media read endpoints and validates schemas strictly', async () => {
    const caseId = '11111111-1111-4111-8111-111111111111';
    const attachmentId = '22222222-2222-4222-8222-222222222222';
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          caseId,
          photos: [
            {
              attachmentId,
              signedUrl: 'https://storage.arbio.test/signed/photo-1.jpg?token=abc',
              expiresAt: '2026-11-28T15:00:00.000Z',
              mimeType: 'image/jpeg',
              byteSize: 125_000,
              createdAt: '2026-11-28T14:55:00.000Z',
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          attachmentId,
          signedUrl: 'https://storage.arbio.test/signed/guest-refresh.jpg?token=def',
          expiresAt: '2026-11-28T15:05:00.000Z',
          expiresInSeconds: 300,
          mimeType: 'image/jpeg',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          attachmentId,
          signedUrl: 'https://storage.arbio.test/signed/audit-refresh.jpg?token=ghi',
          expiresAt: '2026-11-28T15:10:00.000Z',
          expiresInSeconds: 300,
          mimeType: 'image/webp',
        }),
      );

    const client = createApiClient({
      baseUrl: 'http://localhost:8787',
      getAccessToken: () => 'jwt-token-media-read',
      fetchImpl: fetchMock,
    });

    const list = await client.listGuestCaseMedia(caseId);
    expect(list.caseId).toBe(caseId);
    expect(list.photos).toHaveLength(1);
    expect(list.photos[0]?.attachmentId).toBe(attachmentId);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `http://localhost:8787/api/guest/media/cases/${caseId}`,
      expect.objectContaining({ method: 'GET' }),
    );

    const guestUrl = await client.getGuestMediaUrl(attachmentId);
    expect(guestUrl.signedUrl).toContain('guest-refresh.jpg');
    expect(guestUrl.expiresInSeconds).toBe(300);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `http://localhost:8787/api/guest/media/${attachmentId}/url`,
      expect.objectContaining({ method: 'GET' }),
    );

    const auditUrl = await client.getAuditMediaUrl(attachmentId);
    expect(auditUrl.signedUrl).toContain('audit-refresh.jpg');
    expect(auditUrl.mimeType).toBe('image/webp');
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      `http://localhost:8787/api/audit/media/${attachmentId}/url`,
      expect.objectContaining({ method: 'GET' }),
    );
  });
});
