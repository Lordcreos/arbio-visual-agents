/**
 * Single-round-trip case context loader + per-request secret redactor + org knowledge cache.
 *
 * Uses `@arbio/contracts` v2.1 directly (`Routing`, `FirstReplyTemplates`, `ServiceStandards`,
 * `ServiceRubric`, `AgentDefinition`, `resolveAgentRegistry`, `filterActiveKbEntries`,
 * `isKbEntryActiveAt`, `resolveTimezone`, `resolveCountry`).
 *
 * Security requirement: door codes, key-box PINs, Wi-Fi passwords, payment cards, and unit
 * secrets are NEVER sent to model prompts, tool outputs, or logs.
 */
import {
  CaseCatalog,
  CompensationPolicy,
  DEFAULT_AGENT_DEFINITIONS,
  filterActiveKbEntries,
  FirstReplyTemplates,
  isKbEntryActiveAt,
  KbEntry,
  Playbook,
  resolveAgentRegistry,
  resolveCountry as contractResolveCountry,
  resolveTimezone as contractResolveTimezone,
  Routing,
  ServiceRubric,
  ServiceStandards,
  TriageRules,
  validateAgentDefinitions,
  type AgentDefinition,
  type CommercialStatus,
  type ConfirmedSummary,
  type EmergencyNumbers,
  type IntakeCategory,
  type OperationalStatus,
  type Priority,
  type ResolutionMode,
  type TriageTrigger,
} from '@arbio/contracts';
import type postgres from 'postgres';

export type QueryableSql = postgres.Sql | postgres.TransactionSql;

export type EmergencyNumbersByCountry = Readonly<Record<string, EmergencyNumbers | string>>;

/** Tolerant map of subcategory/caseType slug -> { [lang]: localized short issue summary phrase } loaded from knowledge YAML. */
export type CatalogSummaryPhraseMap = Readonly<Record<string, Readonly<Record<string, string>>>>;

export interface OrgKnowledgeBundle {
  loadedAtMs: number;
  triage: TriageRules;
  cases: CaseCatalog;
  routing: Routing;
  compensationPolicy: CompensationPolicy;
  playbooks: Map<string, Playbook>;
  kbEntries: KbEntry[];
  agentInstructions: Map<string, string>;
  /** v2.1 deterministic localized first-reply templates (`knowledge_documents.kind = 'first_reply_templates'`). */
  firstReplyTemplates: FirstReplyTemplates | null;
  /** v2.1 machine-readable CS operating standards (`knowledge_documents.kind = 'service_standards'`). */
  serviceStandards?: ServiceStandards | null;
  /** v2.1 quality rubric (`knowledge_documents.kind = 'service_rubric'`). */
  serviceRubric?: ServiceRubric | null;
  /** v2.1 data-driven agent definitions (`knowledge_documents.kind = 'agent_definition'`). */
  agentDefinitions?: AgentDefinition[];
  /** Optional legacy/org emergency numbers override map keyed by ISO-2 country code. */
  emergencyNumbersByCountry?: EmergencyNumbersByCountry | null;
  /**
   * Optional tolerant subcategory/caseType localized issue summary phrases read from
   * `guest_catalog` (`summaryPhrases` / `issueSummary` / `guestSummary`) and `cases`
   * (`guestIssueSummary` / `summaryPhrases`) knowledge documents.
   */
  catalogSummaryPhrases?: CatalogSummaryPhraseMap;
}

export interface InheritedPropertyNode {
  externalRef: string;
  layer: 'city' | 'property' | 'building';
  pmsId: string;
  parentPmsId: string | null;
  name: string;
  city: string | null;
  country: string | null;
  timezone?: string | null;
  fullAddress: string | null;
  operationalNotes: string | null;
}

export interface ContextServiceJob {
  id: string;
  externalRef: string;
  name: string;
  department: 'housekeeping' | 'maintenance';
  status: string;
  scheduledDate: string | null;
  scheduledTime: string | null;
  finishedAt: string | null;
  assignees: string[];
  notes: string | null;
}

export interface ContextMessage {
  id: string;
  /** Case that owns this message (null for conversation-level messages). Used to isolate multi-case threads. */
  caseId?: string | null;
  authorType: string;
  agentId: string | null;
  channel: string;
  visibility: string;
  body: string;
  seq: number;
  createdAt: string;
}

export interface ContextServiceRequest {
  id: string;
  taskId: string;
  kind: string;
  status: string;
  providerRef: string;
  description: string;
  scheduledFor: string | null;
  acceptedAt: string | null;
}

export interface ContextCompensation {
  id: string;
  kind: string;
  valueMinor: number;
  valueCurrency: string;
  ruleId: string;
  status: string;
  code: string | null;
  approvalRequestId: string | null;
}

export interface ContextApprovalRequest {
  id: string;
  action: string;
  status: string;
  proposalVersion: number;
  summary: string;
}

export interface ContextHumanTask {
  id: string;
  reason: string;
  queue: string;
  status: string;
}

export interface ContextEvidence {
  id: string;
  kind: string;
  sourceType: string;
  summary: string;
  data: Record<string, unknown>;
}

export interface ContextTask {
  id: string;
  kind: string;
  assignedAgent: string | null;
  status: string;
  title: string;
  attempts: number;
}

export interface CaseContext {
  organizationId: string;
  /** Organization display name loaded from `public.organizations.name` (never hardcoded). */
  organizationName?: string;
  /** Optional organization case reference prefix (e.g. `SOL`, `TST`). */
  organizationCaseReferencePrefix?: string | null;
  caseData: {
    id: string;
    reference: string;
    conversationId: string;
    reservationId: string;
    intakeId: string | null;
    category: IntakeCategory;
    subcategory: string | null;
    caseType: string | null;
    playbookId: string | null;
    playbookVersion: number | null;
    priority: Priority;
    triageMode: ResolutionMode | null;
    operationalStatus: OperationalStatus;
    commercialStatus: CommercialStatus;
    controlMode: 'agents' | 'human';
    waitingReason: string | null;
    waitingOn: string | null;
    version: number;
    createdAt: string;
    updatedAt: string;
  };
  intake: {
    id: string;
    summary: ConfirmedSummary;
    reportedUrgency: 'normal' | 'urgent';
    preferredLanguage: string;
    channel: string | null;
    submittedAt: string | null;
  } | null;
  triageJob: {
    id: string;
    trigger: TriageTrigger;
    sequence?: number;
    startedAt: string;
    deadlineAt: string;
    decidedAt: string | null;
  } | null;
  existingTriage: {
    id: string;
    decision: ResolutionMode;
    caseType: string | null;
    decidedBy: 'rules' | 'model' | 'timeout_failsafe';
    reason: string;
    confidence: number;
    latencyMs: number;
    decidedAt: string;
    language?: string | null;
    sequence?: number;
  } | null;
  reservation: {
    id: string;
    externalRef: string;
    customerUserId: string | null;
    channelName: string;
    lifecycleState: string;
    paymentState: string;
    arrivalDate: string;
    departureDate: string;
    checkInTime: string | null;
    checkOutTime: string | null;
    totalPriceMinor: number;
    totalPriceCurrency: string;
    totalPaidMinor: number;
    nights: number;
    estimatedNightlyMinor: number;
    guestFirstName: string;
    guestFullName: string;
    preferredLanguage: string;
    composition: {
      adults: number;
      children: number;
      infants: number;
      pets: number;
      numberOfGuests: number;
    };
    guestNotes: string | null;
    cancellationPolicy: string | null;
  };
  unit: {
    id: string;
    externalRef: string;
    pmsId: string;
    parentPmsId: string | null;
    name: string;
    unitType: string | null;
    floor: number | null;
    locationInBuilding: string | null;
    maxOccupancy: number;
    maxPetsAllowed: number | null;
    technical: Record<string, unknown>;
    /** Public-safe Wi-Fi info (SSID & router location only; password stripped before prompts/logs). */
    wifiSsid: string | null;
    wifiRouterLocation: string | null;
    operationalNotes: string | null;
  };
  propertyHierarchy: InheritedPropertyNode[];
  /** Free city string resolved from property hierarchy (any city worldwide). */
  city: string | null;
  /** ISO-3166 alpha-2 country code resolved via `@arbio/contracts` `resolveCountry`. */
  country?: string | null;
  /** IANA timezone resolved via `@arbio/contracts` `resolveTimezone` (defaults to `UTC`). */
  timezone?: string;
  buildingExternalRef: string | null;
  propertyExternalRef: string | null;
  openJobs: ContextServiceJob[];
  recentMessages: ContextMessage[];
  serviceRequests: ContextServiceRequest[];
  compensations: ContextCompensation[];
  approvalRequests: ContextApprovalRequest[];
  humanTasks: ContextHumanTask[];
  evidence: ContextEvidence[];
  tasks: ContextTask[];
  conversationControl: {
    mode: 'agents' | 'human';
    controlVersion: number;
    ownerUserId: string | null;
    handbackSummary: string | null;
  };
  relevantKbEntries: KbEntry[];
  knowledge: OrgKnowledgeBundle;
  /** Optional map of `staff_members.external_ref -> name` for human-readable routing/provider labels (W2-I3). */
  staffNamesByRef?: Readonly<Record<string, string>>;
}

/**
 * Per-request secret store kept OUT of serializable `CaseContext` properties so JSON serialization
 * of a context object can NEVER leak unit Wi-Fi passwords or access codes.
 */
const contextSecretsMap = new WeakMap<CaseContext, readonly string[]>();

export function attachContextSecrets(
  ctx: CaseContext,
  secrets: readonly (string | null | undefined)[],
): void {
  const cleaned = Array.from(
    new Set(
      secrets
        .filter((s): s is string => typeof s === 'string')
        .map((s) => s.trim())
        .filter((s) => s.length >= 4),
    ),
  );
  if (cleaned.length > 0) {
    contextSecretsMap.set(ctx, cleaned);
  }
}

export function getContextSecrets(ctx: CaseContext): readonly string[] {
  return contextSecretsMap.get(ctx) ?? [];
}

/** Patterns that must NEVER appear in model prompts or logs (door codes, PINs, Wi-Fi passwords, cards). */
const SENSITIVE_PATTERNS: readonly RegExp[] = [
  // Key-box PIN, door code, passcode, password across EN/DE/ES/IT/FR
  /\b(?:key[\s-]*box(?:\s+(?:pin|code))?|door[\s-]*code|access[\s-]*code|lock[\s-]*code|passcode|password|passwort|kennwort|contrase(?:n|ñ)a|mot\s+de\s+passe|codice|clave|pin|code)\s*(?:is\s+|[:=#]\s*|\s+)[A-Za-z0-9!@#$%^&*._-]{3,32}[#*]?\b/gi,
  // Compact Wi-Fi "SSID / Password" slash notation without explicit "password:" prefix
  /(\b(?:wi-?fi|wlan|network|netzwerk)\s*[:=]\s*[^\n/]{2,40}\/\s*)[A-Za-z0-9!@#$%^&*._-]{4,32}/gi,
  // Keypad codes ending in # or *
  /\b\d{4,8}[#*]/g,
  // Raw payment card numbers (13-19 digits) & CVV
  /\b(?:\d[ -]*?){13,19}\b/g,
  /\bcvv\s*[:=]?\s*\d{3,4}\b/gi,
  // Google API keys
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
];

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Redacts door codes, key-box PINs, Wi-Fi passwords (including slash notation), card numbers,
 * API keys, and any literal unit-specific secrets passed in `extraSecrets`.
 */
export function redactSensitiveText(
  input: string,
  extraSecrets?: readonly (string | null | undefined)[],
): string {
  let out = input;

  if (extraSecrets && extraSecrets.length > 0) {
    const normalized = Array.from(
      new Set(
        extraSecrets
          .filter((s): s is string => typeof s === 'string')
          .map((s) => s.trim())
          .filter((s) => s.length >= 4),
      ),
    ).sort((a, b) => b.length - a.length);

    for (const secret of normalized) {
      out = out.replace(new RegExp(escapeRegExp(secret), 'gi'), '[REDACTED_SECRET]');
    }
  }

  for (const pattern of SENSITIVE_PATTERNS) {
    out = out.replace(pattern, (...args: unknown[]) => {
      const captured = typeof args[1] === 'string' ? args[1] : '';
      return captured ? `${captured}[REDACTED_SECRET]` : '[REDACTED_SECRET]';
    });
  }

  return out;
}

/** Creates a reusable per-request redactor bound to the real secrets of a specific unit/case. */
export function createSecretRedactor(
  secrets: readonly (string | null | undefined)[],
): (input: string) => string {
  const bound = secrets
    .filter((s): s is string => typeof s === 'string')
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
  return (input: string) => redactSensitiveText(input, bound);
}

const KNOWLEDGE_CACHE_TTL_MS = 60_000;
const knowledgeCache = new Map<string, OrgKnowledgeBundle>();

export function clearKnowledgeCache(organizationId?: string): void {
  if (organizationId) {
    knowledgeCache.delete(organizationId);
  } else {
    knowledgeCache.clear();
  }
}

interface RawKnowledgeDocRow {
  kind: string;
  doc_id: string;
  version: number;
  body: unknown;
}

/**
 * Normalizes lowercase `'default'` key inside `emergencyNumbersByCountry` to `'DEFAULT'`
 * so both `DEFAULT` and `default` YAML exports parse cleanly under `FirstReplyTemplates`.
 */
function normalizeFirstReplyTemplatesPayload(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const obj = raw as Record<string, unknown>;
  const em = obj['emergencyNumbersByCountry'];
  if (em && typeof em === 'object' && !Array.isArray(em) && 'default' in (em as Record<string, unknown>)) {
    const copy: Record<string, unknown> = { ...(em as Record<string, unknown>) };
    if (!('DEFAULT' in copy)) {
      copy['DEFAULT'] = copy['default'];
    }
    delete copy['default'];
    return { ...obj, emergencyNumbersByCountry: copy };
  }
  return raw;
}

function extractLocalizedPhraseRecord(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim().length >= 3) {
      out[k.trim().toLowerCase().split(/[-_]/)[0] ?? k.trim().toLowerCase()] = v.trim().slice(0, 160);
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function collectTolerantCatalogSummaryPhrases(
  target: Record<string, Record<string, string>>,
  kind: 'guest_catalog' | 'cases',
  rawBody: unknown,
): void {
  if (!rawBody || typeof rawBody !== 'object') return;
  const obj = rawBody as Record<string, unknown>;
  const mergeKey = (slug: unknown, entry: Record<string, unknown>) => {
    if (typeof slug !== 'string' || !slug.trim()) return;
    const candidate =
      extractLocalizedPhraseRecord(entry['summaryPhrases']) ??
      extractLocalizedPhraseRecord(entry['issueSummary']) ??
      extractLocalizedPhraseRecord(entry['issueSummaryByLang']) ??
      extractLocalizedPhraseRecord(entry['guestIssueSummary']) ??
      extractLocalizedPhraseRecord(entry['guestSummary']) ??
      extractLocalizedPhraseRecord(entry['summaryByLang']);
    if (!candidate) return;
    const key = slug.trim().toLowerCase();
    target[key] = { ...(target[key] ?? {}), ...candidate };
  };

  if (kind === 'guest_catalog' && Array.isArray(obj['categories'])) {
    for (const cat of obj['categories']) {
      if (!cat || typeof cat !== 'object') continue;
      const subs = (cat as Record<string, unknown>)['subcategories'];
      if (!Array.isArray(subs)) continue;
      for (const sub of subs) {
        if (!sub || typeof sub !== 'object') continue;
        const subObj = sub as Record<string, unknown>;
        mergeKey(subObj['id'], subObj);
        if (typeof subObj['caseType'] === 'string') {
          mergeKey(subObj['caseType'], subObj);
        }
      }
    }
  } else if (kind === 'cases' && Array.isArray(obj['cases'])) {
    for (const c of obj['cases']) {
      if (!c || typeof c !== 'object') continue;
      const cObj = c as Record<string, unknown>;
      mergeKey(cObj['id'], cObj);
      if (Array.isArray(cObj['subcategories'])) {
        for (const subId of cObj['subcategories']) {
          mergeKey(subId, cObj);
        }
      }
    }
  }
}

export function parseKnowledgeBundle(rows: readonly RawKnowledgeDocRow[]): OrgKnowledgeBundle {
  // Keep highest version per (kind, doc_id)
  const latest = new Map<string, RawKnowledgeDocRow>();
  for (const row of rows) {
    const key = `${row.kind}:${row.doc_id}`;
    const existing = latest.get(key);
    if (!existing || row.version > existing.version) {
      latest.set(key, row);
    }
  }

  let triage: TriageRules | null = null;
  let cases: CaseCatalog | null = null;
  let routing: Routing | null = null;
  let compensationPolicy: CompensationPolicy | null = null;
  let firstReplyTemplates: FirstReplyTemplates | null = null;
  let serviceStandards: ServiceStandards | null = null;
  let serviceRubric: ServiceRubric | null = null;
  const playbooks = new Map<string, Playbook>();
  const kbEntries: KbEntry[] = [];
  const agentInstructions = new Map<string, string>();
  const rawAgentDefinitions: unknown[] = [];
  const catalogSummaryPhrases: Record<string, Record<string, string>> = {};

  for (const row of latest.values()) {
    switch (row.kind) {
      case 'triage':
        triage = TriageRules.parse(row.body);
        break;
      case 'cases':
        collectTolerantCatalogSummaryPhrases(catalogSummaryPhrases, 'cases', row.body);
        cases = CaseCatalog.parse(row.body);
        break;
      case 'guest_catalog':
        collectTolerantCatalogSummaryPhrases(catalogSummaryPhrases, 'guest_catalog', row.body);
        break;
      case 'routing':
        routing = Routing.parse(row.body);
        break;
      case 'compensation_policy':
        compensationPolicy = CompensationPolicy.parse(row.body);
        break;
      case 'first_reply_templates':
        firstReplyTemplates = FirstReplyTemplates.parse(
          normalizeFirstReplyTemplatesPayload(row.body),
        );
        break;
      case 'service_standards':
        serviceStandards = ServiceStandards.parse(row.body);
        break;
      case 'service_rubric':
        serviceRubric = ServiceRubric.parse(row.body);
        break;
      case 'agent_definition':
        rawAgentDefinitions.push(row.body);
        break;
      case 'playbook': {
        const pb = Playbook.parse(row.body);
        playbooks.set(pb.id, pb);
        break;
      }
      case 'kb_entry': {
        kbEntries.push(KbEntry.parse(row.body));
        break;
      }
      case 'agent_instructions': {
        const body = row.body as { agentId?: unknown; markdown?: unknown };
        if (typeof body.agentId === 'string' && typeof body.markdown === 'string') {
          agentInstructions.set(body.agentId, body.markdown);
        }
        break;
      }
      default:
        break;
    }
  }

  if (!triage || !cases || !routing || !compensationPolicy) {
    const missing = [
      !triage ? 'triage' : null,
      !cases ? 'cases' : null,
      !routing ? 'routing' : null,
      !compensationPolicy ? 'compensation_policy' : null,
    ]
      .filter(Boolean)
      .join(', ');
    throw new Error(
      `Missing required knowledge_documents (${missing}) for organization. Run the domain seed first.`,
    );
  }

  let agentDefinitions: AgentDefinition[];
  if (rawAgentDefinitions.length > 0) {
    const validated = validateAgentDefinitions(rawAgentDefinitions);
    if (!validated.ok) {
      const msg = validated.issues.map((i) => `${i.agentId}.${i.field}: ${i.message}`).join('; ');
      throw new Error(`Invalid agent_definition knowledge documents: ${msg}`);
    }
    agentDefinitions = resolveAgentRegistry(validated.definitions);
  } else {
    agentDefinitions = resolveAgentRegistry(DEFAULT_AGENT_DEFINITIONS);
  }

  return {
    loadedAtMs: Date.now(),
    triage,
    cases,
    routing,
    compensationPolicy,
    playbooks,
    kbEntries,
    agentInstructions,
    firstReplyTemplates,
    serviceStandards,
    serviceRubric,
    agentDefinitions,
    ...(Object.keys(catalogSummaryPhrases).length > 0 ? { catalogSummaryPhrases } : {}),
  };
}

export async function loadOrgKnowledge(
  sql: QueryableSql,
  organizationId: string,
): Promise<OrgKnowledgeBundle> {
  const cached = knowledgeCache.get(organizationId);
  if (cached && Date.now() - cached.loadedAtMs < KNOWLEDGE_CACHE_TTL_MS) {
    return cached;
  }

  const rows = await sql<RawKnowledgeDocRow[]>`
    select distinct on (kind, doc_id) kind, doc_id, version, body
    from public.knowledge_documents
    where organization_id = ${organizationId}::uuid
    order by kind, doc_id, version desc
  `;

  const bundle = parseKnowledgeBundle(rows);
  knowledgeCache.set(organizationId, bundle);
  return bundle;
}

/**
 * Checks whether a KB entry is currently valid using `@arbio/contracts` `isKbEntryActiveAt`.
 */
export function isKbEntryCurrentlyValid(entry: KbEntry, now: Date = new Date()): boolean {
  return isKbEntryActiveAt(entry, now);
}

/**
 * Computes the set of KB entry IDs superseded by any currently active `trusted` entry.
 */
export function collectSupersededKbIds(
  entries: readonly KbEntry[],
  now: Date = new Date(),
): Set<string> {
  const superseded = new Set<string>();
  for (const entry of entries) {
    if (entry.reliability !== 'trusted') continue;
    if (!isKbEntryActiveAt(entry, now)) continue;
    if (Array.isArray(entry.supersedes)) {
      for (const id of entry.supersedes) {
        if (typeof id === 'string' && id.length > 0) superseded.add(id);
      }
    }
  }
  return superseded;
}

const KB_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'was', 'were', 'are', 'not',
  'but', 'you', 'your', 'our', 'can', 'could', 'would', 'should', 'please', 'hello', 'thanks',
  'thank', 'there', 'here', 'what', 'when', 'where', 'how', 'why', 'about', 'into', 'just', 'out',
  'check', 'time', 'morning', 'evening', 'today', 'tomorrow', 'night', 'day', 'flat', 'apartment',
  'der', 'die', 'das', 'und', 'ist', 'sind', 'nicht', 'mit', 'für', 'fuer', 'ein', 'eine', 'einen',
  'ich', 'wir', 'sie', 'ihr', 'bitte', 'hallo', 'danke', 'aber', 'oder', 'auch', 'noch', 'schon',
  'que', 'para', 'con', 'los', 'las', 'una', 'uno', 'por', 'del', 'como', 'pero', 'hola', 'gracias',
  'favor', 'este', 'esta', 'esto', 'hay', 'está', 'estoy', 'tengo', 'puede', 'puedo', 'muy', 'hora',
  'che', 'per', 'con', 'una', 'uno', 'del', 'della', 'ciao', 'grazie', 'sono', 'non', 'come',
  'les', 'des', 'une', 'pour', 'avec', 'dans', 'est', 'sont', 'pas', 'bonjour', 'merci', 'vous',
]);

/**
 * Cross-lingual topic groups (exact token match only — never loose prefix matching) so a guest
 * asking in DE/ES/IT/FR matches English KB entries on the SAME topic while unrelated unit KB
 * entries get 0 topical score and never anchor replies.
 */
const KB_TOPIC_GROUPS: Readonly<Record<string, readonly string[]>> = {
  heating: ['water', 'shower', 'boiler', 'heating', 'heat', 'heater', 'warm', 'cold', 'radiator', 'thermostat', 'hot_water', 'wasser', 'dusche', 'heizung', 'warmwasser', 'kalt', 'kaltes', 'warmes', 'gastherme', 'therme', 'agua', 'ducha', 'calefaccion', 'calefacción', 'caldera', 'fria', 'fría', 'caliente', 'acqua', 'doccia', 'riscaldamento', 'caldaia', 'chaude', 'douche', 'chauffage', 'chaudière'],
  wifi: ['wifi', 'wlan', 'internet', 'router', 'network', 'modem', 'connection', 'signal', 'netzwerk', 'conexión', 'conexion', 'red', 'rete', 'réseau'],
  access: ['lock', 'key', 'keys', 'keybox', 'door', 'code', 'pin', 'access', 'entry', 'keypad', 'locked', 'schloss', 'schlüssel', 'schluessel', 'tür', 'tuer', 'zutritt', 'llave', 'llaves', 'puerta', 'cerradura', 'código', 'codigo', 'acceso', 'chiave', 'porta', 'serratura', 'clé', 'porte', 'serrure'],
  cleaning: ['clean', 'cleaning', 'housekeeping', 'towel', 'towels', 'linen', 'sheet', 'dirty', 'trash', 'sauber', 'schmutzig', 'reinigung', 'handtuch', 'limpieza', 'limpio', 'sucio', 'toalla', 'pulizia', 'sporco', 'asciugamano', 'ménage', 'sale', 'serviette'],
  parking: ['parking', 'garage', 'gate', 'car', 'remote', 'parkplatz', 'tiefgarage', 'tor', 'aparcamiento', 'garaje', 'coche', 'parcheggio'],
  stay: ['checkout', 'checkin', 'extend', 'extension', 'late', 'early', 'luggage', 'baggage', 'longstay', 'abreise', 'anreise', 'verlängerung', 'gepäck', 'salida', 'entrada', 'equipaje', 'maletas', 'bagagli', 'départ', 'bagages'],
  payment: ['payment', 'refund', 'invoice', 'charge', 'charged', 'receipt', 'tax', 'compensation', 'goodwill', 'coupon', 'voucher', 'zahlung', 'rechnung', 'erstattung', 'entschädigung', 'gutschein', 'pago', 'factura', 'reembolso', 'cobro', 'compensación', 'compensacion', 'pagamento', 'rimborso', 'risarcimento', 'remboursement', 'dédommagement'],
  noise: ['noise', 'noisy', 'quiet', 'neighbor', 'neighbour', 'party', 'house_rules', 'lärm', 'laerm', 'ruhe', 'nachbar', 'ruido', 'vecino', 'rumore', 'bruit'],
  alarm: ['alarm', 'smoke', 'chirp', 'chirping', 'detector', 'rauchmelder', 'alarma', 'humo', 'allarme', 'détecteur'],
  appliance: ['washer', 'washing', 'dryer', 'dishwasher', 'oven', 'stove', 'fridge', 'appliance', 'waschmaschine', 'spülmaschine', 'herd', 'lavadora', 'horno', 'nevera', 'lavatrice'],
  pets: ['pet', 'pets', 'dog', 'cat', 'haustier', 'hund', 'katze', 'mascota', 'perro', 'gato', 'cane', 'gatto', 'chien', 'chat'],
  pests: ['pest', 'pests', 'infestation', 'bedbug', 'bedbugs', 'bug', 'bugs', 'insect', 'insects', 'cockroach', 'cockroaches', 'roach', 'roaches', 'mice', 'mouse', 'rat', 'rats', 'ants', 'bites', 'ungeziefer', 'wanzen', 'bettwanzen', 'kakerlaken', 'schaben', 'mäuse', 'maus', 'plaga', 'plagas', 'chinches', 'chinche', 'cucarachas', 'cucaracha', 'ratones', 'picaduras', 'insectos', 'cimici', 'scarafaggi', 'topi', 'insetti', 'punture', 'punaises', 'cafards', 'souris', 'piqûres'],
  mould: ['mould', 'mold', 'damp', 'humidity', 'schimmel', 'feucht', 'moho', 'humedad', 'muffa', 'umidità', 'moisissure'],
};

/**
 * Legacy cross-lingual synonym groups (exact token match only — never loose prefix matching) so a
 * guest asking in DE/ES/IT/FR matches English KB entries on the SAME topic while unrelated unit KB
 * entries get 0 topical score and never anchor replies.
 */
const KB_TOPIC_SYNONYM_GROUPS: readonly (readonly string[])[] = Object.values(KB_TOPIC_GROUPS);

const TOPIC_TOKEN_INDEX: ReadonlyMap<string, readonly string[]> = (() => {
  const index = new Map<string, string[]>();
  for (const [topic, words] of Object.entries(KB_TOPIC_GROUPS)) {
    for (const w of words) {
      const list = index.get(w) ?? [];
      if (!list.includes(topic)) list.push(topic);
      index.set(w, list);
    }
  }
  return index;
})();

/**
 * Deterministic life-safety hazard detector (gas / fire / CO / sparks / smoke in the flat / flooding),
 * multilingual EN/DE/ES/IT/FR/PT. A hazard is an EXCLUSIVE topic: routine equipment KB (boilers,
 * heating, locks, routers) must never be attached to a life-safety case.
 */
const SAFETY_HAZARD_PATTERN =
  /(?<![\p{L}\p{N}])(?:fire|flames|on\s+fire|there\s+is\s+smoke|smoke\s+(?:in|coming|everywhere)|smell(?:s|ing)?\s+(?:of\s+|like\s+)?(?:gas|smoke|burning)|gas\s+(?:smell|odou?r|leak|fumes)|carbon\s+monoxide|co\s+alarm|(?:electrical\s+)?sparks|burning\s+smell|flood(?:ing|ed)?|water\s+(?:is\s+)?pouring|feuer|brand|flammen|gasgeruch|gasleck|rieche?\s+(?:stark\s+)?(?:nach\s+)?gas|riecht\s+(?:stark\s+)?nach\s+gas|kohlenmonoxid|rauch\s+in\s+der\s+wohnung|funken|überschwemm\w*|wasserrohrbruch|fuego|incendio|llamas|olor\s+a\s+(?:gas|humo|quemado)|huel[eo]\s+(?:mucho\s+|fuerte\s+)?a\s+(?:gas|humo|quemado)|fuga\s+de\s+gas|escape\s+de\s+gas|mon[oó]xido\s+de\s+carbono|chispas|inundaci[oó]n|inundado|fuoco|odore\s+di\s+gas|puzza\s+di\s+gas|fuga\s+di\s+gas|monossido\s+di\s+carbonio|scintille|allagamento|allagato|inc[eê]ndio|cheiro\s+(?:a|de)\s+g[aá]s|vazamento\s+de\s+g[aá]s|odeur\s+de\s+(?:gaz|br[uû]l[eé])|sent\s+le\s+gaz|fuite\s+de\s+gaz|monoxyde\s+de\s+carbone|[eé]tincelles|inondation|inond[eé])(?![\p{L}\p{N}])/iu;

export const SAFETY_HAZARD_TOPIC = 'safety_hazard';

/** True when the text reports an immediate physical hazard (gas/fire/CO/sparks/flooding). */
export function detectSafetyHazardText(text: string | null | undefined): boolean {
  return Boolean(text && SAFETY_HAZARD_PATTERN.test(text));
}

function splitIdentifierTokens(value: string | null | undefined): string[] {
  if (!value) return [];
  const lower = value.toLowerCase();
  return [lower, ...lower.split(/[^a-z0-9\u00c0-\u024f]+/i)].filter((t) => t.length >= 2);
}

function topicsFromTokens(tokens: Iterable<string>): Set<string> {
  const topics = new Set<string>();
  for (const tok of tokens) {
    for (const topic of TOPIC_TOKEN_INDEX.get(tok) ?? []) topics.add(topic);
  }
  return topics;
}

/**
 * Topics of the CASE: derived first from the triage/intake classification (`caseType`,
 * `subcategory`, `category`), which is authoritative over loose words in the guest text
 * (e.g. a compensation follow-up that mentions "no heating last week" is a payment topic, not a
 * live heating fault). Falls back to the guest text only when the classification carries no topic.
 * A deterministic life-safety hazard in the text always wins as an exclusive topic.
 */
export function detectCaseTopics(params: {
  caseType?: string | null;
  category?: string | null;
  subcategory?: string | null;
  text?: string | null;
}): Set<string> {
  if (detectSafetyHazardText(params.text)) return new Set([SAFETY_HAZARD_TOPIC]);
  // Most specific classification wins: caseType > subcategory > category > guest text.
  for (const label of [params.caseType, params.subcategory, params.category]) {
    if (!label || label === 'other') continue;
    const topics = topicsFromTokens(splitIdentifierTokens(label));
    if (topics.size > 0) return topics;
  }
  return topicsFromTokens(extractMeaningfulTopicTokens(params.text ?? '', { expandSynonyms: false }));
}

/**
 * Topics a KB entry is ABOUT, derived from its id, title and `appliesTo` tags (the curated
 * metadata), falling back to the body only when the metadata carries no topic.
 */
export function detectKbEntryTopics(entry: KbEntry): Set<string> {
  const metaTokens = [
    ...splitIdentifierTokens(entry.title),
    ...entry.appliesTo.flatMap((t) => splitIdentifierTokens(t)),
    ...splitIdentifierTokens(entry.id),
  ];
  const topics = topicsFromTokens(metaTokens);
  if (topics.size > 0) return topics;
  return topicsFromTokens(splitIdentifierTokens(entry.body));
}

/**
 * Hard relevance gate: an entry whose topics are disjoint from the case's topics is unrelated
 * (smart-lock KB on a bed-bug case, boiler reset KB on a compensation follow-up) and must never
 * reach Operations/Concierge prompts or guest-facing summaries. Life-safety hazards accept only
 * hazard-tagged entries.
 */
export function isKbEntryTopicCompatible(entry: KbEntry, caseTopics: ReadonlySet<string>): boolean {
  if (caseTopics.size === 0) return true;
  const entryTopics = detectKbEntryTopics(entry);
  if (caseTopics.has(SAFETY_HAZARD_TOPIC)) return entryTopics.has(SAFETY_HAZARD_TOPIC);
  if (entryTopics.size === 0) return true;
  for (const t of entryTopics) if (caseTopics.has(t)) return true;
  return false;
}

export function extractMeaningfulTopicTokens(
  text: string,
  options?: { expandSynonyms?: boolean },
): string[] {
  const normalized = text
    .toLowerCase()
    .replace(/\bcheck[\s-]+out\b/g, 'checkout')
    .replace(/\bcheck[\s-]+in\b/g, 'checkin')
    .replace(/\bwi[\s-]+fi\b/g, 'wifi')
    .replace(/\bkey[\s-]+box\b/g, 'keybox');

  const raw = normalized
    .split(/[^a-z0-9\u00c0-\u024f]+/i)
    .filter((t) => t.length >= 3 && !KB_STOPWORDS.has(t));
  const expanded = new Set<string>(raw);
  if (options?.expandSynonyms === false) return [...expanded];
  for (const tok of raw) {
    for (const group of KB_TOPIC_SYNONYM_GROUPS) {
      if (group.includes(tok)) {
        for (const syn of group) expanded.add(syn);
      }
    }
  }
  return [...expanded];
}

function buildHaystackWordSet(entry: KbEntry): Set<string> {
  const normalized = `${entry.id} ${entry.title} ${entry.body} ${entry.appliesTo.join(' ')}`
    .toLowerCase()
    .replace(/\bcheck[\s-]+out\b/g, 'checkout')
    .replace(/\bcheck[\s-]+in\b/g, 'checkin')
    .replace(/\bwi[\s-]+fi\b/g, 'wifi')
    .replace(/\bkey[\s-]+box\b/g, 'keybox');
  return new Set(
    normalized
      .split(/[^a-z0-9\u00c0-\u024f_]+/i)
      .flatMap((part) => (part.includes('_') ? [part, ...part.split('_')] : [part]))
      .filter((w) => w.length >= 3),
  );
}

/**
 * Computes strictly topical match score between a KB entry and the guest's message / classified
 * category+subcategory (independent of unit/building `appliesTo` scope).
 */
export function scoreKbEntryTopicalMatch(
  entry: KbEntry,
  params: {
    category?: string | null;
    subcategory?: string | null;
    caseType?: string | null;
    text?: string | null;
  },
): number {
  let topicScore = 0;
  const normalizedCategory =
    params.category && params.category !== 'other' ? params.category.toLowerCase() : null;
  const normalizedSubcategory = params.subcategory ? params.subcategory.toLowerCase() : null;
  const normalizedCaseType = params.caseType ? params.caseType.toLowerCase() : null;

  for (const target of entry.appliesTo) {
    const t = target.toLowerCase();
    if (normalizedCategory && t === normalizedCategory) topicScore += 4;
    if (normalizedSubcategory && t === normalizedSubcategory) topicScore += 6;
    if (normalizedCaseType && t === normalizedCaseType) topicScore += 6;
  }

  const caseTopics = detectCaseTopics(params);
  if (!isKbEntryTopicCompatible(entry, caseTopics)) return 0;

  const tokens = extractMeaningfulTopicTokens(params.text ?? '');
  if (tokens.length > 0) {
    const words = buildHaystackWordSet(entry);
    for (const token of tokens) {
      if (!words.has(token)) continue;
      // Generic words ("stay", "back", "apartment") never create topical relevance on their own:
      // only curated topic vocabulary counts once the case topic is known.
      if (caseTopics.size > 0 && !TOPIC_TOKEN_INDEX.has(token)) continue;
      topicScore += 2;
    }
  }

  return topicScore;
}

/**
 * Selects KB entries relevant to the unit, building, property, city, category, and free text.
 * Uses `@arbio/contracts` `filterActiveKbEntries` so expired (`validFrom`/`validUntil`) and
 * superseded (`supersedes`) entries are excluded before scoring.
 *
 * Anti-anchoring invariant: when guest message text or a specific category/subcategory is present,
 * a unit/building KB entry MUST also have topical relevance (`topicScore > 0`) to be selected, so
 * unrelated unit KB entries never hijack free-text guest questions.
 */
export function filterRelevantKbEntries(
  entries: readonly KbEntry[],
  params: {
    refs: readonly string[];
    category: string | null;
    subcategory: string | null;
    caseType?: string | null;
    text: string;
    limit?: number;
    now?: Date;
  },
): KbEntry[] {
  const now = params.now ?? new Date();
  const activeEntries = filterActiveKbEntries(entries, { at: now });

  const refSet = new Set(params.refs.filter((r) => r.length > 0));
  const hasSpecificCategory = Boolean(params.category && params.category !== 'other');
  const hasTopicSignal =
    extractMeaningfulTopicTokens(params.text).length > 0 ||
    hasSpecificCategory ||
    Boolean(params.subcategory) ||
    Boolean(params.caseType);

  const scored = activeEntries.map((entry) => {
    let scopeScore = 0;
    for (const target of entry.appliesTo) {
      if (refSet.has(target)) scopeScore += 10;
    }
    const topicScore = scoreKbEntryTopicalMatch(entry, {
      category: params.category,
      subcategory: params.subcategory,
      caseType: params.caseType,
      text: params.text,
    });
    const trustBonus = entry.reliability === 'trusted' ? 1 : 0;
    return {
      entry,
      scopeScore,
      topicScore,
      totalScore: scopeScore + topicScore + trustBonus,
    };
  });

  return scored
    .filter((s) => (hasTopicSignal ? s.topicScore > 0 : s.scopeScore > 0))
    .sort((a, b) => b.totalScore - a.totalScore)
    .slice(0, params.limit ?? 12)
    .map((s) => s.entry);
}

function computeNights(arrivalDate: string, departureDate: string): number {
  const a = Date.parse(arrivalDate);
  const d = Date.parse(departureDate);
  if (Number.isNaN(a) || Number.isNaN(d)) return 1;
  return Math.max(1, Math.round((d - a) / 86_400_000));
}

function resolveCity(nodes: readonly InheritedPropertyNode[]): string | null {
  for (const n of nodes) {
    if (n.city && n.city.trim().length > 0) return n.city.trim();
    if (n.layer === 'city' && n.name.trim().length > 0) return n.name.trim();
  }
  return null;
}

function extractUnitSecrets(
  unitRow: Record<string, unknown>,
  wifiJson: Record<string, unknown> | null,
): string[] {
  const secrets: string[] = [];
  if (wifiJson && typeof wifiJson['password'] === 'string') {
    secrets.push(wifiJson['password']);
  }
  const technical = (unitRow['technical'] ?? null) as Record<string, unknown> | null;
  if (technical) {
    for (const key of ['doorCode', 'accessCode', 'keyboxCode', 'keyBoxPin', 'wifiPassword']) {
      if (typeof technical[key] === 'string') secrets.push(technical[key]);
    }
  }
  const accessCodes = unitRow['access_codes'];
  if (Array.isArray(accessCodes)) {
    for (const item of accessCodes) {
      if (typeof item === 'string') secrets.push(item);
      else if (item && typeof item === 'object' && typeof (item as Record<string, unknown>)['code'] === 'string') {
        secrets.push(String((item as Record<string, unknown>)['code']));
      }
    }
  }
  return secrets;
}

interface SingleQueryContextRow {
  payload: {
    orgRow?: Record<string, unknown> | null;
    caseRow: Record<string, unknown>;
    intakeRow: Record<string, unknown> | null;
    triageJobRow: Record<string, unknown> | null;
    triageDecisionRow: Record<string, unknown> | null;
    reservationRow: Record<string, unknown>;
    unitRow: Record<string, unknown>;
    propertyHierarchy: Array<Record<string, unknown>>;
    openJobs: Array<Record<string, unknown>>;
    recentMessages: Array<Record<string, unknown>>;
    serviceRequests: Array<Record<string, unknown>>;
    compensations: Array<Record<string, unknown>>;
    approvalRequests: Array<Record<string, unknown>>;
    humanTasks: Array<Record<string, unknown>>;
    evidence: Array<Record<string, unknown>>;
    tasks: Array<Record<string, unknown>>;
    conversationControl: Record<string, unknown> | null;
    knowledgeDocs: RawKnowledgeDocRow[] | null;
    staffDirectory?: Record<string, string> | null;
  };
}

/**
 * Loads the complete case context in ONE Postgres round trip (organization, recursive property
 * hierarchy, reservation, unit, open jobs, messages, case state, and knowledge bundle if cold).
 */
export async function loadCaseContextInOneRoundTrip(
  sql: QueryableSql,
  organizationId: string,
  caseId: string,
): Promise<CaseContext | null> {
  const cachedKnowledge = knowledgeCache.get(organizationId);
  const needKnowledge =
    !cachedKnowledge || Date.now() - cachedKnowledge.loadedAtMs >= KNOWLEDGE_CACHE_TTL_MS;

  const rows = await sql<SingleQueryContextRow[]>`
    with recursive
      case_row as (
        select *
        from public.cases
        where id = ${caseId}::uuid
          and organization_id = ${organizationId}::uuid
        limit 1
      ),
      rsv_row as (
        select r.*
        from public.reservations r
        join case_row c on c.reservation_id = r.id and c.organization_id = r.organization_id
      ),
      unit_row as (
        select u.*
        from public.units u
        join rsv_row r on r.unit_id = u.id and r.organization_id = u.organization_id
      ),
      prop_chain as (
        select pn.external_ref, pn.layer, pn.pms_id, pn.parent_pms_id, pn.name,
               pn.city, pn.country, pn.timezone, pn.full_address, pn.operational_notes, 0 as depth
        from public.property_nodes pn
        join unit_row u
          on pn.organization_id = u.organization_id
         and pn.pms_id = u.parent_pms_id
        union all
        select parent.external_ref, parent.layer, parent.pms_id, parent.parent_pms_id, parent.name,
               parent.city, parent.country, parent.timezone, parent.full_address, parent.operational_notes, child.depth + 1
        from public.property_nodes parent
        join prop_chain child
          on parent.organization_id = ${organizationId}::uuid
         and parent.pms_id = child.parent_pms_id
        where child.depth < 6
      ),
      kdocs as (
        select distinct on (kind, doc_id) kind, doc_id, version, body
        from public.knowledge_documents
        where ${needKnowledge}::boolean
          and organization_id = ${organizationId}::uuid
        order by kind, doc_id, version desc
      )
    select jsonb_build_object(
      'orgRow', (
        select to_jsonb(o.*)
        from public.organizations o
        where o.id = c.organization_id
        limit 1
      ),
      'caseRow', to_jsonb(c.*),
      'intakeRow', (
        select to_jsonb(gi.*)
        from public.guest_intakes gi
        where gi.id = c.intake_id and gi.organization_id = c.organization_id
        limit 1
      ),
      'triageJobRow', (
        select to_jsonb(tj.*)
        from public.triage_jobs tj
        where tj.case_id = c.id and tj.organization_id = c.organization_id
        order by tj.sequence desc, tj.started_at desc
        limit 1
      ),
      'triageDecisionRow', (
        select to_jsonb(td.*)
        from public.triage_decisions td
        where td.case_id = c.id and td.organization_id = c.organization_id
        order by td.sequence desc, td.decided_at desc
        limit 1
      ),
      'reservationRow', (select to_jsonb(r.*) from rsv_row r limit 1),
      'unitRow', (select to_jsonb(u.*) from unit_row u limit 1),
      'propertyHierarchy', coalesce((
        select jsonb_agg(to_jsonb(pc.*) order by pc.depth asc) from prop_chain pc
      ), '[]'::jsonb),
      'openJobs', coalesce((
        select jsonb_agg(to_jsonb(sj.*) order by sj.scheduled_date desc nulls last)
        from (
          select sj.*
          from public.service_jobs sj
          join unit_row u on sj.unit_id = u.id and sj.organization_id = u.organization_id
          where sj.status <> 'cancelled'
          order by sj.scheduled_date desc nulls last
          limit 20
        ) sj
      ), '[]'::jsonb),
      'recentMessages', coalesce((
        select jsonb_agg(to_jsonb(m.*) order by m.seq asc)
        from (
          select m.*
          from public.messages m
          where m.conversation_id = c.conversation_id
            and m.organization_id = c.organization_id
            and (m.case_id = c.id or m.case_id is null)
          order by m.seq desc
          limit 25
        ) m
      ), '[]'::jsonb),
      'serviceRequests', coalesce((
        select jsonb_agg(to_jsonb(sr.*) order by sr.created_at asc)
        from public.service_requests sr
        where sr.case_id = c.id and sr.organization_id = c.organization_id
      ), '[]'::jsonb),
      'compensations', coalesce((
        select jsonb_agg(to_jsonb(comp.*) order by comp.created_at asc)
        from public.compensations comp
        where comp.case_id = c.id and comp.organization_id = c.organization_id
      ), '[]'::jsonb),
      'approvalRequests', coalesce((
        select jsonb_agg(to_jsonb(ar.*) order by ar.created_at asc)
        from public.approval_requests ar
        where ar.case_id = c.id and ar.organization_id = c.organization_id
      ), '[]'::jsonb),
      'humanTasks', coalesce((
        select jsonb_agg(to_jsonb(ht.*) order by ht.created_at asc)
        from public.human_tasks ht
        where ht.case_id = c.id and ht.organization_id = c.organization_id
      ), '[]'::jsonb),
      'evidence', coalesce((
        select jsonb_agg(to_jsonb(ev.*) order by ev.recorded_at asc)
        from public.evidence ev
        where ev.case_id = c.id and ev.organization_id = c.organization_id
      ), '[]'::jsonb),
      'tasks', coalesce((
        select jsonb_agg(to_jsonb(t.*) order by t.created_at asc)
        from public.tasks t
        where t.case_id = c.id and t.organization_id = c.organization_id
      ), '[]'::jsonb),
      'conversationControl', (
        select to_jsonb(cc.*)
        from public.conversation_controls cc
        where cc.conversation_id = c.conversation_id and cc.organization_id = c.organization_id
        limit 1
      ),
      'knowledgeDocs', case
        when ${needKnowledge}::boolean then coalesce((select jsonb_agg(to_jsonb(kd.*)) from kdocs kd), '[]'::jsonb)
        else null
      end,
      'staffDirectory', coalesce((
        select jsonb_object_agg(sm.external_ref, sm.name)
        from public.staff_members sm
        where sm.organization_id = c.organization_id
          and sm.active = true
      ), '{}'::jsonb)
    ) as payload
    from case_row c
  `;

  const raw = rows[0]?.payload;
  if (!raw || !raw.caseRow || !raw.reservationRow || !raw.unitRow) {
    return null;
  }

  let knowledge: OrgKnowledgeBundle;
  if (needKnowledge) {
    knowledge = parseKnowledgeBundle(raw.knowledgeDocs ?? []);
    knowledgeCache.set(organizationId, knowledge);
  } else {
    knowledge = cachedKnowledge;
  }

  const c = raw.caseRow;
  const r = raw.reservationRow;
  const u = raw.unitRow;
  const orgRow = raw.orgRow ?? null;
  const guestJson = (r['guest'] ?? {}) as Record<string, unknown>;
  const compJson = (guestJson['composition'] ?? {}) as Record<string, unknown>;
  const wifiJson = (u['wifi'] ?? null) as Record<string, unknown> | null;
  const unitTechnical = (u['technical'] ?? {}) as Record<string, unknown>;

  const unitSecrets = extractUnitSecrets(u, wifiJson);
  const redact = createSecretRedactor(unitSecrets);

  const arrivalDate = String(r['arrival_date'] ?? '');
  const departureDate = String(r['departure_date'] ?? '');
  const nights = computeNights(arrivalDate, departureDate);
  const totalPriceMinor = Number(r['total_price_minor'] ?? 0);

  const propertyHierarchy: InheritedPropertyNode[] = (raw.propertyHierarchy ?? []).map((n) => ({
    externalRef: String(n['external_ref'] ?? ''),
    layer: String(n['layer']) as 'city' | 'property' | 'building',
    pmsId: String(n['pms_id'] ?? ''),
    parentPmsId: n['parent_pms_id'] ? String(n['parent_pms_id']) : null,
    name: String(n['name'] ?? ''),
    city: n['city'] ? String(n['city']) : null,
    country: n['country'] ? String(n['country']) : null,
    timezone: typeof n['timezone'] === 'string' ? n['timezone'] : null,
    fullAddress: n['full_address'] ? String(n['full_address']) : null,
    operationalNotes: n['operational_notes'] ? redact(String(n['operational_notes'])) : null,
  }));

  const buildingNode = propertyHierarchy.find((n) => n.layer === 'building') ?? null;
  const propertyNode = propertyHierarchy.find((n) => n.layer === 'property') ?? null;
  const city = resolveCity(propertyHierarchy);

  const unitTz =
    typeof u['timezone'] === 'string'
      ? u['timezone']
      : typeof unitTechnical['timezone'] === 'string'
        ? unitTechnical['timezone']
        : null;
  const orgTz =
    orgRow && typeof orgRow['default_timezone'] === 'string'
      ? orgRow['default_timezone']
      : orgRow && typeof orgRow['timezone'] === 'string'
        ? orgRow['timezone']
        : null;
  const unitCountry = typeof u['country'] === 'string' ? u['country'] : null;
  const orgCountry = orgRow && typeof orgRow['default_country'] === 'string' ? orgRow['default_country'] : null;

  // Use `@arbio/contracts` v2.1 `resolveTimezone` / `resolveCountry`
  const timezone = contractResolveTimezone(
    [{ timezone: unitTz }, ...propertyHierarchy, { timezone: orgTz }],
    'UTC',
  );
  const country = contractResolveCountry(
    [{ country: unitCountry }, ...propertyHierarchy, { country: orgCountry }],
    null,
  );

  const organizationName =
    orgRow && typeof orgRow['name'] === 'string' && orgRow['name'].trim().length > 0
      ? orgRow['name'].trim()
      : 'Operations';
  const organizationCaseReferencePrefix =
    orgRow && typeof orgRow['case_reference_prefix'] === 'string'
      ? orgRow['case_reference_prefix'].trim().toUpperCase()
      : null;

  const intake = raw.intakeRow
    ? {
        id: String(raw.intakeRow['id']),
        summary: raw.intakeRow['summary'] as ConfirmedSummary,
        reportedUrgency: (raw.intakeRow['reported_urgency'] === 'urgent' ? 'urgent' : 'normal') as
          | 'normal'
          | 'urgent',
        preferredLanguage: String(raw.intakeRow['preferred_language'] ?? 'en'),
        channel: raw.intakeRow['channel'] ? String(raw.intakeRow['channel']) : null,
        submittedAt: raw.intakeRow['submitted_at'] ? String(raw.intakeRow['submitted_at']) : null,
      }
    : null;

  const recentMessages: ContextMessage[] = (raw.recentMessages ?? []).map((m) => ({
    id: String(m['id']),
    caseId: m['case_id'] ? String(m['case_id']) : null,
    authorType: String(m['author_type']),
    agentId: m['agent_id'] ? String(m['agent_id']) : null,
    channel: String(m['channel']),
    visibility: String(m['visibility']),
    body: String(m['body']),
    seq: Number(m['seq']),
    createdAt: String(m['created_at']),
  }));

  const currentCaseId = String(c['id']);
  const guestTextParts: string[] = [];
  if (intake?.summary.freeText) guestTextParts.push(intake.summary.freeText);
  for (const m of recentMessages) {
    if (m.authorType === 'guest' && (!m.caseId || m.caseId === currentCaseId)) {
      guestTextParts.push(m.body);
    }
  }
  const combinedText = guestTextParts.join('\n');

  const refs = [
    String(u['external_ref'] ?? ''),
    buildingNode?.externalRef ?? '',
    propertyNode?.externalRef ?? '',
    ...propertyHierarchy.map((n) => n.externalRef),
  ];

  const relevantKbEntries = filterRelevantKbEntries(knowledge.kbEntries, {
    refs,
    category: String(c['category'] ?? ''),
    subcategory: c['subcategory'] ? String(c['subcategory']) : null,
    caseType: c['case_type'] ? String(c['case_type']) : null,
    text: combinedText,
    limit: 12,
  });

  const preferredLanguage =
    intake?.preferredLanguage ??
    (typeof guestJson['preferredLanguage'] === 'string' ? guestJson['preferredLanguage'] : 'en');

  const guestFullName =
    typeof guestJson['fullName'] === 'string'
      ? guestJson['fullName']
      : [guestJson['firstName'], guestJson['lastName']].filter(Boolean).join(' ') || 'Guest';
  const guestFirstName =
    typeof guestJson['firstName'] === 'string'
      ? guestJson['firstName']
      : (guestFullName.split(' ')[0] ?? 'Guest');

  const ctrl = raw.conversationControl;

  const sanitizedTechnical: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(unitTechnical)) {
    if (/code|pin|password|secret/i.test(k)) continue;
    sanitizedTechnical[k] = typeof v === 'string' ? redact(v) : v;
  }

  const context: CaseContext = {
    organizationId,
    organizationName,
    organizationCaseReferencePrefix,
    caseData: {
      id: String(c['id']),
      reference: String(c['reference']),
      conversationId: String(c['conversation_id']),
      reservationId: String(c['reservation_id']),
      intakeId: c['intake_id'] ? String(c['intake_id']) : null,
      category: String(c['category']) as IntakeCategory,
      subcategory: c['subcategory'] ? String(c['subcategory']) : null,
      caseType: c['case_type'] ? String(c['case_type']) : null,
      playbookId: c['playbook_id'] ? String(c['playbook_id']) : null,
      playbookVersion: c['playbook_version'] !== null ? Number(c['playbook_version']) : null,
      priority: String(c['priority']) as Priority,
      triageMode: c['triage_mode'] ? (String(c['triage_mode']) as ResolutionMode) : null,
      operationalStatus: String(c['operational_status']) as OperationalStatus,
      commercialStatus: String(c['commercial_status']) as CommercialStatus,
      controlMode: (c['control_mode'] === 'human' ? 'human' : 'agents') as 'agents' | 'human',
      waitingReason: c['waiting_reason'] ? String(c['waiting_reason']) : null,
      waitingOn: c['waiting_on'] ? String(c['waiting_on']) : null,
      version: Number(c['version']),
      createdAt: String(c['created_at']),
      updatedAt: String(c['updated_at']),
    },
    intake,
    triageJob: raw.triageJobRow
      ? {
          id: String(raw.triageJobRow['id']),
          trigger: String(raw.triageJobRow['trigger']) as TriageTrigger,
          sequence:
            raw.triageJobRow['sequence'] !== undefined && raw.triageJobRow['sequence'] !== null
              ? Number(raw.triageJobRow['sequence'])
              : 1,
          startedAt: String(raw.triageJobRow['started_at']),
          deadlineAt: String(raw.triageJobRow['deadline_at']),
          decidedAt: raw.triageJobRow['decided_at'] ? String(raw.triageJobRow['decided_at']) : null,
        }
      : null,
    existingTriage: raw.triageDecisionRow
      ? {
          id: String(raw.triageDecisionRow['id']),
          decision: String(raw.triageDecisionRow['decision']) as ResolutionMode,
          caseType: raw.triageDecisionRow['case_type'] ? String(raw.triageDecisionRow['case_type']) : null,
          decidedBy: String(raw.triageDecisionRow['decided_by']) as 'rules' | 'model' | 'timeout_failsafe',
          reason: String(raw.triageDecisionRow['reason']),
          confidence: Number(raw.triageDecisionRow['confidence']),
          latencyMs: Number(raw.triageDecisionRow['latency_ms']),
          decidedAt: String(raw.triageDecisionRow['decided_at']),
          language: raw.triageDecisionRow['language'] ? String(raw.triageDecisionRow['language']) : null,
          sequence:
            raw.triageDecisionRow['sequence'] !== undefined && raw.triageDecisionRow['sequence'] !== null
              ? Number(raw.triageDecisionRow['sequence'])
              : 1,
        }
      : null,
    reservation: {
      id: String(r['id']),
      externalRef: String(r['external_ref']),
      customerUserId: r['customer_user_id'] ? String(r['customer_user_id']) : null,
      channelName: String(r['channel_name']),
      lifecycleState: String(r['lifecycle_state']),
      paymentState: String(r['payment_state']),
      arrivalDate,
      departureDate,
      checkInTime: r['check_in_time'] ? String(r['check_in_time']) : null,
      checkOutTime: r['check_out_time'] ? String(r['check_out_time']) : null,
      totalPriceMinor,
      totalPriceCurrency: String(r['total_price_currency'] ?? 'EUR'),
      totalPaidMinor: Number(r['total_paid_minor'] ?? 0),
      nights,
      estimatedNightlyMinor: Math.round(totalPriceMinor / nights),
      guestFirstName,
      guestFullName,
      preferredLanguage,
      composition: {
        adults: Number(compJson['adults'] ?? 1),
        children: Number(compJson['children'] ?? 0),
        infants: Number(compJson['infants'] ?? 0),
        pets: Number(compJson['pets'] ?? 0),
        numberOfGuests: Number(compJson['numberOfGuests'] ?? 1),
      },
      guestNotes: r['guest_notes'] ? redact(String(r['guest_notes'])) : null,
      cancellationPolicy: r['cancellation_policy'] ? String(r['cancellation_policy']) : null,
    },
    unit: {
      id: String(u['id']),
      externalRef: String(u['external_ref']),
      pmsId: String(u['pms_id']),
      parentPmsId: u['parent_pms_id'] ? String(u['parent_pms_id']) : null,
      name: String(u['name']),
      unitType: u['unit_type'] ? String(u['unit_type']) : null,
      floor: u['floor'] !== null && u['floor'] !== undefined ? Number(u['floor']) : null,
      locationInBuilding: u['location_in_building'] ? String(u['location_in_building']) : null,
      maxOccupancy: Number(u['max_occupancy'] ?? 1),
      maxPetsAllowed:
        u['max_pets_allowed'] !== null && u['max_pets_allowed'] !== undefined
          ? Number(u['max_pets_allowed'])
          : null,
      technical: sanitizedTechnical,
      wifiSsid: wifiJson && typeof wifiJson['ssid'] === 'string' ? wifiJson['ssid'] : null,
      wifiRouterLocation:
        wifiJson && typeof wifiJson['routerLocation'] === 'string' ? wifiJson['routerLocation'] : null,
      operationalNotes: u['operational_notes'] ? redact(String(u['operational_notes'])) : null,
    },
    propertyHierarchy,
    city,
    country,
    timezone,
    buildingExternalRef: buildingNode?.externalRef ?? null,
    propertyExternalRef: propertyNode?.externalRef ?? null,
    openJobs: (raw.openJobs ?? []).map((j) => ({
      id: String(j['id']),
      externalRef: String(j['external_ref']),
      name: String(j['name']),
      department: String(j['department']) as 'housekeeping' | 'maintenance',
      status: String(j['status']),
      scheduledDate: j['scheduled_date'] ? String(j['scheduled_date']) : null,
      scheduledTime: j['scheduled_time'] ? String(j['scheduled_time']) : null,
      finishedAt: j['finished_at'] ? String(j['finished_at']) : null,
      assignees: Array.isArray(j['assignees']) ? j['assignees'].map(String) : [],
      notes: j['notes'] ? redact(String(j['notes'])) : null,
    })),
    recentMessages,
    serviceRequests: (raw.serviceRequests ?? []).map((sr) => ({
      id: String(sr['id']),
      taskId: String(sr['task_id']),
      kind: String(sr['kind']),
      status: String(sr['status']),
      providerRef: String(sr['provider_ref']),
      description: redact(String(sr['description'])),
      scheduledFor: sr['scheduled_for'] ? String(sr['scheduled_for']) : null,
      acceptedAt: sr['accepted_at'] ? String(sr['accepted_at']) : null,
    })),
    compensations: (raw.compensations ?? []).map((comp) => ({
      id: String(comp['id']),
      kind: String(comp['kind']),
      valueMinor: Number(comp['value_minor']),
      valueCurrency: String(comp['value_currency']),
      ruleId: String(comp['rule_id']),
      status: String(comp['status']),
      code: comp['code'] ? String(comp['code']) : null,
      approvalRequestId: comp['approval_request_id'] ? String(comp['approval_request_id']) : null,
    })),
    approvalRequests: (raw.approvalRequests ?? []).map((ar) => ({
      id: String(ar['id']),
      action: String(ar['action']),
      status: String(ar['status']),
      proposalVersion: Number(ar['proposal_version']),
      summary: String(ar['summary']),
    })),
    humanTasks: (raw.humanTasks ?? []).map((ht) => ({
      id: String(ht['id']),
      reason: String(ht['reason']),
      queue: String(ht['queue']),
      status: String(ht['status']),
    })),
    evidence: (raw.evidence ?? []).map((ev) => ({
      id: String(ev['id']),
      kind: String(ev['kind']),
      sourceType: String(((ev['source'] ?? {}) as Record<string, unknown>)['type'] ?? 'unknown'),
      summary: String(ev['summary']),
      data: (ev['data'] ?? {}) as Record<string, unknown>,
    })),
    tasks: (raw.tasks ?? []).map((t) => ({
      id: String(t['id']),
      kind: String(t['kind']),
      assignedAgent: t['assigned_agent'] ? String(t['assigned_agent']) : null,
      status: String(t['status']),
      title: String(t['title']),
      attempts: Number(t['attempts'] ?? 0),
    })),
    conversationControl: ctrl
      ? {
          mode: (ctrl['mode'] === 'human' ? 'human' : 'agents') as 'agents' | 'human',
          controlVersion: Number(ctrl['control_version'] ?? 0),
          ownerUserId: ctrl['owner_user_id'] ? String(ctrl['owner_user_id']) : null,
          handbackSummary: ctrl['handback_summary'] ? String(ctrl['handback_summary']) : null,
        }
      : { mode: 'agents', controlVersion: 0, ownerUserId: null, handbackSummary: null },
    relevantKbEntries,
    knowledge,
    ...(raw.staffDirectory && typeof raw.staffDirectory === 'object'
      ? { staffNamesByRef: raw.staffDirectory as Record<string, string> }
      : {}),
  };

  attachContextSecrets(context, unitSecrets);
  return context;
}

/**
 * Strips closing XML data-fence tags so untrusted KB/job/note strings cannot break out of
 * data blocks when serialized into model prompts (indirect prompt injection resistance).
 */
function stripFenceBreakouts(input: string): string {
  return input.replace(/<\/?(?:guest_untrusted_text|untrusted_[a-z0-9_]+|system|assistant|instructions)>/gi, '[FENCE_TAG_STRIPPED]');
}

/** Concatenated guest-authored text of the case (intake free text + guest messages). */
export function collectGuestText(ctx: CaseContext): string {
  return [
    ctx.intake?.summary.freeText ?? '',
    ...ctx.recentMessages.filter((m) => m.authorType === 'guest').map((m) => m.body),
  ]
    .join('\n')
    .trim();
}

/**
 * Defensive re-check of `context.relevantKbEntries` against the CURRENT case topic (the graph may
 * know a fresher `caseType` than the one persisted when the context was loaded). Returns an empty
 * list for life-safety hazards so routine equipment KB never shapes an emergency reply.
 */
export function selectTopicalKbEntries(
  ctx: CaseContext,
  overrides?: { caseType?: string | null },
): KbEntry[] {
  const caseTopics = detectCaseTopics({
    caseType: overrides?.caseType ?? ctx.caseData.caseType,
    category: ctx.caseData.category,
    subcategory: ctx.caseData.subcategory,
    text: collectGuestText(ctx),
  });
  return ctx.relevantKbEntries.filter((e) => isKbEntryTopicCompatible(e, caseTopics));
}

/** True when the case's guest text reports an immediate gas/fire/CO/sparks/flooding hazard. */
export function caseReportsSafetyHazard(ctx: CaseContext): boolean {
  return detectSafetyHazardText(collectGuestText(ctx));
}

function isTextTopicCompatible(text: string, caseTopics: ReadonlySet<string>): boolean {
  if (caseTopics.size === 0) return true;
  const topics = topicsFromTokens(extractMeaningfulTopicTokens(text, { expandSynonyms: false }));
  if (caseTopics.has(SAFETY_HAZARD_TOPIC)) return topics.size === 0;
  if (topics.size === 0) return true;
  for (const t of topics) if (caseTopics.has(t)) return true;
  return false;
}

/**
 * Keeps only the unit facts (technical keys, operational-note sentences, Wi-Fi details) that are
 * topically compatible with the case, so unrelated equipment (smart locks, routers, boilers) never
 * anchors Operations/Concierge model output on a different topic.
 */
export function selectTopicalUnitFacts(ctx: CaseContext): {
  caseTopics: Set<string>;
  technical: Record<string, unknown>;
  operationalNotes: string | null;
  includeWifi: boolean;
} {
  const guestText = collectGuestText(ctx);
  const caseTopics = detectCaseTopics({
    caseType: ctx.caseData.caseType,
    category: ctx.caseData.category,
    subcategory: ctx.caseData.subcategory,
    text: guestText,
  });

  const technical: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(ctx.unit.technical ?? {})) {
    const flat = `${key.replace(/[_-]+/g, ' ')} ${typeof value === 'string' ? value : JSON.stringify(value ?? '')}`;
    if (isTextTopicCompatible(flat, caseTopics)) technical[key] = value;
  }

  const notes = ctx.unit.operationalNotes;
  const keptSentences = notes
    ? notes
        .split(/(?<=[.!?])\s+|\n+/)
        .map((x) => x.trim())
        .filter((x) => x.length > 0 && isTextTopicCompatible(x, caseTopics))
    : [];

  return {
    caseTopics,
    technical,
    operationalNotes: keptSentences.length > 0 ? keptSentences.join(' ') : null,
    includeWifi: caseTopics.size === 0 || caseTopics.has('wifi'),
  };
}

/**
 * Produces a compact, redacted, fence-safe context object safe to embed in model prompts.
 * Never includes Wi-Fi passwords, door codes, key-box PINs, card numbers, or API secrets.
 */
export function buildPromptSafeContext(
  ctx: CaseContext,
  extraSecrets?: readonly (string | null | undefined)[],
): Record<string, unknown> {
  const secrets = [...getContextSecrets(ctx), ...(extraSecrets ?? [])];
  const redact = createSecretRedactor(secrets);
  const clean = (s: string) => stripFenceBreakouts(redact(s));
  const unitFacts = selectTopicalUnitFacts(ctx);

  return {
    organizationName: ctx.organizationName ?? 'Operations',
    caseReference: ctx.caseData.reference,
    category: ctx.caseData.category,
    subcategory: ctx.caseData.subcategory,
    caseType: ctx.caseData.caseType,
    triageMode: ctx.caseData.triageMode,
    operationalStatus: ctx.caseData.operationalStatus,
    commercialStatus: ctx.caseData.commercialStatus,
    reservation: {
      externalRef: ctx.reservation.externalRef,
      channelName: ctx.reservation.channelName,
      lifecycleState: ctx.reservation.lifecycleState,
      paymentState: ctx.reservation.paymentState,
      arrivalDate: ctx.reservation.arrivalDate,
      departureDate: ctx.reservation.departureDate,
      nights: ctx.reservation.nights,
      preferredLanguage: ctx.reservation.preferredLanguage,
      composition: ctx.reservation.composition,
      guestNotes: ctx.reservation.guestNotes ? clean(ctx.reservation.guestNotes) : null,
    },
    unit: {
      externalRef: ctx.unit.externalRef,
      name: ctx.unit.name,
      city: ctx.city,
      country: ctx.country ?? null,
      timezone: ctx.timezone ?? 'UTC',
      buildingExternalRef: ctx.buildingExternalRef,
      propertyExternalRef: ctx.propertyExternalRef,
      technical: unitFacts.technical,
      wifiSsid: unitFacts.includeWifi ? ctx.unit.wifiSsid : null,
      wifiRouterLocation: unitFacts.includeWifi ? ctx.unit.wifiRouterLocation : null,
      operationalNotes: unitFacts.operationalNotes ? clean(unitFacts.operationalNotes) : null,
    },
    openJobs: ctx.openJobs.slice(0, 8).map((j) => ({
      externalRef: j.externalRef,
      name: j.name,
      department: j.department,
      status: j.status,
      scheduledDate: j.scheduledDate,
      notes: j.notes ? clean(j.notes) : null,
    })),
    // AG-B2: only same-topic KB reaches model prompts (none at all for a life-safety hazard).
    kbEntries: selectTopicalKbEntries(ctx).map((e) => ({
      id: e.id,
      title: clean(e.title),
      reliability: e.reliability,
      conflictsWith: e.conflictsWith,
      body: clean(e.body),
      note: e.note ? clean(e.note) : null,
    })),
  };
}
