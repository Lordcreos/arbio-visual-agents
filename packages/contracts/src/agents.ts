import { z } from 'zod';
import { IsoDateTime, Uuid } from './common.js';
import { FIRST_REPLY_TEMPLATE_AT_MS, HANDLING_WATCHDOG_AT_MS, TRIAGE_DECISION_BUDGET_MS } from './sla.js';

/**
 * Agent roster, DERIVED FROM THE DATA (PRD §27, docs/AGENT_DESIGN.md) — not a fixed number.
 * Order = pipeline order = display order. Everything else (API, UI, evals, seed) must follow this
 * registry; nothing may hard-code a count. Orchestration is NOT an agent: a deterministic playbook
 * engine (router, rules, timers, fact guard) drives the case and agents are bounded steps inside it.
 */
export const AGENT_IDS = ['triage', 'concierge', 'operations', 'stays', 'compensation', 'verifier', 'sentinel'] as const;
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

/** fast = triage-class model (~0.5 s); main = agent model (~3.5 s/step); strong = no 60 s SLA. */
export const MODEL_CLASSES = ['fast', 'main', 'strong'] as const;
export const ModelClass = z.enum(MODEL_CLASSES);
export type ModelClass = z.infer<typeof ModelClass>;

/** foreground = runs inside a case's SLA clock; background = scheduled, only produces signals. */
export const AGENT_EXECUTIONS = ['foreground', 'background'] as const;
export const AgentExecution = z.enum(AGENT_EXECUTIONS);
export type AgentExecution = z.infer<typeof AgentExecution>;

/**
 * Static identity of each agent. Display strings are i18n keys (UI rule: no hardcoded text).
 * Only Concierge speaks to the guest (PRD §4, §27).
 */
export interface AgentIdentity {
  id: AgentId;
  /** 3-letter board code (Gate Board design). */
  code: string;
  /** i18n key of the display name. `nameKey` is kept as an alias of `labelKey`. */
  labelKey: string;
  nameKey: string;
  roleKey: string;
  speaksToGuest: boolean;
  /** Stable visual identity token (CSS custom property suffix), e.g. var(--color-agent-concierge). */
  colorToken: string;
  modelClass: ModelClass;
  execution: AgentExecution;
}

function identity(
  id: AgentId,
  code: string,
  modelClass: ModelClass,
  execution: AgentExecution,
  speaksToGuest = false,
): AgentIdentity {
  return {
    id,
    code,
    labelKey: `agents.${id}.name`,
    nameKey: `agents.${id}.name`,
    roleKey: `agents.${id}.role`,
    speaksToGuest,
    colorToken: `agent-${id}`,
    modelClass,
    execution,
  };
}

/** The registry, keyed by id. Key order = AGENT_IDS order. */
export const AGENTS: Readonly<Record<AgentId, AgentIdentity>> = {
  triage: identity('triage', 'TRI', 'fast', 'foreground'),
  concierge: identity('concierge', 'CON', 'main', 'foreground', true),
  operations: identity('operations', 'OPS', 'main', 'foreground'),
  stays: identity('stays', 'STA', 'main', 'foreground'),
  compensation: identity('compensation', 'CMP', 'fast', 'foreground'),
  verifier: identity('verifier', 'VER', 'main', 'foreground'),
  sentinel: identity('sentinel', 'SEN', 'strong', 'background'),
};

/** The same registry as an ordered list (roster order). Use this to render or to seed. */
export const AGENT_REGISTRY: readonly AgentIdentity[] = AGENT_IDS.map((id) => AGENTS[id]);

/** True when `ids` is exactly the registry roster, in registry order (no missing / extra / duplicate). */
export function matchesAgentRegistry(ids: readonly string[]): boolean {
  return ids.length === AGENT_IDS.length && AGENT_IDS.every((id, i) => ids[i] === id);
}

// ---------- Runs (one per agent invocation on a task) ----------

export const RUN_STATUSES = ['queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled'] as const;
export const RunStatus = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof RunStatus>;

/**
 * Absolute ceiling of attempts per task (DB check constraint). The EFFECTIVE number of attempts is
 * `AGENT_RUN_LIMITS[agent].maxRetries + 1` and is further cut by the clock — see `retryAllowed`.
 */
export const MAX_RUN_ATTEMPTS = 3;
/** Global hard caps per run (cost + loop protection). Per-agent budgets below are tighter. */
export const RUN_LIMITS = {
  maxToolCallsPerRun: 12,
  maxModelStepsPerRun: 8,
  maxOutputTokensPerStep: 1024,
  /** No foreground branch may run longer than this, retries included. */
  runTimeoutMs: 75_000,
  leaseMs: 90_000,
} as const;

/**
 * Per-agent budgets so ONE branch can never consume the 5 minutes (AGENT_DESIGN §6.2).
 * `stepTimeoutMs` cancels a single model call for real; `branchTimeoutMs` is the wall-clock cap of
 * the whole branch INCLUDING its retries. A branch that times out hands its part to a human task;
 * the other branches keep going.
 */
export interface AgentRunLimit {
  stepTimeoutMs: number;
  branchTimeoutMs: number;
  maxModelSteps: number;
  maxToolCalls: number;
  /** Retries inside branchTimeoutMs (attempts = maxRetries + 1 ≤ MAX_RUN_ATTEMPTS). */
  maxRetries: number;
}

export const AGENT_RUN_LIMITS: Readonly<Record<AgentId, AgentRunLimit>> = {
  triage: { stepTimeoutMs: 8_000, branchTimeoutMs: TRIAGE_DECISION_BUDGET_MS, maxModelSteps: 1, maxToolCalls: 2, maxRetries: 1 },
  /** First reply must be out before the 45 s template: 45 s − 20 s of triage. */
  concierge: {
    stepTimeoutMs: 20_000,
    branchTimeoutMs: FIRST_REPLY_TEMPLATE_AT_MS - TRIAGE_DECISION_BUDGET_MS,
    maxModelSteps: 2,
    maxToolCalls: 4,
    maxRetries: 1,
  },
  operations: { stepTimeoutMs: 25_000, branchTimeoutMs: 75_000, maxModelSteps: 3, maxToolCalls: 6, maxRetries: 1 },
  stays: { stepTimeoutMs: 25_000, branchTimeoutMs: 75_000, maxModelSteps: 3, maxToolCalls: 6, maxRetries: 1 },
  compensation: { stepTimeoutMs: 20_000, branchTimeoutMs: 75_000, maxModelSteps: 3, maxToolCalls: 6, maxRetries: 1 },
  verifier: { stepTimeoutMs: 30_000, branchTimeoutMs: 40_000, maxModelSteps: 1, maxToolCalls: 4, maxRetries: 1 },
  /** Background: no case clock. */
  sentinel: { stepTimeoutMs: 60_000, branchTimeoutMs: 180_000, maxModelSteps: 6, maxToolCalls: 12, maxRetries: 2 },
};

/**
 * May this branch start another attempt? Retries are bounded by the per-agent retry budget, by the
 * branch wall clock and (foreground agents) by the case watchdog — never by MAX_RUN_ATTEMPTS alone.
 * `attempt` is the attempt that just failed (1-based).
 */
export function retryAllowed(input: {
  agentId: AgentId;
  attempt: number;
  branchElapsedMs: number;
  /** ms since the case's T0; ignored for background agents. */
  caseElapsedMs: number;
}): boolean {
  const limit = AGENT_RUN_LIMITS[input.agentId];
  if (input.attempt >= MAX_RUN_ATTEMPTS || input.attempt > limit.maxRetries) return false;
  if (input.branchElapsedMs >= limit.branchTimeoutMs) return false;
  if (AGENTS[input.agentId].execution === 'foreground' && input.caseElapsedMs >= HANDLING_WATCHDOG_AT_MS) return false;
  return true;
}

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
