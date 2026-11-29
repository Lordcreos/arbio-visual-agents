import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { cn } from '../../../lib/cn';
import { agentBorderStyle, agentColorVar, agentFillStyle, useAgentLabels, type AgentKey } from '../lib/agents';
import { useAuditExtrasI18n } from '../lib/audit-extras-i18n';
import type { AgentCardLike } from '../lib/board-model';
import { cursorVerbKeyForAgent, formatCursorAction } from '../lib/labels';
import { EXIT, INSTANT, SPRING_SETTLE, SPRING_TRAVEL } from '../lib/motion';
import {
  PRESENCE_GEOMETRY,
  getRelativeLayoutRect,
  measurePresenceLayout,
  type FocusRingLayout,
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
  /** Optional agent currently hovered/focused for board-wide spotlighting. */
  readonly spotlightAgentId?: AgentKey | null;
}

interface ActiveTabLayout extends PresenceTabLayout {
  readonly compact: boolean;
  readonly maxPillWidth: number;
}

interface TrailTabLayout extends PresenceTabLayout {
  readonly action: string | null;
  readonly mode: 'moving' | 'recent';
  readonly compact: boolean;
  readonly maxPillWidth: number;
}

interface CombinedPresenceLayout {
  readonly activeTabs: readonly ActiveTabLayout[];
  readonly activeRings: readonly FocusRingLayout[];
  readonly trailTabs: readonly TrailTabLayout[];
  readonly trailRings: readonly FocusRingLayout[];
}

const EMPTY_COMBINED: CombinedPresenceLayout = {
  activeTabs: [],
  activeRings: [],
  trailTabs: [],
  trailRings: [],
};

const COMPACT_TAB_WIDTH = 48;
const MAX_CURSOR_PILL_WIDTH = 136;

function widthCacheKey(agentId: AgentKey, compact: boolean): string {
  return `${agentId}:${compact ? 'c' : 'f'}`;
}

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

/**
 * Checks whether a card is inside its vertically-scrollable column viewport so floating cursors
 * never bleed over column headers or outside the Kanban frame when a lane is scrolled.
 * Returns true in jsdom (clientHeight === 0).
 */
function isCardVisibleInLane(cardEl: HTMLElement): boolean {
  const lane = cardEl.closest<HTMLElement>('[data-lane-scroll]');
  if (!lane || lane.clientHeight <= 0) return true;
  const cardTop = cardEl.offsetTop - lane.scrollTop;
  const cardBottom = cardTop + cardEl.offsetHeight;
  return cardTop >= 14 && cardBottom > 24 && cardTop < lane.clientHeight - 10;
}

function measureCombinedLayout(
  container: HTMLElement,
  agents: readonly AgentCardLike[],
  roster: readonly AgentKey[],
  trails: readonly PresenceTrail[],
  tabWidths: ReadonlyMap<string, number>,
): CombinedPresenceLayout {
  // Determine visible cards first so scrolled-out cards never spawn floating cursors.
  const visibleCaseIds = new Set<string>();
  const cardRectsByCase = new Map<string, { left: number; top: number; width: number; height: number; targetRef: string }>();
  for (const el of container.querySelectorAll<HTMLElement>('[data-case-id]')) {
    const id = el.getAttribute('data-case-id');
    if (id && isCardVisibleInLane(el)) {
      visibleCaseIds.add(id);
      const rect = getRelativeLayoutRect(el, container);
      cardRectsByCase.set(id, {
        ...rect,
        targetRef: el.getAttribute('data-target-ref') ?? `case:${id}`,
      });
    }
  }

  // First pass: measure active layout with solo/fallback widths to learn which agents occupy which case.
  const probeWidths = new Map<AgentKey, number>();
  for (const agent of agents) {
    const measured = tabWidths.get(widthCacheKey(agent.agentId, false));
    if (measured && measured > 0) probeWidths.set(agent.agentId, measured);
  }
  const probeActive = measurePresenceLayout(container, agents, roster, probeWidths);
  const visibleActiveTabs = probeActive.tabs.filter(
    (tab) => visibleCaseIds.size === 0 || visibleCaseIds.has(tab.caseId),
  );
  const activeRings = probeActive.rings.filter(
    (ring) => visibleCaseIds.size === 0 || visibleCaseIds.has(ring.caseId),
  );
  const activeAgentIds = new Set(visibleActiveTabs.map((tab) => tab.agentId));

  // Filter trails that will actually render (deduped against active agents and invisible cards).
  const renderableTrails: PresenceTrail[] = [];
  const seenTrailAgents = new Set<AgentKey>();
  for (const trail of trails) {
    if (activeAgentIds.has(trail.agentId) || seenTrailAgents.has(trail.agentId)) continue;
    const cardEl = findCardByCaseId(container, trail.caseId);
    if (!cardEl || !isCardVisibleInLane(cardEl)) continue;
    seenTrailAgents.add(trail.agentId);
    renderableTrails.push(trail);
  }

  // Count total cursors per card (active + trail): 2+ agents on one card switch to compact code-only pills.
  const cursorsPerCase = new Map<string, number>();
  for (const tab of visibleActiveTabs) {
    cursorsPerCase.set(tab.caseId, (cursorsPerCase.get(tab.caseId) ?? 0) + 1);
  }
  for (const trail of renderableTrails) {
    cursorsPerCase.set(trail.caseId, (cursorsPerCase.get(trail.caseId) ?? 0) + 1);
  }

  // Re-measure active tabs with exact compact vs full widths so side-by-side pills never collide.
  const exactActiveWidths = new Map<AgentKey, number>();
  for (const tab of visibleActiveTabs) {
    const compact = (cursorsPerCase.get(tab.caseId) ?? 1) >= 2;
    const measured = tabWidths.get(widthCacheKey(tab.agentId, compact));
    const fallback = compact ? COMPACT_TAB_WIDTH : PRESENCE_GEOMETRY.defaultTabWidth;
    exactActiveWidths.set(tab.agentId, measured && measured > 0 ? Math.min(measured, MAX_CURSOR_PILL_WIDTH + 16) : fallback);
  }
  const finalActive = measurePresenceLayout(container, agents, roster, exactActiveWidths);
  const finalVisibleActiveTabs = finalActive.tabs.filter(
    (tab) => visibleCaseIds.size === 0 || visibleCaseIds.has(tab.caseId),
  );

  const activeTabs: ActiveTabLayout[] = finalVisibleActiveTabs.map((tab) => {
    const compact = (cursorsPerCase.get(tab.caseId) ?? 1) >= 2;
    const card = cardRectsByCase.get(tab.caseId);
    const maxPillWidth =
      card && card.width > 0
        ? Math.min(MAX_CURSOR_PILL_WIDTH, Math.max(COMPACT_TAB_WIDTH, Math.floor(card.width - 18)))
        : MAX_CURSOR_PILL_WIDTH;
    const clampedX =
      card && card.width > 0
        ? Math.round(Math.max(card.left + 2, Math.min(tab.x, card.left + card.width - Math.min(tab.width, card.width - 4))))
        : tab.x;
    return {
      ...tab,
      x: clampedX,
      compact,
      maxPillWidth,
    };
  });

  if (renderableTrails.length === 0) {
    return { activeTabs, activeRings, trailTabs: [], trailRings: [] };
  }

  const activeRingCaseIds = new Set(activeRings.map((r) => r.caseId));
  const rightmostLeftByCase = new Map<string, number>();
  for (const tab of activeTabs) {
    const prev = rightmostLeftByCase.get(tab.caseId);
    if (prev === undefined || tab.x < prev) rightmostLeftByCase.set(tab.caseId, tab.x);
  }

  const trailTabs: TrailTabLayout[] = [];
  const trailRings: FocusRingLayout[] = [];

  for (const trail of renderableTrails) {
    const cardEl = findCardByCaseId(container, trail.caseId);
    if (!cardEl) continue;

    const rect = getRelativeLayoutRect(cardEl, container);
    const targetRef = cardEl.getAttribute('data-target-ref') ?? `case:${trail.caseId}`;
    const y = Math.round(rect.top - PRESENCE_GEOMETRY.tabHeight - PRESENCE_GEOMETRY.tabVerticalGap);
    const compact = (cursorsPerCase.get(trail.caseId) ?? 1) >= 2;
    const maxPillWidth =
      rect.width > 0
        ? Math.min(MAX_CURSOR_PILL_WIDTH, Math.max(COMPACT_TAB_WIDTH, Math.floor(rect.width - 18)))
        : MAX_CURSOR_PILL_WIDTH;
    const measured = tabWidths.get(widthCacheKey(trail.agentId, compact));
    const width =
      measured && measured > 0
        ? Math.min(measured, maxPillWidth + 16)
        : compact
          ? COMPACT_TAB_WIDTH
          : 88;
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
      compact,
      maxPillWidth,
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

  return { activeTabs, activeRings, trailTabs, trailRings };
}

function sameCombinedLayout(a: CombinedPresenceLayout, b: CombinedPresenceLayout): boolean {
  if (
    a.activeRings.length !== b.activeRings.length ||
    a.activeTabs.length !== b.activeTabs.length ||
    a.trailTabs.length !== b.trailTabs.length ||
    a.trailRings.length !== b.trailRings.length
  ) {
    return false;
  }
  const activeRingsEqual = a.activeRings.every((r, i) => {
    const o = b.activeRings[i]!;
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
  const activeTabsEqual = a.activeTabs.every((t, i) => {
    const o = b.activeTabs[i]!;
    return (
      t.agentId === o.agentId &&
      t.caseId === o.caseId &&
      t.compact === o.compact &&
      t.maxPillWidth === o.maxPillWidth &&
      t.x === o.x &&
      t.y === o.y
    );
  });
  if (!activeTabsEqual) return false;
  const trailTabsEqual = a.trailTabs.every((t, i) => {
    const o = b.trailTabs[i]!;
    return (
      t.agentId === o.agentId &&
      t.caseId === o.caseId &&
      t.mode === o.mode &&
      t.action === o.action &&
      t.compact === o.compact &&
      t.maxPillWidth === o.maxPillWidth &&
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
 * Board-level multi-agent live cursor & focus ring layer (AC12):
 * Figma-style animated SVG pointer cursors + sleek colored identity pills that glide smoothly
 * across all 6 Kanban columns with SPRING_TRAVEL and re-sync on per-lane vertical scrolling.
 */
export function PresenceOverlay({
  container,
  agents,
  roster,
  trails = [],
  layoutVersion,
  spotlightAgentId = null,
}: PresenceOverlayProps) {
  const { tx } = useAuditExtrasI18n();
  const { code } = useAgentLabels();
  const reduceMotion = useReducedMotion();
  const [combined, setCombined] = useState<CombinedPresenceLayout>(EMPTY_COMBINED);
  const [syncMode, setSyncMode] = useState<SyncMode>('initial');

  const tabNodeRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const tabWidthsRef = useRef<Map<string, number>>(new Map());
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
    for (const [cacheKey, node] of tabNodeRefs.current) {
      const w = node.offsetWidth;
      if (w > 0 && tabWidthsRef.current.get(cacheKey) !== w) {
        tabWidthsRef.current.set(cacheKey, w);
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
    const laneScrollers = Array.from(container.querySelectorAll<HTMLElement>('[data-lane-scroll]'));
    window.addEventListener('resize', scheduleSnap, { passive: true });
    window.addEventListener('scroll', scheduleSnap, { passive: true });
    container.addEventListener('scroll', scheduleSnap, { passive: true });
    scrollParent?.addEventListener('scroll', scheduleSnap, { passive: true });
    for (const lane of laneScrollers) {
      lane.addEventListener('scroll', scheduleSnap, { passive: true });
    }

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
      for (const lane of laneScrollers) {
        lane.removeEventListener('scroll', scheduleSnap);
      }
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

  const { activeTabs, activeRings, trailTabs, trailRings } = combined;

  return (
    <div
      aria-hidden="true"
      data-presence-layer
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {/* Active agent focus rings around targeted cards */}
      <AnimatePresence initial={false}>
        {activeRings.map((ring) => {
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
                  ? { x: ring.x, y: ring.y, opacity: isDimmed ? 0.2 : 1, scale: 1 }
                  : { x: ring.x, y: ring.y, opacity: 0, scale: 0.98 }
              }
              animate={{ x: ring.x, y: ring.y, opacity: isDimmed ? 0.2 : 1, scale: 1 }}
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
                  'absolute top-0 right-2.5 left-2.5 rounded-b-full transition-opacity duration-150 ease-standard motion-reduce:transition-none',
                  isSpotlightTarget ? 'h-[3px] opacity-100' : 'h-[2px] opacity-85',
                )}
              />
            </motion.div>
          );
        })}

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

      {/* Active Figma-style collaborative cursors: crisp SVG pointer + compact colored pill */}
      <AnimatePresence initial={false}>
        {activeTabs.map((tab) => {
          const fillColor = agentColorVar(tab.agentId);
          const agent = agentById.get(tab.agentId);
          const isWorking = agent?.status === 'working';
          const isSpotlight = spotlightAgentId === tab.agentId;
          const isDimmed = spotlightAgentId !== null && !isSpotlight;
          const targetScale = isSpotlight && !reduceMotion ? 1.06 : 1;
          const fallbackVerb = tx(cursorVerbKeyForAgent(tab.agentId));
          const actionDetail = tab.compact ? null : formatCursorAction(agent?.currentAction, fallbackVerb);
          const cacheKey = widthCacheKey(tab.agentId, tab.compact);

          return (
            <motion.div
              key={`tab:${tab.agentId}`}
              ref={(node) => {
                if (node) tabNodeRefs.current.set(cacheKey, node);
                else tabNodeRefs.current.delete(cacheKey);
              }}
              data-presence-tab={tab.agentId}
              data-presence-case={tab.caseId}
              data-presence-target={tab.targetRef}
              data-presence-working={isWorking ? 'true' : undefined}
              data-presence-compact={tab.compact ? 'true' : undefined}
              data-spotlight={isSpotlight ? 'true' : undefined}
              initial={
                reduceMotion || syncMode === 'initial'
                  ? { x: tab.x, y: tab.y, opacity: isDimmed ? 0.2 : 1, scale: targetScale }
                  : { x: tab.x, y: tab.y, opacity: 0, scale: 0.9 }
              }
              animate={{
                x: tab.x,
                y: tab.y,
                opacity: isDimmed ? 0.2 : 1,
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
              {!tab.compact && (
                <svg
                  viewBox="0 0 20 20"
                  width="14"
                  height="14"
                  aria-hidden="true"
                  className="audit-cursor-pointer -mr-[2px] -mb-[3px] shrink-0"
                >
                  <path
                    d="M3.4 16.6L8.1 3.1L11.4 9.0L17.5 10.6L3.4 16.6Z"
                    fill={fillColor}
                    stroke="var(--color-board)"
                    strokeWidth="1.9"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
              <span
                data-presence={tab.agentId}
                style={{ ...agentFillStyle(tab.agentId), maxWidth: `${tab.maxPillWidth}px` }}
                className={cn(
                  'audit-cap-trim inline-flex h-[19px] max-w-[136px] items-center gap-1 rounded-full font-code text-[9.5px] leading-none font-semibold tracking-[0.02em] whitespace-nowrap text-on-agent',
                  tab.compact ? 'px-1.5' : 'px-2',
                  isSpotlight ? 'audit-cursor-badge-spotlight' : 'audit-cursor-badge',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-[5px] shrink-0 rounded-full bg-on-agent motion-reduce:animate-none',
                    isWorking ? 'audit-live-dot opacity-95' : 'opacity-55',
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

        {/* Resting / transitioning real agent cursors parked on their latest handled cards */}
        {trailTabs.map((trail) => {
          const fillColor = agentColorVar(trail.agentId);
          const isSpotlight = spotlightAgentId === trail.agentId;
          const isDimmed = spotlightAgentId !== null && !isSpotlight;
          const fallbackVerb = tx(cursorVerbKeyForAgent(trail.agentId));
          const detail = trail.compact ? null : formatCursorAction(trail.action, fallbackVerb);
          const cacheKey = widthCacheKey(trail.agentId, trail.compact);

          return (
            <motion.div
              key={`trail:${trail.agentId}`}
              ref={(node) => {
                if (node) tabNodeRefs.current.set(cacheKey, node);
                else tabNodeRefs.current.delete(cacheKey);
              }}
              data-presence-trail={trail.agentId}
              data-trail-case={trail.caseId}
              data-trail-mode={trail.mode}
              data-presence-compact={trail.compact ? 'true' : undefined}
              initial={
                reduceMotion || syncMode === 'initial'
                  ? { x: trail.x, y: trail.y, opacity: isDimmed ? 0.18 : trail.mode === 'moving' ? 0.96 : 0.82 }
                  : { x: trail.x, y: trail.y, opacity: 0, scale: 0.92 }
              }
              animate={{
                x: trail.x,
                y: trail.y,
                opacity: isDimmed ? 0.18 : trail.mode === 'moving' ? 0.96 : 0.82,
                scale: isSpotlight && !reduceMotion ? 1.06 : 1,
              }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92, transition: exitTransition }}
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
              {!trail.compact && (
                <svg
                  viewBox="0 0 20 20"
                  width="13"
                  height="13"
                  aria-hidden="true"
                  className="audit-cursor-pointer -mr-[2px] -mb-[3px] shrink-0"
                >
                  <path
                    d="M3.4 16.6L8.1 3.1L11.4 9.0L17.5 10.6L3.4 16.6Z"
                    fill={fillColor}
                    stroke="var(--color-board)"
                    strokeWidth="1.9"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
              <span
                style={{ ...agentFillStyle(trail.agentId), maxWidth: `${trail.maxPillWidth}px` }}
                className={cn(
                  'audit-cap-trim audit-cursor-trail inline-flex h-[18px] max-w-[136px] items-center gap-1 rounded-full font-code text-[9.5px] leading-none font-semibold tracking-[0.02em] whitespace-nowrap text-on-agent',
                  trail.compact ? 'px-1.5' : 'px-2',
                )}
              >
                <span className="shrink-0">{code(trail.agentId)}</span>
                {detail && <span className="truncate font-normal opacity-90">· {detail}</span>}
              </span>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
