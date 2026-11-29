import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useI18n } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { agentBorderStyle, agentColorVar, agentFillStyle, useAgentLabels, type AgentKey } from '../lib/agents';
import { useAuditExtrasI18n } from '../lib/audit-extras-i18n';
import type { AgentCardLike } from '../lib/board-model';
import { keys } from '../lib/labels';
import { EXIT, INSTANT, SPRING_SETTLE, SPRING_TRAVEL } from '../lib/motion';
import {
  PRESENCE_GEOMETRY,
  getRelativeLayoutRect,
  measurePresenceLayout,
  type FocusRingLayout,
  type PresenceLayout,
  type PresenceTabLayout,
} from '../lib/presence-anchor';

/** Subtle presence trail for a recently-active or card-moving agent (100% real server data). */
export interface PresenceTrail {
  readonly agentId: AgentKey;
  readonly caseId: string;
  readonly action: string | null;
  readonly mode: 'moving' | 'recent';
}

export interface PresenceOverlayProps {
  /** Positioned `.lanes` container element that holds all stage columns and cards. */
  readonly container: HTMLDivElement | null;
  readonly agents: readonly AgentCardLike[];
  readonly roster: readonly AgentKey[];
  /** Recently-active or transitioning agents whose subtle trail cursors ride along with cards. */
  readonly trails?: readonly PresenceTrail[];
  /** Changes whenever cards move columns, enter/leave, or agent targets change. */
  readonly layoutVersion: string;
  /** Optional agent currently hovered/focused in AgentStrip for board-wide spotlighting. */
  readonly spotlightAgentId?: AgentKey | null;
}

interface TrailTabLayout extends PresenceTabLayout {
  readonly action: string | null;
  readonly mode: 'moving' | 'recent';
}

interface CombinedPresenceLayout {
  readonly active: PresenceLayout;
  readonly trailTabs: readonly TrailTabLayout[];
  readonly trailRings: readonly FocusRingLayout[];
}

const EMPTY_COMBINED: CombinedPresenceLayout = {
  active: { tabs: [], rings: [] },
  trailTabs: [],
  trailRings: [],
};

type SyncMode = 'initial' | 'travel' | 'snap';

function observeAnchors(ro: ResizeObserver | null, container: HTMLElement) {
  if (!ro) return;
  for (const el of container.querySelectorAll<HTMLElement>(
    '[data-target-ref]:not([data-agent-focus-ring]):not([data-trail-ring]), [data-case-id]',
  )) {
    ro.observe(el);
  }
}

function findCardByCaseId(container: HTMLElement, caseId: string): HTMLElement | null {
  for (const el of container.querySelectorAll<HTMLElement>('[data-case-id]')) {
    if (el.getAttribute('data-case-id') === caseId) return el;
  }
  return null;
}

function measureCombinedLayout(
  container: HTMLElement,
  agents: readonly AgentCardLike[],
  roster: readonly AgentKey[],
  trails: readonly PresenceTrail[],
  tabWidths: ReadonlyMap<AgentKey, number>,
): CombinedPresenceLayout {
  const active = measurePresenceLayout(container, agents, roster, tabWidths);
  if (trails.length === 0) {
    return { active, trailTabs: [], trailRings: [] };
  }

  const activeAgentIds = new Set(active.tabs.map((t) => t.agentId));
  const activeRingCaseIds = new Set(active.rings.map((r) => r.caseId));
  const rightmostLeftByCase = new Map<string, number>();
  for (const tab of active.tabs) {
    const prev = rightmostLeftByCase.get(tab.caseId);
    if (prev === undefined || tab.x < prev) rightmostLeftByCase.set(tab.caseId, tab.x);
  }

  const trailTabs: TrailTabLayout[] = [];
  const trailRings: FocusRingLayout[] = [];
  const seenTrailAgents = new Set<AgentKey>();

  for (const trail of trails) {
    if (activeAgentIds.has(trail.agentId) || seenTrailAgents.has(trail.agentId)) continue;
    const cardEl = findCardByCaseId(container, trail.caseId);
    if (!cardEl) continue;

    seenTrailAgents.add(trail.agentId);
    const rect = getRelativeLayoutRect(cardEl, container);
    const targetRef = cardEl.getAttribute('data-target-ref') ?? `case:${trail.caseId}`;
    const y = Math.round(rect.top - PRESENCE_GEOMETRY.tabHeight - PRESENCE_GEOMETRY.tabVerticalGap);
    const measured = tabWidths.get(trail.agentId);
    const width = measured && measured > 0 ? measured : 96;
    const existingLeft = rightmostLeftByCase.get(trail.caseId);
    const cursorRight =
      existingLeft !== undefined
        ? existingLeft - PRESENCE_GEOMETRY.tabGap
        : rect.left + rect.width - PRESENCE_GEOMETRY.tabRightInset;
    const rawX = cursorRight - width;
    const x = Math.round(rect.width > 0 ? Math.max(rect.left + 2, rawX) : rawX);
    rightmostLeftByCase.set(trail.caseId, x);

    trailTabs.push({
      agentId: trail.agentId,
      caseId: trail.caseId,
      targetRef,
      x,
      y,
      width,
      height: PRESENCE_GEOMETRY.tabHeight,
      action: trail.action,
      mode: trail.mode,
    });

    if (trail.mode === 'moving' && !activeRingCaseIds.has(trail.caseId)) {
      activeRingCaseIds.add(trail.caseId);
      trailRings.push({
        caseId: trail.caseId,
        targetRef,
        primaryAgentId: trail.agentId,
        agentIds: [trail.agentId],
        x: Math.round(rect.left - PRESENCE_GEOMETRY.ringOutset),
        y: Math.round(rect.top - PRESENCE_GEOMETRY.ringOutset),
        width: Math.round(rect.width + PRESENCE_GEOMETRY.ringOutset * 2),
        height: Math.round(rect.height + PRESENCE_GEOMETRY.ringOutset * 2),
        cardRect: rect,
      });
    }
  }

  return { active, trailTabs, trailRings };
}

function sameCombinedLayout(a: CombinedPresenceLayout, b: CombinedPresenceLayout): boolean {
  if (
    a.active.rings.length !== b.active.rings.length ||
    a.active.tabs.length !== b.active.tabs.length ||
    a.trailTabs.length !== b.trailTabs.length ||
    a.trailRings.length !== b.trailRings.length
  ) {
    return false;
  }
  const activeRingsEqual = a.active.rings.every((r, i) => {
    const o = b.active.rings[i]!;
    return (
      r.caseId === o.caseId &&
      r.primaryAgentId === o.primaryAgentId &&
      r.agentIds.join(',') === o.agentIds.join(',') &&
      r.x === o.x &&
      r.y === o.y &&
      r.width === o.width &&
      r.height === o.height
    );
  });
  if (!activeRingsEqual) return false;
  const activeTabsEqual = a.active.tabs.every((t, i) => {
    const o = b.active.tabs[i]!;
    return t.agentId === o.agentId && t.caseId === o.caseId && t.x === o.x && t.y === o.y;
  });
  if (!activeTabsEqual) return false;
  const trailTabsEqual = a.trailTabs.every((t, i) => {
    const o = b.trailTabs[i]!;
    return (
      t.agentId === o.agentId &&
      t.caseId === o.caseId &&
      t.mode === o.mode &&
      t.action === o.action &&
      t.x === o.x &&
      t.y === o.y
    );
  });
  if (!trailTabsEqual) return false;
  return a.trailRings.every((r, i) => {
    const o = b.trailRings[i]!;
    return r.caseId === o.caseId && r.x === o.x && r.y === o.y && r.width === o.width && r.height === o.height;
  });
}

/**
 * Board-level multi-agent live cursor & focus ring layer (WP-P6 / WP-S4, AC12):
 * - Figma/multiplayer animated SVG pointer cursors + colored identity pills (`CON · Drafting reply`,
 *   `OPS · Routing repair`, etc.) docked cleanly in the 28px gutter above target cards so they
 *   never cover card titles or buttons.
 * - Concentric 2px agent-colored focus rings with subtle top-edge anchors around active & moved cards.
 * - Subtle presence trail cursors for recently-active / transitioning agents so auditors see the
 *   swarm actively moving cases across all 6 Kanban columns.
 * - Glides smoothly across columns with SPRING_TRAVEL riding each card's FLIP animation, snaps on
 *   scroll/resize/font-load, watches every card anchor with ResizeObserver, and honors
 *   prefers-reduced-motion completely.
 */
export function PresenceOverlay({
  container,
  agents,
  roster,
  trails = [],
  layoutVersion,
  spotlightAgentId = null,
}: PresenceOverlayProps) {
  const { t } = useI18n();
  const { tx } = useAuditExtrasI18n();
  const { code } = useAgentLabels();
  const reduceMotion = useReducedMotion();
  const [combined, setCombined] = useState<CombinedPresenceLayout>(EMPTY_COMBINED);
  const [syncMode, setSyncMode] = useState<SyncMode>('initial');

  const tabNodeRefs = useRef<Map<AgentKey, HTMLDivElement>>(new Map());
  const tabWidthsRef = useRef<Map<AgentKey, number>>(new Map());
  const agentsRef = useRef(agents);
  const rosterRef = useRef(roster);
  const trailsRef = useRef(trails);
  const hasMeasuredRef = useRef(false);
  const lastContainerWidthRef = useRef<number>(0);

  agentsRef.current = agents;
  rosterRef.current = roster;
  trailsRef.current = trails;

  const agentById = new Map(agents.map((a) => [a.agentId, a]));

  function captureTabWidths() {
    for (const [agentId, node] of tabNodeRefs.current) {
      const w = node.offsetWidth;
      if (w > 0 && tabWidthsRef.current.get(agentId) !== w) {
        tabWidthsRef.current.set(agentId, w);
      }
    }
  }

  function syncMeasurements(el: HTMLDivElement | null, mode: SyncMode) {
    if (!el) return;
    captureTabWidths();
    const next = measureCombinedLayout(
      el,
      agentsRef.current,
      rosterRef.current,
      trailsRef.current,
      tabWidthsRef.current,
    );
    const resolvedMode: SyncMode = !hasMeasuredRef.current ? 'initial' : mode;
    hasMeasuredRef.current = true;
    lastContainerWidthRef.current = el.clientWidth;
    setSyncMode(resolvedMode);
    setCombined(next);
  }

  // Re-measure synchronously on mount (once container attaches) and every real board state change.
  useLayoutEffect(() => {
    if (!container) return;
    syncMeasurements(container, hasMeasuredRef.current ? 'travel' : 'initial');
    const raf = requestAnimationFrame(() => {
      captureTabWidths();
      const next = measureCombinedLayout(
        container,
        agentsRef.current,
        rosterRef.current,
        trailsRef.current,
        tabWidthsRef.current,
      );
      setCombined((curr) => (sameCombinedLayout(curr, next) ? curr : next));
    });
    return () => cancelAnimationFrame(raf);
  }, [container, layoutVersion]);

  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  useEffect(() => {
    if (!container) return;

    let rafId = 0;
    const scheduleSnap = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        syncMeasurements(container, 'snap');
      });
    };

    let reflowRafId = 0;
    const handleResizeObserve = () => {
      if (container.clientWidth !== lastContainerWidthRef.current) {
        scheduleSnap();
        return;
      }
      cancelAnimationFrame(reflowRafId);
      reflowRafId = requestAnimationFrame(() => {
        captureTabWidths();
        const next = measureCombinedLayout(
          container,
          agentsRef.current,
          rosterRef.current,
          trailsRef.current,
          tabWidthsRef.current,
        );
        setCombined((curr) => (sameCombinedLayout(curr, next) ? curr : next));
      });
    };

    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(handleResizeObserve) : null;
    resizeObserverRef.current = ro;
    ro?.observe(container);
    observeAnchors(ro, container);

    const scrollParent = container.parentElement;
    window.addEventListener('resize', scheduleSnap, { passive: true });
    window.addEventListener('scroll', scheduleSnap, { passive: true });
    container.addEventListener('scroll', scheduleSnap, { passive: true });
    scrollParent?.addEventListener('scroll', scheduleSnap, { passive: true });

    let cancelled = false;
    if (typeof document !== 'undefined' && 'fonts' in document && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) scheduleSnap();
      });
    }

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      cancelAnimationFrame(reflowRafId);
      ro?.disconnect();
      resizeObserverRef.current = null;
      window.removeEventListener('resize', scheduleSnap);
      window.removeEventListener('scroll', scheduleSnap);
      container.removeEventListener('scroll', scheduleSnap);
      scrollParent?.removeEventListener('scroll', scheduleSnap);
    };
  }, [container]);

  useEffect(() => {
    const ro = resizeObserverRef.current;
    if (!container || !ro) return;
    ro.disconnect();
    ro.observe(container);
    observeAnchors(ro, container);
  }, [container, layoutVersion]);

  const travelTransition = reduceMotion || syncMode !== 'travel' ? INSTANT : SPRING_TRAVEL;
  const settleTransition = reduceMotion ? INSTANT : SPRING_SETTLE;
  const exitTransition = reduceMotion ? INSTANT : EXIT;

  const { active, trailTabs, trailRings } = combined;

  return (
    <div
      aria-hidden="true"
      data-presence-layer
      className="pointer-events-none absolute inset-0 overflow-visible"
    >
      {/* Active agent focus rings: concentric 2px perimeter + top-edge anchor around targeted cards. */}
      <AnimatePresence initial={false}>
        {active.rings.map((ring) => {
          const isSpotlightTarget = spotlightAgentId !== null && ring.agentIds.includes(spotlightAgentId);
          const isDimmed = spotlightAgentId !== null && !isSpotlightTarget;
          const activeAgentId = isSpotlightTarget ? spotlightAgentId : ring.primaryAgentId;
          const anyWorking = ring.agentIds.some((id) => agentById.get(id)?.status === 'working');
          const elevated = isSpotlightTarget || anyWorking;

          return (
            <motion.div
              key={`ring:${ring.caseId}`}
              data-agent-focus-ring={ring.caseId}
              data-focus-agent={ring.primaryAgentId}
              data-focus-agents={ring.agentIds.join(',')}
              data-target-ref={ring.targetRef}
              data-spotlight={isSpotlightTarget ? 'true' : undefined}
              initial={
                reduceMotion || syncMode === 'initial'
                  ? { x: ring.x, y: ring.y, opacity: isDimmed ? 0.24 : 1, scale: 1 }
                  : { x: ring.x, y: ring.y, opacity: 0, scale: 0.98 }
              }
              animate={{ x: ring.x, y: ring.y, opacity: isDimmed ? 0.24 : 1, scale: 1 }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.98 }}
              transition={{
                x: travelTransition,
                y: travelTransition,
                opacity: settleTransition,
                scale: settleTransition,
              }}
              style={{
                ...agentBorderStyle(activeAgentId),
                width: ring.width > 0 ? `${ring.width}px` : undefined,
                height: ring.height > 0 ? `${ring.height}px` : undefined,
              }}
              className={cn(
                'audit-focus-ring pointer-events-none absolute top-0 left-0 overflow-hidden border-2 will-change-transform',
                isSpotlightTarget ? 'audit-z-ring-spotlight' : 'audit-z-ring',
                elevated && 'audit-focus-ring-active',
              )}
            >
              <span
                style={agentFillStyle(activeAgentId)}
                className={cn(
                  'absolute top-0 right-3 left-3 rounded-b-full transition-opacity duration-150 ease-standard motion-reduce:transition-none',
                  isSpotlightTarget ? 'h-[3px] opacity-100' : 'h-[2px] opacity-85',
                )}
              />
            </motion.div>
          );
        })}

        {/* Transient colored ring highlighting a card that just moved across columns */}
        {trailRings.map((ring) => (
          <motion.div
            key={`trail-ring:${ring.caseId}`}
            data-trail-ring={ring.caseId}
            data-trail-agent={ring.primaryAgentId}
            initial={
              reduceMotion
                ? { x: ring.x, y: ring.y, opacity: 0.78 }
                : { x: ring.x, y: ring.y, opacity: 0, scale: 0.98 }
            }
            animate={{ x: ring.x, y: ring.y, opacity: 0.78, scale: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.99 }}
            transition={{
              x: travelTransition,
              y: travelTransition,
              opacity: settleTransition,
              scale: settleTransition,
            }}
            style={{
              ...agentBorderStyle(ring.primaryAgentId),
              width: ring.width > 0 ? `${ring.width}px` : undefined,
              height: ring.height > 0 ? `${ring.height}px` : undefined,
            }}
            className="audit-focus-ring audit-z-ring pointer-events-none absolute top-0 left-0 border-[1.5px] border-dashed will-change-transform"
          />
        ))}
      </AnimatePresence>

      {/* Active Figma/multiplayer cursors: crisp SVG pointer + colored pill (CODE · currentAction) */}
      <AnimatePresence initial={false}>
        {active.tabs.map((tab) => {
          const fillColor = agentColorVar(tab.agentId);
          const agent = agentById.get(tab.agentId);
          const isWorking = agent?.status === 'working';
          const isSpotlight = spotlightAgentId === tab.agentId;
          const isDimmed = spotlightAgentId !== null && !isSpotlight;
          const targetScale = isSpotlight && !reduceMotion ? 1.06 : 1;
          const actionDetail = agent?.currentAction?.trim() || (agent ? t(keys.agentStatus(agent.status)) : null);

          return (
            <motion.div
              key={`tab:${tab.agentId}`}
              ref={(node) => {
                if (node) tabNodeRefs.current.set(tab.agentId, node);
                else tabNodeRefs.current.delete(tab.agentId);
              }}
              data-presence-tab={tab.agentId}
              data-presence-case={tab.caseId}
              data-presence-target={tab.targetRef}
              data-presence-working={isWorking ? 'true' : undefined}
              data-spotlight={isSpotlight ? 'true' : undefined}
              initial={
                reduceMotion || syncMode === 'initial'
                  ? { x: tab.x, y: tab.y, opacity: isDimmed ? 0.24 : 1, scale: targetScale }
                  : { x: tab.x, y: tab.y, opacity: 0, scale: 0.9 }
              }
              animate={{
                x: tab.x,
                y: tab.y,
                opacity: isDimmed ? 0.24 : 1,
                scale: targetScale,
              }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.9, transition: exitTransition }}
              transition={{
                x: travelTransition,
                y: travelTransition,
                opacity: settleTransition,
                scale: settleTransition,
              }}
              className={cn(
                'pointer-events-none absolute top-0 left-0 inline-flex items-end gap-[1px] will-change-transform',
                isSpotlight ? 'audit-z-presence-spotlight' : 'audit-z-presence',
              )}
            >
              {/* Crisp Figma-multiplayer angled pointer cursor pointing cleanly to the card edge */}
              <svg
                viewBox="0 0 20 20"
                width="16"
                height="16"
                aria-hidden="true"
                className="audit-cursor-pointer -mr-[2px] -mb-[4px] shrink-0"
              >
                <path
                  d="M3.4 16.6L8.1 3.1L11.4 9.0L17.5 10.6L3.4 16.6Z"
                  fill={fillColor}
                  stroke="var(--color-board)"
                  strokeWidth="1.9"
                  strokeLinejoin="round"
                />
              </svg>
              <span
                data-presence={tab.agentId}
                style={agentFillStyle(tab.agentId)}
                className={cn(
                  'audit-cap-trim inline-flex h-[22px] max-w-[208px] items-center gap-1.5 rounded-full px-2.5 font-code text-[10.5px] leading-none font-semibold tracking-[0.02em] whitespace-nowrap text-on-agent',
                  isSpotlight ? 'audit-cursor-badge-spotlight' : 'audit-cursor-badge',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-[5px] shrink-0 rounded-full bg-on-agent motion-reduce:animate-none',
                    isWorking ? 'audit-live-dot opacity-95' : 'opacity-50',
                  )}
                />
                <span className="shrink-0">{code(tab.agentId)}</span>
                {actionDetail && (
                  <span className="truncate font-normal opacity-95">· {actionDetail}</span>
                )}
              </span>
            </motion.div>
          );
        })}

        {/* Subtle presence trail cursors for recently-active / transitioning agents */}
        {trailTabs.map((trail) => {
          const fillColor = agentColorVar(trail.agentId);
          const isSpotlight = spotlightAgentId === trail.agentId;
          const isDimmed = spotlightAgentId !== null && !isSpotlight;
          const detail = trail.action?.trim() || tx('card.recent_trail');

          return (
            <motion.div
              key={`trail:${trail.agentId}`}
              ref={(node) => {
                if (node) tabNodeRefs.current.set(trail.agentId, node);
                else tabNodeRefs.current.delete(trail.agentId);
              }}
              data-presence-trail={trail.agentId}
              data-trail-case={trail.caseId}
              data-trail-mode={trail.mode}
              initial={
                reduceMotion || syncMode === 'initial'
                  ? { x: trail.x, y: trail.y, opacity: isDimmed ? 0.2 : trail.mode === 'moving' ? 0.92 : 0.72 }
                  : { x: trail.x, y: trail.y, opacity: 0, scale: 0.92 }
              }
              animate={{
                x: trail.x,
                y: trail.y,
                opacity: isDimmed ? 0.2 : trail.mode === 'moving' ? 0.92 : 0.72,
                scale: 1,
              }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92, transition: exitTransition }}
              transition={{
                x: travelTransition,
                y: travelTransition,
                opacity: settleTransition,
                scale: settleTransition,
              }}
              className="audit-z-presence pointer-events-none absolute top-0 left-0 inline-flex items-end gap-[1px] will-change-transform"
            >
              <svg
                viewBox="0 0 20 20"
                width="14"
                height="14"
                aria-hidden="true"
                className="audit-cursor-pointer -mr-[2px] -mb-[3px] shrink-0 opacity-85"
              >
                <path
                  d="M3.4 16.6L8.1 3.1L11.4 9.0L17.5 10.6L3.4 16.6Z"
                  fill={fillColor}
                  stroke="var(--color-board)"
                  strokeWidth="1.9"
                  strokeLinejoin="round"
                />
              </svg>
              <span
                style={agentFillStyle(trail.agentId)}
                className="audit-cap-trim audit-cursor-trail inline-flex h-[20px] max-w-[184px] items-center gap-1 rounded-full px-2 font-code text-[10px] leading-none font-semibold tracking-[0.02em] whitespace-nowrap text-on-agent"
              >
                <span className="shrink-0">{code(trail.agentId)}</span>
                <span className="truncate font-normal opacity-90">· {detail}</span>
              </span>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
