/**
 * Calendar / stay domain for the Stays agent (PRD §27, AGENT_DESIGN §5.2). Calendar work appears in
 * 9 of 14 situations. Almost all of it is deterministic lookups: the agent reads these shapes, it
 * does not compute dates itself.
 */
import { z } from 'zod';
import { AgentId } from './agents.js';
import { IsoDate, IsoDateTime, Money, Uuid } from './common.js';

// ---------- Availability (tool check_availability) ----------

/** Relocation / extension preference order from HOW_WE_WORK §10. */
export const AVAILABILITY_RANKS = ['same_unit', 'same_building', 'same_property', 'same_city'] as const;
export const AvailabilityRank = z.enum(AVAILABILITY_RANKS);

export const AvailabilityOption = z.object({
  unitExternalRef: z.string().min(1),
  unitName: z.string().min(1),
  rank: AvailabilityRank,
  maxOccupancy: z.number().int().positive(),
  /** Continuous free window that contains the requested dates. */
  freeFrom: IsoDate,
  freeUntil: IsoDate,
  /** True when the whole requested range fits. False = partial (e.g. free only until 2 Dec). */
  coversRequest: z.boolean(),
  /** Reservation that ends the window, if any (dataset rsv-… ref). */
  blockedByReservationRef: z.string().nullable(),
  petsAllowed: z.boolean().nullable(),
});
export type AvailabilityOption = z.infer<typeof AvailabilityOption>;

// ---------- Turnover window (tool get_turnover_window) ----------

export const TurnoverWindow = z.object({
  unitExternalRef: z.string().min(1),
  date: IsoDate,
  /** Standard check-out of the departing reservation and check-in of the arriving one. */
  departure: z.object({ reservationRef: z.string(), checkOutAt: IsoDateTime }).nullable(),
  arrival: z.object({ reservationRef: z.string(), checkInAt: IsoDateTime, guests: z.number().int().positive() }).nullable(),
  cleaning: z
    .object({
      jobRef: z.string().min(1),
      scheduledAt: IsoDateTime,
      assigneeRef: z.string().nullable(),
      /** Median real duration for this job type in the data (216 min for a departure clean). */
      expectedDurationMinutes: z.number().int().positive(),
    })
    .nullable(),
  /** Latest check-out that still lets the clean finish before the next arrival. Null = no constraint. */
  latestCheckOutAt: IsoDateTime.nullable(),
  /** Earliest check-in after the clean. Null = no constraint. */
  earliestCheckInAt: IsoDateTime.nullable(),
  /** True when moving the clean needs the partner's confirmation (always external). */
  needsPartnerConfirmation: z.boolean(),
});
export type TurnoverWindow = z.infer<typeof TurnoverWindow>;

// ---------- Devices (tool get_device_status) ----------

export const DeviceStatus = z.object({
  deviceRef: z.string().min(1),
  kind: z.enum(['smart_lock', 'keybox', 'sensor', 'router', 'other']),
  accessPoint: z.string().nullable(),
  online: z.boolean().nullable(),
  batteryPercent: z.number().int().min(0).max(100).nullable(),
  lastEventAt: IsoDateTime.nullable(),
  /** The reservation's code window. The code itself is NEVER returned to an agent. */
  codeWindow: z.object({ validFrom: IsoDateTime, validUntil: IsoDateTime, active: z.boolean() }).nullable(),
  /** Last door events for this reservation's code (proves the guest is at the door). */
  recentEvents: z.array(z.object({ at: IsoDateTime, type: z.string(), success: z.boolean().nullable() })).max(10),
});
export type DeviceStatus = z.infer<typeof DeviceStatus>;

// ---------- Unit status (tool get_unit_status) ----------

export const FactReliability = z.enum(['trusted', 'stale', 'conflicting', 'unverified']);
export type FactReliability = z.infer<typeof FactReliability>;

/**
 * A resolved fact with its source. Precedence is code, not a model: equipment state > unit profile
 * > KB by date; the most recent notice wins. Only `trusted` facts may be stated as certain (AC35).
 */
export const ResolvedFact = z.object({
  key: z.string().min(1),
  value: z.string(),
  reliability: FactReliability,
  /** Where it comes from: kne-… KB id, job ref, email ref, unit profile field. */
  sourceRef: z.string().min(1),
  asOf: IsoDateTime.nullable(),
  conflictsWith: z.array(z.string()),
});
export type ResolvedFact = z.infer<typeof ResolvedFact>;

export const UnitStatus = z.object({
  unitExternalRef: z.string().min(1),
  buildingExternalRef: z.string().nullable(),
  equipment: z.array(
    z.object({
      name: z.string(),
      state: z.enum(['ok', 'out_of_order', 'unknown']),
      since: IsoDateTime.nullable(),
      jobRef: z.string().nullable(),
    }),
  ),
  openJobs: z.array(
    z.object({
      jobRef: z.string(),
      kind: z.string(),
      status: z.string(),
      scheduledAt: IsoDateTime.nullable(),
      assigneeRef: z.string().nullable(),
      summary: z.string(),
    }),
  ),
  /** Loose items (crib, high chair, fan heater) in the unit or stored in the building. */
  inventory: z.array(z.object({ item: z.string(), location: z.string(), available: z.boolean() })),
  facts: z.array(ResolvedFact),
});
export type UnitStatus = z.infer<typeof UnitStatus>;

// ---------- Stay-change proposals (tool propose_stay_change — RECOMMENDED variant) ----------

export const STAY_CHANGE_KINDS = ['late_checkout', 'early_checkin', 'extension', 'relocation', 'date_change', 'cancellation_exception'] as const;
export const StayChangeKind = z.enum(STAY_CHANGE_KINDS);
export type StayChangeKind = z.infer<typeof StayChangeKind>;

/**
 * proposed → (pending_approval → approved) → guest_accepted → applied. A relocation is never
 * confirmed to the guest without hold + approval + the guest's yes.
 */
export const STAY_CHANGE_STATUSES = [
  'proposed',
  'pending_partner',
  'pending_approval',
  'approved',
  'guest_accepted',
  'applied',
  'rejected',
  'expired',
  'cancelled',
] as const;
export const StayChangeStatus = z.enum(STAY_CHANGE_STATUSES);
export type StayChangeStatus = z.infer<typeof StayChangeStatus>;

/** Side effects the change needs. Each one is its own persisted row / request, never implied. */
export const StayChangeConsequence = z.discriminatedUnion('type', [
  z.object({ type: z.literal('move_cleaning_job'), jobRef: z.string(), newScheduledAt: IsoDateTime }),
  z.object({ type: z.literal('cancel_cleaning_job'), jobRef: z.string() }),
  z.object({ type: z.literal('extend_access_window'), deviceRef: z.string(), validUntil: IsoDateTime }),
  z.object({ type: z.literal('hold_unit'), unitExternalRef: z.string(), from: IsoDate, until: IsoDate }),
  z.object({ type: z.literal('payment_link'), amount: Money, reason: z.string() }),
  z.object({ type: z.literal('notify'), ref: z.string(), note: z.string() }),
]);
export type StayChangeConsequence = z.infer<typeof StayChangeConsequence>;

export const StayChangeProposal = z.object({
  id: Uuid,
  organizationId: Uuid,
  caseId: Uuid,
  reservationId: Uuid,
  kind: StayChangeKind,
  status: StayChangeStatus,
  /** Requested by the guest (null when not applicable to the kind). */
  requested: z.object({
    checkInAt: IsoDateTime.nullable(),
    checkOutAt: IsoDateTime.nullable(),
    arrivalDate: IsoDate.nullable(),
    departureDate: IsoDate.nullable(),
  }),
  /** Target unit for a relocation / extension in another unit. */
  targetUnitExternalRef: z.string().nullable(),
  /** Options considered, in HOW_WE_WORK §10 order (auditor sees them on the decision card). */
  options: z.array(AvailabilityOption).max(8),
  consequences: z.array(StayChangeConsequence),
  /** Price difference, only once a person or the policy fixed it. Agents never promise a price. */
  priceDelta: Money.nullable(),
  approvalRequestId: Uuid.nullable(),
  proposedBy: AgentId,
  rationale: z.string().min(1).max(500),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type StayChangeProposal = z.infer<typeof StayChangeProposal>;
