import { z } from 'zod';

/** Postgres uuid primary keys (our own tables). */
export const Uuid = z.uuid();
export type Uuid = z.infer<typeof Uuid>;

/** ISO-8601 timestamp with offset, as stored in timestamptz and in the Arbio dataset. */
export const IsoDateTime = z.iso.datetime({ offset: true });
export type IsoDateTime = z.infer<typeof IsoDateTime>;

/** Calendar date (YYYY-MM-DD), e.g. reservation arrivalDate. */
export const IsoDate = z.iso.date();
export type IsoDate = z.infer<typeof IsoDate>;

/** Local time (HH:MM), e.g. reservation checkInTime. */
export const LocalTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** UI locales with dictionaries. Launch: en; es + de prepared. */
export const UI_LOCALES = ['en', 'es', 'de'] as const;
export const UiLocale = z.enum(UI_LOCALES);
export type UiLocale = z.infer<typeof UiLocale>;

/** Any ISO-639 / BCP-47 language code the guest may speak (not limited to 5 languages). */
export const LanguageCode = z
  .string()
  .regex(/^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2})?$/, 'expected ISO-639 / BCP-47 language code');
export type LanguageCode = z.infer<typeof LanguageCode>;

/** ISO-3166-1 alpha-2 country code (e.g. "DE", "AT", "ES", "PT"). */
export const CountryCode = z.string().regex(/^[A-Z]{2}$/, 'expected ISO-3166-1 alpha-2 country code');
export type CountryCode = z.infer<typeof CountryCode>;

/** Valid IANA timezone identifier (e.g. "Europe/Berlin", "Europe/Madrid", "UTC"). */
export const IanaTimezone = z
  .string()
  .min(1)
  .max(64)
  .refine(
    (tz) => {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    },
    { message: 'expected valid IANA timezone identifier' },
  );
export type IanaTimezone = z.infer<typeof IanaTimezone>;

/** Organisation-configurable prefix for human-readable case references (2–6 uppercase letters). */
export const DEFAULT_CASE_REFERENCE_PREFIX = 'ARB' as const;
export const CaseReferencePrefix = z.string().regex(/^[A-Z]{2,6}$/, 'expected 2-6 uppercase ASCII letters');
export type CaseReferencePrefix = z.infer<typeof CaseReferencePrefix>;

/** Human-readable case reference with per-organisation prefix, e.g. "ARB-1042", "SOL-0001". */
export const CaseReference = z.string().regex(/^[A-Z]{2,6}-\d{4,}$/, 'expected <PREFIX>-<4+ digits>');
export type CaseReference = z.infer<typeof CaseReference>;

export const CurrencyCode = z.string().regex(/^[A-Z]{3}$/);

/**
 * Money is always integer minor units (cents) in our tables and tools.
 * The Arbio dataset uses decimal EUR; the importer converts with Math.round(x * 100).
 */
export const Money = z.object({
  amountMinor: z.number().int().nonnegative(),
  currency: CurrencyCode,
});
export type Money = z.infer<typeof Money>;

/** Arbio dataset resource ids: `<prefix>-<12 hex>` (rsv-, unt-, prp-, bld-, cty-, sml-, kne-, cis-). */
export const arbioResourceId = (prefix: string) =>
  z.string().regex(new RegExp(`^${prefix}-[0-9a-f]{12}$`), `expected ${prefix}-<12 hex>`);
export const ArbioReservationRef = arbioResourceId('rsv');
export const ArbioUnitRef = arbioResourceId('unt');

/** Client-generated key that makes a write safe to retry (double click, reconnect, channel switch). */
export const IdempotencyKey = z.string().min(8).max(200);
export type IdempotencyKey = z.infer<typeof IdempotencyKey>;

/** Optimistic-concurrency version of a case (ticket). Incremented on every case mutation. */
export const CaseVersion = z.number().int().nonnegative();
export type CaseVersion = z.infer<typeof CaseVersion>;

/** Customer channels. Voice = browser call, same conversation as chat. */
export const CHANNELS = ['chat', 'voice'] as const;
export const Channel = z.enum(CHANNELS);
export type Channel = z.infer<typeof Channel>;

/** SLA tiers from Arbio HOW_WE_WORK: urgent = at once, high = 2h, medium = same working day, low = 24h. */
export const PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;
export const Priority = z.enum(PRIORITIES);
export type Priority = z.infer<typeof Priority>;

/**
 * Marks data that is not a real integration (PRD §7, §18). Anything simulated must carry this
 * so the UI can label it "test provider" and README can list it.
 */
export const SIMULATION_KINDS = ['payment_provider', 'maintenance_provider', 'commercial_policy'] as const;
export const SimulationKind = z.enum(SIMULATION_KINDS);
export type SimulationKind = z.infer<typeof SimulationKind>;
export const SimulatedMarker = z.object({
  simulated: z.literal(true),
  kind: SimulationKind,
  label: z.string().min(1),
});
