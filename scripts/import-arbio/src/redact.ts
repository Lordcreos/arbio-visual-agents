import { REDACTED_CODE_PLACEHOLDER } from "./types.js";
import type { RawSource } from "./load.js";

/**
 * Matches a door/keybox/pickup code introduced by a keyword ("code", "PIN", "Türcode", ...),
 * optionally followed by a connector ("for all doors", "is", "ist", "lautet", or a month+year
 * label like "November 2026"). Captures the 4-8 digit value without capturing years.
 */
const CODE_IN_CONTEXT_RE =
  /\b(?:pickup code|access code|door code|code|codes|pin|t[üu]rcode|zugangscode|passcode)\b(?:\s+(?:for all doors|is|ist|lautet|[a-zäöüß]+\s+\d{4}))?\s*[:=]?\s*(?:\*\*)?(\d{4,8})(?!\d)/giu;

/**
 * Structured identifier, timestamp, and contact keys that must never be mutated by
 * prose-level code redaction (avoids accidental collisions with IDs, dates, or phones).
 */
export const NON_PROSE_KEYS: ReadonlySet<string> = new Set([
  "id",
  "resourceId",
  "externalRef",
  "unitExternalRef",
  "reservationExternalRef",
  "parentExternalRef",
  "listingRef",
  "smartLockRef",
  "pmsId",
  "parentPmsId",
  "parentId",
  "idReference",
  "sku",
  "externalId",
  "externalReservationId",
  "channelReservationId",
  "organisationId",
  "unitResourceId",
  "reservationResourceId",
  "smartLockResourceId",
  "cityResourceId",
  "propertyResourceId",
  "buildingResourceId",
  "sourceResourceId",
  "conversationId",
  "guestId",
  "senderPersonId",
  "createdByPersonId",
  "listingExternalId",
  "accessGroupExternalId",
  "email",
  "guestEmail",
  "recipientEmail",
  "hostEmail",
  "phone",
  "zipCode",
  "createdAt",
  "updatedAt",
  "date",
  "at",
  "receivedAt",
  "validFrom",
  "validUntil",
  "lastSeenAt",
  "finishedAt",
  "arrivalDate",
  "departureDate",
  "reservationCreatedAt",
  "cancelledAt",
  "messageSentOn",
  "messageReceivedOn",
  "latestActivityAt",
  "snapshotAt",
  "sourceCommit",
  "commit",
  "repo",
  "couponCode",
  "password",
  "ssid",
  "to",
  "cc",
  "mailbox",
  "reservationIds",
  "unitResourceIds",
  "reservationResourceIds",
  "sourceFile",
  "sourceId",
  "entityIds",
]);

function walkStrings(value: unknown, visit: (s: string) => void): void {
  if (typeof value === "string") {
    visit(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      walkStrings(item, visit);
    }
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (NON_PROSE_KEYS.has(key)) continue;
      walkStrings(item, visit);
    }
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface CollectedCodes {
  /** Every code value to remove from the output, sorted deterministically. */
  codes: string[];
  fromAccessCodes: number;
  fromStepDefaults: number;
  fromFreeText: number;
}

/** Collects every lock / keybox / door / pickup code that appears anywhere in the source. */
export function collectCodes(raw: RawSource): CollectedCodes {
  const access = new Set(raw.smartLocks.accessCodes.map((c) => c.code));
  const defaults = new Set<string>();
  for (const node of [...raw.properties, ...raw.units]) {
    if (node.layer === "city") continue;
    for (const step of node.accessInfo.checkInSteps) {
      if (step.lock?.defaultCode) {
        defaults.add(step.lock.defaultCode);
      }
    }
  }
  const freeText = new Set<string>();
  const { smartLocks: _locks, ...textual } = raw;
  walkStrings(textual, (s) => {
    for (const m of s.matchAll(CODE_IN_CONTEXT_RE)) {
      if (m[1]) {
        freeText.add(m[1]);
      }
    }
  });
  const all = new Set([...access, ...defaults, ...freeText]);
  return {
    codes: [...all].sort(),
    fromAccessCodes: access.size,
    fromStepDefaults: defaults.size,
    fromFreeText: freeText.size,
  };
}

export interface Redactor {
  redact: (s: string) => string;
  /** Number of replacements performed so far. */
  count: () => number;
}

export function createRedactor(codes: readonly string[]): Redactor {
  let replacements = 0;
  // Longest first so a shorter code never splits a longer one.
  const sorted = [...codes].sort(
    (a, b) => b.length - a.length || a.localeCompare(b),
  );
  const re =
    sorted.length > 0
      ? new RegExp(
          `(?<![0-9a-zA-Z])(?:${sorted.map(escapeRegExp).join("|")})(?![0-9a-zA-Z])`,
          "gu",
        )
      : null;

  return {
    redact: (s) => {
      if (!re) return s;
      return s.replace(re, () => {
        replacements += 1;
        return REDACTED_CODE_PLACEHOLDER;
      });
    },
    count: () => replacements,
  };
}

/**
 * Returns a deep copy with every prose string passed through `redact`.
 * Structured identifier, timestamp, and contact keys listed in `NON_PROSE_KEYS` are untouched.
 */
export function redactDeep<T>(value: T, redact: (s: string) => string): T {
  if (typeof value === "string") {
    return redact(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((v: unknown) => redactDeep(v, redact)) as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = NON_PROSE_KEYS.has(k) ? v : redactDeep(v, redact);
    }
    return out as T;
  }
  return value;
}

/** Extracts code values from a free-text string (used for consistency checks before redaction). */
export function codesInText(s: string): string[] {
  return [...s.matchAll(CODE_IN_CONTEXT_RE)].flatMap((m) =>
    m[1] ? [m[1]] : [],
  );
}
