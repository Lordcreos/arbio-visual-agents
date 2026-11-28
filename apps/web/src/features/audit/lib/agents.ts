import type { CSSProperties } from 'react';
import { AGENTS, AGENT_IDS } from '@arbio/contracts';
import { isTranslationKey, useI18n, type TranslationKey } from '../../../i18n';

/**
 * Agent identity is data-driven: the roster comes from the API (`AuditBoardResponse.agents`) or,
 * before it loads, from the contract registry `AGENTS`. Nothing here assumes a count or an id, so
 * the console works with 4–8 agents. Ids are treated as open strings (the contract enum may grow).
 */
export type AgentKey = string;

interface AgentLike {
  readonly agentId: string;
}

/** Contract registry entry when the id is known there (name key + colour token). */
function registryEntry(agentId: AgentKey) {
  return (AGENTS as Readonly<Record<string, (typeof AGENTS)[keyof typeof AGENTS]>>)[agentId] ?? null;
}

/** Roster order: API response order when present, otherwise the contract registry order. */
export function agentRoster(cards: readonly AgentLike[] | null | undefined): AgentKey[] {
  if (cards && cards.length > 0) {
    const seen = new Set<string>();
    return cards.map((c) => c.agentId).filter((id) => (seen.has(id) ? false : (seen.add(id), true)));
  }
  return [...AGENT_IDS];
}

/** Sorts a subset of agent ids by roster order (unknown ids keep their relative order at the end). */
export function inRosterOrder(ids: Iterable<AgentKey>, roster: readonly AgentKey[]): AgentKey[] {
  const index = new Map(roster.map((id, i) => [id, i]));
  return [...new Set(ids)].sort((a, b) => (index.get(a) ?? roster.length) - (index.get(b) ?? roster.length));
}

/** Fallback 3-letter board code: first three letters of the id, uppercased ("triage_bot" → "TRI"). */
export function deriveAgentCode(agentId: AgentKey): string {
  const letters = agentId.replace(/[^a-z0-9]/gi, '');
  return (letters.slice(0, 3) || '???').toUpperCase().padEnd(3, '·');
}

/** "night_ops" → "Night ops": last-resort display name when no i18n key exists for the id. */
function humanize(agentId: AgentKey): string {
  const words = agentId.replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function colorToken(agentId: AgentKey): string {
  return registryEntry(agentId)?.colorToken ?? `agent-${agentId}`;
}

/** CSS custom property reference for an agent's fill colour, with a contrast-safe fallback. */
export function agentColorVar(agentId: AgentKey): string {
  return `var(--color-${colorToken(agentId)}, var(--color-agent-fallback, var(--color-board-text-muted)))`;
}

/**
 * Agent fill as a token reference with a neutral, contrast-safe fallback when the agent has no
 * colour token yet (`--color-agent-fallback` → board muted text, ≥ 4.5:1 with `on-agent`).
 */
export function agentFillStyle(agentId: AgentKey): CSSProperties {
  return {
    backgroundColor: agentColorVar(agentId),
  };
}

/** Agent colour as a border/ring token (used for AC12 focus rings on active cards). */
export function agentBorderStyle(agentId: AgentKey): CSSProperties {
  return {
    borderColor: agentColorVar(agentId),
  };
}

/** Agent colour as text on paper, with the muted-text token as fallback. */
export function agentTextStyle(agentId: AgentKey): CSSProperties {
  return {
    color: `var(--color-${colorToken(agentId)}-text, var(--color-agent-fallback-text, var(--color-text-muted)))`,
  };
}

/** i18n keys derived from the id: `agents.<id>.name` and `audit.agent_code.<id>`. */
export function agentNameKeyFor(agentId: AgentKey): string {
  return registryEntry(agentId)?.nameKey ?? `agents.${agentId}.name`;
}

export function agentCodeKeyFor(agentId: AgentKey): string {
  return `audit.agent_code.${agentId}`;
}

export function useAgentLabels() {
  const { t } = useI18n();
  const translateOr = (key: string, fallback: string) =>
    isTranslationKey(key) ? t(key as TranslationKey) : fallback;
  return {
    name: (agentId: AgentKey) => translateOr(agentNameKeyFor(agentId), humanize(agentId)),
    code: (agentId: AgentKey) =>
      registryEntry(agentId)?.code ?? translateOr(agentCodeKeyFor(agentId), deriveAgentCode(agentId)),
  };
}

/**
 * Columns for the agent strip at ≥1100px: up to 4 in one row; 5–8 split into two balanced rows
 * (5 → 3+2, 7 → 4+3, 8 → 4+4) so cards never get narrower than at 4-up.
 */
export function agentStripColumns(count: number): number {
  if (count <= 4) return Math.max(1, count);
  return Math.ceil(count / 2);
}
