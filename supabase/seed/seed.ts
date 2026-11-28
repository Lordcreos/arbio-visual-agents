/**
 * Domain seed (WP-B2). Loads into the local Supabase database:
 *   - the Arbio importer output (`ArbioFixtures`): property hierarchy, units, reservations,
 *     people and cleaning/repair jobs;
 *   - knowledge/*.yaml (schemas of @arbio/contracts) and knowledge/agents/*.md as
 *     `knowledge_documents`;
 *   - the link between the seeded guest account and the demo reservations.
 *
 * Everything is validated with the contract schemas BEFORE the first write and written in one
 * transaction. It is idempotent: rows are upserted by (organization, external ref).
 * It fails loudly when configuration or an input file is missing; there is no fallback data.
 *
 * Run it after `supabase db reset` (which creates the organization and the accounts):
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:56322/postgres node seed.ts
 * Requires Node >= 24 (runs TypeScript natively) and `pnpm --filter @arbio/contracts build`.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { parse as parseYaml } from 'yaml';
import {
  AGENT_IDS,
  AgentId,
  ArbioFixtures,
  CaseCatalog,
  CompensationPolicy,
  GuestCatalog,
  KbEntry,
  Playbook,
  Routing,
  TriageRules,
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

type KnowledgeKind =
  | 'guest_catalog'
  | 'cases'
  | 'triage'
  | 'routing'
  | 'playbook'
  | 'compensation_policy'
  | 'kb_entry'
  | 'agent_instructions';

interface KnowledgeDocument {
  kind: KnowledgeKind;
  docId: string;
  version: number;
  body: unknown;
  sourcePath: string;
}

function listFiles(dir: string, extensions: readonly string[]): string[] {
  if (!existsSync(dir)) {
    throw new Error(`Required knowledge directory not found: ${dir}`);
  }
  const files = readdirSync(dir)
    .filter((entry) => extensions.some((ext) => entry.endsWith(ext)))
    .sort();
  if (files.length === 0) {
    throw new Error(`Knowledge directory ${dir} has no ${extensions.join(' / ')} files.`);
  }
  return files.map((entry) => path.join(dir, entry));
}

function loadKnowledge(config: SeedConfig): KnowledgeDocument[] {
  const dir = config.knowledgeDir;
  const hint = 'Set ARBIO_KNOWLEDGE_DIR to the knowledge/ directory (owned by track/ops-logic).';
  const relative = (filePath: string) => path.relative(dir, filePath);
  const yaml = (filePath: string): unknown => parseYaml(readRequiredFile(filePath, hint));
  const documents: KnowledgeDocument[] = [];

  const single = <T extends { version: number }>(file: string, kind: KnowledgeKind, schema: Schema<T>) => {
    const filePath = path.join(dir, file);
    const body = parseWith(schema, yaml(filePath), filePath);
    documents.push({ kind, docId: kind, version: body.version, body, sourcePath: relative(filePath) });
  };
  single('guest_catalog.yaml', 'guest_catalog', GuestCatalog);
  single('cases.yaml', 'cases', CaseCatalog);
  single('triage.yaml', 'triage', TriageRules);
  single('routing.yaml', 'routing', Routing);

  const policyPath = path.join(dir, 'compensation_policy.yaml');
  const policy = parseWith(CompensationPolicy, yaml(policyPath), policyPath);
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

  // agents/<agentId>.md: role instructions for each agent present in knowledge/agents/.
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
    console.warn(
      `Warning: knowledge/agents/ is missing instruction files for contracts v2 agents: ${missingAgents.join(', ')}`,
    );
  }

  const seen = new Set<string>();
  for (const doc of documents) {
    const key = `${doc.kind}/${doc.docId}@${doc.version}`;
    if (seen.has(key)) throw new Error(`Duplicate knowledge document ${key} (${doc.sourcePath}).`);
    seen.add(key);
  }
  return documents;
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
  const knowledge = loadKnowledge(config);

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
    const assignments = columns
      .filter((column) => !conflict.includes(column))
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
         set external_ref = ${fixtures.source.organisationId}
       where id = ${organizationId}
         and external_ref is distinct from ${fixtures.source.organisationId}
    `;

    // Property hierarchy (city → property → building).
    await upsert(
      'property_nodes',
      parentsFirst(
        fixtures.properties,
        (node) => node.pmsId,
        (node) => node.parentPmsId,
      ).map((node) => ({
        organization_id: organizationId,
        external_ref: node.externalRef,
        layer: node.layer,
        pms_id: node.pmsId,
        parent_pms_id: node.parentPmsId,
        name: node.name,
        city: node.city,
        country: node.country,
        full_address: node.fullAddress,
        operational_notes: node.operationalNotes,
      })),
      ['organization_id', 'external_ref'],
    );

    await upsert(
      'units',
      fixtures.units.map((unit) => ({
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
      })),
      ['organization_id', 'external_ref'],
    );

    const unitRows = await sql<{ id: string; external_ref: string }[]>`
      select id, external_ref from public.units where organization_id = ${organizationId}
    `;
    const unitIds = new Map(unitRows.map((row) => [row.external_ref, row.id]));

    // customer_user_id is not part of the upsert: re-seeding never unlinks an account.
    await upsert(
      'reservations',
      fixtures.reservations.map((reservation) => ({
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
    console.log(`Guest ${config.guestEmail} is linked to:`);
    for (const row of linked) {
      console.log(`  ${row.external_ref}  ${row.lifecycle_state.padEnd(12)} ${row.listing_name}`);
    }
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
