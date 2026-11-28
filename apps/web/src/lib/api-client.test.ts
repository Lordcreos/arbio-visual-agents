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
});
