/**
 * Test-only builders. Every object is parsed with the @arbio/contracts zod schema so fixtures can
 * never drift from the API contract. Not imported by app code.
 */
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MemoryRouter, Route, Routes } from 'react-router';
import { vi } from 'vitest';
import {
  AGENT_IDS,
  ActionEvent,
  AgentCard,
  ApprovalRequest,
  AuditBoardResponse,
  AuditCaseResponse,
  Case,
  CaseCard,
  CaseSeenMarker,
  ConversationControl,
  Evidence,
  ROLE_HOME,
  TriageDecision,
  computeCaseSla,
  slaDueAt as computeSlaDueAt,
  toKanbanColumn,
  type UiLocale,
} from '@arbio/contracts';
import type { z } from 'zod';
import { AuthProvider, type AuthClientLike, type MeData } from '../../../auth/AuthProvider';
import { I18nProvider } from '../../../i18n';
import type { ApiClient } from '../../../lib/api-client';
import { ThemeProvider } from '../../../theme/ThemeProvider';

export const ORG = '22222222-2222-4222-8222-222222222222';
export const AUDITOR: MeData = {
  userId: '33333333-3333-4333-8333-333333333333',
  organizationId: ORG,
  role: 'auditor',
  displayName: 'Sam Auditor',
  uiLocale: 'en',
  home: ROLE_HOME.auditor,
};

let counter = 0;
export function uuid(): string {
  counter += 1;
  return `00000000-0000-4000-8000-${counter.toString(16).padStart(12, '0')}`;
}

export const T0 = '2026-11-28T10:00:00.000+01:00';
export function at(offsetSeconds: number): string {
  return new Date(Date.parse(T0) + offsetSeconds * 1000).toISOString();
}

export function buildCase(overrides: Partial<z.input<typeof Case>> = {}) {
  return Case.parse({
    id: uuid(),
    organizationId: ORG,
    reference: 'ARB-1042',
    conversationId: uuid(),
    reservationId: uuid(),
    intakeId: null,
    category: 'apartment_equipment',
    subcategory: 'hot_water',
    caseType: 'no_hot_water',
    playbookId: null,
    playbookVersion: null,
    priority: 'high',
    triageMode: 'auditor_approval',
    operationalStatus: 'in_progress',
    commercialStatus: 'assessing',
    controlMode: 'agents',
    waitingReason: null,
    waitingOn: null,
    version: 3,
    createdAt: T0,
    updatedAt: at(120),
    resolvedAt: null,
    ...overrides,
  });
}

export function buildTriage(caseId: string, overrides: Partial<z.input<typeof TriageDecision>> = {}) {
  return TriageDecision.parse({
    id: uuid(),
    organizationId: ORG,
    caseId,
    trigger: 'intake_submitted',
    decision: 'auditor_approval',
    reason: 'Hot water outage matches playbook; coupon needs approval.',
    caseType: 'no_hot_water',
    matchedRuleIds: ['hot_water_outage'],
    confidence: 0.92,
    decidedBy: 'rules',
    startedAt: T0,
    decidedAt: at(4.2),
    latencyMs: 4200,
    deadlineMissed: false,
    decisionBudgetMissed: false,
    caseVersion: 1,
    ...overrides,
  });
}

export function buildSeen(
  c: Pick<z.infer<typeof Case>, 'id' | 'version' | 'updatedAt'>,
  overrides: Partial<z.input<typeof CaseSeenMarker>> = {},
) {
  return CaseSeenMarker.parse({
    caseId: c.id,
    auditorUserId: AUDITOR.userId,
    seenCaseVersion: c.version,
    seenEventSeq: 0,
    seenAt: c.updatedAt,
    ...overrides,
  });
}

export function buildCard(
  caseOverrides: Partial<z.input<typeof Case>> = {},
  extra: Partial<z.input<typeof CaseCard>> = {},
) {
  const c = buildCase(caseOverrides);
  const triage = extra.triage === undefined ? buildTriage(c.id) : extra.triage;
  const resolved = c.operationalStatus === 'resolved';
  const defaultSla = computeCaseSla({
    startedAt: c.createdAt,
    triagedAt: triage ? triage.decidedAt : null,
    firstReplyAt: triage ? new Date(Date.parse(c.createdAt) + 25_000).toISOString() : null,
    firstReplyByTemplate: false,
    handledAt: resolved ? (c.resolvedAt ?? c.updatedAt) : null,
    handlingClass: resolved ? 'A_closed' : null,
    now: c.updatedAt,
  });
  const sla = extra.sla ?? defaultSla;
  const slaDueAt = extra.slaDueAt === undefined ? computeSlaDueAt(sla) : extra.slaDueAt;
  const seen = extra.seen === undefined ? buildSeen(c) : extra.seen;

  return CaseCard.parse({
    case: c,
    column: toKanbanColumn(c.operationalStatus),
    triage,
    openTasks: [],
    pendingReviewIds: [],
    guestName: 'Mara Lindqvist',
    unitName: 'Balcony 21',
    slaDueAt,
    sla,
    seen,
    ...extra,
  });
}

export function buildAgents(overrides: Partial<Record<string, Partial<z.input<typeof AgentCard>>>> = {}) {
  return AGENT_IDS.map((agentId) =>
    AgentCard.parse({
      agentId,
      status: 'idle',
      currentCaseId: null,
      currentTaskId: null,
      currentAction: null,
      targetRef: null,
      updatedAt: T0,
      ...overrides[agentId],
    }),
  );
}

/**
 * Extra agent ids used to exercise a growing roster beyond the 7 contract agents.
 * None has an i18n key or colour token: they exercise every UI fallback.
 */
export const EXTRA_AGENT_IDS = ['night_ops', 'quality_check', 'housekeeping_lead', 'payments_desk'] as const;

/** Roster of `count` agents: the contract registry first (up to 7), then EXTRA_AGENT_IDS. */
export function buildAgentRoster(
  count: number,
  overrides: Partial<Record<string, Partial<z.input<typeof AgentCard>>>> = {},
): z.infer<typeof AgentCard>[] {
  const base = buildAgents(overrides);
  const extras = EXTRA_AGENT_IDS.slice(0, Math.max(0, count - base.length)).map((agentId) => {
    const template = AgentCard.parse({
      status: 'idle',
      currentCaseId: null,
      currentTaskId: null,
      currentAction: null,
      targetRef: null,
      updatedAt: T0,
      ...overrides[agentId],
      agentId: 'operations',
    });
    return { ...template, agentId } as unknown as z.infer<typeof AgentCard>;
  });
  return [...base, ...extras].slice(0, count);
}

export function buildReview(caseId: string, overrides: Partial<z.input<typeof ApprovalRequest>> = {}) {
  return ApprovalRequest.parse({
    id: uuid(),
    organizationId: ORG,
    caseId,
    taskId: null,
    runId: null,
    requestedByAgent: 'compensation',
    action: 'issue_coupon',
    params: { amount: { amountMinor: 2500, currency: 'EUR' }, reservationRef: 'rsv-0a1b2c3d4e5f' },
    summary: 'Goodwill coupon for 18 hours without hot water.',
    proposalHash: 'sha256:9f2c1e0b7a6d5c4b',
    proposalVersion: 2,
    policyId: 'demo_policy',
    policyVersion: 1,
    evidenceIds: [uuid()],
    verifierResult: { passed: true, reasons: ['Outage longer than 12 h is recorded'] },
    status: 'pending',
    createdAt: at(300),
    decidedAt: null,
    ...overrides,
  });
}

export function buildEvent(overrides: Partial<z.input<typeof ActionEvent>> = {}) {
  return ActionEvent.parse({
    id: uuid(),
    seq: 1,
    organizationId: ORG,
    conversationId: null,
    caseId: null,
    taskId: null,
    runId: null,
    parentRunId: null,
    actor: { type: 'agent', agentId: 'operations', runId: uuid() },
    type: 'service.requested',
    targetRef: null,
    tool: 'request_service',
    status: 'ok',
    publicSummary: null,
    payload: {},
    caseVersion: 2,
    createdAt: at(60),
    ...overrides,
  });
}

export function buildBoard(overrides: Partial<z.input<typeof AuditBoardResponse>> = {}) {
  return AuditBoardResponse.parse({
    agents: buildAgents(),
    cases: [],
    pendingReviews: [],
    lastEventSeq: 0,
    queues: [],
    serverTime: T0,
    ...overrides,
  });
}

export function buildControl(
  c: Pick<z.infer<typeof Case>, 'conversationId' | 'controlMode' | 'updatedAt'>,
  overrides: Partial<z.input<typeof ConversationControl>> = {},
) {
  return ConversationControl.parse({
    conversationId: c.conversationId,
    organizationId: ORG,
    mode: c.controlMode,
    ownerUserId: c.controlMode === 'human' ? AUDITOR.userId : null,
    controlVersion: 1,
    leaseExpiresAt: null,
    handbackSummary: null,
    updatedAt: c.updatedAt,
    ...overrides,
  });
}

export function buildEvidence(
  caseId: string,
  overrides: Partial<z.input<typeof Evidence>> = {},
) {
  return Evidence.parse({
    id: uuid(),
    organizationId: ORG,
    caseId,
    taskId: null,
    kind: 'photo',
    source: { type: 'guest', userId: uuid() },
    summary: 'Guest uploaded photo evidence',
    storagePath: `${ORG}/cases/${caseId}/photo.jpg`,
    data: {
      source: 'guest_photo',
      observedBy: 'guest',
      verifiedFact: false,
      attachmentId: uuid(),
      mimeType: 'image/jpeg',
      byteSize: 245_760,
      signedUrl: 'https://storage.arbio.local/signed/photo-1.jpg',
    },
    guestVisible: false,
    recordedAt: at(90),
    ...overrides,
  });
}

export function buildCaseResponse(overrides: Partial<z.input<typeof AuditCaseResponse>> = {}) {
  const card = overrides.card ? CaseCard.parse(overrides.card) : buildCard();
  return AuditCaseResponse.parse({
    card,
    events: [],
    reviews: [],
    messages: [],
    control: buildControl(card.case),
    serviceRequests: [],
    compensations: [],
    refunds: [],
    ...overrides,
  });
}

function fakeAuth(): AuthClientLike {
  return {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { access_token: 'auditor-token', user: { id: AUDITOR.userId } } },
        error: null,
      }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
      onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
  } as unknown as AuthClientLike;
}

export function renderAudit(
  ui: ReactNode,
  api: Partial<ApiClient>,
  {
    path = '/audit',
    route = '/audit',
    locale = 'en',
    supabaseClient,
  }: {
    path?: string;
    route?: string;
    locale?: UiLocale;
    supabaseClient?: SupabaseClient;
  } = {},
) {
  const apiClient = { getMe: vi.fn().mockResolvedValue(AUDITOR), ...api } as unknown as ApiClient;
  return render(
    <ThemeProvider initialTheme="light">
      <I18nProvider initialLocale={locale}>
        <AuthProvider authClient={fakeAuth()} apiClient={apiClient} supabaseClient={supabaseClient}>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path={route} element={ui} />
              <Route path="*" element={<p>other route</p>} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </I18nProvider>
    </ThemeProvider>,
  );
}
