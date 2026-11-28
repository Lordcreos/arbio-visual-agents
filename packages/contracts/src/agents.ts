import { z } from 'zod';
import { IsoDateTime, Uuid } from './common.js';

/** Exactly four AI agents (PRD §4, AC05). Do not add a fifth. */
export const AGENT_IDS = ['concierge', 'operations', 'compensation', 'verifier'] as const;
export const AgentId = z.enum(AGENT_IDS);
export type AgentId = z.infer<typeof AgentId>;

/** Agent card states on /audit (PRD §6). */
export const AGENT_STATUSES = [
  'idle',
  'working',
  'waiting',
  'awaiting_review',
  'human_control',
  'blocked',
  'error',
  'done',
] as const;
export const AgentStatus = z.enum(AGENT_STATUSES);
export type AgentStatus = z.infer<typeof AgentStatus>;

/**
 * Static identity of each agent. Display strings are i18n keys (UI rule: no hardcoded text).
 * Only Concierge speaks to the guest (PRD §4).
 */
export interface AgentIdentity {
  id: AgentId;
  nameKey: string;
  roleKey: string;
  speaksToGuest: boolean;
  /** Stable visual identity token (CSS custom property suffix), e.g. var(--agent-concierge). */
  colorToken: string;
}

export const AGENTS: Readonly<Record<AgentId, AgentIdentity>> = {
  concierge: {
    id: 'concierge',
    nameKey: 'agents.concierge.name',
    roleKey: 'agents.concierge.role',
    speaksToGuest: true,
    colorToken: 'agent-concierge',
  },
  operations: {
    id: 'operations',
    nameKey: 'agents.operations.name',
    roleKey: 'agents.operations.role',
    speaksToGuest: false,
    colorToken: 'agent-operations',
  },
  compensation: {
    id: 'compensation',
    nameKey: 'agents.compensation.name',
    roleKey: 'agents.compensation.role',
    speaksToGuest: false,
    colorToken: 'agent-compensation',
  },
  verifier: {
    id: 'verifier',
    nameKey: 'agents.verifier.name',
    roleKey: 'agents.verifier.role',
    speaksToGuest: false,
    colorToken: 'agent-verifier',
  },
};

// ---------- Runs (one per agent invocation on a task) ----------

export const RUN_STATUSES = ['queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled'] as const;
export const RunStatus = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof RunStatus>;

/** PRD §11: max two retries per task → three attempts. */
export const MAX_RUN_ATTEMPTS = 3;
/** Hard caps per run (cost + loop protection). */
export const RUN_LIMITS = {
  maxToolCallsPerRun: 12,
  maxModelStepsPerRun: 8,
  maxOutputTokensPerStep: 1024,
  runTimeoutMs: 60_000,
  leaseMs: 90_000,
} as const;

export const AgentRun = z.object({
  id: Uuid,
  organizationId: Uuid,
  caseId: Uuid,
  taskId: Uuid.nullable(),
  agentId: AgentId,
  parentRunId: Uuid.nullable(),
  status: RunStatus,
  attempt: z.number().int().min(1).max(MAX_RUN_ATTEMPTS),
  /** Model id actually used (adapter-reported), e.g. "gemini-…". */
  model: z.string().nullable(),
  /** Public one-line summary of what the run did (no private reasoning). */
  summary: z.string().nullable(),
  errorCode: z.string().nullable(),
  leaseOwner: z.string().nullable(),
  leaseExpiresAt: IsoDateTime.nullable(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  startedAt: IsoDateTime.nullable(),
  finishedAt: IsoDateTime.nullable(),
  createdAt: IsoDateTime,
});
export type AgentRun = z.infer<typeof AgentRun>;

/** Concierge → specialist (or specialist → Verifier) hand-off, persisted with its task. */
export const Delegation = z.object({
  id: Uuid,
  organizationId: Uuid,
  caseId: Uuid,
  taskId: Uuid,
  fromAgent: AgentId,
  toAgent: AgentId,
  fromRunId: Uuid,
  /** Structured brief the specialist receives (not guest-visible). */
  brief: z.string().min(1).max(2000),
  createdAt: IsoDateTime,
});
export type Delegation = z.infer<typeof Delegation>;

/** Live card on /audit, derived server-side from runs + tasks. */
export const AgentCard = z.object({
  agentId: AgentId,
  status: AgentStatus,
  currentCaseId: Uuid.nullable(),
  currentTaskId: Uuid.nullable(),
  currentAction: z.string().nullable(),
  /** DOM anchor the focus cursor should point at (PRD §6, AC12), e.g. "case:<id>:task:<id>". */
  targetRef: z.string().nullable(),
  updatedAt: IsoDateTime,
});
export type AgentCard = z.infer<typeof AgentCard>;
