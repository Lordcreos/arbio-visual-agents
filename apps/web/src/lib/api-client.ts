import {
  ApiError,
  AuditBoardResponse,
  AuditCaseResponse,
  ConversationControl,
  ConversationControlOutput,
  EscalateRequest,
  EscalateToHumanOutput,
  EventsPageResponse,
  GuestCaseResponse,
  GuestCatalog,
  GuestRequestHumanRequest,
  GuestRequestHumanResponse,
  GuestReservationsResponse,
  GuestResolutionFeedbackRequest,
  GuestResolutionFeedbackResponse,
  GuestUpdatesResponse,
  HumanTask,
  MarkCaseSeenRequest,
  MarkCaseSeenResponse,
  MeResponse,
  OtpRequestBody,
  OtpRequestResponse,
  OtpVerifyBody,
  OtpVerifyResponse,
  PublicCase,
  RecordReviewDecisionOutput,
  RecordServiceAcceptanceOutput,
  ReleaseRequest,
  ReviewDecision,
  ReviewDecisionInput,
  SaveIntakeDraftRequest,
  SaveIntakeDraftResponse,
  SendMessageRequest,
  SendMessageResponse,
  ServiceAcceptanceRequest,
  ServiceRequest,
  SubmitIntakeRequest,
  SubmitIntakeResponse,
  TakeoverRequest,
  VoiceSessionResponse,
  type ApiError as ApiErrorPayload,
  type AuditBoardResponse as AuditBoardResponseType,
  type GuestCatalog as GuestCatalogType,
  type GuestRequestHumanRequest as GuestRequestHumanRequestType,
  type GuestRequestHumanResponse as GuestRequestHumanResponseType,
  type GuestResolutionFeedbackRequest as GuestResolutionFeedbackRequestType,
  type GuestResolutionFeedbackResponse as GuestResolutionFeedbackResponseType,
  type GuestUpdatesResponse as GuestUpdatesResponseType,
  type OtpRequestBody as OtpRequestBodyType,
  type OtpRequestResponse as OtpRequestResponseType,
  type OtpVerifyBody as OtpVerifyBodyType,
  type OtpVerifyResponse as OtpVerifyResponseType,
  type ReviewDecisionInput as ReviewDecisionInputType,
} from '@arbio/contracts';
import { z } from 'zod';
import {
  CreateMediaUploadRequest,
  CreateMediaUploadResponse,
  FinalizeMediaUploadResponse,
  GuestCaseMediaListResponse,
  MediaSignedUrlResponse,
  MultipartUploadResponse,
  type CreateMediaUploadRequest as CreateMediaUploadRequestType,
  type CreateMediaUploadResponse as CreateMediaUploadResponseType,
  type FinalizeMediaUploadResponse as FinalizeMediaUploadResponseType,
  type GuestCaseMediaListResponse as GuestCaseMediaListResponseType,
  type MediaSignedUrlResponse as MediaSignedUrlResponseType,
  type MediaTargetType,
  type MultipartUploadResponse as MultipartUploadResponseType,
} from './media-types';

export type MeResponseType = z.infer<typeof MeResponse>;
export type GuestReservationsResponseType = z.infer<typeof GuestReservationsResponse>;
export type SaveIntakeDraftRequestType = z.infer<typeof SaveIntakeDraftRequest>;
export type SaveIntakeDraftResponseType = z.infer<typeof SaveIntakeDraftResponse>;
export type SubmitIntakeRequestType = z.infer<typeof SubmitIntakeRequest>;
export type SubmitIntakeResponseType = z.infer<typeof SubmitIntakeResponse>;
export type GuestCaseResponseType = z.infer<typeof GuestCaseResponse>;
export type SendMessageRequestType = z.infer<typeof SendMessageRequest>;
export type SendMessageResponseType = z.infer<typeof SendMessageResponse>;
export type EventsPageResponseType = z.infer<typeof EventsPageResponse>;
export type VoiceSessionResponseType = z.infer<typeof VoiceSessionResponse>;
export type AuditCaseResponseType = z.infer<typeof AuditCaseResponse>;
export type EscalateRequestType = z.infer<typeof EscalateRequest>;
export type TakeoverRequestType = z.infer<typeof TakeoverRequest>;
export type ReleaseRequestType = z.infer<typeof ReleaseRequest>;
export type ServiceAcceptanceRequestType = z.infer<typeof ServiceAcceptanceRequest>;
export type MarkCaseSeenRequestType = z.infer<typeof MarkCaseSeenRequest>;
export type MarkCaseSeenResponseType = z.infer<typeof MarkCaseSeenResponse>;
export type {
  CreateMediaUploadRequestType,
  CreateMediaUploadResponseType,
  FinalizeMediaUploadResponseType,
  GuestCaseMediaListResponseType,
  GuestRequestHumanRequestType,
  GuestRequestHumanResponseType,
  GuestResolutionFeedbackRequestType,
  GuestResolutionFeedbackResponseType,
  GuestUpdatesResponseType,
  MediaSignedUrlResponseType,
  MultipartUploadResponseType,
  OtpRequestBodyType,
  OtpRequestResponseType,
  OtpVerifyBodyType,
  OtpVerifyResponseType,
};

export interface UploadGuestMediaParams {
  readonly targetType: MediaTargetType;
  readonly targetId: string;
  readonly messageId?: string | null;
  readonly clientUploadId: string;
  readonly files: readonly File[];
  readonly onProgress?: (percent: number) => void;
  readonly signal?: AbortSignal;
}

export type ApiErrorCode = ApiErrorPayload['error']['code'];

/**
 * GET /api/guest/cases has no response schema in @arbio/contracts yet. The API answers
 * `{ cases: GuestCaseResponse[] }` (case + conversationId); older builds answered `PublicCase[]`.
 * Both are validated with contract schemas and normalised to PublicCase[].
 */
const GuestCasesResponse = z
  .object({ cases: z.array(z.union([GuestCaseResponse, PublicCase])) })
  .transform(({ cases }) => ({ cases: cases.map((item) => ('case' in item ? item.case : item)) }));
export type GuestCasesResponseType = z.output<typeof GuestCasesResponse>;

/**
 * Auditor mutation routes in apps/api return the @arbio/contracts tool outputs plus
 * `{ replayed, caseVersion? }`. Validated against contract tool schemas (and entity schemas for
 * backwards compatibility in unit tests).
 */
const ToolMetaFields = {
  caseVersion: z.number().int().nonnegative().nullable().optional(),
  replayed: z.boolean().optional(),
};

export const ConversationControlMutationResponse = z.union([
  ConversationControl.extend({ replayed: z.boolean().optional() }),
  ConversationControlOutput.extend({ replayed: z.boolean().optional() }),
]);
export type ConversationControlMutationResponseType = z.infer<typeof ConversationControlMutationResponse>;

export const ReviewDecisionMutationResponse = z.union([
  RecordReviewDecisionOutput.extend(ToolMetaFields),
  ReviewDecision,
]);
export type ReviewDecisionMutationResponseType = z.infer<typeof ReviewDecisionMutationResponse>;

export const EscalateCaseMutationResponse = z.union([
  EscalateToHumanOutput.extend(ToolMetaFields),
  HumanTask,
]);
export type EscalateCaseMutationResponseType = z.infer<typeof EscalateCaseMutationResponse>;

export const ServiceAcceptanceMutationResponse = z.union([
  RecordServiceAcceptanceOutput.extend(ToolMetaFields),
  ServiceRequest,
]);
export type ServiceAcceptanceMutationResponseType = z.infer<typeof ServiceAcceptanceMutationResponse>;

export interface ApiClientErrorInit {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly messageKey: string;
  readonly detail: string | null;
  readonly currentVersion?: number | null;
  readonly retryAfterSeconds?: number | null;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly messageKey: string;
  readonly detail: string | null;
  readonly currentVersion: number | null;
  readonly retryAfterSeconds: number | null;

  constructor(init: ApiClientErrorInit) {
    super(init.detail ?? init.messageKey);
    this.name = 'ApiClientError';
    this.status = init.status;
    this.code = init.code;
    this.messageKey = init.messageKey;
    this.detail = init.detail;
    this.currentVersion = init.currentVersion ?? null;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
  }
}

export interface ApiClientConfig {
  readonly baseUrl: string;
  readonly getAccessToken: () => Promise<string | null> | string | null;
  readonly fetchImpl?: typeof fetch;
}

const HTTP_METHOD = {
  GET: 'GET',
  POST: 'POST',
  PUT: 'PUT',
} as const;
type HttpMethod = (typeof HTTP_METHOD)[keyof typeof HTTP_METHOD];

interface RequestOptions<TResponse> {
  readonly method: HttpMethod;
  readonly path: string;
  readonly query?: Record<string, string | number | undefined>;
  readonly body?: unknown;
  readonly responseSchema: z.ZodType<TResponse, unknown>;
  readonly signal?: AbortSignal;
  /** Defaults to true. Public OTP auth routes set this to false (no bearer token). */
  readonly requiresAuth?: boolean;
}

function mapStatusToError(status: number): { code: ApiErrorCode; messageKey: string } {
  switch (status) {
    case 401:
      return { code: 'unauthorized', messageKey: 'errors.unauthorized' };
    case 403:
      return { code: 'forbidden', messageKey: 'errors.forbidden' };
    case 404:
      return { code: 'not_found', messageKey: 'errors.not_found' };
    case 409:
      return { code: 'conflict', messageKey: 'errors.conflict' };
    case 429:
      return { code: 'rate_limited', messageKey: 'errors.rate_limited' };
    case 400:
    case 422:
      return { code: 'invalid', messageKey: 'errors.invalid' };
    case 502:
    case 503:
    case 504:
      return { code: 'upstream_failed', messageKey: 'errors.upstream_failed' };
    default:
      return { code: 'internal', messageKey: 'errors.internal' };
  }
}

function parseRetryAfterHeader(response: Response): number | null {
  const raw = response.headers.get('retry-after');
  if (!raw) return null;
  const seconds = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === 'AbortError'
    : err instanceof Error && err.name === 'AbortError';
}

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment);
}

export interface ApiClient {
  requestOtp: (body: OtpRequestBodyType, signal?: AbortSignal) => Promise<OtpRequestResponseType>;
  verifyOtp: (body: OtpVerifyBodyType, signal?: AbortSignal) => Promise<OtpVerifyResponseType>;
  getMe: (signal?: AbortSignal) => Promise<MeResponseType>;
  getGuestReservations: (signal?: AbortSignal) => Promise<GuestReservationsResponseType>;
  getGuestCatalog: (signal?: AbortSignal) => Promise<GuestCatalogType>;
  saveIntakeDraft: (
    intakeId: string,
    body: SaveIntakeDraftRequestType,
    signal?: AbortSignal,
  ) => Promise<SaveIntakeDraftResponseType>;
  submitIntake: (
    intakeId: string,
    body: SubmitIntakeRequestType,
    signal?: AbortSignal,
  ) => Promise<SubmitIntakeResponseType>;
  getGuestCases: (signal?: AbortSignal) => Promise<GuestCasesResponseType>;
  getGuestCase: (caseId: string, signal?: AbortSignal) => Promise<GuestCaseResponseType>;
  sendGuestMessage: (
    conversationId: string,
    body: SendMessageRequestType,
    signal?: AbortSignal,
  ) => Promise<SendMessageResponseType>;
  getGuestUpdates: (
    caseId: string,
    afterSeq: number,
    signal?: AbortSignal,
  ) => Promise<GuestUpdatesResponseType>;
  /** v2.1: idempotent "talk to a person" on an open case (GUEST_STATUS_UX §3.6). */
  requestGuestHuman: (
    caseId: string,
    body: GuestRequestHumanRequestType,
    signal?: AbortSignal,
  ) => Promise<GuestRequestHumanResponseType>;
  /** v2.1: idempotent "it's fixed" / "still broken · reopen" (GUEST_STATUS_UX §5.4). */
  sendGuestResolutionFeedback: (
    caseId: string,
    body: GuestResolutionFeedbackRequestType,
    signal?: AbortSignal,
  ) => Promise<GuestResolutionFeedbackResponseType>;
  createVoiceSession: (
    conversationId: string,
    signal?: AbortSignal,
  ) => Promise<VoiceSessionResponseType>;
  createReservationVoiceSession: (
    reservationId: string,
    signal?: AbortSignal,
  ) => Promise<VoiceSessionResponseType>;
  createGuestMediaUpload: (
    body: CreateMediaUploadRequestType,
    signal?: AbortSignal,
  ) => Promise<CreateMediaUploadResponseType>;
  finalizeGuestMediaUpload: (
    attachmentId: string,
    signal?: AbortSignal,
  ) => Promise<FinalizeMediaUploadResponseType>;
  uploadGuestMedia: (params: UploadGuestMediaParams) => Promise<MultipartUploadResponseType>;
  getGuestMediaReadUrl: (
    attachmentId: string,
    signal?: AbortSignal,
  ) => Promise<MediaSignedUrlResponseType>;
  listGuestCaseMedia: (
    caseId: string,
    signal?: AbortSignal,
  ) => Promise<GuestCaseMediaListResponseType>;
  getAuditMediaReadUrl: (
    attachmentId: string,
    signal?: AbortSignal,
  ) => Promise<MediaSignedUrlResponseType>;
  getAuditBoard: (signal?: AbortSignal) => Promise<AuditBoardResponseType>;
  getAuditCase: (caseId: string, signal?: AbortSignal) => Promise<AuditCaseResponseType>;
  getAuditEvents: (afterSeq: number, signal?: AbortSignal) => Promise<EventsPageResponseType>;
  markCaseSeen: (
    caseId: string,
    body: MarkCaseSeenRequestType,
    signal?: AbortSignal,
  ) => Promise<MarkCaseSeenResponseType>;
  submitReviewDecision: (
    requestId: string,
    body: ReviewDecisionInputType,
    signal?: AbortSignal,
  ) => Promise<ReviewDecisionMutationResponseType>;
  escalateCase: (
    caseId: string,
    body: EscalateRequestType,
    signal?: AbortSignal,
  ) => Promise<EscalateCaseMutationResponseType>;
  takeoverConversation: (
    conversationId: string,
    body: TakeoverRequestType,
    signal?: AbortSignal,
  ) => Promise<ConversationControlMutationResponseType>;
  releaseConversation: (
    conversationId: string,
    body: ReleaseRequestType,
    signal?: AbortSignal,
  ) => Promise<ConversationControlMutationResponseType>;
  sendAuditorMessage: (
    conversationId: string,
    body: SendMessageRequestType,
    signal?: AbortSignal,
  ) => Promise<SendMessageResponseType>;
  recordServiceAcceptance: (
    serviceRequestId: string,
    body: ServiceAcceptanceRequestType,
    signal?: AbortSignal,
  ) => Promise<ServiceAcceptanceMutationResponseType>;
}

/**
 * Typed HTTP client for API_ROUTES.
 * Attaches Supabase Bearer token (except public OTP routes) and validates every response against @arbio/contracts zod schemas.
 */
export function createApiClient(config: ApiClientConfig): ApiClient {
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  const fetchFn = config.fetchImpl ?? globalThis.fetch.bind(globalThis);

  async function request<TResponse>(options: RequestOptions<TResponse>): Promise<TResponse> {
    const requiresAuth = options.requiresAuth ?? true;
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };

    if (requiresAuth) {
      const token = await config.getAccessToken();
      if (!token) {
        throw new ApiClientError({
          status: 401,
          code: 'unauthorized',
          messageKey: 'errors.unauthorized',
          detail: 'Missing access token',
        });
      }
      headers.Authorization = `Bearer ${token}`;
    }

    const url = new URL(`${baseUrl}${options.path}`);
    if (options.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    let serializedBody: string | undefined;
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(options.body);
    }

    let response: Response;
    try {
      response = await fetchFn(url.toString(), {
        method: options.method,
        headers,
        body: serializedBody,
        signal: options.signal,
      });
    } catch (err) {
      if (isAbortError(err)) {
        throw err;
      }
      throw new ApiClientError({
        status: 0,
        code: 'upstream_failed',
        messageKey: 'errors.network',
        detail: err instanceof Error ? err.message : 'Network error',
      });
    }

    let rawJson: unknown = null;
    try {
      rawJson = await response.json();
    } catch {
      rawJson = null;
    }

    if (!response.ok) {
      const headerRetryAfter = parseRetryAfterHeader(response);
      const parsedError = ApiError.safeParse(rawJson);
      if (parsedError.success) {
        throw new ApiClientError({
          status: response.status,
          code: parsedError.data.error.code,
          messageKey: parsedError.data.error.messageKey,
          detail: parsedError.data.error.detail,
          currentVersion: parsedError.data.error.currentVersion ?? null,
          retryAfterSeconds: parsedError.data.error.retryAfterSeconds ?? headerRetryAfter,
        });
      }
      const mapped = mapStatusToError(response.status);
      throw new ApiClientError({
        status: response.status,
        code: mapped.code,
        messageKey: mapped.messageKey,
        detail: `HTTP ${response.status}`,
        retryAfterSeconds: headerRetryAfter,
      });
    }

    const validated = options.responseSchema.safeParse(rawJson);
    if (!validated.success) {
      throw new ApiClientError({
        status: response.status,
        code: 'invalid',
        messageKey: 'errors.invalid_response',
        detail: validated.error.message,
      });
    }

    return validated.data;
  }

  return {
    requestOtp: (body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: '/api/auth/otp/request',
        body: OtpRequestBody.parse(body),
        responseSchema: OtpRequestResponse,
        requiresAuth: false,
        signal,
      }),

    verifyOtp: (body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: '/api/auth/otp/verify',
        body: OtpVerifyBody.parse(body),
        responseSchema: OtpVerifyResponse,
        requiresAuth: false,
        signal,
      }),

    getMe: (signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: '/api/me',
        responseSchema: MeResponse,
        signal,
      }),

    getGuestReservations: (signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: '/api/guest/reservations',
        responseSchema: GuestReservationsResponse,
        signal,
      }),

    getGuestCatalog: (signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: '/api/guest/catalog',
        responseSchema: GuestCatalog,
        signal,
      }),

    saveIntakeDraft: (intakeId, body, signal) =>
      request({
        method: HTTP_METHOD.PUT,
        path: `/api/guest/intakes/${encodeSegment(intakeId)}`,
        body: SaveIntakeDraftRequest.parse(body),
        responseSchema: SaveIntakeDraftResponse,
        signal,
      }),

    submitIntake: (intakeId, body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/guest/intakes/${encodeSegment(intakeId)}/submit`,
        body: SubmitIntakeRequest.parse(body),
        responseSchema: SubmitIntakeResponse,
        signal,
      }),

    getGuestCases: (signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: '/api/guest/cases',
        responseSchema: GuestCasesResponse,
        signal,
      }),

    getGuestCase: (caseId, signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: `/api/guest/cases/${encodeSegment(caseId)}`,
        responseSchema: GuestCaseResponse,
        signal,
      }),

    sendGuestMessage: (conversationId, body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/guest/conversations/${encodeSegment(conversationId)}/messages`,
        body: SendMessageRequest.parse(body),
        responseSchema: SendMessageResponse,
        signal,
      }),

    getGuestUpdates: (caseId, afterSeq, signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: `/api/guest/cases/${encodeSegment(caseId)}/updates`,
        query: { afterSeq },
        responseSchema: GuestUpdatesResponse,
        signal,
      }),

    requestGuestHuman: (caseId, body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/guest/cases/${encodeSegment(caseId)}/request-human`,
        body: GuestRequestHumanRequest.parse(body),
        responseSchema: GuestRequestHumanResponse,
        signal,
      }),

    sendGuestResolutionFeedback: (caseId, body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/guest/cases/${encodeSegment(caseId)}/resolution-feedback`,
        body: GuestResolutionFeedbackRequest.parse(body),
        responseSchema: GuestResolutionFeedbackResponse,
        signal,
      }),

    createVoiceSession: (conversationId, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/guest/conversations/${encodeSegment(conversationId)}/voice-session`,
        responseSchema: VoiceSessionResponse,
        signal,
      }),

    createReservationVoiceSession: (reservationId, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/guest/reservations/${encodeSegment(reservationId)}/voice-session`,
        responseSchema: VoiceSessionResponse,
        signal,
      }),

    createGuestMediaUpload: (body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: '/api/guest/media/uploads',
        body: CreateMediaUploadRequest.parse(body),
        responseSchema: CreateMediaUploadResponse,
        signal,
      }),

    finalizeGuestMediaUpload: (attachmentId, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/guest/media/uploads/${encodeSegment(attachmentId)}/finalize`,
        responseSchema: FinalizeMediaUploadResponse,
        signal,
      }),

    uploadGuestMedia: async (params) => {
      const token = await config.getAccessToken();
      if (!token) {
        throw new ApiClientError({
          status: 401,
          code: 'unauthorized',
          messageKey: 'errors.unauthorized',
          detail: 'Missing access token',
        });
      }

      const formData = new FormData();
      formData.append('targetType', params.targetType);
      formData.append('targetId', params.targetId);
      if (params.messageId) {
        formData.append('messageId', params.messageId);
      }
      formData.append('clientUploadId', params.clientUploadId);
      for (const file of params.files) {
        formData.append('photos', file, file.name);
      }

      const uploadUrl = `${baseUrl}/api/guest/media/upload`;

      // Use XMLHttpRequest in browser runtime when no custom fetchImpl is injected so we emit real
      // per-file upload progress percentages (0-100%). Fall back to fetchImpl in unit tests.
      const useXhr =
        config.fetchImpl === undefined &&
        typeof XMLHttpRequest !== 'undefined' &&
        params.onProgress !== undefined;

      if (useXhr) {
        return new Promise<MultipartUploadResponseType>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          const onAbort = () => xhr.abort();
          if (params.signal) {
            if (params.signal.aborted) {
              reject(new DOMException('Aborted', 'AbortError'));
              return;
            }
            params.signal.addEventListener('abort', onAbort, { once: true });
          }

          const cleanup = () => {
            params.signal?.removeEventListener('abort', onAbort);
          };

          xhr.open('POST', uploadUrl, true);
          xhr.setRequestHeader('Accept', 'application/json');
          xhr.setRequestHeader('Authorization', `Bearer ${token}`);

          xhr.upload.onprogress = (ev) => {
            if (ev.lengthComputable && ev.total > 0) {
              params.onProgress?.(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
            }
          };

          xhr.onabort = () => {
            cleanup();
            reject(new DOMException('Aborted', 'AbortError'));
          };

          xhr.onerror = () => {
            cleanup();
            reject(
              new ApiClientError({
                status: 0,
                code: 'upstream_failed',
                messageKey: 'errors.network',
                detail: 'Network error during photo upload',
              }),
            );
          };

          xhr.onload = () => {
            cleanup();
            let rawJson: unknown = null;
            try {
              rawJson = JSON.parse(xhr.responseText);
            } catch {
              rawJson = null;
            }
            if (xhr.status < 200 || xhr.status >= 300) {
              const retryHeader = xhr.getResponseHeader('retry-after');
              const retryAfter =
                retryHeader && Number.isFinite(Number.parseInt(retryHeader, 10))
                  ? Number.parseInt(retryHeader, 10)
                  : null;
              const parsedError = ApiError.safeParse(rawJson);
              if (parsedError.success) {
                reject(
                  new ApiClientError({
                    status: xhr.status,
                    code: parsedError.data.error.code,
                    messageKey: parsedError.data.error.messageKey,
                    detail: parsedError.data.error.detail,
                    currentVersion: parsedError.data.error.currentVersion ?? null,
                    retryAfterSeconds: parsedError.data.error.retryAfterSeconds ?? retryAfter,
                  }),
                );
                return;
              }
              const mapped = mapStatusToError(xhr.status);
              reject(
                new ApiClientError({
                  status: xhr.status,
                  code: mapped.code,
                  messageKey: mapped.messageKey,
                  detail: `HTTP ${xhr.status}`,
                  retryAfterSeconds: retryAfter,
                }),
              );
              return;
            }

            const validated = MultipartUploadResponse.safeParse(rawJson);
            if (!validated.success) {
              reject(
                new ApiClientError({
                  status: xhr.status,
                  code: 'invalid',
                  messageKey: 'errors.invalid_response',
                  detail: validated.error.message,
                }),
              );
              return;
            }
            params.onProgress?.(100);
            resolve(validated.data);
          };

          xhr.send(formData);
        });
      }

      let response: Response;
      try {
        response = await fetchFn(uploadUrl, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: formData,
          signal: params.signal,
        });
      } catch (err) {
        if (isAbortError(err)) throw err;
        throw new ApiClientError({
          status: 0,
          code: 'upstream_failed',
          messageKey: 'errors.network',
          detail: err instanceof Error ? err.message : 'Network error',
        });
      }

      let rawJson: unknown = null;
      try {
        rawJson = await response.json();
      } catch {
        rawJson = null;
      }

      if (!response.ok) {
        const headerRetryAfter = parseRetryAfterHeader(response);
        const parsedError = ApiError.safeParse(rawJson);
        if (parsedError.success) {
          throw new ApiClientError({
            status: response.status,
            code: parsedError.data.error.code,
            messageKey: parsedError.data.error.messageKey,
            detail: parsedError.data.error.detail,
            currentVersion: parsedError.data.error.currentVersion ?? null,
            retryAfterSeconds: parsedError.data.error.retryAfterSeconds ?? headerRetryAfter,
          });
        }
        const mapped = mapStatusToError(response.status);
        throw new ApiClientError({
          status: response.status,
          code: mapped.code,
          messageKey: mapped.messageKey,
          detail: `HTTP ${response.status}`,
          retryAfterSeconds: headerRetryAfter,
        });
      }

      const validated = MultipartUploadResponse.safeParse(rawJson);
      if (!validated.success) {
        throw new ApiClientError({
          status: response.status,
          code: 'invalid',
          messageKey: 'errors.invalid_response',
          detail: validated.error.message,
        });
      }
      params.onProgress?.(100);
      return validated.data;
    },

    getGuestMediaReadUrl: (attachmentId, signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: `/api/guest/media/${encodeSegment(attachmentId)}/url`,
        responseSchema: MediaSignedUrlResponse,
        signal,
      }),

    listGuestCaseMedia: (caseId, signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: `/api/guest/media/cases/${encodeSegment(caseId)}`,
        responseSchema: GuestCaseMediaListResponse,
        signal,
      }),

    getAuditMediaReadUrl: (attachmentId, signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: `/api/audit/media/${encodeSegment(attachmentId)}/url`,
        responseSchema: MediaSignedUrlResponse,
        signal,
      }),

    getAuditBoard: (signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: '/api/audit/board',
        responseSchema: AuditBoardResponse,
        signal,
      }),

    getAuditCase: (caseId, signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: `/api/audit/cases/${encodeSegment(caseId)}`,
        responseSchema: AuditCaseResponse,
        signal,
      }),

    getAuditEvents: (afterSeq, signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: '/api/audit/events',
        query: { afterSeq },
        responseSchema: EventsPageResponse,
        signal,
      }),

    markCaseSeen: (caseId, body, signal) =>
      request({
        method: HTTP_METHOD.PUT,
        path: `/api/audit/cases/${encodeSegment(caseId)}/seen`,
        body: MarkCaseSeenRequest.parse(body),
        responseSchema: MarkCaseSeenResponse,
        signal,
      }),

    submitReviewDecision: (requestId, body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/audit/reviews/${encodeSegment(requestId)}/decision`,
        body: ReviewDecisionInput.parse(body),
        responseSchema: ReviewDecisionMutationResponse,
        signal,
      }),

    escalateCase: (caseId, body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/audit/cases/${encodeSegment(caseId)}/escalate`,
        body: EscalateRequest.parse(body),
        responseSchema: EscalateCaseMutationResponse,
        signal,
      }),

    takeoverConversation: (conversationId, body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/audit/conversations/${encodeSegment(conversationId)}/takeover`,
        body: TakeoverRequest.parse(body),
        responseSchema: ConversationControlMutationResponse,
        signal,
      }),

    releaseConversation: (conversationId, body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/audit/conversations/${encodeSegment(conversationId)}/release`,
        body: ReleaseRequest.parse(body),
        responseSchema: ConversationControlMutationResponse,
        signal,
      }),

    sendAuditorMessage: (conversationId, body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/audit/conversations/${encodeSegment(conversationId)}/messages`,
        body: SendMessageRequest.parse(body),
        responseSchema: SendMessageResponse,
        signal,
      }),

    recordServiceAcceptance: (serviceRequestId, body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/audit/service-requests/${encodeSegment(serviceRequestId)}/acceptance`,
        body: ServiceAcceptanceRequest.parse(body),
        responseSchema: ServiceAcceptanceMutationResponse,
        signal,
      }),
  };
}
