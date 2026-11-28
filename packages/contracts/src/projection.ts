/**
 * Public projection for the guest (AC17). The guest API and guest Realtime channels expose ONLY
 * these shapes. Internal notes, tool payloads, specialist results, triage reasons/confidence,
 * other guests' data and private reasoning never appear here.
 */
import { z } from 'zod';
import { Case, ServiceRequest } from './case.js';
import { Channel, IsoDateTime, Money, SimulationKind, Uuid } from './common.js';
import { Compensation, RefundRequest } from './compensation.js';
import { Message } from './conversation.js';
import { IntakeCategory, Slug } from './intake.js';
import { TriageDecision } from './triage.js';

/** Compact case status used by tools and the auditor board. */
export const CaseStatusSnapshot = Case.pick({
  id: true,
  reference: true,
  category: true,
  subcategory: true,
  caseType: true,
  priority: true,
  triageMode: true,
  operationalStatus: true,
  commercialStatus: true,
  controlMode: true,
  waitingReason: true,
  version: true,
  updatedAt: true,
});
export type CaseStatusSnapshot = z.infer<typeof CaseStatusSnapshot>;

/** Honest guest-facing status. Each maps to an i18n key `guest.status.<value>`. */
export const PUBLIC_CASE_STATUSES = [
  'received',
  'triaging',
  'being_handled',
  'awaiting_staff_review',
  'escalated_to_team',
  'human_agent',
  'waiting_on_you',
  'service_requested',
  'service_confirmed',
  'verifying',
  'resolved',
  'reopened',
] as const;
export const PublicCaseStatus = z.enum(PUBLIC_CASE_STATUSES);
export type PublicCaseStatus = z.infer<typeof PublicCaseStatus>;

/** Triage as the guest may see it: who handles it, never why/how confident. */
export const PublicTriage = z.strictObject({
  state: z.enum(['pending', 'decided']),
  handledBy: z.enum(['assistant', 'assistant_with_staff_review', 'staff_team']).nullable(),
  decidedAt: IsoDateTime.nullable(),
});

export const PublicService = z.strictObject({
  kind: z.string(),
  status: z.enum(['requested', 'confirmed', 'completed', 'unavailable']),
  /** Only present once a real acceptance is recorded (AC07). */
  scheduledFor: IsoDateTime.nullable(),
  simulated: z.boolean(),
});

export const PublicBenefit = z.strictObject({
  kind: z.enum(['coupon', 'discount']),
  status: z.enum(['under_review', 'issued', 'delivered', 'redeemed', 'expired']),
  /** Amount and code only once actually issued (PRD §5 step 9). */
  value: Money.nullable(),
  code: z.string().nullable(),
  expiresAt: IsoDateTime.nullable(),
  simulated: z.boolean(),
});

export const PublicRefund = z.strictObject({
  amount: Money,
  /** "requested"/"processing" — never "money returned" until provider completion. */
  status: z.enum(['under_review', 'requested', 'processing', 'completed', 'declined']),
  reference: z.string().nullable(),
  simulated: z.boolean(),
});

export const PublicMessage = z.strictObject({
  id: Uuid,
  author: z.enum(['guest', 'assistant', 'staff', 'system']),
  channel: Channel,
  body: z.string(),
  seq: z.number().int().nonnegative(),
  createdAt: IsoDateTime,
});
export type PublicMessage = z.infer<typeof PublicMessage>;

export const PublicCase = z.strictObject({
  id: Uuid,
  reference: z.string(),
  category: IntakeCategory,
  subcategory: Slug.nullable(),
  status: PublicCaseStatus,
  triage: PublicTriage,
  services: z.array(PublicService),
  benefits: z.array(PublicBenefit),
  refunds: z.array(PublicRefund),
  humanInControl: z.boolean(),
  messages: z.array(PublicMessage),
  simulatedLabels: z.array(SimulationKind),
  version: z.number().int().nonnegative(),
  updatedAt: IsoDateTime,
});
export type PublicCase = z.infer<typeof PublicCase>;

export interface InternalCaseView {
  case: Case;
  triage: TriageDecision | null;
  serviceRequests: ServiceRequest[];
  compensations: Compensation[];
  refunds: RefundRequest[];
  messages: Message[];
}

function publicStatus(view: InternalCaseView): PublicCaseStatus {
  const c = view.case;
  if (c.controlMode === 'human') return 'human_agent';
  if (!view.triage) return c.operationalStatus === 'new' ? 'triaging' : 'received';
  switch (c.operationalStatus) {
    case 'new':
    case 'reviewing':
      return 'received';
    case 'in_progress':
      return 'being_handled';
    case 'waiting_provider': {
      const confirmed = view.serviceRequests.some((s) => s.status === 'accepted' || s.status === 'scheduled');
      return confirmed ? 'service_confirmed' : 'service_requested';
    }
    case 'waiting_customer':
      return 'waiting_on_you';
    case 'awaiting_review':
      return 'awaiting_staff_review';
    case 'waiting_human':
      return 'escalated_to_team';
    case 'verifying':
      return 'verifying';
    case 'resolved':
      return 'resolved';
    case 'reopened':
      return 'reopened';
  }
}

const HANDLED_BY = {
  autonomous: 'assistant',
  auditor_approval: 'assistant_with_staff_review',
  human_escalation: 'staff_team',
} as const;

function publicService(s: ServiceRequest): z.infer<typeof PublicService> {
  const confirmed = s.status === 'accepted' || s.status === 'scheduled';
  const status =
    s.status === 'completed'
      ? 'completed'
      : confirmed
        ? 'confirmed'
        : s.status === 'requested'
          ? 'requested'
          : 'unavailable';
  return {
    kind: s.kind,
    status,
    scheduledFor: confirmed || s.status === 'completed' ? s.scheduledFor : null,
    simulated: s.simulation !== null,
  };
}

const ISSUED = new Set(['issued', 'delivered', 'redeemed', 'expired']);

function publicBenefit(c: Compensation): z.infer<typeof PublicBenefit> | null {
  if (c.status === 'pending_approval' || c.status === 'approved') {
    return { kind: c.kind, status: 'under_review', value: null, code: null, expiresAt: null, simulated: c.simulation !== null };
  }
  if (!ISSUED.has(c.status)) return null; // proposed / rejected / cancelled stay internal
  return {
    kind: c.kind,
    status: c.status as 'issued' | 'delivered' | 'redeemed' | 'expired',
    value: c.value,
    code: c.code,
    expiresAt: c.expiresAt,
    simulated: c.simulation !== null,
  };
}

function publicRefund(r: RefundRequest): z.infer<typeof PublicRefund> | null {
  const map = {
    proposed: null,
    pending_approval: 'under_review',
    requested: 'requested',
    provider_accepted: 'processing',
    completed: 'completed',
    failed: 'declined',
    rejected: 'declined',
    cancelled: null,
  } as const;
  const status = map[r.status];
  if (!status) return null;
  return { amount: r.amount, status, reference: r.providerRefundRef, simulated: true };
}

function publicMessage(m: Message): z.infer<typeof PublicMessage> | null {
  if (m.visibility !== 'public') return null;
  const author =
    m.authorType === 'guest' ? 'guest' : m.authorType === 'agent' ? 'assistant' : m.authorType === 'auditor' ? 'staff' : 'system';
  return { id: m.id, author, channel: m.channel, body: m.body, seq: m.seq, createdAt: m.createdAt };
}

/** Pure projection. The API must return `PublicCase.parse(toPublicCase(view))`. */
export function toPublicCase(view: InternalCaseView): PublicCase {
  const services = view.serviceRequests.map(publicService);
  const benefits = view.compensations.map(publicBenefit).filter((b) => b !== null);
  const refunds = view.refunds.map(publicRefund).filter((r) => r !== null);
  const simulated = new Set<z.infer<typeof SimulationKind>>();
  for (const s of view.serviceRequests) if (s.simulation) simulated.add(s.simulation.kind);
  for (const c of view.compensations) if (c.simulation && ISSUED.has(c.status)) simulated.add(c.simulation.kind);
  for (const r of view.refunds) if (publicRefund(r)) simulated.add(r.simulation.kind);

  return PublicCase.parse({
    id: view.case.id,
    reference: view.case.reference,
    category: view.case.category,
    subcategory: view.case.subcategory,
    status: publicStatus(view),
    triage: view.triage
      ? { state: 'decided', handledBy: HANDLED_BY[view.triage.decision], decidedAt: view.triage.decidedAt }
      : { state: 'pending', handledBy: null, decidedAt: null },
    services,
    benefits,
    refunds,
    humanInControl: view.case.controlMode === 'human',
    messages: view.messages
      .map(publicMessage)
      .filter((m) => m !== null)
      .sort((a, b) => a.seq - b.seq),
    simulatedLabels: [...simulated].sort(),
    version: view.case.version,
    updatedAt: view.case.updatedAt,
  });
}
