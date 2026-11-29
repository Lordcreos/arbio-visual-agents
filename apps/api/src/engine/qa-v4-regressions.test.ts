/**
 * QA v4 Defect Regression Suite (Unit & Structural Tests).
 *
 * Each defect from QA video suite v4 has a dedicated regression test reproduced
 * before the fix and verified after:
 * - D-03 (BLOCKER): Structural guest-safe KB audience enforcement (never leak internal
 *   contacts/roles/operations entries, never truncate mid-sentence, never attach
 *   unrelated hot_water KB to a heating_ac complaint).
 * - D-05: Gas emergency safety reply deduplication (switches warning once, team alerted once,
 *   preserving 112/122, evacuation instruction, case ref, nextUpdateBy, AI disclosure).
 * - D-09: Grammatical guest note interpolation & topical Operations agent summary.
 * - D-06: Category-aware compensation rule selection (Wi-Fi outage != heating night rule).
 * - D-07: Verified info answer delivery + handlingClass/operational_status consistency.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { KbEntry } from '@arbio/contracts';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  executeCompensationBranch,
  executeOperationsBranch,
  guardOutgoingGuestMessage,
  isGuestSafeKbEntry,
  isKbEntryTopicallyRelevantToCase,
  truncateAtSentenceBoundary,
  type VersionAwareToolCaller,
} from '../agents/step-executors.js';
import type { ModelAdapter } from '../agents/model-adapter.js';
import {
  recordReviewDecisionHandler,
  releaseConversationControlHandler,
  takeConversationControlHandler,
} from '../audit/tools.js';
import { createLogger } from '../logger.js';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../tools/executor.js';
import { submitGuestIntakeHandler } from '../guest/submit-intake-tool.js';
import type { ToolTxContext } from '../tools/types.js';
import type { CaseContext } from '../triage/context-loader.js';
import { buildVerifiedInquiryAnswer } from './graph.js';
import { buildMergedIntakeReplyBody } from './playbook-engine.js';
import { markCaseHandledHandler, publishCustomerUpdateHandler } from './tool-handlers.js';

function makeKbEntry(overrides: Partial<KbEntry> & { id: string; title: string; body: string }): KbEntry {
  return {
    reliability: 'trusted',
    appliesTo: [],
    conflictsWith: [],
    sourceRef: overrides.id,
    note: null,
    validFrom: null,
    validUntil: null,
    supersedes: [],
    ...overrides,
  };
}

describe('D-03: Structural guest-safe KB audience enforcement', () => {
  const internalCityContacts = makeKbEntry({
    id: 'CTY-BER-CONTACTS-ROLES',
    title: 'Berlin: internal teams, shift hours, contractors, and owner-contact rule',
    appliesTo: ['cty-a263a36bd223', 'prp-0efd576848a5', 'contacts', 'roles', 'operations'],
    body: 'Guest Experience (24/7, shifts 07-15 / 15-23 / 23-07; Lena, Clara, Tobias, Amira, Jonas). On-call city ops: Felix Hartmann (Berlin, 18:00-08:00, car + spare keys). Heating & plumbing: Haustechnik Kowalczyk (08:00-18:00). Billing and refunds: FinOps (09:00-17:00 Mon-Fri).',
  });

  const mixedTagContacts = makeKbEntry({
    id: 'HOF-TRASH-RULES-SAFETY-CONTACTS',
    title: 'Hofgarten Residenz: trash, Hausordnung, fire numbers, and contacts by role',
    appliesTo: ['prp-2a58d584daf5', 'trash', 'house_rules', 'safety', 'contacts', 'roles', 'guest_faq'],
    body: 'Trash bins are in the courtyard. Emergency numbers: 122 fire, 133 police. Property contacts by role: building management HV Donau, PM Vienna (Marcus Weber).',
  });

  const internalHistoryEntry = makeKbEntry({
    id: 'LIN-LOFT31-BOILER-HISTORY',
    title: 'Lindenhof Loft 31 recurring boiler F.28 and replacement offer',
    appliesTo: ['unt-a80ad179fd0b', 'heating', 'history'],
    body: 'Recurring Vaillant F.28 fault; owner replacement offer pending approval above 300 EUR.',
  });

  const guestSafeParking = makeKbEntry({
    id: 'LIN-PARKING',
    title: 'Lindenhof: on-site parking (none) and paid street parking zone',
    appliesTo: ['prp-0efd576848a5', 'unt-6afae923ccc8', 'parking', 'guest_faq'],
    body: 'There is no private on-site parking at Lindenhof. Paid public street parking is available in Berlin Parkzone 50 (Mon-Sat 09:00-20:00).',
  });

  const kbEntries = [internalCityContacts, mixedTagContacts, internalHistoryEntry, guestSafeParking];

  it('blocks any KB entry tagged contacts/roles/operations from being referenced in a guest-visible message', () => {
    const res = guardOutgoingGuestMessage({
      text: 'Hi Maria, I am an AI assistant. We logged your heating report under reference ARB-2114. Confirmed details on file: Guest Experience (24/7, shifts 07-15 / 15-23 / 23-07; Lena, Clara, Tobias, Amira, Jonas). On-call city ops: Felix Hartmann (Berlin, 18:00-08:00, car + spare keys).',
      language: 'en',
      isFirstReply: true,
      kbEntries,
      knowledgeRefs: ['CTY-BER-CONTACTS-ROLES'],
      hasAcceptedService: false,
      hasConfirmedRefund: false,
      hasIssuedCoupon: false,
    });

    expect(res.allowed).toBe(false);
    expect(res.reasons.some((r) => /internal|guest-safe|audience|contacts|roles|operations/i.test(r))).toBe(true);
  });

  it('blocks mixed-tag entries that carry BOTH guest_faq AND internal contacts/roles tags', () => {
    const res = guardOutgoingGuestMessage({
      text: 'Hi Guest, I am an AI assistant. Property contacts by role: building management HV Donau, PM Vienna (Marcus Weber).',
      language: 'en',
      isFirstReply: true,
      kbEntries,
      knowledgeRefs: ['HOF-TRASH-RULES-SAFETY-CONTACTS'],
      hasAcceptedService: false,
      hasConfirmedRefund: false,
      hasIssuedCoupon: false,
    });

    expect(res.allowed).toBe(false);
  });

  it('blocks internal KB body content echoed into guest text even when knowledgeRefs is omitted', () => {
    const res = guardOutgoingGuestMessage({
      text: 'Hi Maria, I am an AI assistant. On-call city ops: Felix Hartmann (Berlin, 18:00-08:00, car + spare keys) will help.',
      language: 'en',
      isFirstReply: true,
      kbEntries,
      hasAcceptedService: false,
      hasConfirmedRefund: false,
      hasIssuedCoupon: false,
    });

    expect(res.allowed).toBe(false);
  });

  it('blocks mid-sentence truncated KB snippets (e.g. dangling open parenthesis like "and FinOps (")', () => {
    const res = guardOutgoingGuestMessage({
      text: 'Hi Maria, I am an AI assistant. Confirmed details on file: Paid public street parking is available in Parkzone 50 (Mon-Sat 09:00-',
      language: 'en',
      isFirstReply: true,
      kbEntries,
      knowledgeRefs: ['LIN-PARKING'],
      hasAcceptedService: false,
      hasConfirmedRefund: false,
      hasIssuedCoupon: false,
    });

    expect(res.allowed).toBe(false);
  });

  it('allows explicitly guest-safe KB entries (tagged guest_faq with zero internal tags)', () => {
    const res = guardOutgoingGuestMessage({
      text: 'Hi Maria, I am an AI assistant. There is no private on-site parking at Lindenhof. Paid public street parking is available in Berlin Parkzone 50 (Mon-Sat 09:00-20:00).',
      language: 'en',
      isFirstReply: true,
      kbEntries,
      knowledgeRefs: ['LIN-PARKING'],
      hasAcceptedService: false,
      hasConfirmedRefund: false,
      hasIssuedCoupon: false,
    });

    expect(res.allowed).toBe(true);
  });

  it('rejects hot_water-only KB entries on a heating_ac broken-heater claim and truncates cleanly on sentence boundaries', () => {
    const hotWaterFaq = makeKbEntry({
      id: 'LIN-HOTWATER-1MIN',
      title: 'Lindenhof front building hot water warm-up delay',
      appliesTo: ['bld-c4dd6b9eba2c', 'unt-6afae923ccc8', 'hot_water', 'guest_faq'],
      body: 'Normally hot water takes about 1 minute to reach the tap in the front building due to long pipes.',
    });

    expect(isGuestSafeKbEntry(hotWaterFaq)).toBe(true);
    expect(isGuestSafeKbEntry(internalCityContacts)).toBe(false);
    expect(isGuestSafeKbEntry(mixedTagContacts)).toBe(false);
    expect(isGuestSafeKbEntry(internalHistoryEntry)).toBe(false);

    // Must NOT attach hot_water warm-up delay to a broken heater claim that never mentions water/shower
    expect(
      isKbEntryTopicallyRelevantToCase(hotWaterFaq, {
        category: 'apartment_equipment',
        subcategory: 'heating_ac',
        guestText: 'The living room heater is completely broken and stays ice cold.',
      }),
    ).toBe(false);

    // MUST allow hot_water FAQ when guest actually reports slow hot water in shower
    expect(
      isKbEntryTopicallyRelevantToCase(hotWaterFaq, {
        category: 'apartment_equipment',
        subcategory: 'hot_water',
        guestText: 'The shower takes a long time to warm up.',
      }),
    ).toBe(true);

    // Sentence-boundary truncation never cuts mid-sentence or leaves an unclosed "("
    const longText =
      'First complete sentence about apartment check-in. Second complete sentence about street parking (Mon-Sat 09:00-20:00). Third sentence with extra details (extra context here).';
    const truncated = truncateAtSentenceBoundary(longText, 125);
    expect(truncated).toBe(
      'First complete sentence about apartment check-in. Second complete sentence about street parking (Mon-Sat 09:00-20:00).',
    );
    expect(truncated.endsWith('.')).toBe(true);
  });
});

describe('D-01 / D-02: Case-bound takeover and hand-back on shared conversations', () => {
  const orgId = '00000000-0000-4000-a000-000000000001';
  const convId = '00000000-0000-4000-8000-000000000011';
  const auditorId = '00000000-0000-4000-8000-000000000022';
  const caseA = '00000000-0000-4000-8000-0000000000a1';
  const caseB = '00000000-0000-4000-8000-0000000000b2';

  it('binds takeover and release system messages and PublicUpdate events to the explicit caseId (not sibling Case B)', async () => {
    const insertedMessageCaseIds: Array<string | null> = [];
    const emittedEvents: Array<{ type: string; caseId?: string | null }> = [];
    const caseControlMode: Record<string, 'agents' | 'human'> = {
      [caseA]: 'agents',
      [caseB]: 'agents',
    };

    const makeMockTx = (mode: 'agents' | 'human') => {
      const tx = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join(' ');
        if (q.includes('from public.conversation_controls')) {
          return [
            {
              mode,
              owner_user_id: mode === 'human' ? auditorId : null,
              control_version: mode === 'human' ? 1 : 0,
              lease_expires_at: null,
            },
          ];
        }
        if (q.includes('update public.conversation_controls')) {
          return [{ control_version: mode === 'human' ? 2 : 1 }];
        }
        if (q.includes('select id, version') && q.includes('from public.cases')) {
          const requestedId = values[0];
          if (requestedId === caseA) return [{ id: caseA, version: 3 }];
          if (requestedId === caseB) return [{ id: caseB, version: 9 }];
          return [];
        }
        if (q.includes('update public.cases')) {
          const nextMode: 'agents' | 'human' = q.includes("control_mode = 'human'") ? 'human' : 'agents';
          if (q.includes('where id =')) {
            const targetId = values[0] as string;
            caseControlMode[targetId] = nextMode;
            return [{ id: targetId, version: 4 }];
          }
          if (q.includes("and control_mode = 'human'")) {
            const excludeId = q.includes('id <>') ? (values[2] as string) : null;
            const matched = Object.entries(caseControlMode)
              .filter(([id, m]) => m === 'human' && id !== excludeId)
              .map(([id]) => {
                caseControlMode[id] = nextMode;
                return { id, version: 5 };
              });
            return matched;
          }
          // Unscoped update: Case B comes back before Case A
          caseControlMode[caseB] = nextMode;
          caseControlMode[caseA] = nextMode;
          return [
            { id: caseB, version: 10 },
            { id: caseA, version: 4 },
          ];
        }
        if (q.includes('insert into public.messages')) {
          insertedMessageCaseIds.push((values[2] as string | null) ?? null);
          return [{ id: '00000000-0000-4000-8000-0000000000cc' }];
        }
        return [];
      }) as unknown as ToolTxContext<'take_conversation_control'>['tx'];
      return tx;
    };

    const takeRes = await takeConversationControlHandler({
      tx: makeMockTx('agents'),
      organizationId: orgId,
      actorRole: 'auditor',
      envelope: {
        tool: 'take_conversation_control',
        idempotencyKey: 'idem-take-case-a',
        organizationId: orgId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'user', userId: auditorId },
        input: { conversationId: convId, caseId: caseA },
      },
      input: { conversationId: convId },
      principal: null,
      lockedCase: null,
      emitEvent: (ev: { type: string; caseId?: string | null }) =>
        emittedEvents.push({ type: ev.type, caseId: ev.caseId }),
      enqueueOutbox: () => undefined,
    } as unknown as ToolTxContext<'take_conversation_control'>);

    expect(takeRes.kind).toBe('ok');
    if (takeRes.kind === 'ok') {
      expect(takeRes.caseId).toBe(caseA);
    }
    expect(insertedMessageCaseIds).toEqual([caseA]);
    expect(emittedEvents.filter((e) => e.type === 'conversation.takeover_started').map((e) => e.caseId)).toEqual([
      caseA,
    ]);

    insertedMessageCaseIds.length = 0;
    emittedEvents.length = 0;

    const releaseRes = await releaseConversationControlHandler({
      tx: makeMockTx('human'),
      organizationId: orgId,
      actorRole: 'auditor',
      envelope: {
        tool: 'release_conversation_control',
        idempotencyKey: 'idem-rel-case-a',
        organizationId: orgId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'user', userId: auditorId },
        input: {
          conversationId: convId,
          handbackSummary: 'Verified heating reset with guest.',
          caseId: caseA,
        },
      },
      input: { conversationId: convId, handbackSummary: 'Verified heating reset with guest.' },
      principal: null,
      lockedCase: null,
      emitEvent: (ev: { type: string; caseId?: string | null }) =>
        emittedEvents.push({ type: ev.type, caseId: ev.caseId }),
      enqueueOutbox: () => undefined,
    } as unknown as ToolTxContext<'release_conversation_control'>);

    expect(releaseRes.kind).toBe('ok');
    if (releaseRes.kind === 'ok') {
      expect(releaseRes.caseId).toBe(caseA);
    }
    expect(insertedMessageCaseIds).toEqual([caseA, caseA]);
    expect(emittedEvents.filter((e) => e.type === 'conversation.takeover_ended').map((e) => e.caseId)).toEqual([
      caseA,
    ]);
  });
});

describe('D-04: Merged guided intake records guest message and queues explicit merge reply', () => {
  const orgId = '00000000-0000-4000-a000-000000000001';
  const userId = '00000000-0000-4000-8000-000000000033';
  const reservationId = '00000000-0000-4000-8000-000000000044';
  const convId = '00000000-0000-4000-8000-000000000055';
  const existingCaseId = '00000000-0000-4000-8000-000000000066';
  const intakeId = '00000000-0000-4000-8000-000000000077';

  it('persists the new intake note as a guest message on the existing case and enqueues intake_merged', async () => {
    const insertedMessages: Array<{ caseId: unknown; body: unknown }> = [];
    const emittedEvents: Array<{ type: string; caseId?: string | null }> = [];
    const enqueuedOutbox: Array<{ payload: Record<string, unknown> }> = [];

    const intakeSummary = {
      category: 'wifi' as const,
      subcategory: 'connected_no_internet',
      answers: [],
      freeText: 'Wi-Fi dropped again after 10 minutes — please check the router.',
      attachmentRefs: [],
      partial: false,
    };

    const tx = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join(' ');
        if (q.includes('from public.guest_intakes') && q.includes('client_request_id')) {
          return [];
        }
        if (q.includes('from public.guest_intakes')) {
          return [
            {
              id: intakeId,
              reservation_id: reservationId,
              status: 'draft',
              intake_version: 1,
              conversation_id: null,
              case_id: null,
              reference: null,
              summary: intakeSummary,
              reported_urgency: 'normal',
              preferred_language: 'en',
            },
          ];
        }
        if (q.includes('from public.knowledge_documents')) {
          const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
          const guestCatalog = parseYaml(readFileSync(path.join(repoRoot, 'knowledge', 'guest_catalog.yaml'), 'utf8'));
          return [{ body: guestCatalog }];
        }
        if (q.includes('from public.reservations')) {
          return [
            {
              id: reservationId,
              external_ref: 'rsv-test-1',
              unit_name: 'Balcony 21',
              city: 'Berlin',
              arrival_date: '2026-11-28',
              departure_date: '2026-12-01',
              lifecycle_state: 'during_stay',
              guest: { firstName: 'Anna' },
            },
          ];
        }
        if (q.includes('from public.conversations')) {
          return [{ id: convId }];
        }
        if (q.includes('from public.cases')) {
          return [
            {
              id: existingCaseId,
              reference: 'ARB-1943',
              version: 2,
              category: 'wifi',
              subcategory: 'connected_no_internet',
              commercial_status: 'none',
            },
          ];
        }
        if (q.includes('insert into public.messages')) {
          insertedMessages.push({ caseId: values[2], body: values[5] });
          return [{ id: '00000000-0000-4000-8000-000000000088' }];
        }
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as ToolTxContext<'submit_guest_intake'>['tx'];

    const res = await submitGuestIntakeHandler({
      tx,
      organizationId: orgId,
      actorRole: 'guest',
      envelope: {
        tool: 'submit_guest_intake',
        idempotencyKey: 'idem-d04-merge',
        organizationId: orgId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'user', userId },
        input: {
          intakeId,
          reservationId,
          channel: 'chat',
          reportedUrgency: 'normal',
          preferredLanguage: 'en',
          clientRequestId: 'req-d04-1',
          intakeVersion: 1,
          summary: {
            category: 'wifi',
            subcategory: 'connected_no_internet',
            answers: [],
            freeText: 'Wi-Fi dropped again after 10 minutes — please check the router.',
            attachmentRefs: [],
            partial: false,
          },
        },
      },
      input: {
        intakeId,
        reservationId,
        channel: 'chat',
        reportedUrgency: 'normal',
        preferredLanguage: 'en',
        summary: {
          category: 'wifi',
          subcategory: 'connected_no_internet',
          answers: [],
          freeText: 'Wi-Fi dropped again after 10 minutes — please check the router.',
          attachmentRefs: [],
          partial: false,
        },
      },
      principal: null,
      lockedCase: null,
      emitEvent: (ev: { type: string; caseId?: string | null }) =>
        emittedEvents.push({ type: ev.type, caseId: ev.caseId }),
      enqueueOutbox: (item: { payload: Record<string, unknown> }) => enqueuedOutbox.push(item),
    } as unknown as ToolTxContext<'submit_guest_intake'>);

    expect(res.kind).toBe('ok');
    if (res.kind === 'ok') {
      expect(res.output.created).toBe(false);
      expect(res.output.caseId).toBe(existingCaseId);
    }
    expect(insertedMessages).toHaveLength(1);
    expect(insertedMessages[0]?.caseId).toBe(existingCaseId);
    expect(String(insertedMessages[0]?.body)).toContain('Wi-Fi dropped again after 10 minutes');
    expect(emittedEvents.some((e) => e.type === 'message.sent' && e.caseId === existingCaseId)).toBe(true);
    expect(enqueuedOutbox[0]?.payload['kind']).toBe('intake_merged');

    const reply = buildMergedIntakeReplyBody({
      language: 'en',
      caseReference: 'ARB-1943',
      note: 'Wi-Fi dropped again after 10 minutes — please check the router.',
      teamLabel: 'our support team',
      nextUpdateLabel: '14:30',
    });
    expect(reply).toMatch(/added your new report/i);
    expect(reply).toContain('ARB-1943');
    expect(reply).toContain('"Wi-Fi dropped again after 10 minutes');
  });
});

describe('D-07: Simple information questions answered honestly & handlingClass aligned with operational_status', () => {
  it('mark_case_handled transitions operational_status to resolved when handlingClass is A_closed (no Class A Closed + in_progress contradiction)', async () => {
    const orgId = '00000000-0000-4000-a000-000000000001';
    const caseId = '00000000-0000-4000-8000-000000000099';
    const convId = '00000000-0000-4000-8000-000000000098';
    const updateSqlQueries: string[] = [];

    const tx = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join(' ');
        if (q.includes('from public.cases')) {
          return [{ created_at: new Date(Date.now() - 2000), sla_started_at: new Date(Date.now() - 2000), conversation_id: convId, operational_status: 'in_progress' }];
        }
        if (q.includes('update public.cases')) {
          updateSqlQueries.push(q);
          return [];
        }
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as ToolTxContext<'mark_case_handled'>['tx'];

    const res = await markCaseHandledHandler({
      tx,
      organizationId: orgId,
      actorRole: null,
      envelope: {
        tool: 'mark_case_handled',
        idempotencyKey: 'idem-d07-a-closed',
        organizationId: orgId,
        caseId,
        expectedCaseVersion: 1,
        actor: { type: 'system', component: 'langgraph_engine' },
        input: {},
      },
      input: {
        caseId,
        handlingClass: 'A_closed',
        pending: [],
        followUpTimerId: null,
        humanTaskId: null,
        verificationEvidenceId: null,
        guestInformedMessageId: '00000000-0000-4000-8000-0000000000aa',
      },
      principal: null,
      lockedCase: { id: caseId, version: 1, organization_id: orgId },
      emitEvent: () => undefined,
      enqueueOutbox: () => undefined,
    } as unknown as ToolTxContext<'mark_case_handled'>);

    expect(res.kind).toBe('ok');
    expect(updateSqlQueries.some((q) => /operational_status\s*=/.test(q) && /resolved/i.test(q))).toBe(true);
  });

  it('answers parking + check-out with verified guest-safe KB facts and flags unconfirmed garage gap for human handoff', () => {
    const parkingKb = makeKbEntry({
      id: 'LIN-PARKING',
      title: 'Lindenhof: on-site parking (none) and paid street parking zone',
      appliesTo: ['prp-0efd576848a5', 'unt-6afae923ccc8', 'parking', 'guest_faq'],
      body: 'There is no private on-site parking at Lindenhof. Paid public street parking is available in Berlin Parkzone 50 (Mon-Sat 09:00-20:00).',
    });
    const checkoutKb = makeKbEntry({
      id: 'LIN-CHECKIN-CHECKOUT-TRANSIT',
      title: 'Lindenhof: self check-in, check-out, arrival access, and nearby transit',
      appliesTo: ['prp-0efd576848a5', 'unt-6afae923ccc8', 'checkin', 'checkout', 'guest_faq'],
      body: 'Self check-in is available from 15:00. Standard check-out time is 11:00.',
    });
    const garageUnknownKb = makeKbEntry({
      id: 'LIN-NEARBY-GARAGE-UNKNOWN',
      title: 'UNKNOWN: Lindenhof nearby covered public parking garage',
      appliesTo: ['prp-0efd576848a5', 'parking', 'unknown'],
      reliability: 'unverified',
      body: 'No covered public parking garage near Lindenhof is documented in verified records.',
    });

    const baseCtx = {
      caseData: {
        id: '00000000-0000-4000-8000-000000000010',
        reference: 'ARB-1962',
        category: 'booking_schedule',
        subcategory: 'parking',
        caseType: 'parking_request',
      },
      reservation: {
        checkInTime: '15:00',
        checkOutTime: '11:00',
        preferredLanguage: 'en',
      },
      unit: { externalRef: 'unt-6afae923ccc8', technical: {} },
      intake: null,
      recentMessages: [
        {
          authorType: 'guest',
          caseId: '00000000-0000-4000-8000-000000000010',
          body: 'Is there street or garage parking near the apartment, and what time is check-out?',
        },
      ],
      relevantKbEntries: [parkingKb, checkoutKb, garageUnknownKb],
      knowledge: { kbEntries: [parkingKb, checkoutKb, garageUnknownKb] },
      openJobs: [],
      evidence: [],
      serviceRequests: [],
      compensations: [],
    } as unknown as CaseContext;

    // 1. Guest asked about street parking + covered garage + check-out -> gets verified street parking & 11:00 check-out AND flags unconfirmed garage gap
    const mixed = buildVerifiedInquiryAnswer(baseCtx, ['LIN-PARKING', 'LIN-CHECKIN-CHECKOUT-TRANSIT'], 'en');
    expect(mixed).not.toBeNull();
    expect(mixed!.text).toContain('Parkzone 50');
    expect(mixed!.text).toContain('11:00');
    expect(mixed!.hasUnconfirmedGap).toBe(true);
    expect(mixed!.unconfirmedTopics).toContain('garage');

    // 2. Guest asked ONLY about street parking & check-out (no unconfirmed garage) -> fully answered, ready to close A_closed -> resolved
    const fullyAnsweredCtx = {
      ...baseCtx,
      recentMessages: [
        {
          authorType: 'guest',
          caseId: '00000000-0000-4000-8000-000000000010',
          body: 'Is there street parking nearby and what time is check-out?',
        },
      ],
    } as unknown as CaseContext;
    const full = buildVerifiedInquiryAnswer(fullyAnsweredCtx, ['LIN-PARKING', 'LIN-CHECKIN-CHECKOUT-TRANSIT'], 'en');
    expect(full).not.toBeNull();
    expect(full!.text).toContain('Parkzone 50');
    expect(full!.text).toContain('11:00');
    expect(full!.hasUnconfirmedGap).toBe(false);
  });
});

describe('D-05: Gas emergency safety reply emits each instruction and team-alerted statement once', () => {
  it('deduplicates repeated switches warnings and repeated team-alerted statements without losing 112/122, evacuation, or AI disclosure', async () => {
    const orgId = '00000000-0000-4000-a000-000000000001';
    const caseId = '00000000-0000-4000-8000-0000000000d5';
    const convId = '00000000-0000-4000-8000-0000000000d6';
    const duplicatedGasReply =
      'Please leave the apartment immediately and call emergency services (112; in Austria 122 for fire). Do not touch switches or appliances. Our on-call team is being alerted right now. Do not use open flames, lighters or electrical switches, and make the call from outside. Our human emergency team has been alerted.\n\n' +
      'Regarding the Emergency: there is a strong gas smell coming from the boiler in the kitchen right now: our on-call emergency team has been alerted immediately with your apartment and stay details (you will not need to repeat anything) and will contact you by 05:31 (reference: ARB-2097).\n\n' +
      "(Automated safety alert — I am Arbio's AI assistant; a human colleague on our emergency team is taking over immediately.)";

    let savedBody = '';
    const tx = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join(' ');
        if (q.includes('from public.cases') && q.includes('control_mode')) {
          return [{ control_mode: 'agents', priority: 'urgent', triage_reason: 'Safety override (SO-FIRE-GAS-CO)' }];
        }
        if (q.includes('select 1 as ok from public.cases')) return [{ ok: 1 }];
        if (q.includes('insert into public.messages')) {
          savedBody = String(values[3] ?? '');
          return [{ id: '00000000-0000-4000-8000-0000000000d7', created_at: new Date() }];
        }
        if (q.includes('select created_at, sla_started_at, first_reply_at')) {
          return [{ created_at: new Date(), sla_started_at: new Date(), first_reply_at: null, triage_mode: 'human_escalation' }];
        }
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as ToolTxContext<'publish_customer_update'>['tx'];

    const res = await publishCustomerUpdateHandler({
      tx,
      organizationId: orgId,
      actorRole: null,
      envelope: {
        tool: 'publish_customer_update',
        idempotencyKey: 'idem-d05-gas',
        organizationId: orgId,
        caseId,
        expectedCaseVersion: 0,
        actor: { type: 'agent', agentId: 'concierge', runId: '00000000-0000-4000-8000-0000000000d8' },
        input: {},
      },
      input: {
        caseId,
        conversationId: convId,
        body: duplicatedGasReply,
        language: 'en',
        purpose: 'first_reply',
        factRefs: [{ type: 'case', id: caseId }],
      },
      principal: null,
      lockedCase: { id: caseId, version: 0, organization_id: orgId },
      emitEvent: () => undefined,
      enqueueOutbox: () => undefined,
    } as unknown as ToolTxContext<'publish_customer_update'>);

    expect(res.kind).toBe('ok');
    // Required safety elements MUST remain
    expect(savedBody).toContain('112');
    expect(savedBody).toContain('122');
    expect(savedBody).toMatch(/leave the apartment immediately/i);
    expect(savedBody).toMatch(/call from outside/i);
    expect(savedBody).toMatch(/AI assistant/i);
    expect(savedBody).toContain('05:31');
    expect(savedBody).toContain('ARB-2097');

    // Switches warning MUST appear strictly ONCE (not twice)
    const switchMatches = savedBody.match(/\bswitches\b/gi) ?? [];
    expect(switchMatches.length).toBe(1);

    // "team alerted / taking over" MUST appear strictly ONCE (not 4 times)
    const teamAlertMatches =
      savedBody.match(/(?:team\s+(?:is\s+being\s+alerted|has\s+been\s+alerted)|taking\s+over\s+immediately)/gi) ?? [];
    expect(teamAlertMatches.length).toBe(1);
  });
});

describe('D-09: Grammatical guest note interpolation & topical Operations agent summary', () => {
  it('fixes ungrammatical raw guest note pasting in Concierge templates (quotes the note cleanly)', async () => {
    const orgId = '00000000-0000-4000-a000-000000000001';
    const caseId = '00000000-0000-4000-8000-0000000000d9';
    const convId = '00000000-0000-4000-8000-0000000000da';
    const rawUngrammatical =
      'Hi Maria, I am an AI assistant. We have logged The living room heater is completely broken and stays ice cold under reference ARB-2114 and our team will update you by 06:00.';

    let savedBody = '';
    const tx = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join(' ');
        if (q.includes('from public.cases') && q.includes('control_mode')) {
          return [{ control_mode: 'agents', priority: 'high', triage_reason: 'Heating issue' }];
        }
        if (q.includes('select 1 as ok from public.cases')) return [{ ok: 1 }];
        if (q.includes('insert into public.messages')) {
          savedBody = String(values[3] ?? '');
          return [{ id: '00000000-0000-4000-8000-0000000000db', created_at: new Date() }];
        }
        if (q.includes('select created_at, sla_started_at, first_reply_at')) {
          return [{ created_at: new Date(), sla_started_at: new Date(), first_reply_at: null, triage_mode: 'autonomous' }];
        }
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as ToolTxContext<'publish_customer_update'>['tx'];

    const res = await publishCustomerUpdateHandler({
      tx,
      organizationId: orgId,
      actorRole: null,
      envelope: {
        tool: 'publish_customer_update',
        idempotencyKey: 'idem-d09-grammar',
        organizationId: orgId,
        caseId,
        expectedCaseVersion: 0,
        actor: { type: 'agent', agentId: 'concierge', runId: '00000000-0000-4000-8000-0000000000dc' },
        input: {},
      },
      input: {
        caseId,
        conversationId: convId,
        body: rawUngrammatical,
        language: 'en',
        purpose: 'first_reply',
        factRefs: [{ type: 'case', id: caseId }],
      },
      principal: null,
      lockedCase: { id: caseId, version: 0, organization_id: orgId },
      emitEvent: () => undefined,
      enqueueOutbox: () => undefined,
    } as unknown as ToolTxContext<'publish_customer_update'>);

    expect(res.kind).toBe('ok');
    expect(savedBody).not.toContain('We have logged The living room heater');
    expect(savedBody).toContain('"The living room heater is completely broken and stays ice cold"');
  });

  it('never puts unrelated airport transit KB text into Operations agent rootCauseSummary on a Wi-Fi case', async () => {
    const airportKb = makeKbEntry({
      id: 'CTY-BER-TRANSIT-LOCAL',
      title: 'Berlin: airport transit, Sunday closures, holidays, and city tax',
      appliesTo: ['cty-a263a36bd223', 'prp-0efd576848a5', 'transit', 'airport', 'local_info', 'guest_faq'],
      body: 'From BER Airport take FEX or S9 to central stations. City tax is 7.5% on net lodging.',
    });

    const wifiCtx = {
      organizationId: '00000000-0000-4000-a000-000000000001',
      organizationName: 'TestStay',
      city: 'Berlin',
      timezone: 'Europe/Berlin',
      country: 'DE',
      caseData: {
        id: '00000000-0000-4000-8000-0000000000e1',
        reference: 'ARB-2112',
        category: 'wifi',
        subcategory: 'connected_no_internet',
        caseType: 'compensation_followup',
        playbookId: null,
        triageMode: 'auditor_approval',
        priority: 'high',
        version: 1,
      },
      reservation: {
        id: '00000000-0000-4000-8000-0000000000e2',
        preferredLanguage: 'en',
      },
      unit: {
        externalRef: 'unt-6afae923ccc8',
        name: 'Balcony 21',
        technical: {},
      },
      intake: null,
      existingTriage: { language: 'en', reason: 'Compensation request for Wi-Fi outage' },
      recentMessages: [
        {
          authorType: 'guest',
          caseId: '00000000-0000-4000-8000-0000000000e1',
          body: 'The internet has been completely down for over 5 hours during my remote work day — please arrange repair and partial refund compensation.',
        },
      ],
      relevantKbEntries: [airportKb],
      knowledge: {
        kbEntries: [airportKb],
        playbooks: new Map(),
        cases: { version: 2, cases: [] },
        routing: { version: 2, defaultQueueRef: 'ops_queue', rules: [] },
        agentDefinitions: new Map(),
        agentInstructions: new Map(),
        serviceStandards: null,
      },
      openJobs: [],
      evidence: [],
      serviceRequests: [],
      compensations: [],
    } as unknown as CaseContext;

    const noopCaller: VersionAwareToolCaller = {
      call: async () => ({ status: 'ok', output: {}, replayed: false, caseVersion: 1, eventIds: [] }),
    };

    const opsRes = await executeOperationsBranch({
      context: wifiCtx,
      taskId: '00000000-0000-4000-8000-0000000000e3',
      runId: '00000000-0000-4000-8000-0000000000e4',
      toolCaller: noopCaller,
      modelAdapter: {} as ModelAdapter,
      logger: createLogger(() => undefined),
      useModelDiagnosis: false,
    });

    expect(opsRes.rootCauseSummary).not.toMatch(/BER Airport|FEX|S9|City tax/i);
    expect(opsRes.rootCauseSummary).toMatch(/wifi|connected_no_internet|Balcony 21/i);
    expect(opsRes.trustedKbIds).not.toContain('CTY-BER-TRANSIT-LOCAL');
  });
});

describe('D-06: Category-aware compensation rule selection & consistent benefit/refund status', () => {
  it('selects R-WIFI-DAY (not R-HEATING-NIGHT) for a 5-hour daytime Wi-Fi outage triaged as compensation_followup', async () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
    const casesCatalog = parseYaml(readFileSync(path.join(repoRoot, 'knowledge', 'cases.yaml'), 'utf8'));
    const compPolicy = parseYaml(readFileSync(path.join(repoRoot, 'knowledge', 'compensation_policy.yaml'), 'utf8'));

    const proposedInputs: Array<Record<string, unknown>> = [];
    const mockCaller: VersionAwareToolCaller = {
      call: async ({ input }) => {
        proposedInputs.push(input as Record<string, unknown>);
        return {
          status: 'ok',
          output: { compensationId: '00000000-0000-4000-8000-0000000000f1', status: 'pending_approval' },
          replayed: false,
          caseVersion: 2,
          eventIds: [],
        };
      },
    };

    const wifiCompCtx = {
      organizationId: '00000000-0000-4000-a000-000000000001',
      organizationName: 'TestStay',
      city: 'Berlin',
      timezone: 'Europe/Berlin',
      country: 'DE',
      caseData: {
        id: '00000000-0000-4000-8000-0000000000f0',
        reference: 'ARB-2112',
        category: 'wifi',
        subcategory: 'connected_no_internet',
        caseType: 'compensation_followup',
        playbookId: null,
        triageMode: 'auditor_approval',
        priority: 'high',
        version: 1,
      },
      reservation: {
        id: '00000000-0000-4000-8000-0000000000f2',
        channelName: 'direct',
        paymentState: 'paid',
        lifecycleState: 'during_stay',
        totalPriceMinor: 40995,
        estimatedNightlyMinor: 13665,
        totalPriceCurrency: 'EUR',
        preferredLanguage: 'en',
      },
      unit: { externalRef: 'unt-6afae923ccc8', name: 'Balcony 21', technical: {} },
      intake: {
        summary: {
          category: 'wifi',
          subcategory: 'connected_no_internet',
          answers: [],
          freeText:
            'The internet has been completely down for over 5 hours during my remote work day — please arrange repair and partial refund compensation.',
          attachmentRefs: [],
          partial: false,
        },
      },
      existingTriage: { language: 'en', reason: 'Compensation request' },
      recentMessages: [
        {
          authorType: 'guest',
          caseId: '00000000-0000-4000-8000-0000000000f0',
          body: 'The internet has been completely down for over 5 hours during my remote work day — please arrange repair and partial refund compensation.',
        },
      ],
      relevantKbEntries: [],
      knowledge: {
        kbEntries: [],
        playbooks: new Map(),
        cases: casesCatalog,
        compensationPolicy: compPolicy,
        routing: { version: 2, defaultQueueRef: 'ops_queue', rules: [] },
        agentDefinitions: new Map(),
        agentInstructions: new Map(),
        serviceStandards: null,
      },
      openJobs: [],
      evidence: [],
      serviceRequests: [],
      compensations: [],
    } as unknown as CaseContext;

    const compRes = await executeCompensationBranch({
      context: wifiCompCtx,
      runId: '00000000-0000-4000-8000-0000000000f3',
      toolCaller: mockCaller,
    });

    expect(compRes.status).toBe('ok');
    expect(compRes.assessment?.rule?.id).toBe('R-WIFI-DAY');
    expect(proposedInputs[0]?.['ruleId']).toBe('R-WIFI-DAY');
  });

  it('clears parallel pending_approval compensation record when request_refund is approved (no stuck Being assessed chip)', async () => {
    const orgId = '00000000-0000-4000-a000-000000000001';
    const caseId = '00000000-0000-4000-8000-0000000000f4';
    const convId = '00000000-0000-4000-8000-0000000000f5';
    const rsvId = '00000000-0000-4000-8000-0000000000f6';
    const payId = '00000000-0000-4000-8000-0000000000f7';
    const compId = '00000000-0000-4000-8000-0000000000f8';
    const reqId = '00000000-0000-4000-8000-0000000000f9';
    const auditorId = '00000000-0000-4000-8000-0000000000fa';
    const refundId = '00000000-0000-4000-8000-0000000000fb';

    const params = {
      caseId,
      paymentRecordId: payId,
      compensationId: compId,
      amountMinor: 6833,
      currency: 'EUR',
    };
    const proposalHash = createHash('sha256').update(canonicalJson(params)).digest('hex');

    let updatedCompToCancelled = false;
    const tx = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join(' ');
        if (q.includes('from public.approval_requests')) {
          return [
            {
              id: reqId,
              organization_id: orgId,
              case_id: caseId,
              task_id: null,
              action: 'request_refund',
              params,
              summary: 'Approve Wi-Fi outage partial refund',
              proposal_hash: proposalHash,
              proposal_version: 1,
              evidence_ids: [],
              status: 'pending',
            },
          ];
        }
        if (q.includes('from public.cases')) {
          return [
            {
              id: caseId,
              version: 3,
              conversation_id: convId,
              reservation_id: rsvId,
            },
          ];
        }
        if (q.includes('insert into public.review_decisions')) {
          return [{ id: '00000000-0000-4000-8000-0000000000fc' }];
        }
        if (q.includes('from public.payment_records')) {
          return [{ id: payId, amount_minor: '40995', amount_currency: 'EUR' }];
        }
        if (q.includes('from public.refund_requests')) {
          return [];
        }
        if (q.includes('insert into public.refund_requests')) {
          return [
            {
              id: refundId,
              payment_record_id: payId,
              amount_minor: '6833',
              amount_currency: 'EUR',
              status: 'pending_approval',
              provider_refund_ref: null,
            },
          ];
        }
        if (q.includes('update public.compensations') && q.includes("status = 'cancelled'")) {
          updatedCompToCancelled = true;
          return [];
        }
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as ToolTxContext<'record_review_decision'>['tx'];

    const res = await recordReviewDecisionHandler({
      tx,
      organizationId: orgId,
      actorRole: 'auditor',
      envelope: {
        tool: 'record_review_decision',
        idempotencyKey: 'idem-d06-approve-refund',
        organizationId: orgId,
        caseId: null,
        expectedCaseVersion: null,
        actor: { type: 'user', userId: auditorId },
        input: {},
      },
      input: {
        requestId: reqId,
        decision: 'approve',
        reason: null,
        expectedProposalVersion: 1,
      },
      principal: null,
      lockedCase: null,
      emitEvent: () => undefined,
      enqueueOutbox: () => undefined,
    } as unknown as ToolTxContext<'record_review_decision'>);

    expect(res.kind).toBe('ok');
    expect(updatedCompToCancelled).toBe(true);
  });
});
