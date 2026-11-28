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
});
