import type { OtpAuthManager } from './auth.js';
import type { DatasetSecrets } from './checks.js';
import { TypedArbioClient } from './client.js';
import type { GuestPoolSummary } from './types.js';

export interface GuestSlot {
  email: string;
  client: TypedArbioClient;
  reservationId: string;
  unitName: string;
  organizationId: string;
  openCaseIds: string[];
}

export interface LoadedGuestPool {
  slots: GuestSlot[];
  summary: GuestPoolSummary;
}

export function formatPoolEmail(pattern: string, index1Based: number): string {
  const nn = String(index1Based).padStart(2, '0');
  return pattern.replace('{nn}', nn).replace('{n}', String(index1Based));
}

export function expandPoolEmails(pattern: string, count: number): string[] {
  const out: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    out.push(formatPoolEmail(pattern, i));
  }
  return out;
}

async function authenticateSlot(
  apiUrl: string,
  auth: OtpAuthManager,
  email: string,
  secrets: DatasetSecrets,
): Promise<GuestSlot | null> {
  try {
    await auth.getAccessToken(email);
    const client = new TypedArbioClient(apiUrl, auth, email, true, { secrets });
    const [meRes, resList] = await Promise.all([client.getMe(), client.getGuestReservations()]);
    if (!meRes.ok || !meRes.data || !resList.ok || !resList.data) return null;
    const firstRes = resList.data.reservations[0];
    if (!firstRes) return null;
    return {
      email,
      client,
      reservationId: firstRes.reservationId,
      unitName: firstRes.unitName,
      organizationId: meRes.data.organizationId,
      openCaseIds: firstRes.openCaseIds,
    };
  } catch {
    return null;
  }
}

/**
 * Loads the multi-guest E2E account pool (e.g. guest.e2e01@example.com .. guest.e2e60@example.com),
 * where each account owns a distinct reservation.
 *
 * Probes index 01 first: if not seeded yet, falls back cleanly to the primary guest's reservations
 * (marking mode='single_guest_fallback' so the report distinguishes single-user artifacts like 429).
 */
export async function loadGuestPool(input: {
  apiUrl: string;
  auth: OtpAuthManager;
  secrets: DatasetSecrets;
  pattern: string;
  requestedCount: number;
  fallbackClient: TypedArbioClient;
  fallbackEmail: string;
  fallbackOrgId: string;
  fallbackReservations: Array<{ reservationId: string; unitName: string; openCaseIds: string[] }>;
  singleGuestOnly?: boolean;
  verbose?: boolean;
}): Promise<LoadedGuestPool> {
  const makeFallback = (): LoadedGuestPool => {
    const slots: GuestSlot[] = input.fallbackReservations.map((r) => ({
      email: input.fallbackEmail,
      client: input.fallbackClient,
      reservationId: r.reservationId,
      unitName: r.unitName,
      organizationId: input.fallbackOrgId,
      openCaseIds: r.openCaseIds,
    }));
    return {
      slots,
      summary: {
        mode: 'single_guest_fallback',
        pattern: input.pattern,
        requestedCount: input.requestedCount,
        authenticatedAccounts: 1,
        distinctReservations: new Set(slots.map((s) => s.reservationId)).size,
      },
    };
  };

  if (input.singleGuestOnly || input.requestedCount <= 0) {
    return makeFallback();
  }

  // Probe the first pool account before trying all N accounts.
  const firstEmail = formatPoolEmail(input.pattern, 1);
  const firstSlot = await authenticateSlot(input.apiUrl, input.auth, firstEmail, input.secrets);
  if (!firstSlot) {
    if (input.verbose) {
      console.log(
        `[e2e] Guest pool (${firstEmail}) not seeded yet; falling back to single guest (${input.fallbackEmail}, ${input.fallbackReservations.length} reservations).`,
      );
    }
    return makeFallback();
  }

  const slots: GuestSlot[] = [firstSlot];
  const remainingEmails = expandPoolEmails(input.pattern, input.requestedCount).slice(1);

  // Authenticate in small batches of 6 so Mailpit handles OTP delivery cleanly without timeouts.
  const BATCH_SIZE = 6;
  let consecutiveMissing = 0;
  for (let i = 0; i < remainingEmails.length; i += BATCH_SIZE) {
    const batch = remainingEmails.slice(i, i + BATCH_SIZE);
    const settled = await Promise.all(
      batch.map((email) => authenticateSlot(input.apiUrl, input.auth, email, input.secrets)),
    );
    let batchHits = 0;
    for (const slot of settled) {
      if (slot) {
        slots.push(slot);
        batchHits += 1;
      }
    }
    if (batchHits === 0) {
      consecutiveMissing += batch.length;
      if (consecutiveMissing >= BATCH_SIZE) {
        // Pool ends here (e.g. only 30 accounts seeded instead of 60)
        break;
      }
    } else {
      consecutiveMissing = 0;
    }
  }

  const distinctRes = new Set(slots.map((s) => s.reservationId)).size;
  const distinctAccounts = new Set(slots.map((s) => s.email)).size;

  if (input.verbose) {
    console.log(
      `[e2e] Guest pool ready: ${distinctAccounts} distinct accounts, ${distinctRes} distinct reservations (${slots[0]?.email} .. ${slots[slots.length - 1]?.email})`,
    );
  }

  return {
    slots,
    summary: {
      mode: 'multi_guest_pool',
      pattern: input.pattern,
      requestedCount: input.requestedCount,
      authenticatedAccounts: distinctAccounts,
      distinctReservations: distinctRes,
    },
  };
}
