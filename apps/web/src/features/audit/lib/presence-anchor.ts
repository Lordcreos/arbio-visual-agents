import type { AgentStatus } from '@arbio/contracts';
import type { AgentKey } from './agents';
import { inRosterOrder } from './agents';

/** Agent states that display a docked presence tab and focus ring on the board. */
export const ACTING_AGENT_STATUSES: ReadonlySet<AgentStatus> = new Set<AgentStatus>([
  'working',
  'waiting',
  'awaiting_review',
  'blocked',
  'error',
]);

export interface AgentAnchorInput {
  readonly agentId: AgentKey;
  readonly status: AgentStatus;
  readonly currentCaseId: string | null;
  readonly targetRef?: string | null;
}

export interface LayoutRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface ResolvedAnchorTarget {
  readonly agentId: AgentKey;
  readonly caseId: string;
  readonly targetRef: string;
  readonly rect: LayoutRect;
}

export interface PresenceTabLayout {
  readonly agentId: AgentKey;
  readonly caseId: string;
  readonly targetRef: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface FocusRingLayout {
  readonly caseId: string;
  readonly targetRef: string;
  readonly primaryAgentId: AgentKey;
  readonly agentIds: readonly AgentKey[];
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly cardRect: LayoutRect;
}

export interface PresenceLayout {
  readonly tabs: readonly PresenceTabLayout[];
  readonly rings: readonly FocusRingLayout[];
}

/**
 * Geometry constants aligned with DESIGN.md › Presence tab & Layout:
 * - Gutter above every card is 28px (--gutter-presence).
 * - Tab is 22px tall, docked 4px above card top edge → 2px clear below card above, never overlaps card text.
 * - Multiple agents line up right-to-left 8px from the card's right edge with 5px gap.
 * - Focus ring sits 3px outside the card's border so it never touches card text.
 */
export const PRESENCE_GEOMETRY = {
  tabHeight: 22,
  tabGap: 5,
  tabRightInset: 8,
  tabVerticalGap: 4,
  defaultTabWidth: 58,
  ringOutset: 3,
} as const;

function findByAttr(container: ParentNode, attr: string, value: string): HTMLElement | null {
  const candidates = container.querySelectorAll<HTMLElement>(`[${attr}]`);
  for (const el of candidates) {
    if (el.hasAttribute('data-agent-focus-ring')) continue;
    if (el.getAttribute(attr) === value) return el;
  }
  return null;
}

/**
 * Resolves the DOM anchor element for an acting agent (AC12).
 * Supports exact `data-target-ref` (e.g. "case:ARB-1042" or "case:<id>:task:<id>"), parent prefix
 * ("case:<id>" from "case:<id>:task:<id>"), `case:<uuid>` mapped to `data-case-id`, and fallback
 * to `currentCaseId`.
 */
export function resolveTargetElement(container: ParentNode, agent: AgentAnchorInput): HTMLElement | null {
  if (!ACTING_AGENT_STATUSES.has(agent.status)) return null;

  const ref = agent.targetRef?.trim() ?? null;
  if (ref) {
    const exact = findByAttr(container, 'data-target-ref', ref);
    if (exact) return exact;

    // Nested ref like "case:<id>:task:<taskId>" → fall back to the case card if the task node isn't on the board.
    const parts = ref.split(':');
    if (parts.length >= 2 && parts[0] === 'case' && parts[1]) {
      const caseSegment = parts[1];
      const byParentRef = findByAttr(container, 'data-target-ref', `case:${caseSegment}`);
      if (byParentRef) return byParentRef;
      const byCaseId = findByAttr(container, 'data-case-id', caseSegment);
      if (byCaseId) return byCaseId;
    }
  }

  if (agent.currentCaseId) {
    const byCaseId = findByAttr(container, 'data-case-id', agent.currentCaseId);
    if (byCaseId) return byCaseId;
    const byCaseRef = findByAttr(container, 'data-target-ref', `case:${agent.currentCaseId}`);
    if (byCaseRef) return byCaseRef;
  }

  return null;
}

/**
 * Computes untransformed layout coordinates of `el` relative to `ancestor`'s content box.
 * Walking `offsetParent` reads the true destination layout position even while a FLIP CSS
 * transform is actively playing on `el`, so presence tabs ride to the card's exact target
 * (DESIGN.md › Presence tab › Travel). Falls back to `getBoundingClientRect` when `ancestor`
 * is not in the `offsetParent` chain (e.g. jsdom unit tests).
 */
export function getRelativeLayoutRect(el: HTMLElement, ancestor: HTMLElement): LayoutRect {
  let left = 0;
  let top = 0;
  let node: HTMLElement | null = el;
  let steps = 0;

  while (node && node !== ancestor && steps < 32) {
    left += node.offsetLeft;
    top += node.offsetTop;
    const parent = node.offsetParent as HTMLElement | null;
    if (parent && parent !== ancestor) {
      left -= parent.scrollLeft;
      top -= parent.scrollTop;
    }
    node = parent;
    steps += 1;
  }

  if (node === ancestor) {
    return {
      left,
      top,
      width: el.offsetWidth,
      height: el.offsetHeight,
    };
  }

  const elRect = el.getBoundingClientRect();
  const ancestorRect = ancestor.getBoundingClientRect();
  return {
    left: elRect.left - ancestorRect.left + ancestor.scrollLeft,
    top: elRect.top - ancestorRect.top + ancestor.scrollTop,
    width: elRect.width,
    height: elRect.height,
  };
}

/**
 * Pure geometry computation for docked presence tabs and agent focus rings.
 * - Multiple agents on the same card line up right-to-left in roster order in the gutter above.
 * - Tabs never overlap the card's bounding box (`y + tabHeight <= rect.top - tabVerticalGap`).
 * - Each targeted card gets one focus ring framed around its exact rect, coloured by its primary
 *   acting agent in roster order.
 */
export function computePresenceLayout(
  targets: readonly ResolvedAnchorTarget[],
  roster: readonly AgentKey[],
  tabWidths: ReadonlyMap<AgentKey, number> = new Map(),
): PresenceLayout {
  const byCase = new Map<string, { targetRef: string; rect: LayoutRect; agentIds: AgentKey[] }>();

  for (const target of targets) {
    const existing = byCase.get(target.caseId);
    if (existing) {
      if (!existing.agentIds.includes(target.agentId)) existing.agentIds.push(target.agentId);
    } else {
      byCase.set(target.caseId, {
        targetRef: target.targetRef,
        rect: target.rect,
        agentIds: [target.agentId],
      });
    }
  }

  const tabs: PresenceTabLayout[] = [];
  const rings: FocusRingLayout[] = [];

  for (const [caseId, group] of byCase) {
    const ordered = inRosterOrder(group.agentIds, roster);
    const { rect, targetRef } = group;
    const y = Math.round(rect.top - PRESENCE_GEOMETRY.tabHeight - PRESENCE_GEOMETRY.tabVerticalGap);
    let cursorRight = rect.left + rect.width - PRESENCE_GEOMETRY.tabRightInset;

    for (const agentId of ordered) {
      const measured = tabWidths.get(agentId);
      const width = measured && measured > 0 ? measured : PRESENCE_GEOMETRY.defaultTabWidth;
      const rawX = cursorRight - width;
      const x = Math.round(rect.width > 0 ? Math.max(rect.left + 2, rawX) : rawX);
      tabs.push({
        agentId,
        caseId,
        targetRef,
        x,
        y,
        width,
        height: PRESENCE_GEOMETRY.tabHeight,
      });
      cursorRight = x - PRESENCE_GEOMETRY.tabGap;
    }

    rings.push({
      caseId,
      targetRef,
      primaryAgentId: ordered[0]!,
      agentIds: ordered,
      x: Math.round(rect.left - PRESENCE_GEOMETRY.ringOutset),
      y: Math.round(rect.top - PRESENCE_GEOMETRY.ringOutset),
      width: Math.round(rect.width + PRESENCE_GEOMETRY.ringOutset * 2),
      height: Math.round(rect.height + PRESENCE_GEOMETRY.ringOutset * 2),
      cardRect: rect,
    });
  }

  // Stable order for tabs (roster order) so React keys and animations stay deterministic.
  const rosterIndex = new Map(roster.map((id, i) => [id, i]));
  tabs.sort((a, b) => (rosterIndex.get(a.agentId) ?? roster.length) - (rosterIndex.get(b.agentId) ?? roster.length));

  return { tabs, rings };
}

/** Measures all active agent anchors inside `container` using untransformed layout geometry. */
export function measurePresenceLayout(
  container: HTMLElement,
  agents: readonly AgentAnchorInput[],
  roster: readonly AgentKey[],
  tabWidths: ReadonlyMap<AgentKey, number> = new Map(),
): PresenceLayout {
  const resolved: ResolvedAnchorTarget[] = [];
  for (const agent of agents) {
    const el = resolveTargetElement(container, agent);
    if (!el) continue;
    const caseId = el.getAttribute('data-case-id') ?? agent.currentCaseId ?? agent.targetRef ?? agent.agentId;
    const targetRef = el.getAttribute('data-target-ref') ?? agent.targetRef ?? `case:${caseId}`;
    resolved.push({
      agentId: agent.agentId,
      caseId,
      targetRef,
      rect: getRelativeLayoutRect(el, container),
    });
  }
  return computePresenceLayout(resolved, roster, tabWidths);
}
