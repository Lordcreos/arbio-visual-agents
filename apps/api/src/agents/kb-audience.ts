/**
 * Structural guest-safe knowledge-base audience enforcement & formatting (D-03).
 *
 * Design principles:
 * - Zero phrase blacklists and zero tenant/city/staff literals (`generalisation.test.ts`).
 * - Internal KB entries (tagged `contacts`, `roles`, `operations`, `owner`, `building_management`,
 *   `budget`, `history`, `provider`, `internal`, `staff_only`, `conflict`, `unknown`, or
 *   `audience === 'internal'`) may inform internal routing/ops reasoning, NEVER guest-facing text.
 * - Only entries explicitly marked guest-safe (`audience === 'guest'` or `appliesTo` includes
 *   `guest_faq` / `guest_safe`) AND free of any internal tag may be quoted or cited to a guest.
 * - Never truncate a KB body mid-sentence or with unbalanced parentheses.
 * - Topical guard prevents attaching an unrelated FAQ (e.g., `hot_water` warm-up delay on a
 *   `heating_ac` broken-heater complaint, or `transit`/`airport` on a `wifi` outage).
 */
import type { KbEntry } from '@arbio/contracts';
import {
  collectSupersededKbIds,
  isKbEntryCurrentlyValid,
} from '../triage/context-loader.js';

export const INTERNAL_KB_TAGS: ReadonlySet<string> = new Set([
  'contacts',
  'contact',
  'roles',
  'operations',
  'owner',
  'building_management',
  'budget',
  'history',
  'provider',
  'internal',
  'staff_only',
  'conflict',
  'unknown',
]);

export const GUEST_SAFE_KB_TAGS: ReadonlySet<string> = new Set([
  'guest_faq',
  'guest_safe',
]);

type KbEntryWithOptionalAudience = KbEntry & { audience?: 'guest' | 'internal' };

function normalizedTags(entry: KbEntry): string[] {
  return (entry.appliesTo ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
}

/** True when a KB entry carries any internal/operator-only tag or explicit `audience: 'internal'`. */
export function hasInternalKbTag(entry: KbEntry): boolean {
  const withAudience = entry as KbEntryWithOptionalAudience;
  if (withAudience.audience === 'internal') return true;
  return normalizedTags(entry).some((tag) => INTERNAL_KB_TAGS.has(tag));
}

/**
 * Structural audience gate: returns true ONLY when a KB entry is:
 * 1. `reliability === 'trusted'`, non-superseded, and currently valid,
 * 2. free of ALL internal/operator tags (even if `guest_faq` is also present on a mixed entry), and
 * 3. explicitly marked guest-safe via `audience === 'guest'` or `guest_faq` / `guest_safe` tag.
 */
export function isGuestSafeKbEntry(
  entry: KbEntry,
  now: Date = new Date(),
  supersededIds?: ReadonlySet<string>,
): boolean {
  if (entry.reliability !== 'trusted') return false;
  if (supersededIds?.has(entry.id)) return false;
  if (!isKbEntryCurrentlyValid(entry, now)) return false;
  if (hasInternalKbTag(entry)) return false;

  const withAudience = entry as KbEntryWithOptionalAudience;
  if (withAudience.audience === 'guest') return true;
  return normalizedTags(entry).some((tag) => GUEST_SAFE_KB_TAGS.has(tag));
}

export interface InternalKbLeakResult {
  leaked: boolean;
  offendingEntryIds: string[];
  reasons: string[];
}

function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function extractInternalBodySegments(entry: KbEntry, guestSafeCorpusLower: string): string[] {
  const segments = new Set<string>();
  const rawBody = entry.body ?? '';

  // Split by sentence/clause boundaries and extract distinctive segments not found in guest-safe KB
  const clauses = rawBody
    .split(/(?:\r?\n|(?<=[.!?])\s+|\s*;\s*|\s+—\s+)/)
    .map((s) => normalizeForMatch(s))
    .filter((s) => s.length >= 22);

  for (const clause of clauses) {
    if (!guestSafeCorpusLower.includes(clause)) {
      segments.add(clause);
    }
    // Also capture leading 36-char slice so mid-sentence truncated pastes are still caught!
    if (clause.length > 36) {
      const prefix = clause.slice(0, 36).trim();
      if (prefix.length >= 24 && !guestSafeCorpusLower.includes(prefix)) {
        segments.add(prefix);
      }
    }
  }

  // Capture distinctive `Role / Team: detail` fragments (e.g. "on-call city ops: ...", "shifts 07-15")
  const colonSegments = rawBody.match(/[A-Za-zÀ-ÿ0-9 /&()-]{4,40}:\s*[^.\n;]{10,80}/g) ?? [];
  for (const seg of colonSegments) {
    const norm = normalizeForMatch(seg);
    if (norm.length >= 20 && !guestSafeCorpusLower.includes(norm)) {
      segments.add(norm);
    }
  }

  return Array.from(segments);
}

/**
 * Detects whether any outgoing guest text or cited `knowledgeRefs` leaks a non-guest-safe
 * (internal/contacts/roles/operations/owner/history/etc.) KB entry.
 */
export function detectInternalKbLeak(params: {
  texts: readonly (string | null | undefined)[];
  knowledgeRefs?: readonly string[];
  kbEntries: readonly KbEntry[];
  now?: Date;
}): InternalKbLeakResult {
  if (params.kbEntries.length === 0) {
    return { leaked: false, offendingEntryIds: [], reasons: [] };
  }

  const now = params.now ?? new Date();
  const supersededIds = collectSupersededKbIds(params.kbEntries, now);
  const offending = new Set<string>();
  const reasons: string[] = [];

  const entryByRef = new Map<string, KbEntry>();
  for (const entry of params.kbEntries) {
    entryByRef.set(entry.id.trim().toLowerCase(), entry);
    if (entry.sourceRef) {
      entryByRef.set(entry.sourceRef.trim().toLowerCase(), entry);
    }
  }

  // 1. Structural check on cited knowledgeRefs: MUST be explicitly guest-safe
  for (const ref of params.knowledgeRefs ?? []) {
    const entry = entryByRef.get(ref.trim().toLowerCase());
    if (!entry) continue;
    if (!isGuestSafeKbEntry(entry, now, supersededIds)) {
      offending.add(entry.id);
      const internalHits = normalizedTags(entry).filter((t) => INTERNAL_KB_TAGS.has(t));
      const detail =
        internalHits.length > 0
          ? `internal audience tags [${internalHits.join(', ')}]`
          : 'not explicitly marked guest-safe (missing guest_faq / audience=guest)';
      reasons.push(`Blocked internal/non-guest-safe KB entry "${entry.id}" (${detail})`);
    }
  }

  // 2. Content echo check against internal-tagged KB entries (even when knowledgeRefs is omitted)
  const combinedText = normalizeForMatch(
    params.texts.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).join(' '),
  );
  if (combinedText.length > 0) {
    const guestSafeCorpus = normalizeForMatch(
      params.kbEntries
        .filter((e) => isGuestSafeKbEntry(e, now, supersededIds))
        .map((e) => `${e.title} ${e.body}`)
        .join(' '),
    );

    const internalEntries = params.kbEntries.filter((e) => hasInternalKbTag(e));
    for (const entry of internalEntries) {
      if (offending.has(entry.id)) continue;
      const segments = extractInternalBodySegments(entry, guestSafeCorpus);
      const hit = segments.find((seg) => combinedText.includes(seg));
      if (hit) {
        offending.add(entry.id);
        reasons.push(`Guest message echoes internal KB content from "${entry.id}" (audience restricted)`);
      }
    }
  }

  return {
    leaked: offending.size > 0,
    offendingEntryIds: Array.from(offending),
    reasons,
  };
}

/**
 * True when an outgoing message ends mid-sentence or with an unclosed parenthesis
 * (typical symptom of slicing raw KB text at a fixed character count like `.slice(0, 400)`).
 */
export function isTruncatedMidSentence(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;

  // Unclosed parenthesis (e.g. "... and FinOps (" or "(Mon-Sat 09:00-")
  let parenDepth = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
  }
  if (parenDepth > 0) return true;

  // Trailing open delimiter or cut hyphen/comma/colon/semicolon at end of message
  if (/[(\[,;:\-–—]\s*$/.test(trimmed)) return true;

  return false;
}

/**
 * Truncates text cleanly on a complete sentence boundary without ever leaving
 * unbalanced parentheses or mid-word/mid-sentence cuts.
 */
export function truncateAtSentenceBoundary(text: string, maxLen: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;

  const sentences = normalized.split(/(?<=[.!?])\s+/).filter((s) => s.length > 0);
  const kept: string[] = [];
  let total = 0;

  for (const sentence of sentences) {
    const nextLen = kept.length === 0 ? sentence.length : total + 1 + sentence.length;
    if (nextLen <= maxLen) {
      kept.push(sentence);
      total = nextLen;
    } else {
      break;
    }
  }

  if (kept.length > 0) {
    return kept.join(' ');
  }

  // Fallback: single sentence exceeds maxLen — cut cleanly at clause/word boundary and balance parens
  let cut = normalized.slice(0, Math.max(20, maxLen - 1));
  const lastClause = Math.max(cut.lastIndexOf('; '), cut.lastIndexOf(', '));
  if (lastClause > Math.floor(maxLen * 0.55)) {
    cut = cut.slice(0, lastClause);
  } else {
    const lastSpace = cut.lastIndexOf(' ');
    if (lastSpace > 20) cut = cut.slice(0, lastSpace);
  }

  // Strip any unclosed parenthetical fragment at the end
  const openIdx = cut.lastIndexOf('(');
  const closeIdx = cut.lastIndexOf(')');
  if (openIdx > closeIdx) {
    cut = cut.slice(0, openIdx);
  }

  cut = cut.replace(/[\s,;:\-–—(]+$/, '').trim();
  if (cut.length === 0) return normalized.slice(0, maxLen).trim();
  return /[.!?]$/.test(cut) ? cut : `${cut}.`;
}

/**
 * Strict topical relevance check before quoting a guest-safe KB entry on a case (D-03).
 * Prevents attaching an unrelated FAQ (for example, a hot-water warm-up delay note on a
 * heating-only broken radiator/heater report, or airport transit text on a Wi-Fi outage).
 */
export function isKbEntryTopicallyRelevantToCase(
  entry: KbEntry,
  opts: {
    category?: string | null;
    subcategory?: string | null;
    guestText?: string | null;
  },
): boolean {
  const tags = new Set(normalizedTags(entry));
  const category = (opts.category ?? '').toLowerCase();
  const subcategory = (opts.subcategory ?? '').toLowerCase();
  const text = (opts.guestText ?? '').toLowerCase();

  // 1. Hot-water-only entry must NOT attach to a heating-only complaint unless guest mentions hot water/shower/tap
  if (tags.has('hot_water') && !tags.has('heating') && !tags.has('boiler')) {
    const mentionsWater =
      /\b(?:hot\s*water|warm\s*water|cold\s*water|shower|tap|faucet|warmwasser|dusche|agua\s*caliente|ducha|acqua\s*calda|doccia|eau\s*chaude|douche)\b/i.test(
        text,
      );
    const isHotWaterSubcat = /hot_water|water/.test(subcategory);
    if (!isHotWaterSubcat && !mentionsWater) {
      return false;
    }
  }

  // 2. Transit / airport / local_info entry must NOT attach to unrelated maintenance/wifi/cleaning/payment issues
  const isTransitOnly =
    (tags.has('transit') || tags.has('airport') || tags.has('local_info')) &&
    !tags.has('checkin') &&
    !tags.has('checkout') &&
    !tags.has('parking') &&
    !tags.has('wifi') &&
    !tags.has('heating');
  if (isTransitOnly) {
    const mentionsTransit =
      /\b(?:airport|transit|train|metro|u-bahn|s-bahn|tram|bus|taxi|city\s*tax|sunday|supermarket|flughafen|bahnhof|aeropuerto|tren)\b/i.test(
        text,
      );
    if (!mentionsTransit && category !== 'booking_schedule' && category !== 'other') {
      return false;
    }
  }

  // 3. Parking-only entry must NOT attach unless guest/case involves parking
  if (tags.has('parking') && !tags.has('checkin') && !tags.has('checkout') && !tags.has('wifi') && !tags.has('heating')) {
    const mentionsParking =
      /\b(?:park|parking|garage|car|vehicle|parkplatz|parkhaus|aparcamiento|estacionamiento|parcheggio|stationnement)\b/i.test(
        `${subcategory} ${text}`,
      );
    if (!mentionsParking) return false;
  }

  return true;
}
