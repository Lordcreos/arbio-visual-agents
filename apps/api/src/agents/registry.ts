/**
 * Roster-agnostic, data-driven agent registry backed by `@arbio/contracts` v2.1
 * (`AgentDefinition`, `DEFAULT_AGENT_DEFINITIONS`, `resolveAgentRegistry`, `validateAgentDefinitions`).
 *
 * Organisations may override or extend agents via `knowledge_documents(kind='agent_definition')`
 * without editing code; built-in `DEFAULT_AGENT_DEFINITIONS` serves as the validated baseline.
 */
import {
  DEFAULT_AGENT_DEFINITIONS,
  resolveAgentRegistry,
  validateAgentDefinitions,
  type AgentDefinition,
  type AgentId,
  type ModelClass,
  type ToolName,
} from '@arbio/contracts';

export interface AgentConfig {
  readonly id: string;
  readonly code: string;
  readonly displayName: string;
  readonly instructionsDocId: string;
  readonly instructionsFile: string;
  readonly modelClass: ModelClass;
  readonly execution: 'foreground' | 'background';
  readonly speaksToGuest: boolean;
  readonly allowedTools: readonly ToolName[];
  readonly stepTimeoutMs: number;
  readonly branchTimeoutMs: number;
  readonly maxModelSteps: number;
  readonly maxToolCalls: number;
  readonly maxRetries: number;
  readonly enabled: boolean;
  readonly implemented: 'full' | 'minimal';
}

const MINIMAL_VARIANT_AGENTS: ReadonlySet<string> = new Set(['stays', 'sentinel']);

function toDisplayName(id: string): string {
  return id
    .split(/[_-]/)
    .filter((s) => s.length > 0)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join(' ');
}

export function definitionToAgentConfig(def: AgentDefinition): AgentConfig {
  return {
    id: def.id,
    code: def.code,
    displayName: toDisplayName(def.id),
    instructionsDocId: def.id,
    instructionsFile: def.instructionsRef.startsWith('knowledge/')
      ? def.instructionsRef
      : `knowledge/${def.instructionsRef}`,
    modelClass: def.modelClass,
    execution: def.execution,
    speaksToGuest: def.speaksToGuest,
    allowedTools: def.allowedTools,
    stepTimeoutMs: def.timeouts.stepMs,
    branchTimeoutMs: def.timeouts.branchMs,
    maxModelSteps: def.maxSteps,
    maxToolCalls: def.maxToolCalls ?? 12,
    maxRetries: def.maxRetries ?? 1,
    enabled: def.enabled,
    implemented: MINIMAL_VARIANT_AGENTS.has(def.id) ? 'minimal' : 'full',
  };
}

/**
 * Resolves the active agent configs for an organization from optional data-loaded
 * `AgentDefinition[]`, validating all security/SLA invariants via `validateAgentDefinitions`.
 */
export function resolveOrgAgentConfigs(
  loadedDefinitions?: readonly AgentDefinition[] | null,
): readonly AgentConfig[] {
  if (loadedDefinitions && loadedDefinitions.length > 0) {
    const validation = validateAgentDefinitions(loadedDefinitions);
    if (!validation.ok) {
      const details = validation.issues
        .map((i) => `${i.agentId}.${i.field}: ${i.message}`)
        .join('; ');
      throw new Error(`Invalid agent_definition knowledge documents: ${details}`);
    }
    return resolveAgentRegistry(validation.definitions).map(definitionToAgentConfig);
  }
  return resolveAgentRegistry(DEFAULT_AGENT_DEFINITIONS).map(definitionToAgentConfig);
}

const DEFAULT_CONFIGS = resolveOrgAgentConfigs(DEFAULT_AGENT_DEFINITIONS);

export const AGENT_REGISTRY: Readonly<Record<AgentId, AgentConfig>> = Object.fromEntries(
  DEFAULT_CONFIGS.map((cfg) => [cfg.id, cfg]),
) as Readonly<Record<AgentId, AgentConfig>>;

export function getAgentConfig(
  agentId: AgentId | string,
  loadedDefinitions?: readonly AgentDefinition[] | null,
): AgentConfig {
  if (loadedDefinitions && loadedDefinitions.length > 0) {
    const resolved = resolveOrgAgentConfigs(loadedDefinitions);
    const match = resolved.find((a) => a.id === agentId);
    if (match) return match;
  }
  const builtIn = AGENT_REGISTRY[agentId as AgentId];
  if (!builtIn) {
    throw new Error(`Unknown agent "${agentId}"`);
  }
  return builtIn;
}

export function listRegisteredAgents(
  loadedDefinitions?: readonly AgentDefinition[] | null,
): readonly AgentConfig[] {
  return loadedDefinitions && loadedDefinitions.length > 0
    ? resolveOrgAgentConfigs(loadedDefinitions)
    : DEFAULT_CONFIGS;
}

export function agentHasToolPermission(
  agentId: AgentId | string,
  tool: ToolName,
  loadedDefinitions?: readonly AgentDefinition[] | null,
): boolean {
  return getAgentConfig(agentId, loadedDefinitions).allowedTools.includes(tool);
}
