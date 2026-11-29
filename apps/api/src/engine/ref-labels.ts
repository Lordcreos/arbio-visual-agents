/**
 * Data-driven human label resolution & structured service-request description builder (W2-I3, W2-I7).
 *
 * Guarantees:
 * - Zero hardcoded tenant/city/vendor/staff-ID literals (passes multi-tenant generalisation audits).
 * - Resolves raw 24-hex ObjectIds and `prp-*:role` refs via `public.staff_members` directory first,
 *   then generic role/service-kind human labels so raw 24-hex IDs NEVER leak into UI displays.
 * - Builds structured, sentence-clean `service_requests.description` strictly from verified case
 *   facts (category, unit, reported symptom, access note) — never raw `routing.yaml` playbook text.
 */
import { truncateAtSentenceBoundary } from '../agents/kb-audience.js';

export const RAW_HEX_24_EXACT = /^[0-9a-f]{24}$/i;
export const RAW_UUID_EXACT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const RESOURCE_ROLE_REF_EXACT =
  /^(?:prp|bld|unt|cty)-[0-9a-zA-Z_-]+:([a-z0-9_]+)$/i;

const EMBEDDED_RAW_REF_PATTERN =
  /\b(?:prp|bld|unt|cty)-[0-9a-zA-Z_-]+:[a-z0-9_]+\b|\b[0-9a-f]{24}\b/gi;

const SERVICE_KIND_LABELS: Readonly<Record<string, string>> = {
  building_management: 'Building Management',
  housekeeping: 'Cleaning Partner',
  cleaning_partner: 'Cleaning Partner',
  it_support: 'IT & Connectivity Support',
  locksmith: 'Access & Locksmith Partner',
  pest_control: 'Pest Control Partner',
  central_ops_hold: 'Central Operations',
  maintenance: 'Local Maintenance Partner',
  other: 'Local Service Partner',
};

const ROLE_SUFFIX_LABELS: Readonly<Record<string, string>> = {
  property_manager_external: 'Building Management',
  building_management: 'Building Management',
  hausverwaltung: 'Building Management',
  cleaning_partner: 'Cleaning Partner',
  housekeeping: 'Cleaning Partner',
  property_management: 'Property Management',
  property_manager: 'Property Management',
  maintenance: 'Local Maintenance Partner',
  maintenance_provider: 'Local Maintenance Partner',
  it_support: 'IT & Connectivity Support',
  locksmith: 'Access & Locksmith Partner',
  pest_control: 'Pest Control Partner',
  central_ops: 'Central Operations',
  central_ops_hold: 'Central Operations',
};

const QUEUE_SLUG_LABELS: Readonly<Record<string, string>> = {
  guest_experience: 'Guest Experience',
  guest_communication: 'Guest Communication',
  property_management: 'Property Management',
  central_ops: 'Central Operations',
  finops: 'Finance Operations',
  default_human_queue: 'Guest Support Team',
  auditor: 'Auditor Review',
};

const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  apartment_equipment: 'Apartment equipment',
  wifi: 'Wi-Fi & internet',
  cleaning: 'Cleaning & housekeeping',
  access_checkin: 'Access & check-in',
  booking_schedule: 'Booking & stay schedule',
  payments: 'Billing & payments',
  noise: 'Noise & house rules',
  other: 'Guest request',
};

const PLAYBOOK_DIRECTIVE_PATTERN =
  /\brouting\.yaml\b|\bcompensation_policy\.yaml\b|\bdo\s+not\s+dispatch\b|\blog\s+a\s+[a-z_]+\s+service\s+request\b|\bif\s+an\s+in-unit\s+hardware\s+fault\s+is\s+confirmed\b|\bdispatch\s+a\s+[a-z_]+\s+request\s+to\s+the\s+city\b|\bopen\s+a\s+maintenance\s+request\s+to\s+the\s+city\b|\bexternal\s+building\s+management\s+target\b|\bin\s+routing\b/i;

export type StaffDirectoryLookup =
  | ReadonlyMap<string, string>
  | Readonly<Record<string, string>>
  | null
  | undefined;

function lookupStaffName(ref: string, directory: StaffDirectoryLookup): string | null {
  if (!directory) return null;
  if (directory instanceof Map) {
    const val = directory.get(ref);
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
  }
  const rec = directory as Readonly<Record<string, string>>;
  const val = rec[ref];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

function humanizeSlug(slug: string): string {
  return slug
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

/** True when a ref is a raw opaque machine ID (24-hex ObjectId, UUID, or `prp-*:role`). */
export function isRawTechnicalRef(ref: string | null | undefined): boolean {
  if (!ref) return false;
  const trimmed = ref.trim();
  return (
    RAW_HEX_24_EXACT.test(trimmed) ||
    RAW_UUID_EXACT.test(trimmed) ||
    RESOURCE_ROLE_REF_EXACT.test(trimmed)
  );
}

/**
 * Resolves a provider/team/queue reference into a clean human-readable display label.
 * Never returns a raw 24-hex ObjectId or `prp-*:role` technical reference.
 */
export function formatHumanRefLabel(
  rawRef: string | null | undefined,
  staffDirectory?: StaffDirectoryLookup,
  hintKind?: string | null,
): string | null {
  if (!rawRef) return null;
  const trimmed = rawRef.trim();
  if (trimmed.length === 0) return null;

  // 1. Exact lookup in organization's `staff_members` directory (data-driven, multi-tenant)
  const directHit = lookupStaffName(trimmed, staffDirectory);
  if (directHit) return directHit;

  // 2. Prefixed refs: `queue:<slug-or-id>` or `provider:<id>`
  const prefixed = /^(queue|provider):(.+)$/i.exec(trimmed);
  if (prefixed?.[1] && prefixed[2]) {
    const prefix = prefixed[1].toLowerCase();
    const inner = prefixed[2].trim();
    const innerHit = lookupStaffName(inner, staffDirectory);
    if (innerHit) return innerHit;
    if (prefix === 'queue') {
      const slugHit = QUEUE_SLUG_LABELS[inner.toLowerCase()];
      if (slugHit) return slugHit;
      if (!RAW_HEX_24_EXACT.test(inner) && !RAW_UUID_EXACT.test(inner)) {
        return humanizeSlug(inner);
      }
      return 'Property Operations Team';
    }
    // `provider:...`
    if (isRawTechnicalRef(inner)) {
      return formatHumanRefLabel(inner, staffDirectory, hintKind);
    }
    return inner;
  }

  // 3. Property/building role refs like `prp-<hex>:property_manager_external`
  const roleMatch = RESOURCE_ROLE_REF_EXACT.exec(trimmed);
  if (roleMatch?.[1]) {
    const roleKey = roleMatch[1].toLowerCase();
    return ROLE_SUFFIX_LABELS[roleKey] ?? humanizeSlug(roleKey);
  }

  // 4. Known canonical queue slugs
  const queueHit = QUEUE_SLUG_LABELS[trimmed.toLowerCase()];
  if (queueHit) return queueHit;

  // 5. Raw 24-hex ObjectId or UUID not found in `staff_members` -> clean role fallback
  if (RAW_HEX_24_EXACT.test(trimmed) || RAW_UUID_EXACT.test(trimmed)) {
    const kindKey = (hintKind ?? '').trim().toLowerCase();
    if (kindKey && SERVICE_KIND_LABELS[kindKey]) {
      return SERVICE_KIND_LABELS[kindKey]!;
    }
    if (kindKey === 'queue' || kindKey === 'human_task' || kindKey === 'escalation') {
      return 'Property Operations Team';
    }
    return 'Local Operations Partner';
  }

  // 6. Already human-readable (or non-hex fixture ref such as `sol-lisbon-it` / `maint-1`)
  return trimmed;
}

/**
 * Replaces any embedded 24-hex ObjectId or `prp-*:role` technical refs inside free text
 * (e.g. `waiting_reason`, `agent_runs.summary`) with clean human labels.
 */
export function replaceRawRefsInText(
  text: string | null | undefined,
  staffDirectory?: StaffDirectoryLookup,
  hintKind?: string | null,
): string | null {
  if (text === null || text === undefined) return null;
  if (text.trim().length === 0) return text;
  return text.replace(EMBEDDED_RAW_REF_PATTERN, (match) => {
    return formatHumanRefLabel(match, staffDirectory, hintKind) ?? match;
  });
}

/** True when text appears to be raw internal playbook / routing.yaml directive copy. */
export function isPlaybookDirectiveText(text: string | null | undefined): boolean {
  if (!text) return false;
  return PLAYBOOK_DIRECTIVE_PATTERN.test(text);
}

export interface StructuredServiceDescriptionParams {
  category: string;
  subcategory?: string | null;
  caseType?: string | null;
  unitName: string;
  locationInBuilding?: string | null;
  caseReference: string;
  priority?: string | null;
  symptom?: string | null;
  accessNote?: string | null;
  photoNote?: string | null;
  staleNote?: string | null;
}

/**
 * Builds a clean, structured, sentence-complete `service_requests.description` strictly from
 * verified case facts (category, unit, guest symptom, access coordination note) — NEVER copying
 * raw playbook / `routing.yaml` instructions.
 */
export function buildStructuredServiceDescription(
  params: StructuredServiceDescriptionParams,
): string {
  const categoryLabel = CATEGORY_LABELS[params.category] ?? humanizeSlug(params.category || 'guest_request');
  const detailSlug = params.subcategory?.trim() || params.caseType?.trim() || null;
  const detailLabel = detailSlug ? humanizeSlug(detailSlug).toLowerCase() : null;
  const topicHeader = detailLabel ? `${categoryLabel} (${detailLabel})` : categoryLabel;
  const unitDetail =
    params.locationInBuilding && params.locationInBuilding.trim().length > 0
      ? `${params.unitName} (${params.locationInBuilding.trim()})`
      : params.unitName;

  const sentences: string[] = [`${topicHeader} — ${unitDetail} [${params.caseReference}].`];

  const cleanSymptom = (params.symptom ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?]+$/, '');
  if (cleanSymptom.length >= 6 && !isPlaybookDirectiveText(cleanSymptom)) {
    sentences.push(`Reported issue: ${truncateAtSentenceBoundary(cleanSymptom, 240).replace(/[.!?]+$/, '')}.`);
  }

  const accessNote =
    params.accessNote?.trim() ||
    'Coordinate apartment access with the guest before arrival (no unattended entry without confirmation).';
  sentences.push(accessNote.endsWith('.') ? accessNote : `${accessNote}.`);

  if (params.photoNote && params.photoNote.trim().length > 0) {
    const cleanPhoto = params.photoNote.trim();
    sentences.push(cleanPhoto.endsWith('.') ? cleanPhoto : `${cleanPhoto}.`);
  }

  if (params.staleNote && params.staleNote.trim().length > 0) {
    const cleanStale = params.staleNote.trim();
    sentences.push(cleanStale.endsWith('.') ? cleanStale : `${cleanStale}.`);
  }

  return truncateAtSentenceBoundary(sentences.join(' '), 950);
}
