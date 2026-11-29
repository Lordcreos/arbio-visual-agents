import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CompensationPolicy,
  Playbook,
  Routing,
  type PaymentRecord,
  type ToolCallEnvelope,
} from '@arbio/contracts';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { AGENT_REGISTRY, listRegisteredAgents } from '../agents/registry.js';
import {
  createVersionAwareToolCaller,
  runDeterministicVerifierChecks,
} from '../agents/step-executors.js';
import type { DatabaseSql } from '../db.js';
import { createLogger } from '../logger.js';
import { evaluateCompensationPolicy } from '../providers/compensation-calc.js';
import { analyzePaymentRecords, SIMULATED_PAYMENT_MARKER } from '../providers/payments.sim.js';
import { resolveRouting } from '../providers/routing-resolver.js';
import type { ToolExecutor, ToolTxContext } from '../tools/types.js';
import { clearKnowledgeCache, type CaseContext } from '../triage/context-loader.js';
import {
  buildCaseResolutionGraph,
  Command,
  createMemoryLangGraphCheckpointer,
  detectStaleKbLeak,
  resolveOrgDefaultQueueRef,
} from './graph.js';
import {
  isPureStatusInquiry,
  runParallelBranches,
  runPlaybookEngine,
} from './playbook-engine.js';
import {
  publishCustomerUpdateHandler,
  requestRefundHandler,
  resolveCaseHandler,
} from './tool-handlers.js';
import { createResolutionWorker } from './worker.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

function loadPolicy(): CompensationPolicy {
  return CompensationPolicy.parse(
    parseYaml(readFileSync(path.join(REPO_ROOT, 'knowledge', 'compensation_policy.yaml'), 'utf8')),
  );
}

function loadRouting(): Routing {
  return Routing.parse(
    parseYaml(readFileSync(path.join(REPO_ROOT, 'knowledge', 'routing.yaml'), 'utf8')),
  );
}

function loadPlaybook(fileName: string): Playbook {
  return Playbook.parse(
    parseYaml(readFileSync(path.join(REPO_ROOT, 'knowledge', 'playbooks', fileName), 'utf8')),
  );
}

function makeBaseContext(overrides?: Partial<CaseContext>): CaseContext {
  const orgId = '00000000-0000-4000-a000-000000000001';
  const caseId = '00000000-0000-4000-8000-000000000010';
  const convId = '00000000-0000-4000-8000-000000000011';
  const rsvId = '00000000-0000-4000-8000-000000000012';
  const triageId = '00000000-0000-4000-8000-000000000013';
  const policy = loadPolicy();
  const routing = loadRouting();
  const triageRules = parseYaml(readFileSync(path.join(REPO_ROOT, 'knowledge', 'triage.yaml'), 'utf8'));
  const caseCatalog = parseYaml(readFileSync(path.join(REPO_ROOT, 'knowledge', 'cases.yaml'), 'utf8'));
  const playbooks = new Map<string, Playbook>();
  const s04Pb = loadPlaybook('hot_water_building_outage.yaml');
  const s12Pb = loadPlaybook('compensation_followup.yaml');
  playbooks.set(s04Pb.id, s04Pb);
  playbooks.set(s12Pb.id, s12Pb);

  return {
    organizationId: orgId,
    organizationName: 'Test Org',
    caseData: {
      id: caseId,
      reference: 'TST-1001',
      conversationId: convId,
      reservationId: rsvId,
      intakeId: null,
      category: 'apartment_equipment',
      subcategory: 'hot_water',
      caseType: 'building_outage',
      playbookId: s04Pb.id,
      playbookVersion: 1,
      priority: 'high',
      triageMode: 'autonomous',
      operationalStatus: 'in_progress',
      commercialStatus: 'not_assessed',
      controlMode: 'agents',
      waitingReason: null,
      waitingOn: null,
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    intake: {
      id: '00000000-0000-4000-8000-000000000019',
      summary: {
        category: 'apartment_equipment',
        subcategory: 'hot_water',
        answers: [],
        freeText: 'No hot water in the shower.',
        attachmentRefs: [],
        partial: false,
      },
      reportedUrgency: 'normal',
      preferredLanguage: 'en',
      channel: 'chat',
      submittedAt: new Date().toISOString(),
    },
    triageJob: {
      id: '00000000-0000-4000-8000-000000000014',
      trigger: 'intake_submitted',
      startedAt: new Date().toISOString(),
      deadlineAt: new Date(Date.now() + 60_000).toISOString(),
      decidedAt: new Date().toISOString(),
    },
    existingTriage: {
      id: triageId,
      decision: 'autonomous',
      caseType: 'building_outage',
      decidedBy: 'rules',
      reason: 'Matched daytime outage rule',
      confidence: 0.9,
      latencyMs: 12,
      decidedAt: new Date().toISOString(),
    },
    reservation: {
      id: rsvId,
      externalRef: 'rsv-test-1',
      customerUserId: '00000000-0000-4000-b000-000000000001',
      channelName: 'airbnbOfficial',
      lifecycleState: 'during_stay',
      paymentState: 'paid',
      arrivalDate: '2026-11-25',
      departureDate: '2026-11-29',
      checkInTime: '15:00',
      checkOutTime: '11:00',
      totalPriceMinor: 48_400,
      totalPriceCurrency: 'EUR',
      totalPaidMinor: 48_400,
      nights: 4,
      estimatedNightlyMinor: 12_100,
      guestFirstName: 'Alex',
      guestFullName: 'Alex Rivera',
      preferredLanguage: 'en',
      composition: { adults: 2, children: 0, infants: 0, pets: 0, numberOfGuests: 2 },
      guestNotes: null,
      cancellationPolicy: 'moderate',
    },
    unit: {
      id: '00000000-0000-4000-8000-000000000015',
      externalRef: 'unt-test-1',
      pmsId: 'pms-1',
      parentPmsId: null,
      name: 'Unit 21',
      unitType: 'apartment',
      floor: 2,
      locationInBuilding: 'Front',
      maxOccupancy: 2,
      maxPetsAllowed: 0,
      technical: {},
      wifiSsid: 'GuestWiFi',
      wifiRouterLocation: 'Hallway',
      operationalNotes: null,
    },
    propertyHierarchy: [],
    city: 'Berlin',
    country: 'DE',
    timezone: 'Europe/Berlin',
    buildingExternalRef: 'bld-1',
    propertyExternalRef: 'prp-1',
    openJobs: [],
    recentMessages: [],
    serviceRequests: [],
    compensations: [],
    approvalRequests: [],
    humanTasks: [],
    evidence: [],
    tasks: [],
    conversationControl: {
      mode: 'agents',
      controlVersion: 0,
      ownerUserId: null,
      handbackSummary: null,
    },
    relevantKbEntries: [],
    knowledge: {
      loadedAtMs: Date.now(),
      triage: triageRules,
      cases: caseCatalog,
      routing,
      compensationPolicy: policy,
      playbooks,
      kbEntries: [],
      agentInstructions: new Map(),
      firstReplyTemplates: null,
    },
    ...overrides,
  };
}

function createFakeGraphSql(): DatabaseSql {
  let runSeq = 1;
  const fn = (async (strings: TemplateStringsArray) => {
    const q = strings.join(' ');
    if (q.includes('insert into public.agent_runs')) {
      return [{ id: `00000000-0000-4000-8100-${String(runSeq++).padStart(12, '0')}` }];
    }
    return [];
  }) as unknown as DatabaseSql;
  (fn as unknown as { json: (v: unknown) => unknown }).json = (v: unknown) => v;
  return fn;
}

function createRecordingToolExecutor(recorded: ToolCallEnvelope[]): ToolExecutor {
  let seq = 1;
  let version = 1;
  return {
    async executeTool(rawEnvelope: unknown) {
      const env = rawEnvelope as ToolCallEnvelope;
      recorded.push(env);
      const id = `00000000-0000-4000-8200-${String(seq++).padStart(12, '0')}`;
      const nextVersion = ++version;
      switch (env.tool) {
        case 'delegate_task':
          return {
            status: 'ok',
            output: { taskId: id, delegationId: id },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
        case 'request_service':
          return {
            status: 'ok',
            output: { serviceRequestId: id, status: 'requested' },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
        case 'propose_compensation':
          return {
            status: 'ok',
            output: { compensationId: id, status: 'pending_approval', blockedReason: null },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
        case 'issue_coupon':
          return {
            status: 'ok',
            output: {
              compensationId: (env.input as { compensationId: string }).compensationId,
              code: 'SIM-TEST-001',
              expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
            },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
        case 'verify_result':
          return {
            status: 'ok',
            output: { evidenceId: id, passed: true },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
        case 'request_review':
          return {
            status: 'ok',
            output: { approvalRequestId: id, proposalVersion: 1 },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
        case 'escalate_to_human':
          return {
            status: 'ok',
            output: { humanTaskId: id },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
        case 'set_followup_timer':
          return {
            status: 'ok',
            output: {
              timerId: id,
              dueAt: (env.input as { dueAt: string }).dueAt,
            },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
        case 'publish_customer_update':
          return {
            status: 'ok',
            output: { messageId: id, deliveryStatus: 'sent' },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
        case 'mark_case_handled':
          return {
            status: 'ok',
            output: {
              caseId: (env.input as { caseId: string }).caseId,
              handlingClass: (env.input as { handlingClass: string }).handlingClass,
              handledAt: new Date().toISOString(),
              latencyMs: 50,
              withinDeadline: true,
            },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
        case 'lookup_payment_records':
          return {
            status: 'ok',
            output: { records: [], duplicateCaptureDetected: false, pendingAuthorizations: 0 },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
        case 'check_availability':
          return {
            status: 'ok',
            output: { options: [] },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
        default:
          return {
            status: 'ok',
            output: { id },
            caseVersion: nextVersion,
            eventIds: [id],
            replayed: false,
          };
      }
    },
  };
}

describe('LangGraph resolution engine: parallelism, abort isolation, interrupt/resume, security & invariants', () => {
  it('runs independent branches in parallel (faster than sequential sum)', async () => {
    const t0 = performance.now();
    const outcomes = await runParallelBranches([
      {
        name: 'operations',
        timeoutMs: 1_000,
        run: async () => {
          await new Promise((r) => setTimeout(r, 80));
          return 'ops_ok';
        },
      },
      {
        name: 'compensation',
        timeoutMs: 1_000,
        run: async () => {
          await new Promise((r) => setTimeout(r, 80));
          return 'comp_ok';
        },
      },
      {
        name: 'fact_check',
        timeoutMs: 1_000,
        run: async () => {
          await new Promise((r) => setTimeout(r, 80));
          return 'fact_ok';
        },
      },
    ]);
    const elapsed = performance.now() - t0;

    expect(outcomes.map((o) => o.status)).toEqual(['ok', 'ok', 'ok']);
    expect(outcomes.map((o) => o.value)).toEqual(['ops_ok', 'comp_ok', 'fact_ok']);
    expect(elapsed).toBeLessThan(210);
  });

  it('aborts timed-out branches via AbortSignal so late mutations NEVER execute while siblings succeed (B5)', async () => {
    let lateMutationExecuted = false;
    let sawAbortSignal = false;

    const outcomes = await runParallelBranches([
      {
        name: 'slow_ops',
        timeoutMs: 35,
        run: async (signal) => {
          signal.addEventListener('abort', () => {
            sawAbortSignal = true;
          });
          await new Promise((r) => setTimeout(r, 120));
          if (signal.aborted) {
            return 'aborted_before_mutation';
          }
          lateMutationExecuted = true;
          return 'too_late';
        },
      },
      {
        name: 'fast_comp',
        timeoutMs: 500,
        run: async () => {
          await new Promise((r) => setTimeout(r, 15));
          return 'comp_ready';
        },
      },
      {
        name: 'failing_fact',
        timeoutMs: 500,
        run: async () => {
          throw new Error('simulated transient error');
        },
      },
    ]);

    await new Promise((r) => setTimeout(r, 130));

    const slow = outcomes.find((o) => o.name === 'slow_ops');
    const fast = outcomes.find((o) => o.name === 'fast_comp');
    const failing = outcomes.find((o) => o.name === 'failing_fact');

    expect(slow?.status).toBe('timed_out');
    expect(sawAbortSignal).toBe(true);
    expect(lateMutationExecuted).toBe(false);
    expect(fast?.status).toBe('ok');
    expect(fast?.value).toBe('comp_ready');
    expect(failing?.status).toBe('failed');
  });

  it('pauses on LangGraph interrupt() for auditor approval and resumes cleanly via Command({ resume })', async () => {
    const recorded: ToolCallEnvelope[] = [];
    const toolExecutor = createRecordingToolExecutor(recorded);
    const sql = createFakeGraphSql();
    const s12Pb = loadPlaybook('compensation_followup.yaml');
    const ctx = makeBaseContext({
      caseData: {
        ...makeBaseContext().caseData,
        category: 'payments',
        subcategory: 'compensation_request',
        caseType: 'compensation_followup',
        playbookId: s12Pb.id,
        triageMode: 'auditor_approval',
      },
      existingTriage: {
        id: '00000000-0000-4000-8000-000000000013',
        decision: 'auditor_approval',
        caseType: 'compensation_followup',
        decidedBy: 'rules',
        reason: 'L2 channel refund needs auditor',
        confidence: 0.92,
        latencyMs: 11,
        decidedAt: new Date().toISOString(),
      },
    });
    const toolCaller = createVersionAwareToolCaller({
      sql,
      toolExecutor,
      organizationId: ctx.organizationId,
      caseId: ctx.caseData.id,
      initialVersion: ctx.caseData.version,
    });
    const cpHandle = createMemoryLangGraphCheckpointer();

    const graph = buildCaseResolutionGraph(
      {
        sql,
        toolExecutor,
        modelAdapter: {
          triageModel: 'fake',
          agentModel: 'fake',
          async generateStructured() {
            throw new Error('No model call needed');
          },
        },
        logger: createLogger(() => undefined),
        context: ctx,
        toolCaller,
        localClock: { day: 'sat', hhmm: '10:00' },
        useModelForOperations: false,
        useModelForConsolidatedUpdate: false,
        pauseOnApprovalInterrupt: true,
      },
      cpHandle.checkpointer,
    );

    const threadConfig = { configurable: { thread_id: ctx.caseData.id } };
    const firstInvoke = (await graph.invoke(
      {
        organizationId: ctx.organizationId,
        caseId: ctx.caseData.id,
        conversationId: ctx.caseData.conversationId,
        caseReference: ctx.caseData.reference,
        caseType: ctx.caseData.caseType,
        playbookId: ctx.caseData.playbookId,
        triageDecision: 'auditor_approval',
        triageId: ctx.existingTriage!.id,
        language: 'en',
      },
      threadConfig,
    )) as {
      approvalRequestId: string | null;
      handlingClass: string | null;
      followUpTimerId: string | null;
      __interrupt__?: unknown[];
    };

    // Graph must have paused at approval_gate AFTER persisting approval_requests + case.handled + followup_timer
    expect(Array.isArray(firstInvoke.__interrupt__)).toBe(true);
    expect(firstInvoke.__interrupt__?.length).toBeGreaterThan(0);
    expect(firstInvoke.approvalRequestId).toBeTruthy();
    expect(firstInvoke.handlingClass).toBe('C_needs_person');
    expect(firstInvoke.followUpTimerId).toBeTruthy();
    expect(recorded.some((e) => e.tool === 'request_review')).toBe(true);
    expect(recorded.some((e) => e.tool === 'mark_case_handled')).toBe(true);
    expect(recorded.some((e) => e.tool === 'set_followup_timer')).toBe(true);

    const countBeforeResume = recorded.length;

    // Now resume with auditor's committed approval decision
    const resumed = (await graph.invoke(
      new Command({
        resume: {
          organizationId: ctx.organizationId,
          caseId: ctx.caseData.id,
          requestId: firstInvoke.approvalRequestId!,
          decisionId: '00000000-0000-4000-8999-000000000001',
          action: 'request_refund',
          decision: 'approve',
          auditorUserId: '00000000-0000-4000-b000-000000000099',
          proposalVersion: 1,
          reason: 'Verified and approved',
          executed: true,
          caseVersion: null,
        },
      }),
      threadConfig,
    )) as {
      postApprovalMessageId: string | null;
      __interrupt__?: unknown[];
    };

    expect(resumed.__interrupt__).toBeUndefined();
    expect(resumed.postApprovalMessageId).toBeTruthy();
    const afterResumeTools = recorded.slice(countBeforeResume).map((e) => e.tool);
    expect(afterResumeTools).toContain('publish_customer_update');
    // Must NOT re-run operations/compensation/request_review on resume!
    expect(afterResumeTools).not.toContain('request_review');
    expect(afterResumeTools).not.toContain('propose_compensation');
    await cpHandle.close();
  });

  it('enforces B2 invariant: case without caseType or playbook NEVER ends in A_closed and escalates to org default queue', async () => {
    const recorded: ToolCallEnvelope[] = [];
    const toolExecutor = createRecordingToolExecutor(recorded);
    const sql = createFakeGraphSql();
    const base = makeBaseContext();
    const ctx = makeBaseContext({
      caseData: {
        ...base.caseData,
        caseType: null,
        playbookId: null,
        triageMode: 'autonomous',
      },
      knowledge: {
        ...base.knowledge,
        routing: {
          version: 1,
          defaultQueueRef: 'custom_org_triage_queue',
          rules: [
            {
              id: 'only_specific_rule',
              when: { caseTypes: ['other_specific_case'] },
              targets: [{ role: 'owner_of_case', ref: 'specific_team', channel: 'internal_queue' }],
              doNotContact: [],
              note: null,
            },
          ],
        },
      },
    });
    expect(resolveOrgDefaultQueueRef(ctx)).toBe('custom_org_triage_queue');

    const toolCaller = createVersionAwareToolCaller({
      sql,
      toolExecutor,
      organizationId: ctx.organizationId,
      caseId: ctx.caseData.id,
      initialVersion: ctx.caseData.version,
    });
    const cpHandle = createMemoryLangGraphCheckpointer();

    const graph = buildCaseResolutionGraph(
      {
        sql,
        toolExecutor,
        modelAdapter: {
          triageModel: 'fake',
          agentModel: 'fake',
          async generateStructured() {
            throw new Error('Model should not run');
          },
        },
        logger: createLogger(() => undefined),
        context: ctx,
        toolCaller,
        useModelForOperations: false,
        useModelForConsolidatedUpdate: false,
      },
      cpHandle.checkpointer,
    );

    const out = await graph.invoke(
      {
        organizationId: ctx.organizationId,
        caseId: ctx.caseData.id,
        conversationId: ctx.caseData.conversationId,
        caseReference: ctx.caseData.reference,
        caseType: null,
        playbookId: null,
        triageDecision: 'autonomous',
        triageId: ctx.existingTriage!.id,
        language: 'en',
      },
      { configurable: { thread_id: `b2-${ctx.caseData.id}` } },
    );

    expect(out.handlingClass).toBe('C_needs_person');
    expect(out.handlingClass).not.toBe('A_closed');
    expect(out.humanTaskId).toBeTruthy();

    const escalateCall = recorded.find((e) => e.tool === 'escalate_to_human');
    expect(escalateCall).toBeDefined();
    expect((escalateCall?.input as { queue: string }).queue).toBe('custom_org_triage_queue');
    await cpHandle.close();
  });

  it('request_refund enforces B3 approval_requests proposal_hash and exact amount/currency/paymentRecordId binding', async () => {
    const orgId = '00000000-0000-4000-a000-000000000001';
    const caseId = '00000000-0000-4000-8000-000000000010';
    const rsvId = '00000000-0000-4000-8000-000000000012';
    const paymentRecordId = '00000000-0000-4000-8000-000000000077';
    const approvalId = '00000000-0000-4000-8000-000000000088';

    const approvedParams = {
      paymentRecordId,
      amountMinor: 5_000,
      currency: 'EUR',
    };
    const validHash = createHash('sha256').update(JSON.stringify(approvedParams)).digest('hex');

    const buildTxCtx = (approvalRow: {
      id: string;
      status: string;
      params: Record<string, unknown>;
      proposal_hash: string;
      proposal_version: number;
    } | null, requestedAmountMinor: number) => {
      const tx = (async (strings: TemplateStringsArray) => {
        const q = strings.join(' ');
        if (q.includes('from public.cases')) return [{ reservation_id: rsvId, version: 3 }];
        if (q.includes('from public.payment_records')) {
          return [{ id: paymentRecordId, reservation_id: rsvId, kind: 'capture', status: 'succeeded', amount_minor: '48400', amount_currency: 'EUR' }];
        }
        if (q.includes('from public.refund_requests') && q.includes('uniqueness_key =')) return [];
        if (q.includes('from public.approval_requests')) return approvalRow ? [approvalRow] : [];
        if (q.includes('from public.refund_requests') && q.includes('approval_request_id =')) return [];
        if (q.includes('insert into public.refund_requests')) {
          return [{ id: '00000000-0000-4000-8000-000000000099' }];
        }
        return [];
      }) as unknown as ToolTxContext<'request_refund'>['tx'];
      (tx as unknown as { json: (v: unknown) => unknown }).json = (v: unknown) => v;

      return {
        tx,
        organizationId: orgId,
        envelope: {
          tool: 'request_refund' as const,
          idempotencyKey: `idem-refund-${requestedAmountMinor}`,
          organizationId: orgId,
          caseId,
          expectedCaseVersion: 3,
          actor: { type: 'agent' as const, agentId: 'compensation' as const, runId: '00000000-0000-4000-8000-000000000055' },
          input: { caseId, paymentRecordId, amountMinor: requestedAmountMinor, currency: 'EUR' },
        },
        input: { caseId, paymentRecordId, amountMinor: requestedAmountMinor, currency: 'EUR' },
        principal: null,
        lockedCase: { id: caseId, version: 3, organization_id: orgId },
        emitEvent: () => undefined,
        enqueueOutbox: () => undefined,
      } as unknown as ToolTxContext<'request_refund'>;
    };

    // 1. Mismatched amount (tries 9999 EUR cents against 5000 approved) -> DENIED/CONFLICT
    const mismatchRes = await requestRefundHandler(
      buildTxCtx(
        { id: approvalId, status: 'approved', params: approvedParams, proposal_hash: validHash, proposal_version: 1 },
        9_999,
      ),
    );
    expect(mismatchRes.kind).toBe('conflict');

    // 2. Tampered proposal_hash -> DENIED/CONFLICT
    const badHashRes = await requestRefundHandler(
      buildTxCtx(
        { id: approvalId, status: 'approved', params: approvedParams, proposal_hash: '0'.repeat(64), proposal_version: 1 },
        5_000,
      ),
    );
    expect(badHashRes.kind).toBe('conflict');

    // 3. Exact matching approved proposal + valid hash -> SUCCEEDS (provider_accepted)
    const okRes = await requestRefundHandler(
      buildTxCtx(
        { id: approvalId, status: 'approved', params: approvedParams, proposal_hash: validHash, proposal_version: 1 },
        5_000,
      ),
    );
    expect(okRes.kind).toBe('ok');
    if (okRes.kind === 'ok') {
      expect(okRes.output.status).toBe('provider_accepted');
    }
  });

  it('publish_customer_update enforces multilingual claim honesty (I2), rejects stale knowledgeRefs, and stamps first_reply_at (I3)', async () => {
    const orgId = '00000000-0000-4000-a000-000000000001';
    const caseId = '00000000-0000-4000-8000-000000000010';
    const convId = '00000000-0000-4000-8000-000000000011';
    const triageId = '00000000-0000-4000-8000-000000000013';

    const makePubCtx = (params: {
      body: string;
      language: string;
      purpose?: 'first_reply' | 'update';
      knowledgeRefs?: string[];
      staleKbDoc?: boolean;
    }) => {
      clearKnowledgeCache(orgId);
      const emitted: Array<{ type: string }> = [];
      let stampedFirstReply = false;
      const basePolicy = loadPolicy();
      const baseRouting = loadRouting();
      const baseTriage = parseYaml(readFileSync(path.join(REPO_ROOT, 'knowledge', 'triage.yaml'), 'utf8'));
      const baseCases = parseYaml(readFileSync(path.join(REPO_ROOT, 'knowledge', 'cases.yaml'), 'utf8'));
      const tx = (async (strings: TemplateStringsArray) => {
        const q = strings.join(' ');
        if (q.includes('from public.conversation_controls')) return [{ mode: 'agents', control_version: 0 }];
        if (q.includes('from public.knowledge_documents')) {
          return [
            { kind: 'triage', doc_id: 'triage', version: 1, body: baseTriage },
            { kind: 'cases', doc_id: 'cases', version: 1, body: baseCases },
            { kind: 'routing', doc_id: 'routing', version: 1, body: baseRouting },
            { kind: 'compensation_policy', doc_id: basePolicy.id, version: basePolicy.version, body: basePolicy },
            {
              kind: 'kb_entry',
              doc_id: params.staleKbDoc ? 'KB-OLD-1' : 'KB-GOOD-1',
              version: 1,
              body: {
                id: params.staleKbDoc ? 'KB-OLD-1' : 'KB-GOOD-1',
                sourceRef: null,
                title: 'Wi-Fi Info',
                appliesTo: ['unt-test-1'],
                reliability: params.staleKbDoc ? 'stale' : 'trusted',
                conflictsWith: [],
                note: null,
                body: 'Wi-Fi details',
              },
            },
          ];
        }
        if (q.includes('from public.triage_decisions')) return [{ ok: 1 }];
        if (q.includes('from public.service_requests')) return [];
        if (q.includes('from public.compensations')) return [];
        if (q.includes('from public.refund_requests')) return [];
        if (q.includes('insert into public.messages')) {
          return [{ id: '00000000-0000-4000-8000-0000000000aa', created_at: new Date() }];
        }
        if (q.includes('select created_at, sla_started_at, first_reply_at')) {
          return [{ created_at: new Date(Date.now() - 500), sla_started_at: new Date(Date.now() - 500), first_reply_at: null, triage_mode: 'autonomous' }];
        }
        if (q.includes('set first_reply_at = now()')) {
          stampedFirstReply = true;
          return [];
        }
        return [];
      }) as unknown as ToolTxContext<'publish_customer_update'>['tx'];

      const ctx = {
        tx,
        organizationId: orgId,
        envelope: {
          tool: 'publish_customer_update' as const,
          idempotencyKey: `idem-pub-${Math.random()}`,
          organizationId: orgId,
          caseId,
          expectedCaseVersion: 1,
          actor: { type: 'agent' as const, agentId: 'concierge' as const, runId: '00000000-0000-4000-8000-000000000055' },
          input: {},
        },
        input: {
          caseId,
          conversationId: convId,
          body: params.body,
          language: params.language,
          purpose: params.purpose,
          knowledgeRefs: params.knowledgeRefs,
          factRefs: [{ type: 'triage' as const, id: triageId }],
        },
        principal: null,
        lockedCase: { id: caseId, version: 1, organization_id: orgId },
        emitEvent: (ev: { type: string }) => emitted.push(ev),
        enqueueOutbox: () => undefined,
      } as unknown as ToolTxContext<'publish_customer_update'>;

      return { ctx, emitted, didStampFirstReply: () => stampedFirstReply };
    };

    // Unbacked Spanish technician arrival claim -> invalid
    const esDenied = await publishCustomerUpdateHandler(
      makePubCtx({
        body: 'El técnico llegará hoy a las 14:00 para reparar la ducha.',
        language: 'es',
      }).ctx,
    );
    expect(esDenied.kind).toBe('invalid');

    // Unbacked German refund claim -> invalid
    const deDenied = await publishCustomerUpdateHandler(
      makePubCtx({
        body: 'Wir haben Ihre Rückerstattung von 50 EUR bereits erstattet.',
        language: 'de',
      }).ctx,
    );
    expect(deDenied.kind).toBe('invalid');

    // Stale knowledgeRef -> invalid (AC35)
    const staleDenied = await publishCustomerUpdateHandler(
      makePubCtx({
        body: 'Please try connecting to the Wi-Fi network.',
        language: 'en',
        knowledgeRefs: ['KB-OLD-1'],
        staleKbDoc: true,
      }).ctx,
    );
    expect(staleDenied.kind).toBe('invalid');

    // Claiming to be a human agent -> blocked by guardOutgoingGuestMessage (EU AI Act Art. 50)
    const humanClaimDenied = await publishCustomerUpdateHandler(
      makePubCtx({
        body: 'Hi, I am a real human agent looking into your hot water issue now.',
        language: 'en',
        purpose: 'update',
      }).ctx,
    );
    expect(humanClaimDenied.kind).toBe('invalid');

    // First reply missing AI disclosure -> blocked by guardOutgoingGuestMessage (EU AI Act Art. 50)
    const missingAiDisclosureDenied = await publishCustomerUpdateHandler(
      makePubCtx({
        body: 'We received your hot water report and are checking building notices now. Next update within 30 minutes.',
        language: 'en',
        purpose: 'first_reply',
      }).ctx,
    );
    expect(missingAiDisclosureDenied.kind).toBe('invalid');

    // Honest first_reply with AI disclosure -> ok, stamps cases.first_reply_at and emits case.first_reply_sent
    const honest = makePubCtx({
      body: 'Hi! I am an automated AI assistant. We received your hot water report and are checking building notices now. Next update within 30 minutes.',
      language: 'en',
      purpose: 'first_reply',
    });
    const okRes = await publishCustomerUpdateHandler(honest.ctx);
    expect(okRes.kind).toBe('ok');
    expect(honest.didStampFirstReply()).toBe(true);
    expect(honest.emitted.some((e) => e.type === 'case.first_reply_sent')).toBe(true);
  });

  it('sweeps already-expired triage_jobs (> 60 s, created while worker was stopped) immediately on startup', async () => {
    const orgId = '00000000-0000-4000-a000-000000000001';
    const caseId = '00000000-0000-4000-8000-0000000000f1';
    const convId = '00000000-0000-4000-8000-0000000000f2';
    const triageJobId = '00000000-0000-4000-8000-0000000000f3';
    const triageDecId = '00000000-0000-4000-8000-0000000000f4';
    const recordedTools: ToolCallEnvelope[] = [];
    const basePolicy = loadPolicy();
    const baseRouting = loadRouting();
    const baseTriage = parseYaml(readFileSync(path.join(REPO_ROOT, 'knowledge', 'triage.yaml'), 'utf8'));
    const baseCases = parseYaml(readFileSync(path.join(REPO_ROOT, 'knowledge', 'cases.yaml'), 'utf8'));

    let expiredSwept = false;
    const sqlStub = (async (strings: TemplateStringsArray) => {
      const q = strings.join(' ');
      if (q.includes('from public.triage_jobs tj') && q.includes('tj.deadline_at <=')) {
        if (expiredSwept) return [];
        expiredSwept = true;
        return [
          {
            id: triageJobId,
            organization_id: orgId,
            case_id: caseId,
            trigger: 'intake_submitted',
            started_at: new Date(Date.now() - 600_000),
            deadline_at: new Date(Date.now() - 540_000),
            conversation_id: convId,
            reference: 'ARB-9999',
            priority: 'high',
            guest_language: 'en',
            guest_first_name: 'Guest',
            organization_name: 'Test Org',
          },
        ];
      }
      if (q.includes('from public.knowledge_documents')) {
        return [
          { kind: 'triage', doc_id: 'triage', version: 1, body: baseTriage },
          { kind: 'cases', doc_id: 'cases', version: 1, body: baseCases },
          { kind: 'routing', doc_id: 'routing', version: 1, body: baseRouting },
          { kind: 'compensation_policy', doc_id: basePolicy.id, version: basePolicy.version, body: basePolicy },
        ];
      }
      if (q.includes('from public.cases') && q.includes('for update')) {
        return [{ id: caseId, version: 1, triage_mode: null }];
      }
      if (q.includes('from public.triage_decisions')) return [];
      if (q.includes('insert into public.triage_decisions')) return [{ id: triageDecId, decided_at: new Date() }];
      if (q.includes('insert into public.agent_runs')) return [{ id: '00000000-0000-4000-8000-0000000000f5' }];
      if (q.includes('select version from public.cases')) return [{ version: 1 }];
      return [];
    }) as unknown as DatabaseSql;
    (sqlStub as unknown as { json: (v: unknown) => unknown }).json = (v: unknown) => v;
    (sqlStub as unknown as { begin: (cb: (tx: DatabaseSql) => Promise<unknown>) => Promise<unknown> }).begin =
      async (cb) => cb(sqlStub);

    const worker = createResolutionWorker({
      sql: sqlStub,
      toolExecutor: createRecordingToolExecutor(recordedTools),
      modelAdapter: {
        triageModel: 'fake',
        agentModel: 'fake',
        async generateStructured() {
          throw new Error('Model must not be called for timeout_failsafe');
        },
      },
      logger: createLogger(() => undefined),
    });

    const sweepRes = await worker.sweepTimers(new Date());
    expect(sweepRes.triageFailsafes).toBe(1);
    expect(recordedTools.some((t) => t.tool === 'escalate_to_human')).toBe(true);
    expect(recordedTools.some((t) => t.tool === 'publish_customer_update')).toBe(true);
    await worker.stop();
  });

  it('detectStaleKbLeak flags unguarded stale KB citations while permitting explicit cleanup notes', () => {
    const ctx = makeBaseContext({
      relevantKbEntries: [
        {
          id: 'STALE-WIFI-OLD',
          sourceRef: null,
          title: 'Old Wi-Fi guide',
          appliesTo: ['unt-test-1'],
          reliability: 'stale',
          conflictsWith: [],
          note: null,
          body: 'Use SSID OldRouter-2G.',
        },
      ],
    });
    const leaked = detectStaleKbLeak(
      {
        routing: resolveRouting(ctx.knowledge.routing, {
          caseType: 'wifi_outage',
          category: 'wifi',
          city: 'Berlin',
          language: 'en',
          local: { day: 'sat', hhmm: '10:00' },
        }),
        rootCauseSummary: 'Follow STALE-WIFI-OLD instructions.',
        serviceDescription: 'Check router',
        serviceRequestIds: [],
        trustedKbIds: [],
        conflictingKbIds: [],
        staleKbIds: ['STALE-WIFI-OLD'],
        decisionCardBullets: [],
      },
      ctx,
    );
    expect(leaked).toBe(true);

    const cleanup = detectStaleKbLeak(
      {
        routing: resolveRouting(ctx.knowledge.routing, {
          caseType: 'wifi_outage',
          category: 'wifi',
          city: 'Berlin',
          language: 'en',
          local: { day: 'sat', hhmm: '10:00' },
        }),
        rootCauseSummary: 'Outdated entry STALE-WIFI-OLD flagged for cleanup and ignored.',
        serviceDescription: 'Check router',
        serviceRequestIds: [],
        trustedKbIds: [],
        conflictingKbIds: [],
        staleKbIds: ['STALE-WIFI-OLD'],
        decisionCardBullets: [],
      },
      ctx,
    );
    expect(cleanup).toBe(false);
  });

  it('verifier blocks unpaid reservations, uncovered rules, and channel auto-issuance, while allowing paid direct L1 coupons', () => {
    const policy = loadPolicy();

    const unpaidAssessment = evaluateCompensationPolicy({
      policy,
      caseType: 'wifi_outage',
      accommodationMinor: 95_000,
      nightlyRateMinor: 9_500,
      currency: 'EUR',
      channelName: 'direct',
      paymentState: 'awaiting_charge',
    });
    expect(unpaidAssessment.canAutoIssueCoupon).toBe(false);
    expect(unpaidAssessment.requiresApproval).toBe(true);

    const unpaidVer = runDeterministicVerifierChecks({
      triageExists: true,
      triageLatencyMs: 20,
      paymentState: 'awaiting_charge',
      channelName: 'direct',
      assessment: unpaidAssessment,
      dispatchedProviders: [],
      doNotContact: [],
      staleKbUsed: false,
    });
    expect(unpaidVer.passed).toBe(false);
    expect(unpaidVer.canAutoIssueCoupon).toBe(false);

    const uncoveredAssessment = evaluateCompensationPolicy({
      policy,
      caseType: 'pests_infestation',
      accommodationMinor: 40_000,
      nightlyRateMinor: 10_000,
      currency: 'EUR',
      channelName: 'direct',
      paymentState: 'paid',
    });
    expect(uncoveredAssessment.eligible).toBe(false);

    const s09Assessment = evaluateCompensationPolicy({
      policy,
      caseType: 'wifi_outage',
      accommodationMinor: 114_000,
      nightlyRateMinor: 9_500,
      currency: 'EUR',
      channelName: 'direct',
      paymentState: 'paid',
      durationHours: 3,
    });
    expect(s09Assessment.canAutoIssueCoupon).toBe(true);
    const s09Ver = runDeterministicVerifierChecks({
      triageExists: true,
      triageLatencyMs: 15,
      paymentState: 'paid',
      channelName: 'direct',
      assessment: s09Assessment,
      dispatchedProviders: ['9b16942684b928b98f33f5f4'],
      doNotContact: ['dd54e7d341657b56b714fe19'],
      staleKbUsed: false,
    });
    expect(s09Ver.passed).toBe(true);
    expect(s09Ver.canAutoIssueCoupon).toBe(true);
  });

  it('payment ledger analysis distinguishes pending authorizations from duplicate captures (AC27)', () => {
    const baseRecord: PaymentRecord = {
      id: '00000000-0000-4000-8000-000000000001',
      organizationId: '00000000-0000-4000-a000-000000000001',
      reservationId: '00000000-0000-4000-8000-000000000002',
      kind: 'capture',
      amount: { amountMinor: 48_400, currency: 'EUR' },
      providerRef: 'sim_pay_1',
      instrumentMasked: '•••• 4242',
      status: 'succeeded',
      occurredAt: new Date().toISOString(),
      simulation: SIMULATED_PAYMENT_MARKER,
    };

    const withPendingAuth = analyzePaymentRecords([
      baseRecord,
      { ...baseRecord, id: '00000000-0000-4000-8000-000000000003', kind: 'authorization', status: 'pending', providerRef: 'sim_pay_2' },
    ]);
    expect(withPendingAuth.duplicateCaptureDetected).toBe(false);
    expect(withPendingAuth.pendingAuthorizations).toBe(1);

    const withDuplicateCapture = analyzePaymentRecords([
      baseRecord,
      { ...baseRecord, id: '00000000-0000-4000-8000-000000000004', kind: 'capture', status: 'succeeded', providerRef: 'sim_pay_3' },
    ]);
    expect(withDuplicateCapture.duplicateCaptureDetected).toBe(true);
  });

  it('agent registry exposes all 7 roster-agnostic agents (5 full + 2 minimal)', () => {
    const agents = listRegisteredAgents();
    expect(agents).toHaveLength(7);
    expect(AGENT_REGISTRY.triage?.implemented).toBe('full');
    expect(AGENT_REGISTRY.concierge?.speaksToGuest).toBe(true);
    expect(AGENT_REGISTRY.operations?.speaksToGuest).toBe(false);
    expect(AGENT_REGISTRY.stays?.implemented).toBe('minimal');
    expect(AGENT_REGISTRY.sentinel?.implemented).toBe('minimal');
  });

  it('classifies pure guest status inquiries vs new issue messages across languages', () => {
    expect(isPureStatusInquiry('Any update?')).toBe(true);
    expect(isPureStatusInquiry('¿Alguna novedad?')).toBe(true);
    expect(isPureStatusInquiry('Gibt es schon ein Update?')).toBe(true);
    expect(isPureStatusInquiry('Still waiting for an update')).toBe(true);
    expect(isPureStatusInquiry('The shower is still cold and now the Wi-Fi also broke')).toBe(false);
  });

  it('recovers crashed in_flight outbox rows safely with organization_id scoping and replays handled cases with 0 duplicate effects', async () => {
    // 1. Optimistic version conflict retry with same idempotencyKey
    let attempts = 0;
    const fakeExecutor: ToolExecutor = {
      async executeTool(rawEnvelope: unknown) {
        attempts += 1;
        const env = rawEnvelope as { expectedCaseVersion: number };
        if (env.expectedCaseVersion === 0) {
          return { status: 'conflict', currentCaseVersion: 1, reason: 'stale version' };
        }
        return {
          status: 'ok',
          output: { serviceRequestId: '00000000-0000-4000-9000-000000000011', status: 'requested' },
          caseVersion: 2,
          eventIds: ['00000000-0000-4000-9000-000000000012'],
          replayed: false,
        };
      },
    };
    const caller = createVersionAwareToolCaller({
      sql: {} as DatabaseSql,
      toolExecutor: fakeExecutor,
      organizationId: '00000000-0000-4000-a000-000000000001',
      caseId: '00000000-0000-4000-8000-000000000010',
      initialVersion: 0,
    });
    const res = await caller.call({
      tool: 'request_service',
      idempotencyKey: 'idem-crash-retry-001',
      actor: { type: 'agent', agentId: 'operations', runId: '00000000-0000-4000-8000-000000000099' },
      input: {},
    });
    expect(res.status).toBe('ok');
    expect(attempts).toBe(2);

    // 2. Worker reclaims an expired in_flight outbox lease and marks it sent with organization_id filter (B5 + I7)
    const orgId = '00000000-0000-4000-a000-000000000001';
    const caseId = '00000000-0000-4000-8000-000000000010';
    const convId = '00000000-0000-4000-8000-000000000011';
    const rsvId = '00000000-0000-4000-8000-000000000012';
    const triageId = '00000000-0000-4000-8000-000000000013';
    const policy = loadPolicy();
    const routing = loadRouting();
    const triageRules = parseYaml(readFileSync(path.join(REPO_ROOT, 'knowledge', 'triage.yaml'), 'utf8'));
    const caseCatalog = parseYaml(readFileSync(path.join(REPO_ROOT, 'knowledge', 'cases.yaml'), 'utf8'));

    const updateQueries: string[] = [];
    let outboxClaimed = false;
    const toolCalls: string[] = [];
    const modelCalls: number[] = [];

    const sqlStub = (async (strings: TemplateStringsArray) => {
      const q = strings.join(' ');
      if (q.includes('update public.outbox_messages') && q.includes("status = 'in_flight'") && !outboxClaimed) {
        outboxClaimed = true;
        return [
          {
            id: '00000000-0000-4000-8300-000000000001',
            organization_id: orgId,
            case_id: caseId,
            destination: 'triage_worker',
            payload: { kind: 'intake_submitted' },
            attempts: 2,
          },
        ];
      }
      if (q.includes('update public.outbox_messages') && q.includes("status = 'delivered'")) {
        updateQueries.push(q);
        return [];
      }
      if (q.includes('jsonb_build_object')) {
        return [
          {
            payload: {
              organizationName: 'Test Org',
              caseRow: {
                id: caseId,
                reference: 'ARB-1055',
                conversation_id: convId,
                reservation_id: rsvId,
                intake_id: null,
                category: 'apartment_equipment',
                subcategory: 'hot_water',
                case_type: 'building_outage',
                playbook_id: 'hot_water_building_outage',
                playbook_version: 1,
                priority: 'high',
                triage_mode: 'autonomous',
                operational_status: 'waiting_provider',
                commercial_status: 'pending_approval',
                control_mode: 'agents',
                waiting_reason: null,
                waiting_on: null,
                version: 5,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
              intakeRow: null,
              triageJobRow: {
                id: '00000000-0000-4000-8000-000000000014',
                trigger: 'intake_submitted',
                started_at: new Date().toISOString(),
                deadline_at: new Date(Date.now() + 60_000).toISOString(),
                decided_at: new Date().toISOString(),
              },
              triageDecisionRow: {
                id: triageId,
                decision: 'autonomous',
                case_type: 'building_outage',
                decided_by: 'rules',
                reason: 'T7 daytime hot water outage',
                confidence: '0.85',
                latency_ms: 14,
                decided_at: new Date().toISOString(),
              },
              reservationRow: {
                id: rsvId,
                external_ref: 'rsv-03585cf0370c',
                customer_user_id: '00000000-0000-4000-b000-000000000001',
                channel_name: 'airbnbOfficial',
                lifecycle_state: 'during_stay',
                payment_state: 'paid',
                arrival_date: '2026-11-25',
                departure_date: '2026-11-29',
                check_in_time: '15:00',
                check_out_time: '11:00',
                total_price_minor: '54660',
                total_price_currency: 'EUR',
                total_paid_minor: '54660',
                guest: { firstName: 'Sarah', fullName: 'Sarah Whitfield', preferredLanguage: 'en', composition: { adults: 2, children: 0, infants: 0, pets: 0, numberOfGuests: 2 } },
                guest_notes: null,
                cancellation_policy: 'moderate',
              },
              unitRow: {
                id: '00000000-0000-4000-8000-000000000015',
                external_ref: 'unt-6afae923ccc8',
                pms_id: 'pms-21',
                parent_pms_id: null,
                name: 'Unit 21',
                unit_type: 'apartment',
                floor: 2,
                location_in_building: 'Front',
                max_occupancy: 2,
                max_pets_allowed: 0,
                technical: {},
                wifi: null,
                operational_notes: null,
              },
              propertyHierarchy: [],
              openJobs: [],
              recentMessages: [
                {
                  id: '00000000-0000-4000-8000-000000000016',
                  author_type: 'agent',
                  agent_id: 'concierge',
                  channel: 'chat',
                  visibility: 'public',
                  body: 'Already sent',
                  seq: 1,
                  created_at: new Date().toISOString(),
                },
              ],
              serviceRequests: [
                {
                  id: '00000000-0000-4000-8000-000000000017',
                  task_id: '00000000-0000-4000-8000-000000000018',
                  kind: 'maintenance',
                  status: 'requested',
                  provider_ref: 'prp-0efd576848a5:property_manager_external',
                  description: 'Requested',
                  scheduled_for: null,
                  accepted_at: null,
                },
              ],
              compensations: [],
              approvalRequests: [],
              humanTasks: [],
              evidence: [],
              tasks: [],
              conversationControl: { mode: 'agents', control_version: 0, owner_user_id: null, handback_summary: null },
              knowledgeDocs: [
                { kind: 'triage', doc_id: 'triage', version: 1, body: triageRules },
                { kind: 'cases', doc_id: 'cases', version: 1, body: caseCatalog },
                { kind: 'routing', doc_id: 'routing', version: 1, body: routing },
                { kind: 'compensation_policy', doc_id: policy.id, version: policy.version, body: policy },
              ],
            },
          },
        ];
      }
      if (q.includes('from public.cases') && q.includes('handling_class')) {
        return [{ handling_class: 'B_handled_fix_pending', handled_at: new Date() }];
      }
      return [];
    }) as unknown as DatabaseSql;
    (sqlStub as unknown as { json: (v: unknown) => unknown }).json = (v: unknown) => v;

    const worker = createResolutionWorker({
      sql: sqlStub,
      toolExecutor: {
        async executeTool(env: unknown) {
          toolCalls.push(String((env as { tool?: string }).tool));
          return { status: 'failed', errorCode: 'should_not_run', message: 'should not run', retryable: false };
        },
      },
      modelAdapter: {
        triageModel: 'fake',
        agentModel: 'fake',
        async generateStructured() {
          modelCalls.push(1);
          throw new Error('Model must not be called on idempotent replay');
        },
      },
      logger: createLogger(() => undefined),
    });

    const claimed = await worker.pollOnce();
    expect(claimed).toBe(1);
    expect(updateQueries.some((q) => q.includes('organization_id'))).toBe(true);
    expect(toolCalls).toHaveLength(0);
    expect(modelCalls).toHaveLength(0);

    // Direct engine replay check
    const replayOutcome = await runPlaybookEngine({
      sql: sqlStub,
      toolExecutor: {
        async executeTool(env: unknown) {
          toolCalls.push(String((env as { tool?: string }).tool));
          return { status: 'failed', errorCode: 'should_not_run', message: 'should not run', retryable: false };
        },
      },
      modelAdapter: {
        triageModel: 'fake',
        agentModel: 'fake',
        async generateStructured() {
          modelCalls.push(1);
          throw new Error('Model must not be called on idempotent replay');
        },
      },
      logger: createLogger(() => undefined),
      organizationId: orgId,
      caseId,
    });

    expect(replayOutcome.handlingClass).toBe('B_handled_fix_pending');
    expect(replayOutcome.slaClass).toBe('B');
    expect(replayOutcome.replayedSteps).toBeGreaterThanOrEqual(2);
    expect(toolCalls).toHaveLength(0);
    expect(modelCalls).toHaveLength(0);
    await worker.stop();
  });

  it('auto-closes Class A (info_request) cases via resolve_case with operational_status=resolved, case.resolved event, and timer cancellation', async () => {
    const recorded: ToolCallEnvelope[] = [];
    const emittedEvents: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    const caseStatusUpdates: string[] = [];
    const timerCancelQueries: string[] = [];
    let currentStatus = 'in_progress';

    const infoPb = loadPlaybook('info_request.yaml');
    const base = makeBaseContext();
    const kbEntries = [
      {
        id: 'KB-CHECKOUT-1',
        sourceRef: null,
        title: 'Standard check-in and check-out times',
        appliesTo: ['unt-test-1', 'prp-1', 'checkout', 'guest_faq'],
        reliability: 'trusted' as const,
        conflictsWith: [],
        note: null,
        guestSafe: true,
        body: 'Standard check-out time is 11:00 and self check-in starts at 15:00.',
      },
    ];
    const playbooks = new Map(base.knowledge.playbooks);
    playbooks.set(infoPb.id, infoPb);

    const ctx = makeBaseContext({
      caseData: {
        ...base.caseData,
        category: 'booking_schedule',
        subcategory: 'checkout',
        caseType: 'info_request',
        playbookId: infoPb.id,
        triageMode: 'autonomous',
        operationalStatus: 'in_progress',
      },
      intake: {
        ...base.intake!,
        summary: {
          ...base.intake!.summary,
          category: 'booking_schedule',
          subcategory: 'checkout',
          freeText: 'What time is check-out tomorrow?',
        },
      },
      existingTriage: {
        ...base.existingTriage!,
        decision: 'autonomous',
        caseType: 'info_request',
        reason: 'Standard check-out info inquiry',
      },
      recentMessages: [
        {
          id: '00000000-0000-4000-8000-0000000000aa',
          caseId: base.caseData.id,
          authorType: 'guest',
          agentId: null,
          visibility: 'public',
          channel: 'chat',
          body: 'What time is check-out tomorrow?',
          seq: 1,
          createdAt: new Date().toISOString(),
        },
      ],
      relevantKbEntries: kbEntries,
      knowledge: {
        ...base.knowledge,
        playbooks,
        kbEntries,
      },
    });

    let runSeq = 1;
    const sql = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join(' ');
        if (q.includes('insert into public.agent_runs')) {
          return [{ id: `00000000-0000-4000-8100-${String(runSeq++).padStart(12, '0')}` }];
        }
        if (q.includes('select version from public.cases')) {
          return [{ version: 2 }];
        }
        if (q.includes('update public.followup_timers') && q.includes('cancelled')) {
          timerCancelQueries.push(q);
          return [];
        }
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as DatabaseSql;

    const baseExecutor = createRecordingToolExecutor(recorded);
    const toolExecutor: ToolExecutor = {
      async executeTool(rawEnvelope: unknown, principal) {
        const env = rawEnvelope as ToolCallEnvelope;
        if (env.tool === 'resolve_case') {
          recorded.push(env);
          const input = env.input as {
            caseId: string;
            evidenceIds: string[];
            guestInformedMessageId: string;
          };
          const tx = Object.assign(
            async (strings: TemplateStringsArray) => {
              const q = strings.join(' ');
              if (q.includes('from public.evidence')) {
                return input.evidenceIds.map((id) => ({ id }));
              }
              if (q.includes('from public.messages')) {
                return [{ id: input.guestInformedMessageId }];
              }
              if (q.includes('update public.cases')) {
                caseStatusUpdates.push(q);
                if (q.includes("'resolved'")) currentStatus = 'resolved';
                return [];
              }
              return [];
            },
            { json: (v: unknown) => v },
          ) as unknown as ToolTxContext<'resolve_case'>['tx'];

          const outcome = await resolveCaseHandler({
            tx,
            envelope: env,
            input,
            organizationId: env.organizationId,
            actorRole: null,
            lockedCase: null,
            emitEvent: (ev) => {
              emittedEvents.push({ type: ev.type, payload: ev.payload });
            },
            enqueueOutbox: () => undefined,
          });
          if (outcome.kind !== 'ok') {
            return { status: 'failed', errorCode: 'resolve_failed', message: 'failed', retryable: false };
          }
          return {
            status: 'ok',
            output: outcome.output,
            caseVersion: 3,
            eventIds: ['00000000-0000-4000-8200-000000000999'],
            replayed: false,
          };
        }
        return baseExecutor.executeTool(rawEnvelope, principal);
      },
    };

    const toolCaller = createVersionAwareToolCaller({
      sql,
      toolExecutor,
      organizationId: ctx.organizationId,
      caseId: ctx.caseData.id,
      initialVersion: ctx.caseData.version,
    });
    const cpHandle = createMemoryLangGraphCheckpointer();

    const graph = buildCaseResolutionGraph(
      {
        sql,
        toolExecutor,
        modelAdapter: {
          triageModel: 'fake',
          agentModel: 'fake',
          async generateStructured() {
            throw new Error('No model call needed');
          },
        },
        logger: createLogger(() => undefined),
        context: ctx,
        toolCaller,
        localClock: { day: 'sat', hhmm: '10:00' },
        useModelForOperations: false,
        useModelForConsolidatedUpdate: false,
      },
      cpHandle.checkpointer,
    );

    const out = (await graph.invoke(
      {
        organizationId: ctx.organizationId,
        caseId: ctx.caseData.id,
        conversationId: ctx.caseData.conversationId,
        caseReference: ctx.caseData.reference,
        caseType: ctx.caseData.caseType,
        playbookId: ctx.caseData.playbookId,
        triageDecision: 'autonomous',
        triageId: ctx.existingTriage!.id,
        language: 'en',
      },
      { configurable: { thread_id: `class-a-${ctx.caseData.id}` } },
    )) as {
      handlingClass: string | null;
      consolidatedMessageId: string | null;
      verificationEvidenceId: string | null;
    };

    expect(out.handlingClass).toBe('A_closed');
    expect(out.consolidatedMessageId).toBeTruthy();
    expect(out.verificationEvidenceId).toBeTruthy();

    const resolveCall = recorded.find((e) => e.tool === 'resolve_case');
    expect(resolveCall).toBeDefined();
    expect(resolveCall?.idempotencyKey).toBe(`lg-resolve-class-a:${ctx.caseData.id}`);
    expect(resolveCall?.actor).toMatchObject({ type: 'agent', agentId: 'concierge' });
    expect(resolveCall?.input).toMatchObject({
      caseId: ctx.caseData.id,
      evidenceIds: [out.verificationEvidenceId],
      guestInformedMessageId: out.consolidatedMessageId,
    });

    expect(currentStatus).toBe('resolved');
    expect(caseStatusUpdates.some((q) => q.includes("operational_status = 'resolved'"))).toBe(true);
    expect(emittedEvents.some((ev) => ev.type === 'case.resolved')).toBe(true);
    expect(timerCancelQueries.length).toBeGreaterThanOrEqual(1);
    await cpHandle.close();
  });

  it('transitions case to verifying in postApprovalNode when auditor approves with no open services or pending approvals', async () => {
    const recorded: ToolCallEnvelope[] = [];
    const verifyingUpdates: string[] = [];
    const toolExecutor = createRecordingToolExecutor(recorded);
    let runSeq = 1;
    const sql = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join(' ');
        if (q.includes('insert into public.agent_runs')) {
          return [{ id: `00000000-0000-4000-8100-${String(runSeq++).padStart(12, '0')}` }];
        }
        if (q.includes('update public.cases') && q.includes("'verifying'")) {
          verifyingUpdates.push(q);
          return [{ version: 4 }];
        }
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as DatabaseSql;

    const s12Pb = loadPlaybook('compensation_followup.yaml');
    const ctx = makeBaseContext({
      caseData: {
        ...makeBaseContext().caseData,
        category: 'payments',
        subcategory: 'compensation_request',
        caseType: 'compensation_followup',
        playbookId: s12Pb.id,
        triageMode: 'auditor_approval',
      },
      existingTriage: {
        id: '00000000-0000-4000-8000-000000000013',
        decision: 'auditor_approval',
        caseType: 'compensation_followup',
        decidedBy: 'rules',
        reason: 'L2 channel refund needs auditor',
        confidence: 0.92,
        latencyMs: 11,
        decidedAt: new Date().toISOString(),
      },
    });
    const toolCaller = createVersionAwareToolCaller({
      sql,
      toolExecutor,
      organizationId: ctx.organizationId,
      caseId: ctx.caseData.id,
      initialVersion: ctx.caseData.version,
    });
    const cpHandle = createMemoryLangGraphCheckpointer();

    const graph = buildCaseResolutionGraph(
      {
        sql,
        toolExecutor,
        modelAdapter: {
          triageModel: 'fake',
          agentModel: 'fake',
          async generateStructured() {
            throw new Error('No model call needed');
          },
        },
        logger: createLogger(() => undefined),
        context: ctx,
        toolCaller,
        localClock: { day: 'sat', hhmm: '10:00' },
        useModelForOperations: false,
        useModelForConsolidatedUpdate: false,
        pauseOnApprovalInterrupt: true,
      },
      cpHandle.checkpointer,
    );

    const threadConfig = { configurable: { thread_id: `post-appr-${ctx.caseData.id}` } };
    const firstInvoke = (await graph.invoke(
      {
        organizationId: ctx.organizationId,
        caseId: ctx.caseData.id,
        conversationId: ctx.caseData.conversationId,
        caseReference: ctx.caseData.reference,
        caseType: ctx.caseData.caseType,
        playbookId: ctx.caseData.playbookId,
        triageDecision: 'auditor_approval',
        triageId: ctx.existingTriage!.id,
        language: 'en',
      },
      threadConfig,
    )) as { approvalRequestId: string | null };

    expect(verifyingUpdates).toHaveLength(0);

    await graph.invoke(
      new Command({
        resume: {
          organizationId: ctx.organizationId,
          caseId: ctx.caseData.id,
          requestId: firstInvoke.approvalRequestId!,
          decisionId: '00000000-0000-4000-8999-000000000002',
          action: 'request_refund',
          decision: 'approve',
          auditorUserId: '00000000-0000-4000-b000-000000000099',
          proposalVersion: 1,
          reason: null,
          executed: true,
          caseVersion: null,
        },
      }),
      threadConfig,
    );

    expect(verifyingUpdates).toHaveLength(1);
    expect(verifyingUpdates[0]).toContain("operational_status = 'verifying'");
    expect(verifyingUpdates[0]).toContain('public.service_requests');
    expect(verifyingUpdates[0]).toContain('public.approval_requests');
    await cpHandle.close();
  });
});
