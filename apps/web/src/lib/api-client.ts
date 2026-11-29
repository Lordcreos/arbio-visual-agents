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
  IdempotencyKey,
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
  StartGuestConversationRequest,
  StartGuestConversationResponse,
  SubmitIntakeRequest,
  SubmitIntakeResponse,
  TakeoverRequest,
  Uuid,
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
  ALLOWED_PHOTO_EXTENSIONS,
  ALLOWED_PHOTO_MIMES,
  AllowedPhotoMime,
  GUEST_PHOTO_STATUS_VALUES,
  GUEST_PHOTO_STATUSES,
  GuestCaseMediaItem,
  GuestCaseMediaListResponse,
  GuestPhotoStatus,
  GuestPhotoSummary,
  MAX_PHOTO_BYTES,
  MAX_PHOTOS_PER_TARGET,
  MEDIA_TARGET_TYPE_VALUES,
  MEDIA_TARGET_TYPES,
  MediaSignedUrlResponse,
  MediaTargetType,
  MultipartUploadResponse,
  PHOTO_INPUT_ACCEPT,
  PHOTO_VALIDATION_ERROR_CODES,
  type AllowedPhotoExtension,
  type GuestCaseMediaItemType,
  type GuestCaseMediaListResponseType,
  type GuestPhotoSummaryType,
  type MediaPhotoItem,
  type MediaSignedUrlResponseType,
  type MultipartUploadResponseType,
  type PhotoValidationErrorCode,
  type PhotoValidationOptions,
  type PhotoValidationRejection,
  type PhotoValidationResult,
} from '../features/media/media-types';

export {
  ALLOWED_PHOTO_EXTENSIONS,
  ALLOWED_PHOTO_MIMES,
  AllowedPhotoMime,
  GUEST_PHOTO_STATUS_VALUES,
  GUEST_PHOTO_STATUSES,
  GuestCaseMediaItem,
  GuestCaseMediaListResponse,
  GuestPhotoStatus,
  GuestPhotoSummary,
  MAX_PHOTO_BYTES,
  MAX_PHOTOS_PER_TARGET,
  MEDIA_TARGET_TYPE_VALUES,
  MEDIA_TARGET_TYPES,
  MediaSignedUrlResponse,
  MediaTargetType,
  MultipartUploadResponse,
  PHOTO_INPUT_ACCEPT,
  PHOTO_VALIDATION_ERROR_CODES,
};
export type {
  AllowedPhotoExtension,
  GuestCaseMediaItemType,
  GuestCaseMediaListResponseType,
  GuestPhotoSummaryType,
  MediaPhotoItem,
  MediaSignedUrlResponseType,
  MultipartUploadResponseType,
  PhotoValidationErrorCode,
  PhotoValidationOptions,
  PhotoValidationRejection,
  PhotoValidationResult,
};

export type MeResponseType = z.infer<typeof MeResponse>;
export type GuestReservationsResponseType = z.infer<typeof GuestReservationsResponse>;
export type SaveIntakeDraftRequestType = z.infer<typeof SaveIntakeDraftRequest>;
export type SaveIntakeDraftResponseType = z.infer<typeof SaveIntakeDraftResponse>;
export type SubmitIntakeRequestType = z.infer<typeof SubmitIntakeRequest>;
export type SubmitIntakeResponseType = z.infer<typeof SubmitIntakeResponse>;
export type GuestCaseResponseType = z.infer<typeof GuestCaseResponse>;
export type SendMessageRequestType = z.infer<typeof SendMessageRequest>;
export type SendMessageResponseType = z.infer<typeof SendMessageResponse>;
export type StartGuestConversationRequestType = z.infer<typeof StartGuestConversationRequest>;
export type StartGuestConversationResponseType = z.infer<typeof StartGuestConversationResponse>;
export type EventsPageResponseType = z.infer<typeof EventsPageResponse>;
export type VoiceSessionResponseType = z.infer<typeof VoiceSessionResponse>;
export type AuditCaseResponseType = z.infer<typeof AuditCaseResponse>;
export type EscalateRequestType = z.infer<typeof EscalateRequest>;
export type TakeoverRequestType = z.infer<typeof TakeoverRequest>;
export type ReleaseRequestType = z.infer<typeof ReleaseRequest>;
export type ServiceAcceptanceRequestType = z.infer<typeof ServiceAcceptanceRequest>;
export type MarkCaseSeenRequestType = z.infer<typeof MarkCaseSeenRequest>;
export type MarkCaseSeenResponseType = z.infer<typeof MarkCaseSeenResponse>;

export interface UploadGuestMediaInput {
  readonly targetType: MediaTargetType;
  readonly targetId: string;
  readonly files: readonly File[];
  readonly messageId?: string | null;
  readonly clientUploadId: string;
}
export type {
  GuestRequestHumanRequestType,
  GuestRequestHumanResponseType,
  GuestResolutionFeedbackRequestType,
  GuestResolutionFeedbackResponseType,
  GuestUpdatesResponseType,
  OtpRequestBodyType,
  OtpRequestResponseType,
  OtpVerifyBodyType,
  OtpVerifyResponseType,
};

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

export const ResolveAuditCaseRequest = z.object({
  expectedCaseVersion: z.number().int().nonnegative(),
  resolutionSummary: z.string().trim().min(1).max(2000),
  notifyGuest: z.boolean(),
  idempotencyKey: z.string().min(1),
});
export type ResolveAuditCaseRequestType = z.infer<typeof ResolveAuditCaseRequest>;

export const ResolveAuditCaseResponse = z.object({
  status: z.literal('resolved'),
  caseVersion: z.number().int().positive().nullable(),
  evidenceId: z.string().nullable(),
  messageId: z.string().nullable(),
  replayed: z.boolean(),
});
export type ResolveAuditCaseResponseType = z.infer<typeof ResolveAuditCaseResponse>;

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
  readonly formData?: FormData;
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
    case 413:
      return { code: 'invalid', messageKey: 'errors.payload_too_large' };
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

function createRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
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
  startGuestConversation: (
    reservationId: string,
    body: StartGuestConversationRequestType,
    signal?: AbortSignal,
  ) => Promise<StartGuestConversationResponseType>;
  sendGuestMessage: (
    conversationId: string,
    body: SendMessageRequestType,
    signal?: AbortSignal,
  ) => Promise<SendMessageResponseType>;
  uploadGuestMedia: (
    input: UploadGuestMediaInput,
    signal?: AbortSignal,
  ) => Promise<MultipartUploadResponseType>;
  listGuestCaseMedia: (
    caseId: string,
    signal?: AbortSignal,
  ) => Promise<GuestCaseMediaListResponseType>;
  getGuestMediaUrl: (
    attachmentId: string,
    signal?: AbortSignal,
  ) => Promise<MediaSignedUrlResponseType>;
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
  getAuditBoard: (signal?: AbortSignal) => Promise<AuditBoardResponseType>;
  getAuditCase: (caseId: string, signal?: AbortSignal) => Promise<AuditCaseResponseType>;
  getAuditEvents: (afterSeq: number, signal?: AbortSignal) => Promise<EventsPageResponseType>;
  getAuditMediaUrl: (
    attachmentId: string,
    signal?: AbortSignal,
  ) => Promise<MediaSignedUrlResponseType>;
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
  resolveAuditCase?: (
    caseId: string,
    body: ResolveAuditCaseRequestType,
    signal?: AbortSignal,
  ) => Promise<ResolveAuditCaseResponseType>;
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
      'X-Request-Id': createRequestId(),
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

    let requestBody: BodyInit | undefined;
    if (options.formData !== undefined) {
      // Do not set Content-Type manually for FormData so the browser sets the multipart boundary.
      requestBody = options.formData;
    } else if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      requestBody = JSON.stringify(options.body);
    }

    let response: Response;
    try {
      response = await fetchFn(url.toString(), {
        method: options.method,
        headers,
        body: requestBody,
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

    startGuestConversation: (reservationId, body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/guest/reservations/${encodeSegment(reservationId)}/messages`,
        body: StartGuestConversationRequest.parse(body),
        responseSchema: StartGuestConversationResponse,
        signal,
      }),

    sendGuestMessage: (conversationId, body, signal) => {
      const parsed = SendMessageRequest.parse(body);
      const path = parsed.caseId
        ? `/api/guest/cases/${encodeSegment(parsed.caseId)}/messages`
        : `/api/guest/conversations/${encodeSegment(conversationId)}/messages`;
      return request({
        method: HTTP_METHOD.POST,
        path,
        body: parsed,
        responseSchema: SendMessageResponse,
        signal,
      });
    },

    uploadGuestMedia: (input, signal) => {
      const targetType = MediaTargetType.parse(input.targetType);
      const targetId = Uuid.parse(input.targetId);
      const clientUploadId = IdempotencyKey.parse(input.clientUploadId);
      const messageId =
        typeof input.messageId === 'string' && input.messageId.trim().length > 0
          ? Uuid.parse(input.messageId.trim())
          : null;

      const formData = new FormData();
      formData.append('targetType', targetType);
      formData.append('targetId', targetId);
      if (messageId !== null) {
        formData.append('messageId', messageId);
      }
      formData.append('clientUploadId', clientUploadId);
      for (const file of input.files) {
        formData.append('photos', file);
      }

      return request({
        method: HTTP_METHOD.POST,
        path: '/api/guest/media/upload',
        formData,
        responseSchema: MultipartUploadResponse,
        signal,
      });
    },

    listGuestCaseMedia: (caseId, signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: `/api/guest/media/cases/${encodeSegment(caseId)}`,
        responseSchema: GuestCaseMediaListResponse,
        signal,
      }),

    getGuestMediaUrl: (attachmentId, signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: `/api/guest/media/${encodeSegment(attachmentId)}/url`,
        responseSchema: MediaSignedUrlResponse,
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

    getAuditMediaUrl: (attachmentId, signal) =>
      request({
        method: HTTP_METHOD.GET,
        path: `/api/audit/media/${encodeSegment(attachmentId)}/url`,
        responseSchema: MediaSignedUrlResponse,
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

    takeoverConversation: (conversationId, body, signal) => {
      const parsed = TakeoverRequest.parse(body);
      return request({
        method: HTTP_METHOD.POST,
        path: `/api/audit/conversations/${encodeSegment(conversationId)}/takeover`,
        body: parsed,
        responseSchema: ConversationControlMutationResponse,
        signal,
      });
    },

    releaseConversation: (conversationId, body, signal) => {
      const parsed = ReleaseRequest.parse(body);
      return request({
        method: HTTP_METHOD.POST,
        path: `/api/audit/conversations/${encodeSegment(conversationId)}/release`,
        body: parsed,
        responseSchema: ConversationControlMutationResponse,
        signal,
      });
    },

    sendAuditorMessage: (conversationId, body, signal) => {
      const parsed = SendMessageRequest.parse(body);
      return request({
        method: HTTP_METHOD.POST,
        path: `/api/audit/conversations/${encodeSegment(conversationId)}/messages`,
        body: parsed,
        responseSchema: SendMessageResponse,
        signal,
      });
    },

    recordServiceAcceptance: (serviceRequestId, body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/audit/service-requests/${encodeSegment(serviceRequestId)}/acceptance`,
        body: ServiceAcceptanceRequest.parse(body),
        responseSchema: ServiceAcceptanceMutationResponse,
        signal,
      }),

    resolveAuditCase: (caseId, body, signal) =>
      request({
        method: HTTP_METHOD.POST,
        path: `/api/audit/cases/${encodeSegment(caseId)}/resolve`,
        body: ResolveAuditCaseRequest.parse(body),
        responseSchema: ResolveAuditCaseResponse,
        signal,
      }),
  };
}
