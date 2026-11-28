import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { agentBorderStyle, agentColorVar, agentFillStyle, useAgentLabels, type AgentKey } from '../lib/agents';
import type { AgentCardLike } from '../lib/board-model';
import { EXIT, INSTANT, SPRING_SETTLE, SPRING_TRAVEL } from '../lib/motion';
import {
  measurePresenceLayout,
  type PresenceLayout,
} from '../lib/presence-anchor';

export interface PresenceOverlayProps {
  /** Positioned `.lanes` container element that holds all stage columns and cards. */
  readonly container: HTMLDivElement | null;
  readonly agents: readonly AgentCardLike[];
  readonly roster: readonly AgentKey[];
  /** Changes whenever cards move columns, enter/leave, or agent targets change. */
  readonly layoutVersion: string;
}

const EMPTY_LAYOUT: PresenceLayout = { tabs: [], rings: [] };

type SyncMode = 'initial' | 'travel' | 'snap';

/**
 * Board-level presence layer (WP-P6, AC12):
 * - Focus rings frame the exact card each agent is acting on, matching after scroll/resize.
 * - Presence tabs (3-letter agent codes + down-left pointer) dock in the 28px gutter above the
 *   target card, never covering card text, lining up right-to-left when several agents share a card.
 * - Both travel with the card's exact SPRING_TRAVEL when a real event moves the card or switches
 *   targets, snap immediately on scroll/resize/font-load, and drop travel under reduced motion.
 */
export function PresenceOverlay({ container, agents, roster, layoutVersion }: PresenceOverlayProps) {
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

  function syncMeasurements(el: HTMLDivElement | null, mode: SyncMode) {
    if (!el) return;

    // Update measured tab widths so multi-agent stacking uses actual rendered chip widths.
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
    // Second pass ONLY on initial mount so newly mounted tabs report their true offsetWidth
    // without interrupting an active SPRING_TRAVEL animation.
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

  // Re-measure immediately on viewport resize, scroll, and font swap so focus rings and tabs
  // never drift (AC12), without cancelling an active column-travel spring when lane heights change.
  useEffect(() => {
    if (!container) return;

    let rafId = 0;
    const scheduleSnap = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        syncMeasurements(container, 'snap');
      });
    };

    const handleResizeObserve = () => {
      if (container.clientWidth !== lastContainerWidthRef.current) {
        scheduleSnap();
      }
    };

    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(handleResizeObserve) : null;
    ro?.observe(container);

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
      ro?.disconnect();
      window.removeEventListener('resize', scheduleSnap);
      window.removeEventListener('scroll', scheduleSnap);
      container.removeEventListener('scroll', scheduleSnap);
    };
  }, [container]);

  const travelTransition = reduceMotion || syncMode !== 'travel' ? INSTANT : SPRING_TRAVEL;
  const settleTransition = reduceMotion ? INSTANT : SPRING_SETTLE;
  const exitTransition = reduceMotion ? INSTANT : EXIT;

  return (
    <div
      aria-hidden="true"
      data-presence-layer
      className="pointer-events-none absolute inset-0 overflow-visible"
    >
      {/* Agent focus rings: frame the exact card each agent is acting on (AC12). */}
      <AnimatePresence initial={false}>
        {layout.rings.map((ring) => (
          <motion.div
            key={`ring:${ring.caseId}`}
            data-agent-focus-ring={ring.caseId}
            data-focus-agent={ring.primaryAgentId}
            data-focus-agents={ring.agentIds.join(',')}
            data-target-ref={ring.targetRef}
            initial={
              reduceMotion || syncMode === 'initial'
                ? { x: ring.x, y: ring.y, opacity: 1, scale: 1 }
                : { x: ring.x, y: ring.y, opacity: 0, scale: 0.98 }
            }
            animate={{ x: ring.x, y: ring.y, opacity: 1, scale: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.98 }}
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
              borderRadius: 'calc(var(--radius-md) + 2px)',
            }}
            className="pointer-events-none absolute top-0 left-0 z-[var(--z-focus-ring)] border-2 will-change-transform"
          />
        ))}
      </AnimatePresence>

      {/* Docked presence tabs: 3-letter codes + down-left pointer riding the card's FLIP. */}
      <AnimatePresence initial={false}>
        {layout.tabs.map((tab) => {
          const fillColor = agentColorVar(tab.agentId);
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
              initial={
                reduceMotion || syncMode === 'initial'
                  ? { x: tab.x, y: tab.y, opacity: 1, scale: 1 }
                  : { x: tab.x, y: tab.y, opacity: 0, scale: 0.9 }
              }
              animate={{ x: tab.x, y: tab.y, opacity: 1, scale: 1 }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.9, transition: exitTransition }}
              transition={{
                x: travelTransition,
                y: travelTransition,
                opacity: settleTransition,
                scale: settleTransition,
              }}
              className="pointer-events-none absolute top-0 left-0 z-[var(--z-presence)] inline-flex items-end gap-[1px] will-change-transform"
            >
              <svg
                viewBox="0 0 16 16"
                width="14"
                height="14"
                aria-hidden="true"
                className="-mb-[4px] shrink-0"
                style={{ color: fillColor }}
              >
                <path
                  d="M12 2.5L4.5 13.5L7.4 9.3L2.5 8.8L12 2.5Z"
                  fill="currentColor"
                />
              </svg>
              <span
                data-presence={tab.agentId}
                style={agentFillStyle(tab.agentId)}
                className="inline-flex h-5 items-center rounded-sm px-1.5 font-code text-[11px] leading-none font-semibold tracking-[0.04em] whitespace-nowrap text-on-agent"
              >
                {code(tab.agentId)}
              </span>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
