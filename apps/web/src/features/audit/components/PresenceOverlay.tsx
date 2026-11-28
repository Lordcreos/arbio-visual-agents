import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { cn } from '../../../lib/cn';
import { agentBorderStyle, agentColorVar, agentFillStyle, useAgentLabels, type AgentKey } from '../lib/agents';
import type { AgentCardLike } from '../lib/board-model';
import { EXIT, INSTANT, SPRING_SETTLE, SPRING_TRAVEL } from '../lib/motion';
import { measurePresenceLayout, type PresenceLayout } from '../lib/presence-anchor';

export interface PresenceOverlayProps {
  /** Positioned `.lanes` container element that holds all stage columns and cards. */
  readonly container: HTMLDivElement | null;
  readonly agents: readonly AgentCardLike[];
  readonly roster: readonly AgentKey[];
  /** Changes whenever cards move columns, enter/leave, or agent targets change. */
  readonly layoutVersion: string;
  /** Optional agent currently hovered/focused in AgentStrip for board-wide spotlighting. */
  readonly spotlightAgentId?: AgentKey | null;
}

const EMPTY_LAYOUT: PresenceLayout = { tabs: [], rings: [] };

type SyncMode = 'initial' | 'travel' | 'snap';

function observeAnchors(ro: ResizeObserver | null, container: HTMLElement) {
  if (!ro) return;
  for (const el of container.querySelectorAll<HTMLElement>('[data-target-ref], [data-case-id]')) {
    ro.observe(el);
  }
}

function sameLayout(a: PresenceLayout, b: PresenceLayout): boolean {
  if (a.rings.length !== b.rings.length || a.tabs.length !== b.tabs.length) return false;
  const ringsEqual = a.rings.every((r, i) => {
    const o = b.rings[i]!;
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
  if (!ringsEqual) return false;
  return a.tabs.every((t, i) => {
    const o = b.tabs[i]!;
    return t.agentId === o.agentId && t.caseId === o.caseId && t.x === o.x && t.y === o.y;
  });
}

/**
 * Board-level multi-agent live cursor & focus ring layer (WP-P6, AC12):
 * - Sharp collaborative cursor pointers with board-colored cutout strokes + color-coded 3-letter
 *   agent badges and integrated live working dot, docked cleanly in the 28px gutter above cards.
 * - Crisp 2px agent-colored focus rings with a solid top-edge accent bar and state-bearing lift
 *   when an agent is actively working or spotlighted (zero neon glow/blur).
 * - Glides smoothly across columns with SPRING_TRAVEL riding each card's FLIP animation, snaps
 *   immediately on scroll/resize/font-load, and honors prefers-reduced-motion.
 */
export function PresenceOverlay({
  container,
  agents,
  roster,
  layoutVersion,
  spotlightAgentId = null,
}: PresenceOverlayProps) {
  const { code } = useAgentLabels();
  const reduceMotion = useReducedMotion();
  const [layout, setLayout] = useState<PresenceLayout>(EMPTY_LAYOUT);
  const [syncMode, setSyncMode] = useState<SyncMode>('initial');

  const tabNodeRefs = useRef<Map<AgentKey, HTMLDivElement>>(new Map());
  const tabWidthsRef = useRef<Map<AgentKey, number>>(new Map());
  const agentsRef = useRef(agents);
  const rosterRef = useRef(roster);
  const hasMeasuredRef = useRef(false);
  const lastContainerWidthRef = useRef<number>(0);

  agentsRef.current = agents;
  rosterRef.current = roster;

  const agentById = new Map(agents.map((a) => [a.agentId, a]));

  function syncMeasurements(el: HTMLDivElement | null, mode: SyncMode) {
    if (!el) return;

    // Update measured tab widths so multi-agent stacking uses actual rendered pointer+badge widths.
    for (const [agentId, node] of tabNodeRefs.current) {
      const w = node.offsetWidth;
      if (w > 0 && tabWidthsRef.current.get(agentId) !== w) {
        tabWidthsRef.current.set(agentId, w);
      }
    }

    const next = measurePresenceLayout(el, agentsRef.current, rosterRef.current, tabWidthsRef.current);
    const resolvedMode: SyncMode = !hasMeasuredRef.current ? 'initial' : mode;
    hasMeasuredRef.current = true;
    lastContainerWidthRef.current = el.clientWidth;
    setSyncMode(resolvedMode);
    setLayout(next);
  }

  // Re-measure synchronously on mount (once container attaches) and every real board state change.
  useLayoutEffect(() => {
    if (!container) return;
    syncMeasurements(container, hasMeasuredRef.current ? 'travel' : 'initial');
    // Second pass so newly mounted cursor badges report their exact offsetWidth without
    // interrupting an active SPRING_TRAVEL animation.
    const raf = requestAnimationFrame(() => {
      let changed = false;
      for (const [agentId, node] of tabNodeRefs.current) {
        const w = node.offsetWidth;
        if (w > 0 && tabWidthsRef.current.get(agentId) !== w) {
          tabWidthsRef.current.set(agentId, w);
          changed = true;
        }
      }
      if (changed) {
        setLayout(measurePresenceLayout(container, agentsRef.current, rosterRef.current, tabWidthsRef.current));
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [container, layoutVersion]);

  // Re-measure immediately on viewport resize, scroll, and font swap so focus rings and cursors
  // never drift (AC12). A ResizeObserver watches the container AND every card anchor, so rings
  // re-fit when cards reflow after mount (late CSS/fonts, wrapping text, lane width settling) even
  // while the container width stays the same. Card-only reflows keep the current sync mode so an
  // active column-travel spring is never cancelled; container width changes snap instantly.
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
        const next = measurePresenceLayout(container, agentsRef.current, rosterRef.current, tabWidthsRef.current);
        setLayout((curr) => (sameLayout(curr, next) ? curr : next));
      });
    };

    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(handleResizeObserve) : null;
    resizeObserverRef.current = ro;
    ro?.observe(container);
    observeAnchors(ro, container);

    window.addEventListener('resize', scheduleSnap, { passive: true });
    window.addEventListener('scroll', scheduleSnap, { passive: true });
    container.addEventListener('scroll', scheduleSnap, { passive: true });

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
    };
  }, [container]);

  // Keep the observed anchor set in step with the board: cards that enter or move are watched too.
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

  return (
    <div
      aria-hidden="true"
      data-presence-layer
      className="pointer-events-none absolute inset-0 overflow-visible"
    >
      {/* Agent focus rings: crisp 2px perimeter + solid top-edge accent bar around targeted cards. */}
      <AnimatePresence initial={false}>
        {layout.rings.map((ring) => {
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
                  ? { x: ring.x, y: ring.y, opacity: isDimmed ? 0.25 : 1, scale: 1 }
                  : { x: ring.x, y: ring.y, opacity: 0, scale: 0.98 }
              }
              animate={{ x: ring.x, y: ring.y, opacity: isDimmed ? 0.25 : 1, scale: 1 }}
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
              {/* Crisp top-edge accent bar: architectural anchor tying cursor pointer to card frame. */}
              <span
                style={agentFillStyle(activeAgentId)}
                className={cn(
                  'absolute top-0 right-2 left-2 rounded-b-xs transition-opacity duration-[180ms] motion-reduce:transition-none',
                  isSpotlightTarget ? 'h-[3px] opacity-100' : 'h-[2px] opacity-90',
                )}
              />
            </motion.div>
          );
        })}
      </AnimatePresence>

      {/* Multi-agent live cursors: iconic pointer vector + color-coded code badge + live dot. */}
      <AnimatePresence initial={false}>
        {layout.tabs.map((tab) => {
          const fillColor = agentColorVar(tab.agentId);
          const agent = agentById.get(tab.agentId);
          const isWorking = agent?.status === 'working';
          const isSpotlight = spotlightAgentId === tab.agentId;
          const isDimmed = spotlightAgentId !== null && !isSpotlight;
          const targetScale = isSpotlight && !reduceMotion ? 1.07 : 1;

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
                  ? { x: tab.x, y: tab.y, opacity: isDimmed ? 0.28 : 1, scale: targetScale }
                  : { x: tab.x, y: tab.y, opacity: 0, scale: 0.9 }
              }
              animate={{
                x: tab.x,
                y: tab.y,
                opacity: isDimmed ? 0.28 : 1,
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
                'pointer-events-none absolute top-0 left-0 inline-flex items-end gap-[2px] will-change-transform',
                isSpotlight ? 'audit-z-presence-spotlight' : 'audit-z-presence',
              )}
            >
              {/* Iconic collaborative cursor pointer pointing down-left cleanly to the card edge */}
              <svg
                viewBox="0 0 20 20"
                width="16"
                height="16"
                aria-hidden="true"
                className="-mr-[2px] -mb-[4px] shrink-0"
              >
                <path
                  d="M3.5 16.5L8.2 3.2L11.4 9.1L17.4 10.7L3.5 16.5Z"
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
                  'inline-flex h-[22px] items-center gap-1 rounded-sm px-1.5 font-code text-[11px] leading-none font-semibold tracking-[0.05em] whitespace-nowrap text-on-agent',
                  isSpotlight ? 'audit-cursor-badge-spotlight' : 'audit-cursor-badge',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-[5px] shrink-0 rounded-full bg-on-agent',
                    isWorking ? 'audit-live-dot opacity-95' : 'opacity-45',
                  )}
                />
                {code(tab.agentId)}
              </span>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
