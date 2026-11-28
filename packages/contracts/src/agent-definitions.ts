/**
 * v2.1: Agents as data (`knowledge/agents/<id>.yaml`).
 * Keeps the built-in 7-agent registry (`AGENT_REGISTRY` / `AGENT_TOOL_PERMISSIONS` / `AGENT_RUN_LIMITS`)
 * as the default set while letting organisations configure or extend agents declaratively via YAML
 * with a loader-side validator enforcing all safety, guest-voice, permission and SLA invariants.
 */
import { z } from 'zod';
import {
  AGENT_IDS,
  AGENT_REGISTRY,
  AGENT_RUN_LIMITS,
  AgentExecution,
  MAX_RUN_ATTEMPTS,
  ModelClass,
  RUN_LIMITS,
} from './agents.js';
import { Slug } from './intake.js';
import { HANDLING_WATCHDOG_AT_MS } from './sla.js';
import { AGENT_TOOL_PERMISSIONS, SYSTEM_TOOLS, ToolName } from './tools.js';

/** Free slug identifier for data-driven agent definitions (built-in AgentIds are valid slugs). */
export const AgentDefinitionId = Slug;
export type AgentDefinitionId = z.infer<typeof AgentDefinitionId>;

/** Tools that NO agent (built-in or custom) may ever hold — human-only or server-system tools. */
export const AGENT_FORBIDDEN_TOOLS = [
  ...SYSTEM_TOOLS,
  'submit_guest_intake',
  'record_service_acceptance',
  'record_review_decision',
  'take_conversation_control',
  'release_conversation_control',
  'record_evidence',
] as const satisfies readonly ToolName[];

const MONEY_TOOLS: readonly ToolName[] = ['issue_coupon', 'request_refund', 'propose_compensation'];

export const AgentTimeouts = z
  .object({
    /** Wall-clock cap for a single model step (real AbortSignal cancellation). */
    stepMs: z.number().int().positive(),
    /** Wall-clock cap for the entire branch including retries. */
    branchMs: z.number().int().positive(),
  })
  .refine((t) => t.stepMs <= t.branchMs, {
    message: 'timeouts.stepMs must be <= timeouts.branchMs',
    path: ['stepMs'],
  });
export type AgentTimeouts = z.infer<typeof AgentTimeouts>;

/**
 * Schema for `knowledge/agents/<id>.yaml`.
 * Mirrors the runtime identity, permissions, prompt reference and SLA caps of one agent.
 */
export const AgentDefinition = z.object({
  version: z.number().int().positive().default(1),
  id: AgentDefinitionId,
  /** 2–4 uppercase alphanumeric board code (e.g. "TRI", "CON", "OPS"). */
  code: z.string().regex(/^[A-Z0-9]{2,4}$/, 'expected 2-4 uppercase alphanumeric code'),
  /** i18n key for the agent display name, e.g. "agents.concierge.name". */
  labelKey: z.string().min(1),
  /** Optional i18n key for role description; defaults to `agents.<id>.role`. */
  roleKey: z.string().min(1).optional(),
  /** Stable visual identity CSS custom property suffix, e.g. "agent-concierge". */
  colorToken: z.string().regex(/^[a-z][a-z0-9-]*$/, 'expected lowercase CSS token suffix'),
  modelClass: ModelClass,
  execution: AgentExecution,
  /** Only the single guest-facing voice (Concierge) may set this to true. */
  speaksToGuest: z.boolean().default(false),
  /** Relative path or knowledge doc ref to the role prompt (e.g. "agents/concierge.md"). */
  instructionsRef: z.string().min(1),
  /** Server-enforced tool whitelist for this agent. */
  allowedTools: z.array(ToolName),
  /** Max model steps per run (must stay <= RUN_LIMITS.maxModelStepsPerRun). */
  maxSteps: z.number().int().min(1).max(RUN_LIMITS.maxModelStepsPerRun),
  /** Optional max tool calls per run (defaults to RUN_LIMITS.maxToolCallsPerRun). */
  maxToolCalls: z.number().int().min(1).max(RUN_LIMITS.maxToolCallsPerRun).optional(),
  /** Optional retries inside timeouts.branchMs (attempts = maxRetries + 1 <= MAX_RUN_ATTEMPTS). */
  maxRetries: z.number().int().min(0).max(MAX_RUN_ATTEMPTS - 1).optional(),
  timeouts: AgentTimeouts,
  /** Pipeline / UI display order when loaded dynamically. */
  order: z.number().int().nonnegative().optional(),
  enabled: z.boolean().default(true),
});
export type AgentDefinition = z.infer<typeof AgentDefinition>;

/**
 * Default agent definitions derived directly from the built-in 7-agent registry.
 * Used as the fallback set when an organisation has no `knowledge/agents/*.yaml` files.
 */
export const DEFAULT_AGENT_DEFINITIONS: readonly AgentDefinition[] = AGENT_REGISTRY.map((identity, index) => {
  const limits = AGENT_RUN_LIMITS[identity.id];
  return AgentDefinition.parse({
    version: 1,
    id: identity.id,
    code: identity.code,
    labelKey: identity.labelKey,
    roleKey: identity.roleKey,
    colorToken: identity.colorToken,
    modelClass: identity.modelClass,
    execution: identity.execution,
    speaksToGuest: identity.speaksToGuest,
    instructionsRef: `agents/${identity.id}.md`,
    allowedTools: [...AGENT_TOOL_PERMISSIONS[identity.id]],
    maxSteps: limits.maxModelSteps,
    maxToolCalls: limits.maxToolCalls,
    maxRetries: limits.maxRetries,
    timeouts: {
      stepMs: limits.stepTimeoutMs,
      branchMs: limits.branchTimeoutMs,
    },
    order: index,
    enabled: true,
  });
});

export interface AgentDefinitionValidationIssue {
  agentId: string;
  field: string;
  message: string;
}

export interface AgentDefinitionValidationResult {
  ok: boolean;
  definitions: AgentDefinition[];
  issues: AgentDefinitionValidationIssue[];
}

/**
 * Loader-side validator for a set of `knowledge/agents/<id>.yaml` documents.
 * Enforces schema validity plus platform-wide security and SLA invariants:
 *  - unique `id` and `code` across definitions;
 *  - no duplicate tools;
 *  - no system or human-only tools (`AGENT_FORBIDDEN_TOOLS`);
 *  - `publish_customer_update` allowed ONLY when `speaksToGuest === true`;
 *  - at most one enabled agent may have `speaksToGuest === true` (single guest voice);
 *  - foreground agents fit `RUN_LIMITS.runTimeoutMs` and `< HANDLING_WATCHDOG_AT_MS`;
 *  - background agents never speak to the guest or issue money.
 */
export function validateAgentDefinitions(rawDefinitions: readonly unknown[]): AgentDefinitionValidationResult {
  const issues: AgentDefinitionValidationIssue[] = [];
  const definitions: AgentDefinition[] = [];
  const seenIds = new Set<string>();
  const seenCodes = new Set<string>();
  const forbidden = new Set<ToolName>(AGENT_FORBIDDEN_TOOLS);

  for (let i = 0; i < rawDefinitions.length; i++) {
    const raw = rawDefinitions[i];
    const parsed = AgentDefinition.safeParse(raw);
    const fallbackId =
      raw && typeof raw === 'object' && 'id' in raw && typeof (raw as { id?: unknown }).id === 'string'
        ? (raw as { id: string }).id
        : `[${i}]`;
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        issues.push({
          agentId: fallbackId,
          field: issue.path.join('.') || '<root>',
          message: issue.message,
        });
      }
      continue;
    }

    const def = parsed.data;
    if (seenIds.has(def.id)) {
      issues.push({ agentId: def.id, field: 'id', message: `duplicate agent id "${def.id}"` });
    }
    seenIds.add(def.id);

    if (seenCodes.has(def.code)) {
      issues.push({ agentId: def.id, field: 'code', message: `duplicate agent code "${def.code}"` });
    }
    seenCodes.add(def.code);

    const seenTools = new Set<ToolName>();
    for (const tool of def.allowedTools) {
      if (seenTools.has(tool)) {
        issues.push({ agentId: def.id, field: 'allowedTools', message: `duplicate tool "${tool}"` });
      }
      seenTools.add(tool);

      if (forbidden.has(tool)) {
        issues.push({
          agentId: def.id,
          field: 'allowedTools',
          message: `tool "${tool}" is forbidden for agents (system or human-only)`,
        });
      }
      if (tool === 'publish_customer_update' && !def.speaksToGuest) {
        issues.push({
          agentId: def.id,
          field: 'allowedTools',
          message: 'only an agent with speaksToGuest=true may hold publish_customer_update',
        });
      }
      if (def.execution === 'background' && MONEY_TOOLS.includes(tool)) {
        issues.push({
          agentId: def.id,
          field: 'allowedTools',
          message: `background agent may not hold money tool "${tool}"`,
        });
      }
    }

    if (def.execution === 'background' && def.speaksToGuest) {
      issues.push({
        agentId: def.id,
        field: 'speaksToGuest',
        message: 'background agents may not speak to the guest',
      });
    }

    if (def.execution === 'foreground') {
      if (def.timeouts.branchMs > RUN_LIMITS.runTimeoutMs) {
        issues.push({
          agentId: def.id,
          field: 'timeouts.branchMs',
          message: `foreground branchMs (${def.timeouts.branchMs}) exceeds RUN_LIMITS.runTimeoutMs (${RUN_LIMITS.runTimeoutMs})`,
        });
      }
      if (def.timeouts.branchMs >= HANDLING_WATCHDOG_AT_MS) {
        issues.push({
          agentId: def.id,
          field: 'timeouts.branchMs',
          message: `foreground branchMs must stay below HANDLING_WATCHDOG_AT_MS (${HANDLING_WATCHDOG_AT_MS})`,
        });
      }
    }

    definitions.push(def);
  }

  const speakers = definitions.filter((d) => d.enabled && d.speaksToGuest);
  if (speakers.length > 1) {
    for (const s of speakers) {
      issues.push({
        agentId: s.id,
        field: 'speaksToGuest',
        message: `at most one enabled agent may speak to the guest (found: ${speakers.map((x) => x.id).join(', ')})`,
      });
    }
  }

  return { ok: issues.length === 0, definitions, issues };
}

/**
 * Resolves the active agent registry from optional data-loaded definitions, falling back to
 * `DEFAULT_AGENT_DEFINITIONS` when none are provided, or merging overrides/additions onto the
 * built-in set when `mergeWithDefaults` is true (default: true).
 */
export function resolveAgentRegistry(
  loaded?: readonly AgentDefinition[] | null,
  options: { mergeWithDefaults?: boolean } = {},
): AgentDefinition[] {
  if (!loaded || loaded.length === 0) {
    return DEFAULT_AGENT_DEFINITIONS.map((d) => ({ ...d, allowedTools: [...d.allowedTools], timeouts: { ...d.timeouts } }));
  }
  const mergeWithDefaults = options.mergeWithDefaults ?? true;
  if (!mergeWithDefaults) {
    return [...loaded].sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER));
  }

  const byId = new Map<string, AgentDefinition>();
  for (const d of DEFAULT_AGENT_DEFINITIONS) {
    byId.set(d.id, { ...d, allowedTools: [...d.allowedTools], timeouts: { ...d.timeouts } });
  }
  for (const d of loaded) {
    byId.set(d.id, { ...d, allowedTools: [...d.allowedTools], timeouts: { ...d.timeouts } });
  }

  const builtInOrder = new Map<string, number>(AGENT_IDS.map((id, i) => [id, i]));
  return [...byId.values()].sort((a, b) => {
    const oa = a.order ?? builtInOrder.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const ob = b.order ?? builtInOrder.get(b.id) ?? Number.MAX_SAFE_INTEGER;
    return oa !== ob ? oa - ob : a.id.localeCompare(b.id);
  });
}
