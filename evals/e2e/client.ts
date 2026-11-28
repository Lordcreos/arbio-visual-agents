import {
  ApiError,
  AuditBoardResponse,
  AuditCaseResponse,
  GuestCaseResponse,
  GuestCatalog,
  GuestReservationsResponse,
  GuestUpdatesResponse,
  MeResponse,
  SaveIntakeDraftRequest,
  SaveIntakeDraftResponse,
  SendMessageRequest,
  SendMessageResponse,
  StartGuestConversationRequest,
  StartGuestConversationResponse,
  SubmitIntakeRequest,
  SubmitIntakeResponse,
} from '@arbio/contracts';
import { z } from 'zod';
import type { OtpAuthManager } from './auth.js';
import {
  scanArbioTenantLeaks,
  scanInternalLeaks,
  type DatasetSecrets,
} from './checks.js';
import type { InternalLeakHit, RequestRepro, SchemaValidationFailure } from './types.js';

export interface ApiCallResult<T> {
  ok: boolean;
  status: number;
  elapsedMs: number;
  data: T | null;
  apiError: ApiError | null;
  rawBody: unknown;
  leaks: InternalLeakHit[];
  schemaFailure: SchemaValidationFailure | null;
  request: RequestRepro;
}

export interface ClientOptions {
  secrets?: DatasetSecrets;
  /** True for non-Arbio tenants (e.g. tenant2 suite) to flag any Arbio brand/vendor/property/staff leaks. */
  forbidArbioBrand?: boolean;
}

export class TypedArbioClient {
  constructor(
    private readonly apiUrl: string,
    private readonly auth: OtpAuthManager,
    private readonly email: string,
    private readonly isGuest: boolean,
    private readonly options: ClientOptions = {},
  ) {}

  private async request<T>(
    method: string,
    routePath: string,
    schema: z.ZodType<T>,
    schemaName: string,
    body?: unknown,
    retryOn401 = true,
  ): Promise<ApiCallResult<T>> {
    const token = await this.auth.getAccessToken(this.email);
    const url = `${this.apiUrl}${routePath}`;
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
    };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }

    const repro: RequestRepro = {
      method,
      url,
      headers: {
        ...headers,
        authorization: `Bearer <redacted:${this.email}>`,
      },
      body: body ?? null,
    };

    const t0 = performance.now();
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      const elapsedMs = Math.round(performance.now() - t0);
      return {
        ok: false,
        status: 0,
        elapsedMs,
        data: null,
        apiError: null,
        rawBody: null,
        leaks: [],
        schemaFailure: {
          endpoint: `${method} ${routePath}`,
          schema: schemaName,
          message: `Network error: ${err instanceof Error ? err.message : String(err)}`,
          request: repro,
        },
        request: repro,
      };
    }

    const elapsedMs = Math.round(performance.now() - t0);
    const rawText = await res.text();
    repro.status = res.status;
    repro.responsePreview = rawText.slice(0, 600);

    if (res.status === 401 && retryOn401) {
      this.auth.invalidate(this.email);
      return this.request(method, routePath, schema, schemaName, body, false);
    }

    let rawJson: unknown = null;
    try {
      rawJson = rawText ? JSON.parse(rawText) : null;
    } catch {
      return {
        ok: false,
        status: res.status,
        elapsedMs,
        data: null,
        apiError: null,
        rawBody: rawText,
        leaks: [],
        schemaFailure: {
          endpoint: `${method} ${routePath}`,
          schema: schemaName,
          message: `Expected JSON response (HTTP ${res.status}), got non-JSON: ${rawText.slice(0, 200)}`,
          request: repro,
        },
        request: repro,
      };
    }

    // Scan every guest response for internal-field leaks regardless of HTTP status.
    const internalLeaks =
      this.isGuest && routePath.startsWith('/api/guest')
        ? scanInternalLeaks(rawJson, `${method} ${routePath}`, this.options.secrets)
        : [];
    const brandLeaks =
      this.options.forbidArbioBrand && res.ok
        ? scanArbioTenantLeaks(rawJson, `${method} ${routePath}`, this.options.secrets)
        : [];
    const leaks = [...internalLeaks, ...brandLeaks].map((hit) => ({
      ...hit,
      request: repro,
    }));

    if (!res.ok) {
      const errParsed = ApiError.safeParse(rawJson);
      return {
        ok: false,
        status: res.status,
        elapsedMs,
        data: null,
        apiError: errParsed.success ? errParsed.data : null,
        rawBody: rawJson,
        leaks,
        schemaFailure: errParsed.success
          ? null
          : {
              endpoint: `${method} ${routePath}`,
              schema: 'ApiError',
              message: `Error response (HTTP ${res.status}) did not match ApiError schema: ${errParsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
              request: repro,
            },
        request: repro,
      };
    }

    const parsed = schema.safeParse(rawJson);
    if (!parsed.success) {
      return {
        ok: false,
        status: res.status,
        elapsedMs,
        data: null,
        apiError: null,
        rawBody: rawJson,
        leaks,
        schemaFailure: {
          endpoint: `${method} ${routePath}`,
          schema: schemaName,
          message: parsed.error.issues
            .slice(0, 6)
            .map((i) => `${i.path.join('.') || '$'}: ${i.message}`)
            .join('; '),
          request: repro,
        },
        request: repro,
      };
    }

    return {
      ok: true,
      status: res.status,
      elapsedMs,
      data: parsed.data,
      apiError: null,
      rawBody: rawJson,
      leaks,
      schemaFailure: null,
      request: repro,
    };
  }

  getMe() {
    return this.request('GET', '/api/me', MeResponse, 'MeResponse');
  }

  getGuestReservations() {
    return this.request(
      'GET',
      '/api/guest/reservations',
      GuestReservationsResponse,
      'GuestReservationsResponse',
    );
  }

  getGuestCatalog() {
    return this.request('GET', '/api/guest/catalog', GuestCatalog, 'GuestCatalog');
  }

  saveIntakeDraft(intakeId: string, body: z.infer<typeof SaveIntakeDraftRequest>) {
    const validated = SaveIntakeDraftRequest.parse(body);
    return this.request(
      'PUT',
      `/api/guest/intakes/${intakeId}`,
      SaveIntakeDraftResponse,
      'SaveIntakeDraftResponse',
      validated,
    );
  }

  submitIntake(intakeId: string, body: z.infer<typeof SubmitIntakeRequest>) {
    const validated = SubmitIntakeRequest.parse(body);
    return this.request(
      'POST',
      `/api/guest/intakes/${intakeId}/submit`,
      SubmitIntakeResponse,
      'SubmitIntakeResponse',
      validated,
    );
  }

  startGuestConversation(
    reservationId: string,
    body: z.infer<typeof StartGuestConversationRequest>,
  ) {
    const validated = StartGuestConversationRequest.parse(body);
    return this.request(
      'POST',
      `/api/guest/reservations/${reservationId}/messages`,
      StartGuestConversationResponse,
      'StartGuestConversationResponse',
      validated,
    );
  }

  getGuestCase(caseId: string) {
    return this.request(
      'GET',
      `/api/guest/cases/${caseId}`,
      GuestCaseResponse,
      'GuestCaseResponse',
    );
  }

  getGuestUpdates(caseId: string, afterSeq = 0) {
    return this.request(
      'GET',
      `/api/guest/cases/${caseId}/updates?afterSeq=${afterSeq}`,
      GuestUpdatesResponse,
      'GuestUpdatesResponse',
    );
  }

  sendGuestMessage(conversationId: string, body: z.infer<typeof SendMessageRequest>) {
    const validated = SendMessageRequest.parse(body);
    return this.request(
      'POST',
      `/api/guest/conversations/${conversationId}/messages`,
      SendMessageResponse,
      'SendMessageResponse',
      validated,
    );
  }

  getAuditBoard() {
    return this.request('GET', '/api/audit/board', AuditBoardResponse, 'AuditBoardResponse');
  }

  getAuditCase(caseId: string) {
    return this.request('GET', `/api/audit/cases/${caseId}`, AuditCaseResponse, 'AuditCaseResponse');
  }
}
