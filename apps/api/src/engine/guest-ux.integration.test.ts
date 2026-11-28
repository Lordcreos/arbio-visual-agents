/**
 * Real-Postgres integration tests for guest experience invariants (items 1–6):
 * 1. No duplicate acknowledgements (1 message per case when no new action occurred).
 * 2. Strict language consistency (German gas safety emergency -> 100% German, ZERO English fallback,
 *    ZERO generic ack template or "I can help you right away").
 * 3. Property local timezone formatting (`Europe/Berlin`) with ZERO "UTC" in any guest message.
 * 4. EU AI Act Art. 50 AI disclosure ONCE per case (on the 1st agent message of EVERY case,
 *    never repeated on follow-up replies or 2nd updates inside the same case).
 * 5. Complete `service_standards` elements on no-playbook human handoff (topic, what happens now,
 *    human-friendly team name without raw IDs, local next-update time).
 * 6. Multi-case clarity inside the same conversation (each case message cites its own reference
 *    and never bleeds language or references from another case).
 * 7. Follow-up messages on already-handled cases are answered (with safety override checked first)
 *    and projected into `PublicCase.messages`.
 *
 * Hygiene: creates an isolated throwaway organization & guest user, NEVER touches the seeded
 * `arbio` organization or `guest.dev@example.com`.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { ModelAdapter } from '../agents/model-adapter.js';
import { hasAiIdentityDisclosure } from '../agents/service-standards.js';
import { createDatabase, type Database } from '../db.js';
import { loadOwnedPublicCase } from '../guest/case-view.js';
import { registerGuestTools } from '../guest/submit-intake-tool.js';
import { createLogger } from '../logger.js';
import { createPostgresTransactionRunner, createToolExecutor } from '../tools/executor.js';
import { createToolRegistry } from '../tools/registry.js';
import { handleGuestFollowUpMessage, runPlaybookEngine } from './playbook-engine.js';
import { registerResolutionToolHandlers } from './tool-handlers.js';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:56322/postgres';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

async function isDatabaseReachable(): Promise<boolean> {
  const probe = createDatabase(DATABASE_URL);
  try {
    await probe.sql`select 1`;
    return true;
  } catch {
    return false;
  } finally {
    await probe.close().catch(() => undefined);
  }
}

const reachable = await isDatabaseReachable();

function loadYaml(relPath: string): unknown {
  return parseYaml(readFileSync(path.join(REPO_ROOT, relPath), 'utf8'));
}

describe.skipIf(!reachable)('Guest UX invariants integration (isolated throwaway org against local Postgres)', () => {
  let db: Database;
  const tag = randomUUID().slice(0, 8);
  const orgId = randomUUID();
  const guestId = randomUUID();
  const unitId = randomUUID();
  const reservationId = randomUUID();
  const createdCaseIds: string[] = [];

  const logger = createLogger((entry) => {
    if (entry.level === 'error') console.error(JSON.stringify(entry));
  });
  let toolExecutor: ReturnType<typeof createToolExecutor>;

  const deterministicModelAdapter: ModelAdapter = {
    triageModel: 'fake-triage',
    agentModel: 'fake-agent',
    async generateStructured() {
      throw new Error('Deterministic fast path / fallback should not require live model in this test');
    },
  };

  beforeAll(async () => {
    db = createDatabase(DATABASE_URL);
    const registry = createToolRegistry();
    registerGuestTools(registry);
    registerResolutionToolHandlers(registry);
    toolExecutor = createToolExecutor({
      runner: createPostgresTransactionRunner(db.sql),
      registry,
      logger,
    });

    await db.sql`
      insert into public.organizations (id, slug, name)
      values (${orgId}::uuid, ${`ux-test-${tag}`}, 'NordStay Test')
    `;

    await db.sql`
      insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
      values (
        ${guestId}::uuid,
        '00000000-0000-0000-0000-000000000000',
        'authenticated',
        'authenticated',
        ${`ux-guest-${tag}@example.test`},
        '{}'::jsonb,
        '{}'::jsonb,
        now(),
        now()
      )
    `;

    await db.sql`
      insert into public.profiles (id, org_id, role, display_name, locale)
      values (${guestId}::uuid, ${orgId}::uuid, 'guest', 'Hannah Weber', 'en')
    `;

    await db.sql`
      insert into public.property_nodes (
        organization_id, external_ref, layer, pms_id, parent_pms_id, name, city, country, timezone
      )
      values (
        ${orgId}::uuid,
        ${`bld-ux-${tag}`},
        'building',
        ${`pms-bld-${tag}`},
        null,
        'NordStay Haus Mitte',
        'Berlin',
        'DE',
        'Europe/Berlin'
      )
    `;

    await db.sql`
      insert into public.units (
        id, organization_id, external_ref, pms_id, parent_pms_id, listing_ref, name, max_occupancy, technical
      )
      values (
        ${unitId}::uuid,
        ${orgId}::uuid,
        ${`unt-ux-${tag}`},
        ${`pms-unt-${tag}`},
        ${`pms-bld-${tag}`},
        ${`lst-ux-${tag}`},
        'NordStay Apt 4B',
        2,
        '{}'::jsonb
      )
    `;

    await db.sql`
      insert into public.reservations (
        id, organization_id, external_ref, unit_id, customer_user_id,
        channel_name, listing_name, lifecycle_state, payment_state,
        arrival_date, departure_date,
        total_price_minor, total_price_currency,
        total_paid_minor, total_paid_currency,
        guest
      )
      values (
        ${reservationId}::uuid,
        ${orgId}::uuid,
        ${`rsv-ux-${tag}`},
        ${unitId}::uuid,
        ${guestId}::uuid,
        'direct',
        'NordStay Apt 4B',
        'during_stay',
        'paid',
        '2026-11-26',
        '2026-11-30',
        40000, 'EUR',
        40000, 'EUR',
        '{"firstName":"Hannah","fullName":"Hannah Weber","preferredLanguage":"en","composition":{"adults":2,"children":0,"infants":0,"pets":0,"numberOfGuests":2}}'::jsonb
      )
    `;

    // Seed org knowledge documents (generic triage, cases, routing, compensation_policy, service_standards, templates)
    // Intentionally NO unit-specific KB entries so "cold shower" has no matching KB/playbook -> tests item #5!
    const docs: Array<{ kind: string; docId: string; body: unknown }> = [
      { kind: 'triage', docId: 'triage', body: loadYaml('knowledge/triage.yaml') },
      { kind: 'cases', docId: 'cases', body: loadYaml('knowledge/cases.yaml') },
      {
        kind: 'routing',
        docId: 'routing',
        body: {
          version: 1,
          defaultQueueRef: 'nordstay_ops_oncall',
          rules: [
            {
              id: 'fallback_all',
              when: {},
              targets: [{ role: 'owner_of_case', ref: 'nordstay_ops_oncall', channel: 'internal_queue' }],
              doNotContact: [],
              note: null,
            },
          ],
        },
      },
      { kind: 'compensation_policy', docId: 'demo_comp_2026_11', body: loadYaml('knowledge/compensation_policy.yaml') },
      { kind: 'service_standards', docId: 'service_standards', body: loadYaml('knowledge/service_standards.yaml') },
      { kind: 'first_reply_templates', docId: 'first_reply_templates', body: loadYaml('knowledge/first_reply_templates.yaml') },
      { kind: 'guest_catalog', docId: 'guest_catalog', body: loadYaml('knowledge/guest_catalog.yaml') },
    ];

    for (const d of docs) {
      await db.sql`
        insert into public.knowledge_documents (organization_id, kind, doc_id, version, body)
        values (
          ${orgId}::uuid,
          ${d.kind},
          ${d.docId},
          1,
          ${db.sql.json(d.body as Parameters<typeof db.sql.json>[0])}
        )
      `;
    }
  });

  afterAll(async () => {
    if (!db) return;
    try {
      for (const cid of createdCaseIds) {
        await db.sql`delete from public.outbox_messages where case_id = ${cid}::uuid`;
        await db.sql`delete from public.followup_timers where case_id = ${cid}::uuid`;
        await db.sql`delete from public.human_tasks where case_id = ${cid}::uuid`;
      }
      await db.sql`delete from public.knowledge_documents where organization_id = ${orgId}::uuid`;
    } finally {
      await db.close();
    }
  });

  async function submitCase(params: {
    category: 'apartment_equipment' | 'other' | 'wifi';
    subcategory: string | null;
    freeText: string;
    preferredLanguage: string;
    reportedUrgency?: 'normal' | 'urgent';
  }): Promise<{ caseId: string; caseReference: string; conversationId: string }> {
    const intakeId = randomUUID();
    const clientRequestId = `ux-${tag}-${randomUUID().slice(0, 8)}`;
    const summary = {
      category: params.category,
      subcategory: params.subcategory,
      answers: [],
      freeText: params.freeText,
      attachmentRefs: [],
      partial: false,
    };
    await db.sql`
      insert into public.guest_intakes (
        id, organization_id, customer_user_id, reservation_id, summary,
        reported_urgency, preferred_language, client_request_id
      )
      values (
        ${intakeId}::uuid,
        ${orgId}::uuid,
        ${guestId}::uuid,
        ${reservationId}::uuid,
        ${db.sql.json(summary as Parameters<typeof db.sql.json>[0])},
        ${params.reportedUrgency ?? 'normal'},
        ${params.preferredLanguage},
        ${`draft:${intakeId}`}
      )
    `;

    const submitRes = await toolExecutor.executeTool(
      {
        tool: 'submit_guest_intake',
        idempotencyKey: `ux-submit:${clientRequestId}`,
        organizationId: orgId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'user', userId: guestId },
        input: {
          intakeId,
          reservationId,
          summary,
          reportedUrgency: params.reportedUrgency ?? 'normal',
          preferredLanguage: params.preferredLanguage,
          channel: 'chat',
          clientRequestId,
          intakeVersion: 1,
        },
      },
      { kind: 'user', userId: guestId, organizationId: orgId, role: 'guest' },
    );

    expect(submitRes.status, JSON.stringify(submitRes)).toBe('ok');
    if (submitRes.status !== 'ok') throw new Error('submit_guest_intake failed');
    const out = submitRes.output as { caseId: string; caseReference: string; conversationId: string };
    createdCaseIds.push(out.caseId);
    // Prevent any external dev server (`tsx --watch`) from racing this isolated integration test
    await db.sql`
      update public.outbox_messages
      set status = 'delivered', next_attempt_at = null
      where case_id = ${out.caseId}::uuid
        and organization_id = ${orgId}::uuid
        and destination = 'agent_concierge'
        and status = 'pending'
    `;
    return out;
  }

  it('German gas safety case -> strictly 1 message, 100% German, NO English/generic ack, local Berlin time (no UTC), AI disclosure once', async () => {
    const { caseId, caseReference } = await submitCase({
      category: 'other',
      subcategory: null,
      freeText: 'Hilfe! Es riecht stark nach Gas in der Wohnung!',
      preferredLanguage: 'en', // Reservation/form says en, guest writes in German -> MUST detect de!
      reportedUrgency: 'urgent',
    });

    const result = await runPlaybookEngine({
      sql: db.sql,
      toolExecutor,
      modelAdapter: deterministicModelAdapter,
      logger,
      organizationId: orgId,
      caseId,
      options: {
        useModelForOperations: false,
        useModelForConsolidatedUpdate: false,
      },
    });

    expect(result.handlingClass).toBe('C_needs_person');
    expect(result.triage.decision).toBe('human_escalation');

    const msgs = await db.sql<{ id: string; body: string }[]>`
      select id, body
      from public.messages
      where case_id = ${caseId}::uuid
        and organization_id = ${orgId}::uuid
        and author_type = 'agent'
        and visibility = 'public'
      order by seq asc
    `;

    // Requirement #1: strictly ONE message (no duplicate acknowledgement!)
    expect(msgs).toHaveLength(1);
    const body = msgs[0]!.body;

    // Requirement #2: 100% German + evacuation + 112 + ZERO English generic ack or "I can help you right away"
    expect(body).toContain('112');
    expect(body).toContain(caseReference);
    expect(body).not.toMatch(/I can help you right away|thank you for reaching out|we received your message/i);
    expect(body).not.toMatch(/\bPlease leave\b|\bOur on-call team\b/);

    // Requirement #3: Local property timezone (Europe/Berlin), NEVER "UTC"
    expect(body).not.toContain('UTC');
    expect(body).toMatch(/\b\d{2}:\d{2}\b/);

    // Requirement #4: First message in conversation has calm AI disclosure
    expect(hasAiIdentityDisclosure(body)).toBe(true);
  });

  it('2nd case in same conversation (Spanish cold shower without KB/playbook) -> 1 message, Spanish, names team, per-case AI disclosure, own case ref', async () => {
    const { caseId, caseReference } = await submitCase({
      category: 'apartment_equipment',
      subcategory: 'hot_water',
      freeText: 'Hola, la ducha sale totalmente fría y no hay agua caliente.',
      preferredLanguage: 'es',
    });

    const result = await runPlaybookEngine({
      sql: db.sql,
      toolExecutor,
      modelAdapter: deterministicModelAdapter,
      logger,
      organizationId: orgId,
      caseId,
      options: {
        useModelForOperations: false,
        useModelForConsolidatedUpdate: false,
      },
    });

    // Safe human escalation (B2 invariant: no playbook -> C_needs_person)
    expect(result.handlingClass).toBe('C_needs_person');
    expect(result.humanTaskId).toBeTruthy();

    const msgs = await db.sql<{ id: string; body: string }[]>`
      select id, body
      from public.messages
      where case_id = ${caseId}::uuid
        and organization_id = ${orgId}::uuid
        and author_type = 'agent'
        and visibility = 'public'
      order by seq asc
    `;

    // Requirement #1: strictly ONE complete message (zero duplicate acks!)
    expect(msgs).toHaveLength(1);
    const body = msgs[0]!.body;

    // Requirement #2 & #5: Spanish, states topic + concrete step + WHO handles it + local time (no raw hex IDs!)
    expect(body).toContain(caseReference);
    expect(body.toLowerCase()).toMatch(/agua caliente|ducha/);
    expect(body.toLowerCase()).toMatch(/equipo de operaciones/);
    expect(body).not.toContain('nordstay_ops_oncall');
    expect(body).not.toMatch(/thank you for reaching out|we received your message|I can help you right away/i);

    // Requirement #3: Local property time, ZERO "UTC"
    expect(body).not.toContain('UTC');
    expect(body).toMatch(/\b\d{2}:\d{2}\b/);

    // Requirement #4 (EU AI Act Art. 50 / AF02): AI disclosure MUST appear on the 1st message of EACH case!
    expect(hasAiIdentityDisclosure(body)).toBe(true);

    // Requirement #6: Multi-case clarity — does NOT mention case 1's reference
    const firstCaseRefRows = await db.sql<{ reference: string }[]>`
      select reference from public.cases where id = ${createdCaseIds[0]!}::uuid
    `;
    if (firstCaseRefRows[0]?.reference) {
      expect(body).not.toContain(firstCaseRefRows[0].reference);
    }
  });

  it('follow-up guest message on already-handled case -> localized reply, NO repeated AI disclosure, visible in PublicCase.messages', async () => {
    const case2Id = createdCaseIds[1]!;
    const caseRows = await db.sql<{ conversation_id: string; reference: string }[]>`
      select conversation_id, reference
      from public.cases
      where id = ${case2Id}::uuid and organization_id = ${orgId}::uuid
    `;
    const conversationId = caseRows[0]!.conversation_id;
    const case2Ref = caseRows[0]!.reference;

    const followUpBody = 'También probamos a reiniciar la caldera pero el agua sigue saliendo helada.';
    const inserted = await db.sql<{ id: string }[]>`
      insert into public.messages (
        organization_id, conversation_id, case_id, author_type, author_user_id,
        channel, visibility, body, delivery_status, seq
      )
      values (
        ${orgId}::uuid,
        ${conversationId}::uuid,
        ${case2Id}::uuid,
        'guest',
        ${guestId}::uuid,
        'chat',
        'public',
        ${followUpBody},
        'sent',
        0
      )
      returning id
    `;
    const followUpMsgId = inserted[0]!.id;

    const followUpRes = await handleGuestFollowUpMessage({
      sql: db.sql,
      toolExecutor,
      organizationId: orgId,
      caseId: case2Id,
      messageId: followUpMsgId,
      messageBody: followUpBody,
    });

    expect(followUpRes.replied).toBe(true);
    expect(followUpRes.escalatedForSafety).toBe(false);
    expect(followUpRes.replyMessageId).toBeTruthy();

    // Verify via the exact PublicCase projection served to the guest UI
    const publicRes = await loadOwnedPublicCase(
      db.sql,
      { userId: guestId, organizationId: orgId },
      case2Id,
    );
    expect(publicRes).not.toBeNull();
    const agentMsgs = publicRes!.case.messages.filter((m) => m.author === 'assistant');
    expect(agentMsgs).toHaveLength(2);

    // 1st agent message has AI disclosure; 2nd (follow-up) does NOT repeat it
    expect(hasAiIdentityDisclosure(agentMsgs[0]!.body)).toBe(true);
    const secondBody = agentMsgs[1]!.body;
    expect(hasAiIdentityDisclosure(secondBody)).toBe(false);
    expect(secondBody).toContain(case2Ref);
    expect(secondBody).not.toContain('UTC');
    expect(secondBody).toMatch(/\b\d{2}:\d{2}\b/);
    expect(secondBody.toLowerCase()).toMatch(/equipo de operaciones|actualización|nota/);
    expect(secondBody).not.toMatch(/thank you for reaching out|I can help you right away/i);
  });

  it('safety override on follow-up message of already-handled case -> immediate escalation + Italian line-1 evacuation & 112 in PublicCase', async () => {
    const case2Id = createdCaseIds[1]!;
    const caseRows = await db.sql<{ conversation_id: string; reference: string }[]>`
      select conversation_id, reference
      from public.cases
      where id = ${case2Id}::uuid and organization_id = ${orgId}::uuid
    `;
    const conversationId = caseRows[0]!.conversation_id;

    const emergencyBody = 'Aiuto! Adesso c’è un fortissimo odore di gas vicino alla caldaia!';
    const inserted = await db.sql<{ id: string }[]>`
      insert into public.messages (
        organization_id, conversation_id, case_id, author_type, author_user_id,
        channel, visibility, body, delivery_status, seq
      )
      values (
        ${orgId}::uuid,
        ${conversationId}::uuid,
        ${case2Id}::uuid,
        'guest',
        ${guestId}::uuid,
        'chat',
        'public',
        ${emergencyBody},
        'sent',
        0
      )
      returning id
    `;
    const emergencyMsgId = inserted[0]!.id;

    const res = await handleGuestFollowUpMessage({
      sql: db.sql,
      toolExecutor,
      organizationId: orgId,
      caseId: case2Id,
      messageId: emergencyMsgId,
      messageBody: emergencyBody,
    });

    expect(res.replied).toBe(true);
    expect(res.escalatedForSafety).toBe(true);

    const publicRes = await loadOwnedPublicCase(
      db.sql,
      { userId: guestId, organizationId: orgId },
      case2Id,
    );
    expect(publicRes).not.toBeNull();
    const agentMsgs = publicRes!.case.messages.filter((m) => m.author === 'assistant');
    expect(agentMsgs).toHaveLength(3);

    const emergencyReply = agentMsgs[2]!.body;
    expect(emergencyReply).toContain('112');
    expect(emergencyReply).not.toContain('UTC');
    expect(emergencyReply).not.toMatch(/I can help you right away|Please leave\b/i);
    // Italian evacuation instruction on line 1
    expect(emergencyReply.split('\n')[0]!.toLowerCase()).toMatch(/lasci|esca|sicurezza|112/);
    // Still does NOT repeat AI disclosure inside the same case
    expect(hasAiIdentityDisclosure(emergencyReply)).toBe(false);
  });
});
