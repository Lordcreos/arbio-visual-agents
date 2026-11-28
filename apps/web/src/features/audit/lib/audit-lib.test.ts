import { describe, expect, it } from 'vitest';
import {
  AGENTS,
  AGENT_STATUSES,
  APPROVAL_STATUSES,
  COMMERCIAL_STATUSES,
  EVENT_TYPES,
  INTAKE_CATEGORIES,
  KANBAN_COLUMNS,
  OPERATIONAL_STATUSES,
  PRIORITIES,
  RESOLUTION_MODES,
  REVIEWABLE_ACTIONS,
  TASK_STATUSES,
  TRIAGE_DECIDERS,
  UI_LOCALES,
} from '@arbio/contracts';
import { DICTIONARIES, isTranslationKey } from '../../../i18n';
import { EXTRA_AGENT_IDS, buildAgentRoster, buildAgents, buildCard, at } from '../test/fixtures';
import {
  agentFillStyle,
  agentRoster,
  agentStripColumns,
  agentTextStyle,
  deriveAgentCode,
  inRosterOrder,
} from './agents';
import {
  DENSITY_THRESHOLD,
  assignedAgents,
  defaultBoardView,
  groupByColumn,
  isOverdue,
  presenceByCase,
  slaDueAt,
  sortByDue,
} from './board-model';
import { keys, proposalAmount } from './labels';
import { EMPTY_SEEN, changeInfo, markSeen, reconcileSeen } from './seen-store';

describe('board model', () => {
  it('derives SLA due from priority tier and sorts by it (urgent first, ref tie-break)', () => {
    const low = buildCard({ reference: 'ARB-2001', priority: 'low' });
    const urgent = buildCard({ reference: 'ARB-2002', priority: 'urgent' });
    const high = buildCard({ reference: 'ARB-2003', priority: 'high' });
    expect(slaDueAt(high).toISOString()).toBe(at(2 * 3600));
    expect(sortByDue([low, high, urgent]).map((c) => c.case.reference)).toEqual([
      'ARB-2002',
      'ARB-2003',
      'ARB-2001',
    ]);
  });

  it('groups cards into the six fixed stages from the persisted column', () => {
    const waiting = buildCard({ operationalStatus: 'waiting_provider' });
    const resolved = buildCard({ operationalStatus: 'resolved' });
    const groups = groupByColumn([waiting, resolved]);
    expect(Object.keys(groups)).toEqual([...KANBAN_COLUMNS]);
    expect(groups.waiting).toEqual([waiting]);
    expect(groups.resolved).toEqual([resolved]);
  });

  it('switches to Departures above the density threshold', () => {
    const few = [buildCard()];
    const many = Array.from({ length: DENSITY_THRESHOLD + 1 }, (_, i) =>
      buildCard({ reference: `ARB-${3000 + i}` }),
    );
    expect(defaultBoardView(few)).toBe('stages');
    expect(defaultBoardView(many)).toBe('departures');
  });

  it('never marks resolved cases overdue', () => {
    const resolved = buildCard({ operationalStatus: 'resolved', priority: 'urgent' });
    const open = buildCard({ priority: 'urgent' });
    const later = Date.parse(at(3600));
    expect(isOverdue(resolved, later)).toBe(false);
    expect(isOverdue(open, later)).toBe(true);
  });

  it('docks presence only for agents actively on a case, in agent order', () => {
    const card = buildCard();
    const agents = buildAgents({
      verifier: { status: 'working', currentCaseId: card.case.id },
      operations: { status: 'waiting', currentCaseId: card.case.id },
      concierge: { status: 'idle', currentCaseId: card.case.id },
    });
    expect(presenceByCase(agents).get(card.case.id)).toEqual(['operations', 'verifier']);
  });

  it('reads the exact proposal amount only from Money-shaped params', () => {
    expect(proposalAmount({ amount: { amountMinor: 2500, currency: 'EUR' } })).toEqual({
      amountMinor: 2500,
      currency: 'EUR',
    });
    expect(proposalAmount({ amount: 25 })).toBeNull();
  });
});

describe.each([4, 7])('agent roster with %i agents (no fixed count)', (count) => {
  const agents = buildAgentRoster(count);

  it('takes the roster from the API response in its order, without a fixed length', () => {
    const roster = agentRoster(agents);
    expect(roster).toHaveLength(count);
    expect(roster.slice(0, 4)).toEqual(Object.keys(AGENTS));
    expect(roster.slice(4)).toEqual(EXTRA_AGENT_IDS.slice(0, count - 4));
  });

  it('balances the strip: one row up to 4, two rows for 5–8', () => {
    const cols = agentStripColumns(count);
    expect(cols).toBe(count <= 4 ? count : Math.ceil(count / 2));
    expect(Math.ceil(count / cols)).toBeLessThanOrEqual(2);
  });

  it('docks presence for every acting agent in roster order, including ids unknown to the contract', () => {
    const card = buildCard();
    const roster = agentRoster(agents);
    const acting = roster.filter((_, i) => i % 2 === 1);
    const withPresence = agents.map((a) =>
      acting.includes(a.agentId) ? { ...a, status: 'working' as const, currentCaseId: card.case.id } : a,
    );
    expect(presenceByCase(withPresence).get(card.case.id)).toEqual(acting);
  });
});

describe('agent identity fallbacks', () => {
  it('falls back to the empty registry when the API has not answered yet', () => {
    expect(agentRoster(null)).toEqual(Object.keys(AGENTS));
  });

  it('derives a 3-letter code from the id', () => {
    expect(deriveAgentCode('night_ops')).toBe('NIG');
    expect(deriveAgentCode('qa')).toBe('QA·');
  });

  it('uses the contract colour token when present and a neutral token fallback otherwise', () => {
    expect(agentFillStyle('concierge').backgroundColor).toMatch(/^var\(--color-agent-concierge, var\(--color-agent-fallback/);
    expect(agentFillStyle('night_ops').backgroundColor).toMatch(/^var\(--color-agent-night_ops, var\(--color-agent-fallback/);
    expect(agentTextStyle('night_ops').color).toMatch(/--color-agent-night_ops-text, var\(--color-agent-fallback-text/);
  });

  it('orders assigned agents by the roster, unknown ids last', () => {
    expect(inRosterOrder(['zeta', 'verifier', 'concierge'], ['concierge', 'operations', 'verifier'])).toEqual([
      'concierge',
      'verifier',
      'zeta',
    ]);
    expect(assignedAgents({ openTasks: [{ assignedAgent: 'verifier' }, { assignedAgent: null }] }, agentRoster(null))).toEqual([
      'verifier',
    ]);
  });
});

describe('seen store (changed held until Seen)', () => {
  it('first visit baselines everything; a later persisted change is held until Seen', () => {
    const card = buildCard({ version: 3 });
    const seen = reconcileSeen(EMPTY_SEEN, [card]);
    expect(changeInfo(seen, card).changed).toBe(false);

    const moved = { ...card, case: { ...card.case, version: 4, operationalStatus: 'verifying' as const } };
    expect(changeInfo(seen, moved)).toEqual({ changed: true, repairChanged: true, commercialChanged: false });
    // Still changed until acknowledged, regardless of how often it is re-read.
    expect(changeInfo(seen, moved).changed).toBe(true);
    expect(changeInfo(markSeen(seen, moved), moved).changed).toBe(false);
  });

  it('treats a case that appears after the first visit as changed (new)', () => {
    const seen = reconcileSeen(EMPTY_SEEN, []);
    expect(changeInfo(seen, buildCard()).changed).toBe(true);
  });
});

describe('audit i18n coverage', () => {
  const builders: Array<[string, readonly string[], (v: never) => string]> = [
    ['columns', KANBAN_COLUMNS, keys.column as (v: never) => string],
    ['operational', OPERATIONAL_STATUSES, keys.op as (v: never) => string],
    ['commercial', COMMERCIAL_STATUSES, keys.com as (v: never) => string],
    ['priorities', PRIORITIES, keys.priority as (v: never) => string],
    ['categories', INTAKE_CATEGORIES, keys.category as (v: never) => string],
    ['events', EVENT_TYPES, keys.event as (v: never) => string],
    ['agent statuses', AGENT_STATUSES, keys.agentStatus as (v: never) => string],
    ['actions', REVIEWABLE_ACTIONS, keys.action as (v: never) => string],
    ['approvals', APPROVAL_STATUSES, keys.approval as (v: never) => string],
    ['triage modes', RESOLUTION_MODES, keys.triageDecision as (v: never) => string],
    ['triage deciders', TRIAGE_DECIDERS, keys.triageBy as (v: never) => string],
    ['task statuses', TASK_STATUSES, keys.taskStatus as (v: never) => string],
  ];

  it.each(builders)('has a translated key for every contract value: %s', (_name, values, build) => {
    for (const value of values) {
      const key = build(value as never);
      expect(isTranslationKey(key), `missing ${key}`).toBe(true);
      for (const locale of UI_LOCALES) {
        expect(DICTIONARIES[locale][key as keyof (typeof DICTIONARIES)['en']].length).toBeGreaterThan(0);
      }
    }
  });
});
