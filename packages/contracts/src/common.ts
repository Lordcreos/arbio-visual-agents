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

/** Any ISO-639-1 language the guest may speak (dataset has en, de, it, fr, es). */
export const LanguageCode = z.string().regex(/^[a-z]{2}$/);
export type LanguageCode = z.infer<typeof LanguageCode>;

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
