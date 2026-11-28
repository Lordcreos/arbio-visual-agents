/**
 * Property / unit / reservation / people shapes, modelled on the official Arbio dataset
 * (github.com/Namainchick/arbio-bbh-2026 @ a7b2133). Field names follow the dataset in camelCase;
 * DB columns are the snake_case equivalent. `externalRef` keeps the dataset resourceId.
 *
 * The importer (scripts/import-arbio) validates raw files and emits `ArbioFixtures` (see below).
 */
import { z } from 'zod';
import { IsoDate, IsoDateTime, LanguageCode, LocalTime, Money, Uuid } from './common.js';

// ---------- Hierarchy: city → property → building → unit ----------

export const PROPERTY_LAYERS = ['city', 'property', 'building'] as const;
export const PropertyLayer = z.enum(PROPERTY_LAYERS);

export const PropertyNode = z.object({
  /** Dataset resourceId (cty-/prp-/bld-). */
  externalRef: z.string().min(1),
  layer: PropertyLayer,
  /** Dotted PMS path, e.g. "7001.7102". Parent = path without last segment. */
  pmsId: z.string().min(1),
  parentPmsId: z.string().nullable(),
  name: z.string().min(1),
  city: z.string().nullable(),
  country: z.string().length(2).nullable(),
  fullAddress: z.string().nullable(),
  /** Free-text ops notes (may be stale; agents must treat as unverified). */
  operationalNotes: z.string().nullable(),
});
export type PropertyNode = z.infer<typeof PropertyNode>;

export const CheckInStep = z.object({
  order: z.number().int(),
  name: z.string(),
  accessPoint: z.string().nullable(),
  /** Guest-facing instructions. Never contains codes; codes live in access_codes (internal). */
  instructions: z.string().nullable(),
  smartLockRef: z.string().nullable(),
});

export const UnitTechnical = z.object({
  heating: z.string().nullable(),
  boiler: z.string().nullable(),
  water: z.string().nullable(),
  electrical: z.string().nullable(),
});

export const Unit = z.object({
  /** Dataset resourceId (unt-…). */
  externalRef: z.string().min(1),
  pmsId: z.string().min(1),
  parentPmsId: z.string().nullable(),
  /** idReference / listing id, e.g. "LST-7301". */
  listingRef: z.string().min(1),
  sku: z.string().nullable(),
  name: z.string().min(1),
  unitType: z.string().nullable(),
  floor: z.number().int().nullable(),
  locationInBuilding: z.string().nullable(),
  maxOccupancy: z.number().int().positive(),
  maxPetsAllowed: z.number().int().nonnegative().nullable(),
  technical: UnitTechnical,
  /** Wi-Fi is INTERNAL: only disclosed to the verified guest of an active reservation by a tool. */
  wifi: z
    .object({
      ssid: z.string().nullable(),
      password: z.string().nullable(),
      routerLocation: z.string().nullable(),
    })
    .nullable(),
  operationalNotes: z.string().nullable(),
  checkInSteps: z.array(CheckInStep),
});
export type Unit = z.infer<typeof Unit>;

// ---------- Reservation + guest ----------

/** Dataset lifecycleState values. */
export const RESERVATION_LIFECYCLE = ['pre_checkin', 'confirmed', 'during_stay', 'completed', 'cancelled'] as const;
export const ReservationLifecycle = z.enum(RESERVATION_LIFECYCLE);

/** Dataset paymentState values. */
export const PAYMENT_STATES = [
  'paid',
  'awaiting_charge',
  'partially_refunded',
  'refunded',
  'pending',
  'partially_paid',
] as const;
export const PaymentState = z.enum(PAYMENT_STATES);

/** Dataset channelName values (+ room for others). */
export const BookingChannel = z.string().min(1); // airbnbOfficial | bookingcom | direct | expedia | homeaway

export const GuestComposition = z.object({
  numberOfGuests: z.number().int().nonnegative(),
  adults: z.number().int().nonnegative(),
  children: z.number().int().nonnegative(),
  infants: z.number().int().nonnegative(),
  pets: z.number().int().nonnegative(),
});

export const ReservationGuest = z.object({
  firstName: z.string(),
  lastName: z.string(),
  fullName: z.string(),
  /** PII: visible to the guest themself and to the auditor; never to other guests. */
  email: z.string().nullable(),
  phone: z.string().nullable(),
  country: z.string().nullable(),
  preferredLanguage: LanguageCode.nullable(),
  composition: GuestComposition,
});
export type ReservationGuest = z.infer<typeof ReservationGuest>;

export const Reservation = z.object({
  id: Uuid,
  organizationId: Uuid,
  /** Dataset resourceId (rsv-…). */
  externalRef: z.string().min(1),
  unitExternalRef: z.string().min(1),
  /** auth.users.id of the guest account linked to this reservation (dataset: guest.identity.customerUserId). */
  customerUserId: Uuid.nullable(),
  channelName: BookingChannel,
  channelReservationId: z.string().nullable(),
  listingName: z.string(),
  lifecycleState: ReservationLifecycle,
  paymentState: PaymentState,
  arrivalDate: IsoDate,
  departureDate: IsoDate,
  checkInTime: LocalTime.nullable(),
  checkOutTime: LocalTime.nullable(),
  totalPrice: Money,
  totalPaid: Money,
  guest: ReservationGuest,
  guestNotes: z.string().nullable(),
  cancellationPolicy: z.string().nullable(),
});
export type Reservation = z.infer<typeof Reservation>;

// ---------- People (teams, staff, cleaners, technicians, owners) ----------

export const PERSON_TYPES = ['Team', 'Employee', 'Technician', 'Cleaner', 'Owner', 'Tool', 'System'] as const;
export const PersonType = z.enum(PERSON_TYPES);

export const StaffMember = z.object({
  /** Dataset people[]._id (24 hex). */
  externalRef: z.string().min(1),
  type: PersonType,
  /** Team key (e.g. guest_comm_de_at) or person name. */
  name: z.string().min(1),
  description: z.string().nullable(),
  parentExternalRef: z.string().nullable(),
  languages: z.array(LanguageCode),
  city: z.string().nullable(),
  /** Free text availability as in the dataset; routing.yaml interprets it. */
  availability: z.string().nullable(),
  contacts: z.array(z.object({ type: z.string(), value: z.string() })),
  active: z.boolean(),
});
export type StaffMember = z.infer<typeof StaffMember>;

// ---------- Cleaning & repair plan ("jobs") ----------

export const JOB_DEPARTMENTS = ['housekeeping', 'maintenance'] as const;
export const JobDepartment = z.enum(JOB_DEPARTMENTS);
export const JOB_STATUSES = ['not_started', 'in_progress', 'finished', 'cancelled'] as const;
export const JobStatus = z.enum(JOB_STATUSES);

export const ServiceJob = z.object({
  externalRef: z.string().min(1),
  unitExternalRef: z.string().min(1),
  reservationExternalRef: z.string().nullable(),
  name: z.string(),
  department: JobDepartment,
  status: JobStatus,
  scheduledDate: IsoDate.nullable(),
  scheduledTime: LocalTime.nullable(),
  finishedAt: IsoDateTime.nullable(),
  assignees: z.array(z.string()),
  notes: z.string().nullable(),
});
export type ServiceJob = z.infer<typeof ServiceJob>;

// ---------- Importer output ----------

/**
 * Output of scripts/import-arbio (`out/fixtures.json`). The backend seed loads it.
 * Reservation ids/organizationId/customerUserId are assigned by the seed, so the importer emits
 * `ImportedReservation` (no Uuid fields).
 */
export const ImportedReservation = Reservation.omit({ id: true, organizationId: true, customerUserId: true });
export type ImportedReservation = z.infer<typeof ImportedReservation>;

export const ArbioFixtures = z.object({
  source: z.object({
    repo: z.string(),
    commit: z.string().min(7),
    snapshotAt: IsoDateTime,
    organisationId: z.string(),
  }),
  properties: z.array(PropertyNode),
  units: z.array(Unit),
  reservations: z.array(ImportedReservation),
  people: z.array(StaffMember),
  jobs: z.array(ServiceJob),
});
export type ArbioFixtures = z.infer<typeof ArbioFixtures>;
