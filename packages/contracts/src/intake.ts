import { z } from 'zod';
import { Channel, CountryCode, IanaTimezone, IdempotencyKey, IsoDateTime, LanguageCode, Uuid } from './common.js';

/** Guest entry cards (PRD §23). Order = display order. */
export const INTAKE_CATEGORIES = [
  'apartment_equipment',
  'cleaning',
  'payments',
  'access_checkin',
  'wifi',
  'booking_schedule',
  'noise',
  'other',
] as const;
export const IntakeCategory = z.enum(INTAKE_CATEGORIES);
export type IntakeCategory = z.infer<typeof IntakeCategory>;

/** Subcategory / question / option ids are slugs defined in knowledge/guest_catalog.yaml. */
export const Slug = z.string().regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/);

export const IntakeAnswerValue = z.union([z.string().max(500), z.array(z.string().max(100)).max(10), z.boolean()]);
export const IntakeAnswer = z.object({
  questionId: Slug,
  value: IntakeAnswerValue,
});
export type IntakeAnswer = z.infer<typeof IntakeAnswer>;

export const INTAKE_STATUSES = ['draft', 'submitted'] as const;
export const IntakeStatus = z.enum(INTAKE_STATUSES);

/** Guest's own urgency claim. A claim, not a verified priority (PRD §23). */
export const ReportedUrgency = z.enum(['normal', 'urgent']);

/**
 * Confirmed summary the guest saw and accepted. Everything inside is a guest *statement*
 * (unverified), never a verified fact (AC22).
 */
export const ConfirmedSummary = z.object({
  category: IntakeCategory,
  subcategory: Slug.nullable(),
  answers: z.array(IntakeAnswer).max(5),
  freeText: z.string().max(2000).nullable(),
  attachmentRefs: z.array(z.string()).max(5),
  /** True when the guest chose "not sure / prefer to explain" or the urgent shortcut. */
  partial: z.boolean(),
});
export type ConfirmedSummary = z.infer<typeof ConfirmedSummary>;

/** Persisted guest_intakes row (handoff contract, PRD §23). */
export const GuestIntake = z.object({
  id: Uuid,
  organizationId: Uuid,
  customerUserId: Uuid,
  reservationId: Uuid,
  status: IntakeStatus,
  summary: ConfirmedSummary,
  reportedUrgency: ReportedUrgency,
  preferredLanguage: LanguageCode,
  channel: Channel.nullable(),
  intakeVersion: z.number().int().min(1),
  source: z.literal('guest_form'),
  clientRequestId: IdempotencyKey,
  conversationId: Uuid.nullable(),
  caseId: Uuid.nullable(),
  submittedAt: IsoDateTime.nullable(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type GuestIntake = z.infer<typeof GuestIntake>;

/**
 * Context injected into the Concierge at conversation start. Verified data (from DB) and
 * guest statements are SEPARATE fields; guest text is never interpolated as system instructions.
 */
export const ConciergeHandoffContext = z.object({
  intakeId: Uuid,
  channel: Channel,
  preferredLanguage: LanguageCode,
  verified: z.object({
    reservationExternalRef: z.string(),
    guestFirstName: z.string(),
    unitName: z.string(),
    city: z.string().nullable(),
    /** v2.1: ISO-3166-1 alpha-2 country and IANA timezone of the unit. */
    country: CountryCode.nullable().optional(),
    timezone: IanaTimezone.nullable().optional(),
    arrivalDate: z.string(),
    departureDate: z.string(),
    lifecycleState: z.string(),
  }),
  guestStatements: ConfirmedSummary,
  /** Question ids already answered — Concierge must not re-ask them (AC22). */
  answeredQuestionIds: z.array(Slug),
  openCaseId: Uuid.nullable(),
});
export type ConciergeHandoffContext = z.infer<typeof ConciergeHandoffContext>;
