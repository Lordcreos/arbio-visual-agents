/**
 * Domain seed (WP-B2 / Contracts v2.1). Loads into the local Supabase database:
 *   - the Arbio importer output (`ArbioFixtures`): property hierarchy (with IANA timezone & country),
 *     units (with inherited timezone & country), reservations, people, and cleaning/repair jobs;
 *   - ALL knowledge documents under `knowledge/` validated strictly against `@arbio/contracts` v2.1:
 *       * guest_catalog.yaml           -> GuestCatalog
 *       * cases.yaml                   -> CaseCatalog
 *       * triage.yaml                  -> TriageRules
 *       * routing.yaml                 -> Routing (with defaultQueueRef + timezones)
 *       * compensation_policy.yaml     -> CompensationPolicy (with tiers)
 *       * first_reply_templates.yaml   -> FirstReplyTemplates (with emergencyNumbersByCountry)
 *       * service_standards.yaml       -> ServiceStandards
 *       * service_rubric.yaml          -> ServiceRubric
 *       * playbooks/*.yaml             -> Playbook
 *       * kb/*.yaml                    -> KbEntry[]
 *       * agents/<agentId>.md          -> agent_instructions (ALL 7 AGENT_IDS required)
 *       * agents/<agentId>.yaml (opt.) -> AgentDefinition
 *   - the link between the seeded guest account and the demo reservations.
 *
 * Everything is validated with the contract schemas BEFORE the first write and written in one
 * transaction. It is idempotent: rows are upserted by (organization, external ref).
 * It fails loudly when configuration, an input file, or schema validation fails; there is no fallback data.
 *
 * Run it after `supabase db reset` (which creates the organization and the accounts):
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:56322/postgres node seed.ts
 * Requires Node >= 24 (runs TypeScript natively) and `pnpm --filter @arbio/contracts build`.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { parse as parseYaml } from 'yaml';
import {
  AGENT_IDS,
  AgentDefinition,
  AgentId,
  ArbioFixtures,
  CaseCatalog,
  CompensationPolicy,
  FirstReplyTemplates,
  GuestCatalog,
  IanaTimezone,
  KbEntry,
  Playbook,
  Routing,
  ServiceRubric,
  ServiceStandards,
  TriageRules,
  type KnowledgeDocumentKind,
  type PropertyNode,
} from '@arbio/contracts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// ---------- Configuration ----------

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`Missing required environment variable ${name}.`);
  }
  return value;
}

function envOr(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value.trim() === '' ? fallback : value;
}

interface SeedConfig {
  databaseUrl: string;
  fixturesPath: string;
  knowledgeDir: string;
  organizationSlug: string;
  guestEmail: string;
  /** Demo reservations linked to the guest account: S04 (cold shower, Lindenhof) and S12 (old promise). */
  guestReservationRefs: string[];
  allowRemote: boolean;
}

function readConfig(): SeedConfig {
  return {
    databaseUrl: requiredEnv('DATABASE_URL'),
    fixturesPath: path.resolve(
      envOr('ARBIO_FIXTURES_PATH', path.join(REPO_ROOT, 'scripts', 'import-arbio', 'out', 'fixtures.json')),
    ),
    knowledgeDir: path.resolve(envOr('ARBIO_KNOWLEDGE_DIR', path.join(REPO_ROOT, 'knowledge'))),
    organizationSlug: envOr('SEED_ORGANIZATION_SLUG', 'arbio'),
    guestEmail: envOr('SEED_GUEST_EMAIL', 'guest.dev@example.com'),
    guestReservationRefs: envOr('SEED_GUEST_RESERVATIONS', 'rsv-03585cf0370c,rsv-4008fed7aa7f')
      .split(',')
      .map((ref) => ref.trim())
      .filter((ref) => ref.length > 0),
    allowRemote: process.env['SEED_ALLOW_REMOTE'] === '1',
  };
}

function assertLocalDatabase(config: SeedConfig): void {
  const host = new URL(config.databaseUrl).hostname;
  const local = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  if (!local && !config.allowRemote) {
    throw new Error(
      `Refusing to seed a non-local database host "${host}". Set SEED_ALLOW_REMOTE=1 to override on purpose.`,
    );
  }
}

// ---------- Input loading (validated before any write) ----------

interface Schema<T> {
  parse(input: unknown): T;
}

function readRequiredFile(filePath: string, hint: string): string {
  if (!existsSync(filePath)) {
    throw new Error(`Required input not found: ${filePath}\n  ${hint}`);
  }
  return readFileSync(filePath, 'utf8');
}

function parseWith<T>(schema: Schema<T>, input: unknown, filePath: string): T {
  try {
    return schema.parse(input);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${filePath} does not match its @arbio/contracts schema:\n${detail}`);
  }
}

function loadFixtures(config: SeedConfig): ArbioFixtures {
  const raw = readRequiredFile(
    config.fixturesPath,
    'Generate it with `pnpm --filter @arbio/import-arbio run import` or set ARBIO_FIXTURES_PATH.',
  );
  return parseWith(ArbioFixtures, JSON.parse(raw) as unknown, config.fixturesPath);
}

interface KnowledgeDocument {
  kind: KnowledgeDocumentKind;
  docId: string;
  version: number;
  body: unknown;
  sourcePath: string;
}

interface RoutingTimezoneMeta {
  defaultTimezone: string | null;
  cityTimezones: Readonly<Record<string, string>>;
  propertyTimezones: Readonly<Record<string, string>>;
}

interface LoadedKnowledge {
  documents: KnowledgeDocument[];
  routing: Routing;
  routingTimezones: RoutingTimezoneMeta;
}

function parseRoutingTimezoneMeta(rawRouting: unknown, filePath: string): RoutingTimezoneMeta {
  if (!rawRouting || typeof rawRouting !== 'object') {
    return { defaultTimezone: null, cityTimezones: {}, propertyTimezones: {} };
  }
  const obj = rawRouting as Record<string, unknown>;
  const defaultTimezone =
    typeof obj['defaultTimezone'] === 'string' && obj['defaultTimezone'].trim().length > 0
      ? parseWith(IanaTimezone, obj['defaultTimezone'].trim(), `${filePath}#defaultTimezone`)
      : null;

  const parseTzMap = (raw: unknown, label: string): Record<string, string> => {
    const out: Record<string, string> = {};
    if (raw === undefined || raw === null) return out;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`${filePath}#${label} must be a map of key -> IANA timezone.`);
    }
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      out[k] = parseWith(IanaTimezone, v, `${filePath}#${label}.${k}`);
    }
    return out;
  };

  return {
    defaultTimezone,
    cityTimezones: parseTzMap(obj['cityTimezones'], 'cityTimezones'),
    propertyTimezones: parseTzMap(obj['propertyTimezones'], 'propertyTimezones'),
  };
}

function listFiles(dir: string, extensions: readonly string[], options?: { required?: boolean }): string[] {
  const required = options?.required ?? true;
  if (!existsSync(dir)) {
    if (!required) return [];
    throw new Error(`Required knowledge directory not found: ${dir}`);
  }
  const files = readdirSync(dir)
    .filter((entry) => extensions.some((ext) => entry.endsWith(ext)))
    .sort();
  if (required && files.length === 0) {
    throw new Error(`Knowledge directory ${dir} has no ${extensions.join(' / ')} files.`);
  }
  return files.map((entry) => path.join(dir, entry));
}

function loadKnowledge(config: SeedConfig): LoadedKnowledge {
  const dir = config.knowledgeDir;
  const hint = 'Set ARBIO_KNOWLEDGE_DIR to the knowledge/ directory (owned by track/ops-logic).';
  const relative = (filePath: string) => path.relative(dir, filePath);
  const yaml = (filePath: string): unknown => parseYaml(readRequiredFile(filePath, hint));
  const documents: KnowledgeDocument[] = [];

  const single = <T extends { version: number }>(file: string, kind: KnowledgeDocumentKind, schema: Schema<T>): T => {
    const filePath = path.join(dir, file);
    const raw = yaml(filePath);
    const body = parseWith(schema, raw, filePath);
    documents.push({ kind, docId: kind, version: body.version, body, sourcePath: relative(filePath) });
    return body;
  };

  // Validate guest_catalog & cases strictly against @arbio/contracts, while preserving additive
  // multilingual `summaryPhrases` (used by runtime to fill {{guest_issue_summary}} when guestText is empty).
  const copySummaryPhrases = (rawItem: unknown): Record<string, string> | undefined => {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) return undefined;
    const sp = (rawItem as Record<string, unknown>)['summaryPhrases'];
    if (!sp || typeof sp !== 'object' || Array.isArray(sp)) return undefined;
    const out: Record<string, string> = {};
    for (const [lang, text] of Object.entries(sp as Record<string, unknown>)) {
      if (typeof text === 'string' && text.trim().length > 0) out[lang] = text.trim();
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };

  {
    const guestCatPath = path.join(dir, 'guest_catalog.yaml');
    const rawGuestCat = yaml(guestCatPath);
    const parsedGuestCat = parseWith(GuestCatalog, rawGuestCat, guestCatPath);
    const rawCats = Array.isArray((rawGuestCat as Record<string, unknown> | null)?.['categories'])
      ? ((rawGuestCat as Record<string, unknown>)['categories'] as unknown[])
      : [];
    const enrichedGuestCat = {
      ...parsedGuestCat,
      categories: parsedGuestCat.categories.map((cat, ci) => {
        const rawCat = rawCats[ci] as Record<string, unknown> | undefined;
        const rawSubs = Array.isArray(rawCat?.['subcategories']) ? (rawCat['subcategories'] as unknown[]) : [];
        return {
          ...cat,
          subcategories: cat.subcategories.map((sub, si) => {
            const sp = copySummaryPhrases(rawSubs[si]);
            return sp ? { ...sub, summaryPhrases: sp } : sub;
          }),
        };
      }),
    };
    documents.push({
      kind: 'guest_catalog',
      docId: 'guest_catalog',
      version: parsedGuestCat.version,
      body: enrichedGuestCat,
      sourcePath: relative(guestCatPath),
    });
  }

  {
    const casesPath = path.join(dir, 'cases.yaml');
    const rawCases = yaml(casesPath);
    const parsedCases = parseWith(CaseCatalog, rawCases, casesPath);
    const rawList = Array.isArray((rawCases as Record<string, unknown> | null)?.['cases'])
      ? ((rawCases as Record<string, unknown>)['cases'] as unknown[])
      : [];
    const enrichedCases = {
      ...parsedCases,
      cases: parsedCases.cases.map((entry, idx) => {
        const sp = copySummaryPhrases(rawList[idx]);
        return sp ? { ...entry, summaryPhrases: sp } : entry;
      }),
    };
    documents.push({
      kind: 'cases',
      docId: 'cases',
      version: parsedCases.version,
      body: enrichedCases,
      sourcePath: relative(casesPath),
    });
  }

  single('triage.yaml', 'triage', TriageRules);

  const routingPath = path.join(dir, 'routing.yaml');
  const rawRouting = yaml(routingPath);
  const routing = parseWith(Routing, rawRouting, routingPath);
  const routingTimezones = parseRoutingTimezoneMeta(rawRouting, routingPath);
  documents.push({
    kind: 'routing',
    docId: 'routing',
    version: routing.version,
    body: routing,
    sourcePath: relative(routingPath),
  });

  single('first_reply_templates.yaml', 'first_reply_templates', FirstReplyTemplates);
  single('service_standards.yaml', 'service_standards', ServiceStandards);
  single('service_rubric.yaml', 'service_rubric', ServiceRubric);

  // Enforce v2.1 routing invariants loudly so incomplete routing configs never seed silently.
  if (!routing.defaultQueueRef || routing.defaultQueueRef.trim().length === 0) {
    throw new Error(
      `${routingPath} must declare a non-empty defaultQueueRef (contracts v2.1).`,
    );
  }
  if (!routingTimezones.defaultTimezone) {
    throw new Error(
      `${routingPath} must declare a valid IANA defaultTimezone (contracts v2.1).`,
    );
  }

  const policyPath = path.join(dir, 'compensation_policy.yaml');
  const policy = parseWith(CompensationPolicy, yaml(policyPath), policyPath);
  if (!policy.tiers || policy.tiers.length === 0) {
    throw new Error(`${policyPath} must declare compensation tiers (contracts v2.1).`);
  }
  documents.push({
    kind: 'compensation_policy',
    docId: policy.id,
    version: policy.version,
    body: policy,
    sourcePath: relative(policyPath),
  });

  for (const filePath of listFiles(path.join(dir, 'playbooks'), ['.yaml', '.yml'])) {
    const playbook = parseWith(Playbook, yaml(filePath), filePath);
    documents.push({
      kind: 'playbook',
      docId: playbook.id,
      version: playbook.version,
      body: playbook,
      sourcePath: relative(filePath),
    });
  }

  // kb/*.yaml: { version, entries: KbEntry[] } → one document per entry.
  for (const filePath of listFiles(path.join(dir, 'kb'), ['.yaml', '.yml'])) {
    const file = yaml(filePath) as { version?: unknown; entries?: unknown } | null;
    const version = file?.version;
    const entries = file?.entries;
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || !Array.isArray(entries)) {
      throw new Error(`${filePath} must be { version: positive integer, entries: KbEntry[] }.`);
    }
    for (const entry of entries as unknown[]) {
      const kbEntry = parseWith(KbEntry, entry, filePath);
      documents.push({ kind: 'kb_entry', docId: kbEntry.id, version, body: kbEntry, sourcePath: relative(filePath) });
    }
  }

  // agents/<agentId>.md: role instructions — ALL 7 AGENT_IDS must be present and non-empty.
  const loadedAgents = new Set<string>();
  for (const filePath of listFiles(path.join(dir, 'agents'), ['.md'])) {
    const stem = path.basename(filePath, '.md');
    const agentId = parseWith(AgentId, stem, filePath);
    const markdown = readRequiredFile(filePath, hint);
    if (markdown.trim() === '') throw new Error(`${filePath} is empty.`);
    loadedAgents.add(agentId);
    documents.push({
      kind: 'agent_instructions',
      docId: agentId,
      version: 1,
      body: { agentId, markdown },
      sourcePath: relative(filePath),
    });
  }
  const missingAgents = AGENT_IDS.filter((id) => !loadedAgents.has(id));
  if (missingAgents.length > 0) {
    throw new Error(
      `knowledge/agents/ is missing required instruction files for agents: ${missingAgents.join(', ')}`,
    );
  }

  // Optional agents/<agentId>.yaml: data-driven AgentDefinition overrides (v2.1).
  for (const filePath of listFiles(path.join(dir, 'agents'), ['.yaml', '.yml'], { required: false })) {
    const def = parseWith(AgentDefinition, yaml(filePath), filePath);
    documents.push({
      kind: 'agent_definition',
      docId: def.id,
      version: 1,
      body: def,
      sourcePath: relative(filePath),
    });
  }

  const seen = new Set<string>();
  for (const doc of documents) {
    const key = `${doc.kind}/${doc.docId}@${doc.version}`;
    if (seen.has(key)) throw new Error(`Duplicate knowledge document ${key} (${doc.sourcePath}).`);
    seen.add(key);
  }
  return { documents, routing, routingTimezones };
}

/**
 * Resolves IANA timezone for every PropertyNode from fixtures + routing.yaml
 * (explicit node.timezone -> routing.propertyTimezones -> routing.cityTimezones ->
 *  parent node timezone -> child propertyTimezones for city nodes -> fixtures/routing defaultTimezone).
 * Fails loudly if a resolved timezone is not a valid IANA identifier.
 */
function resolvePropertyNodeGeo(
  orderedNodes: readonly PropertyNode[],
  routingTimezones: RoutingTimezoneMeta,
  defaultTimezone: string | null,
): Map<string, { timezone: string | null; country: string | null }> {
  const byPmsId = new Map<string, PropertyNode>(orderedNodes.map((n) => [n.pmsId, n]));
  const cityTimezones = routingTimezones.cityTimezones;
  const propertyTimezones = routingTimezones.propertyTimezones;

  // Build reverse map from city node pmsId -> timezone inferred from its child properties in routing.yaml
  // (handles localized city names such as "Wien" vs "Vienna" purely from data without hardcoding).
  const childInferredTz = new Map<string, string>();
  for (const node of orderedNodes) {
    const directPropTz = node.timezone ?? propertyTimezones[node.externalRef];
    if (!directPropTz) continue;
    let parentId = node.parentPmsId;
    while (parentId) {
      if (!childInferredTz.has(parentId)) {
        childInferredTz.set(parentId, directPropTz);
      }
      parentId = byPmsId.get(parentId)?.parentPmsId ?? null;
    }
  }

  const resolved = new Map<string, { timezone: string | null; country: string | null }>();
  for (const node of orderedNodes) {
    const parentGeo = node.parentPmsId ? resolved.get(node.parentPmsId) : undefined;
    const rawTz =
      node.timezone ??
      propertyTimezones[node.externalRef] ??
      (node.city ? cityTimezones[node.city] : undefined) ??
      parentGeo?.timezone ??
      childInferredTz.get(node.pmsId) ??
      defaultTimezone ??
      null;

    const timezone = rawTz ? parseWith(IanaTimezone, rawTz, `property_node:${node.externalRef}.timezone`) : null;
    const rawCountry = node.country ?? parentGeo?.country ?? null;
    const country = rawCountry ? rawCountry.trim().toUpperCase() : null;

    resolved.set(node.pmsId, { timezone, country });
  }
  return resolved;
}

/** Parents before children, so self-referencing foreign keys hold whatever the insert batching. */
function parentsFirst<T>(items: readonly T[], key: (item: T) => string, parent: (item: T) => string | null): T[] {
  const pending = new Map(items.map((item) => [key(item), item]));
  const ordered: T[] = [];
  const placed = new Set<string>();
  while (pending.size > 0) {
    let progressed = false;
    for (const [id, item] of pending) {
      const parentId = parent(item);
      if (parentId === null || placed.has(parentId)) {
        ordered.push(item);
        placed.add(id);
        pending.delete(id);
        progressed = true;
      }
    }
    if (!progressed) {
      throw new Error(`Unresolvable parent reference among: ${[...pending.keys()].join(', ')}`);
    }
  }
  return ordered;
}

function mustGet(map: ReadonlyMap<string, string>, key: string, what: string): string {
  const value = map.get(key);
  if (value === undefined) throw new Error(`${what} "${key}" is referenced but was not imported.`);
  return value;
}

/**
 * Generates a stable RFC-4122 v5-formatted UUID from `(organizationId, table, externalRef)`.
 * Guarantees that resetting and reseeding the local database ALWAYS reproduces the exact same
 * property, unit, reservation, staff, and service_job UUIDs so in-flight tests never break with 404.
 */
function deterministicUuid(organizationId: string, table: string, externalRef: string): string {
  const hex = createHash('sha256')
    .update(`arbio-seed-v1:${organizationId}:${table}:${externalRef}`)
    .digest('hex');
  const timeHi = `5${hex.slice(13, 16)}`;
  const clockHiByte = (Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80;
  const clockHi = clockHiByte.toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${timeHi}-${clockHi}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

const E2E_GUEST_POOL_SIZE = 60;

function e2eGuestId(index1Based: number): string {
  return `00000000-0000-4000-b000-${String(100 + index1Based).padStart(12, '0')}`;
}

function e2eGuestEmail(index1Based: number): string {
  return `guest.e2e${String(index1Based).padStart(2, '0')}@example.com`;
}

/**
 * Deterministically selects `count` distinct reservations (excluding those reserved for `guest.dev`),
 * stratified round-robin across `(city, property, language)` buckets to maximize coverage of
 * properties, cities, and guest languages for real load testing.
 */
function selectDiverseE2eReservations(
  fixtures: ArbioFixtures,
  excludedRefs: ReadonlySet<string>,
  count: number,
): ArbioFixtures['reservations'] {
  const nodeByPms = new Map(fixtures.properties.map((n) => [n.pmsId, n]));
  const unitByRef = new Map(fixtures.units.map((u) => [u.externalRef, u]));

  const resolveCityAndProp = (unitRef: string): { city: string; prop: string } => {
    const unit = unitByRef.get(unitRef);
    let cur = unit?.parentPmsId ? nodeByPms.get(unit.parentPmsId) : undefined;
    let prop = unit?.parentPmsId ?? unitRef;
    let city = 'unknown';
    while (cur) {
      if (cur.layer === 'property') prop = cur.externalRef;
      if (cur.city && city === 'unknown') city = cur.city;
      cur = cur.parentPmsId ? nodeByPms.get(cur.parentPmsId) : undefined;
    }
    return { city, prop };
  };

  const candidates = fixtures.reservations
    .filter((r) => !excludedRefs.has(r.externalRef))
    .sort((a, b) => a.externalRef.localeCompare(b.externalRef));

  const buckets = new Map<string, ArbioFixtures['reservations']>();
  for (const r of candidates) {
    const { city, prop } = resolveCityAndProp(r.unitExternalRef);
    const lang = (r.guest.preferredLanguage || 'en').toLowerCase().slice(0, 2);
    const bucketKey = `${city}|${prop}|${lang}`;
    const list = buckets.get(bucketKey) ?? [];
    list.push(r);
    buckets.set(bucketKey, list);
  }

  const bucketKeys = [...buckets.keys()].sort();
  const picked: ArbioFixtures['reservations'] = [];
  let progressed = true;
  while (picked.length < count && progressed) {
    progressed = false;
    for (const key of bucketKeys) {
      if (picked.length >= count) break;
      const list = buckets.get(key);
      const next = list?.shift();
      if (next) {
        picked.push(next);
        progressed = true;
      }
    }
  }
  return picked;
}

// ---------- Seed ----------

type Row = Record<string, unknown>;

const COUNTED_TABLES = [
  'organizations',
  'profiles',
  'property_nodes',
  'units',
  'reservations',
  'staff_members',
  'service_jobs',
  'knowledge_documents',
] as const;

async function main(): Promise<void> {
  const config = readConfig();
  assertLocalDatabase(config);

  const fixtures = loadFixtures(config);
  const { documents: knowledge, routingTimezones } = loadKnowledge(config);

  const orderedProperties = parentsFirst(
    fixtures.properties,
    (node) => node.pmsId,
    (node) => node.parentPmsId,
  );
  const orgDefaultTimezone = fixtures.source.defaultTimezone ?? routingTimezones.defaultTimezone ?? null;
  const orgDefaultCountry = fixtures.source.defaultCountry ?? null;
  const orgCasePrefix = fixtures.source.caseReferencePrefix ?? null;
  const propertyGeo = resolvePropertyNodeGeo(orderedProperties, routingTimezones, orgDefaultTimezone);

  // One connection: the whole seed is a single transaction.
  const sql = postgres(config.databaseUrl, { max: 1, onnotice: () => undefined });
  const json = (value: unknown) => sql.json(value as postgres.JSONValue);
  const textArray = (values: readonly string[]) => sql.array([...values], 25);
  // postgres.js identifier / multi-row helpers, typed loosely: rows are built dynamically here.
  const dyn = sql as unknown as (...args: unknown[]) => postgres.PendingQuery<postgres.Row[]>;

  const upsert = async (table: string, rows: Row[], conflict: string[]): Promise<void> => {
    const first = rows[0];
    if (first === undefined) return;
    const columns = Object.keys(first);
    // Column names are constants of this file, never input.
    // Never overwrite primary key `id` on conflict so existing FKs remain intact across reseeds.
    const assignments = columns
      .filter((column) => column !== 'id' && !conflict.includes(column))
      .map((column) => `"${column}" = excluded."${column}"`)
      .join(', ');
    // Chunked so a large fixture never exceeds the bind-parameter limit.
    const chunkSize = Math.max(1, Math.floor(10_000 / columns.length));
    for (let start = 0; start < rows.length; start += chunkSize) {
      const chunk = rows.slice(start, start + chunkSize);
      await sql`
        insert into ${dyn(table)} ${dyn(chunk, ...columns)}
        on conflict (${dyn(conflict)}) do update set ${sql.unsafe(assignments)}
      `;
    }
  };

  try {
    await sql`begin`;

    const organizations = await sql<{ id: string }[]>`
      select id from public.organizations where slug = ${config.organizationSlug}
    `;
    const organization = organizations[0];
    if (organization === undefined) {
      throw new Error(
        `Organization "${config.organizationSlug}" does not exist. Run \`supabase db reset\` first (supabase/seed.sql creates it).`,
      );
    }
    const organizationId = organization.id;

    await sql`
      update public.organizations
         set external_ref = ${fixtures.source.organisationId},
             default_timezone = coalesce(${orgDefaultTimezone}, default_timezone),
             default_country = coalesce(${orgDefaultCountry}, default_country),
             case_reference_prefix = coalesce(${orgCasePrefix}, case_reference_prefix)
       where id = ${organizationId}
    `;

    // Property hierarchy (city → property → building) with deterministic UUIDs & resolved IANA timezone/country.
    await upsert(
      'property_nodes',
      orderedProperties.map((node) => {
        const geo = propertyGeo.get(node.pmsId);
        return {
          id: deterministicUuid(organizationId, 'property_nodes', node.externalRef),
          organization_id: organizationId,
          external_ref: node.externalRef,
          layer: node.layer,
          pms_id: node.pmsId,
          parent_pms_id: node.parentPmsId,
          name: node.name,
          city: node.city,
          country: geo?.country ?? node.country,
          timezone: geo?.timezone ?? null,
          full_address: node.fullAddress,
          operational_notes: node.operationalNotes,
        };
      }),
      ['organization_id', 'external_ref'],
    );

    await upsert(
      'units',
      fixtures.units.map((unit) => {
        const parentGeo = unit.parentPmsId ? propertyGeo.get(unit.parentPmsId) : undefined;
        const unitTz = unit.timezone ?? parentGeo?.timezone ?? orgDefaultTimezone;
        const unitCountry = unit.country ?? parentGeo?.country ?? orgDefaultCountry;
        return {
          id: deterministicUuid(organizationId, 'units', unit.externalRef),
          organization_id: organizationId,
          external_ref: unit.externalRef,
          pms_id: unit.pmsId,
          parent_pms_id: unit.parentPmsId,
          listing_ref: unit.listingRef,
          sku: unit.sku,
          name: unit.name,
          unit_type: unit.unitType,
          floor: unit.floor,
          location_in_building: unit.locationInBuilding,
          max_occupancy: unit.maxOccupancy,
          max_pets_allowed: unit.maxPetsAllowed,
          technical: json(unit.technical),
          wifi: unit.wifi === null ? null : json(unit.wifi),
          operational_notes: unit.operationalNotes,
          check_in_steps: json(unit.checkInSteps),
          timezone: unitTz,
          country: unitCountry,
        };
      }),
      ['organization_id', 'external_ref'],
    );

    const unitRows = await sql<{ id: string; external_ref: string }[]>`
      select id, external_ref from public.units where organization_id = ${organizationId}
    `;
    const unitIds = new Map(unitRows.map((row) => [row.external_ref, row.id]));

    // customer_user_id is not part of the upsert: re-seeding never unlinks an account.
    // Deterministic `id` ensures a db reset + reseed preserves identical reservation UUIDs.
    await upsert(
      'reservations',
      fixtures.reservations.map((reservation) => ({
        id: deterministicUuid(organizationId, 'reservations', reservation.externalRef),
        organization_id: organizationId,
        external_ref: reservation.externalRef,
        unit_id: mustGet(unitIds, reservation.unitExternalRef, 'Unit'),
        channel_name: reservation.channelName,
        channel_reservation_id: reservation.channelReservationId,
        listing_name: reservation.listingName,
        lifecycle_state: reservation.lifecycleState,
        payment_state: reservation.paymentState,
        arrival_date: reservation.arrivalDate,
        departure_date: reservation.departureDate,
        check_in_time: reservation.checkInTime,
        check_out_time: reservation.checkOutTime,
        total_price_minor: reservation.totalPrice.amountMinor,
        total_price_currency: reservation.totalPrice.currency,
        total_paid_minor: reservation.totalPaid.amountMinor,
        total_paid_currency: reservation.totalPaid.currency,
        guest: json(reservation.guest),
        guest_notes: reservation.guestNotes,
        cancellation_policy: reservation.cancellationPolicy,
      })),
      ['organization_id', 'external_ref'],
    );

    const reservationRows = await sql<{ id: string; external_ref: string }[]>`
      select id, external_ref from public.reservations where organization_id = ${organizationId}
    `;
    const reservationIds = new Map(reservationRows.map((row) => [row.external_ref, row.id]));

    await upsert(
      'staff_members',
      parentsFirst(
        fixtures.people,
        (person) => person.externalRef,
        (person) => person.parentExternalRef,
      ).map((person) => ({
        id: deterministicUuid(organizationId, 'staff_members', person.externalRef),
        organization_id: organizationId,
        external_ref: person.externalRef,
        type: person.type,
        name: person.name,
        description: person.description,
        parent_external_ref: person.parentExternalRef,
        languages: textArray(person.languages),
        city: person.city,
        availability: person.availability,
        contacts: json(person.contacts),
        active: person.active,
      })),
      ['organization_id', 'external_ref'],
    );

    await upsert(
      'service_jobs',
      fixtures.jobs.map((job) => ({
        id: deterministicUuid(organizationId, 'service_jobs', job.externalRef),
        organization_id: organizationId,
        external_ref: job.externalRef,
        unit_id: mustGet(unitIds, job.unitExternalRef, 'Unit'),
        reservation_id:
          job.reservationExternalRef === null
            ? null
            : mustGet(reservationIds, job.reservationExternalRef, 'Reservation'),
        name: job.name,
        department: job.department,
        status: job.status,
        scheduled_date: job.scheduledDate,
        scheduled_time: job.scheduledTime,
        finished_at: job.finishedAt,
        assignees: textArray(job.assignees),
        notes: job.notes,
      })),
      ['organization_id', 'external_ref'],
    );

    await upsert(
      'knowledge_documents',
      knowledge.map((doc) => ({
        organization_id: organizationId,
        kind: doc.kind,
        doc_id: doc.docId,
        version: doc.version,
        body: json(doc.body),
        source_path: doc.sourcePath,
      })),
      ['organization_id', 'kind', 'doc_id', 'version'],
    );

    // Link the seeded guest account to the demo reservations.
    const guests = await sql<{ id: string }[]>`
      select p.id
        from public.profiles p
        join auth.users u on u.id = p.id
       where p.org_id = ${organizationId}
         and p.role = 'guest'
         and u.email = ${config.guestEmail}
    `;
    const guest = guests[0];
    if (guest === undefined || guests.length !== 1) {
      throw new Error(
        `Expected exactly one guest account "${config.guestEmail}" in organization "${config.organizationSlug}", found ${guests.length}.`,
      );
    }
    if (config.guestReservationRefs.length === 0) {
      throw new Error('SEED_GUEST_RESERVATIONS is empty: the guest account needs at least one reservation.');
    }
    for (const ref of config.guestReservationRefs) {
      mustGet(reservationIds, ref, 'Guest reservation');
    }
    await sql`
      update public.reservations
         set customer_user_id = ${guest.id}
       where organization_id = ${organizationId}
         and external_ref in ${sql(config.guestReservationRefs)}
         and customer_user_id is distinct from ${guest.id}
    `;

    // Local/dev only: seed 60 distinct E2E load-testing guest accounts (`guest.e2e01`..`guest.e2e60`),
    // each linked to ONE distinct real dataset reservation spanning properties, cities, and languages.
    const e2eReservations = selectDiverseE2eReservations(
      fixtures,
      new Set(config.guestReservationRefs),
      E2E_GUEST_POOL_SIZE,
    );
    let e2eLinkedCount = 0;
    for (let i = 0; i < e2eReservations.length; i += 1) {
      const rsv = e2eReservations[i]!;
      const idx = i + 1;
      const userId = e2eGuestId(idx);
      const email = e2eGuestEmail(idx);
      const displayName = `E2E Guest ${String(idx).padStart(2, '0')}`;
      const rawLocale = (rsv.guest.preferredLanguage || 'en').toLowerCase().slice(0, 2);
      // public.profiles.locale CHECK constraint allows ('en', 'es', 'de'); guest.preferredLanguage keeps full dataset language.
      const locale = rawLocale === 'de' || rawLocale === 'es' ? rawLocale : 'en';

      await sql`
        insert into auth.users (
          instance_id, id, aud, role, email, encrypted_password,
          email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
          created_at, updated_at,
          confirmation_token, recovery_token, email_change_token_new, email_change,
          email_change_token_current, phone_change, phone_change_token, reauthentication_token
        )
        values (
          '00000000-0000-0000-0000-000000000000',
          ${userId}::uuid,
          'authenticated',
          'authenticated',
          ${email},
          '',
          now(),
          '{"provider":"email","providers":["email"]}'::jsonb,
          ${json({ display_name: displayName })},
          now(),
          now(),
          '', '', '', '',
          '', '', '', ''
        )
        on conflict do nothing
      `;
      await sql`
        insert into auth.identities (
          provider_id, user_id, identity_data, provider,
          last_sign_in_at, created_at, updated_at
        )
        values (
          ${userId},
          ${userId}::uuid,
          ${json({ sub: userId, email, email_verified: true })},
          'email',
          now(), now(), now()
        )
        on conflict (provider_id, provider) do nothing
      `;
      await sql`
        insert into public.profiles (id, org_id, role, display_name, locale)
        values (${userId}::uuid, ${organizationId}::uuid, 'guest', ${displayName}, ${locale})
        on conflict (id) do update set locale = excluded.locale
      `;
      await sql`
        update public.reservations
           set customer_user_id = ${userId}::uuid
         where organization_id = ${organizationId}::uuid
           and external_ref = ${rsv.externalRef}
           and customer_user_id is distinct from ${userId}::uuid
      `;
      e2eLinkedCount += 1;
    }

    await sql`commit`;

    // Report.
    const counts: Record<string, number> = {};
    for (const table of COUNTED_TABLES) {
      const result = await sql<{ n: number }[]>`select count(*)::int as n from ${sql(table)}`;
      counts[table] = result[0]?.n ?? 0;
    }
    const byKind = await sql<{ kind: string; n: number }[]>`
      select kind, count(*)::int as n from public.knowledge_documents group by kind order by kind
    `;
    const propZones = await sql<{ layer: string; name: string; country: string | null; timezone: string | null }[]>`
      select layer, name, country, timezone
        from public.property_nodes
       where organization_id = ${organizationId}
       order by layer, name
    `;
    const linked = await sql<{ external_ref: string; lifecycle_state: string; listing_name: string }[]>`
      select external_ref, lifecycle_state, listing_name
        from public.reservations
       where customer_user_id = ${guest.id}
       order by external_ref
    `;

    console.log(`Seeded organization "${config.organizationSlug}" from`);
    console.log(`  fixtures:  ${config.fixturesPath} (dataset commit ${fixtures.source.commit.slice(0, 7)})`);
    console.log(`  knowledge: ${config.knowledgeDir}`);
    console.table(counts);
    console.table(Object.fromEntries(byKind.map((row) => [`knowledge_documents.${row.kind}`, row.n])));
    console.log('Property nodes (country / timezone):');
    for (const row of propZones) {
      console.log(`  ${row.layer.padEnd(9)} ${row.name.padEnd(28)} ${(row.country ?? '--').padEnd(4)} ${row.timezone ?? 'null'}`);
    }
    console.log(`Guest ${config.guestEmail} is linked to:`);
    for (const row of linked) {
      console.log(`  ${row.external_ref}  ${row.lifecycle_state.padEnd(12)} ${row.listing_name}`);
    }
    console.log(`E2E guest pool: ${e2eLinkedCount} accounts (guest.e2e01..guest.e2e${String(e2eLinkedCount).padStart(2, '0')}@example.com) linked to distinct reservations.`);
  } catch (error) {
    await sql`rollback`.catch(() => undefined);
    throw error;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error: unknown) => {
  console.error(`\nSeed failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
