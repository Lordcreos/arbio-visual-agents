/**
 * Labelled simulated maintenance, cleaning, and specialist provider (PRD §18).
 *
 * Accepts all contract `ServiceKind` values (`maintenance`, `housekeeping`, `it_support`,
 * `other`, `building_management`, `cleaning_partner`, `locksmith`, `pest_control`,
 * `central_ops_hold`).
 * Every record carries a SimulatedMarker (`simulated: true, kind: 'maintenance_provider'`).
 * Requests ALWAYS start as `requested` — never auto-claimed as `accepted` or `scheduled`
 * until the simulated provider (or a human operator) records `service.accepted`.
 */
import { ServiceKind, type SimulatedMarker } from '@arbio/contracts';
import type { z } from 'zod';

export type SimulatedMarkerValue = z.infer<typeof SimulatedMarker>;
export type ServiceKindValue = z.infer<typeof ServiceKind>;

export const SIMULATED_MAINTENANCE_MARKER: SimulatedMarkerValue = {
  simulated: true,
  kind: 'maintenance_provider',
  label: 'Simulated Maintenance & Cleaning Provider (Test Only)',
};

export interface SimulatedDispatchInput {
  serviceRequestId: string;
  providerRef: string;
  kind: ServiceKindValue;
  description: string;
}

export interface SimulatedDispatchReceipt {
  providerTicketRef: string;
  acceptedBySystem: boolean;
  simulation: SimulatedMarkerValue;
  note: string;
}

export function getSimProviderDelayMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env['SIM_PROVIDER_DELAY_MS'];
  if (!raw) return 50;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 50;
  return Math.min(parsed, 10_000);
}

/**
 * Simulates transmitting a service dispatch to an external partner queue.
 * Returning a dispatch receipt means the request was TRANSMITTED (`requested`),
 * NEVER that a technician accepted or scheduled a visit.
 */
export async function dispatchToSimulatedProvider(
  input: SimulatedDispatchInput,
  delayMs: number = getSimProviderDelayMs(),
): Promise<SimulatedDispatchReceipt> {
  const validatedKind = ServiceKind.parse(input.kind);
  if (delayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  const shortId = input.serviceRequestId.replace(/-/g, '').slice(0, 10);
  return {
    providerTicketRef: `sim_srv_${shortId}`,
    acceptedBySystem: true,
    simulation: SIMULATED_MAINTENANCE_MARKER,
    note: `[TEST PROVIDER] Request queued for ${input.providerRef} (${validatedKind}); awaiting human/provider acceptance.`,
  };
}
