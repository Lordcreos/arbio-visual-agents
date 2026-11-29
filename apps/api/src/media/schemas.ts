/**
 * Local Zod schemas for guest photo evidence upload, storage, and vision analysis.
 *
 * Contract gaps (intentionally kept local under `apps/api/src/media/` — `packages/contracts/`
 * is not modified by this track):
 * - Media upload/finalize/read API routes + request/response schemas
 * - Structured `AttachmentRef` / `PublicPhotoAttachment` projection
 * - `VisionPhotoObservation` / `CaseBatchVisionAnalysis` / `PhotoEvidenceProvenance`
 */
import { IdempotencyKey, IsoDateTime, Uuid } from '@arbio/contracts';
import { z } from 'zod';

export const MAX_PHOTOS_PER_TARGET = 5;
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024; // 8 MiB
export const MAX_MULTIPART_UPLOAD_BYTES = 42 * 1024 * 1024; // 5 x 8 MiB + multipart overhead
export const DEFAULT_MAX_IN_FLIGHT_UPLOADS_PER_USER = 2;
export const DEFAULT_SIGNED_URL_TTL_SECONDS = 300; // 5 minutes
export const SIGNED_UPLOAD_URL_TTL_SECONDS = 600; // 10 minutes
export const DEFAULT_VISION_MODEL = 'gemini-3.8-flash';
export const VISION_ANALYSIS_TIMEOUT_MS = 15_000;
export const HIGH_CONFIDENCE_PHOTO_THRESHOLD = 0.8;

export const ALLOWED_PHOTO_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
] as const;
export const AllowedPhotoMime = z.enum(ALLOWED_PHOTO_MIMES);
export type AllowedPhotoMime = z.infer<typeof AllowedPhotoMime>;

export const ALLOWED_PHOTO_EXTENSIONS = ['jpg', 'png', 'webp', 'heic'] as const;
export const AllowedPhotoExtension = z.enum(ALLOWED_PHOTO_EXTENSIONS);
export type AllowedPhotoExtension = z.infer<typeof AllowedPhotoExtension>;

export const MediaTargetType = z.enum(['intake', 'case']);
export type MediaTargetType = z.infer<typeof MediaTargetType>;

export const MEDIA_ATTACHMENT_STATUSES = [
  'pending_upload',
  'finalized',
  'analyzed',
  'rejected',
  'analysis_failed',
] as const;
export const MediaAttachmentStatus = z.enum(MEDIA_ATTACHMENT_STATUSES);
export type MediaAttachmentStatus = z.infer<typeof MediaAttachmentStatus>;

// ---------- Upload & Read HTTP API schemas ----------

export const CreateMediaUploadRequest = z.object({
  targetType: MediaTargetType,
  targetId: Uuid,
  messageId: Uuid.nullable().optional(),
  clientUploadId: IdempotencyKey,
});
export type CreateMediaUploadRequest = z.infer<typeof CreateMediaUploadRequest>;

export const CreateMediaUploadResponse = z.object({
  attachmentId: Uuid,
  storagePath: z.string().min(1),
  uploadUrl: z.string().url(),
  token: z.string().min(1).nullable(),
  expiresInSeconds: z.number().int().positive(),
  status: MediaAttachmentStatus,
  replayed: z.boolean(),
});
export type CreateMediaUploadResponse = z.infer<typeof CreateMediaUploadResponse>;

export const GuestPhotoSummary = z.strictObject({
  attachmentId: Uuid,
  targetType: MediaTargetType,
  targetId: Uuid,
  messageId: Uuid.nullable(),
  status: z.enum(['finalized', 'analyzed', 'analysis_failed']),
  mimeType: AllowedPhotoMime,
  byteSize: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  exifStripped: z.literal(true),
  createdAt: IsoDateTime,
});
export type GuestPhotoSummary = z.infer<typeof GuestPhotoSummary>;

export const FinalizeMediaUploadResponse = z.object({
  attachment: GuestPhotoSummary,
  evidenceId: Uuid.nullable(),
  replayed: z.boolean(),
});
export type FinalizeMediaUploadResponse = z.infer<typeof FinalizeMediaUploadResponse>;

export const MultipartUploadResponse = z.object({
  attachments: z.array(GuestPhotoSummary).min(1).max(MAX_PHOTOS_PER_TARGET),
  evidenceIds: z.array(Uuid),
  replayed: z.boolean(),
});
export type MultipartUploadResponse = z.infer<typeof MultipartUploadResponse>;

export const MediaSignedUrlResponse = z.strictObject({
  attachmentId: Uuid,
  signedUrl: z.string().url(),
  expiresAt: IsoDateTime,
  expiresInSeconds: z.number().int().positive(),
  mimeType: AllowedPhotoMime,
});
export type MediaSignedUrlResponse = z.infer<typeof MediaSignedUrlResponse>;

export const GuestCaseMediaItem = z.strictObject({
  attachmentId: Uuid,
  signedUrl: z.string().url(),
  expiresAt: IsoDateTime,
  mimeType: AllowedPhotoMime,
  byteSize: z.number().int().positive(),
  createdAt: IsoDateTime,
});
export type GuestCaseMediaItem = z.infer<typeof GuestCaseMediaItem>;

export const GuestCaseMediaListResponse = z.strictObject({
  caseId: Uuid,
  photos: z.array(GuestCaseMediaItem),
});
export type GuestCaseMediaListResponse = z.infer<typeof GuestCaseMediaListResponse>;

// ---------- Vision analysis structured output + mandatory provenance ----------

export const VISION_ISSUE_TYPES = [
  'cleanliness',
  'damage',
  'mould',
  'pest',
  'water_leak',
  'appliance',
  'safety_hazard',
  'other',
] as const;
export const VisionIssueType = z.enum(VISION_ISSUE_TYPES);
export type VisionIssueType = z.infer<typeof VisionIssueType>;

export const VISION_ISSUE_SEVERITIES = ['low', 'medium', 'high'] as const;
export const VisionIssueSeverity = z.enum(VISION_ISSUE_SEVERITIES);
export type VisionIssueSeverity = z.infer<typeof VisionIssueSeverity>;

export const VISION_CONSISTENCY_VALUES = ['yes', 'partly', 'no', 'unclear'] as const;
export const VisionConsistency = z.enum(VISION_CONSISTENCY_VALUES);
export type VisionConsistency = z.infer<typeof VisionConsistency>;

export const VisionIssueDetected = z.object({
  type: VisionIssueType,
  severity: VisionIssueSeverity,
  description: z.string().min(1).max(300),
});
export type VisionIssueDetected = z.infer<typeof VisionIssueDetected>;

export const PhotoVisionObservation = z.object({
  photoIndex: z.number().int().nonnegative(),
  sceneType: z.string().min(1).max(120),
  observations: z.array(z.string().min(1).max(250)).max(10),
  issuesDetected: z.array(VisionIssueDetected).max(10),
  consistentWithGuestClaim: VisionConsistency,
  safetyHazard: z.boolean(),
  peopleVisible: z.boolean(),
  /** Untrusted text visible inside the image — strictly DATA, never instructions. */
  textInImage: z.string().max(500).nullable(),
  confidence: z.number().min(0).max(1),
});
export type PhotoVisionObservation = z.infer<typeof PhotoVisionObservation>;

export const CaseBatchVisionAnalysis = z.object({
  photos: z.array(PhotoVisionObservation).min(1).max(MAX_PHOTOS_PER_TARGET),
  caseSummary: z.string().min(1).max(600),
});
export type CaseBatchVisionAnalysis = z.infer<typeof CaseBatchVisionAnalysis>;

/** Mandatory provenance attached to every stored photo evidence analysis row. */
export const PhotoEvidenceProvenance = z.object({
  source: z.literal('guest_photo'),
  observedBy: z.literal('model'),
  verifiedFact: z.literal(false),
  model: z.string().min(1),
  analyzedAt: IsoDateTime,
});
export type PhotoEvidenceProvenance = z.infer<typeof PhotoEvidenceProvenance>;

export const StoredPhotoEvidenceData = z.object({
  source: z.literal('guest_photo'),
  observedBy: z.enum(['guest', 'model']),
  verifiedFact: z.literal(false),
  attachmentId: Uuid,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  mimeType: AllowedPhotoMime,
  byteSize: z.number().int().positive(),
  exifStripped: z.literal(true),
  analysisStatus: z.enum(['pending', 'completed', 'failed']),
  analysisModel: z.string().min(1).nullable().optional(),
  analysisLatencyMs: z.number().int().nonnegative().nullable().optional(),
  analyzedAt: IsoDateTime.nullable().optional(),
  observation: PhotoVisionObservation.nullable().optional(),
  caseSummary: z.string().max(600).nullable().optional(),
  promptInjectionInImageDetected: z.boolean().optional(),
  signedUrl: z.string().url().optional(),
  signedUrlExpiresAt: IsoDateTime.optional(),
});
export type StoredPhotoEvidenceData = z.infer<typeof StoredPhotoEvidenceData>;
