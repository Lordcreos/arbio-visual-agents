import { describe, expect, it } from 'vitest';
import { computeCaseSla } from '@arbio/contracts';
import { buildCard, at } from '../test/fixtures';
import { diffBoardSnapshots, summarizeBoard } from './board-announcements';
import { HANDLING_BUDGET_MS, formatCountdownMmSs, hasLiveSlaClock, readHandlingWindow } from './handling-timer';
import {
  PRESENCE_GEOMETRY,
  computePresenceLayout,
  getRelativeLayoutRect,
  resolveTargetElement,
  type ResolvedAnchorTarget,
} from './presence-anchor';

describe('presence anchor calculation (WP-P6, AC12)', () => {
  it('resolves exact data-target-ref, nested task ref, case:<id> ref, and currentCaseId fallback', () => {
    const root = document.createElement('div');
    const cardA = document.createElement('li');
    cardA.setAttribute('data-target-ref', 'case:ARB-1042');
    cardA.setAttribute('data-case-id', 'case-uuid-a');
    const taskEl = document.createElement('div');
    taskEl.setAttribute('data-target-ref', 'case:case-uuid-a:task:task-1');
    const cardB = document.createElement('li');
    cardB.setAttribute('data-target-ref', 'case:ARB-1043');
    cardB.setAttribute('data-case-id', 'case-uuid-b');
    root.append(cardA, taskEl, cardB);

    // Exact targetRef match
    expect(
      resolveTargetElement(root, {
        agentId: 'operations',
        status: 'working',
        currentCaseId: 'case-uuid-a',
        targetRef: 'case:ARB-1042',
      }),
    ).toBe(cardA);

    // Exact nested task targetRef match
    expect(
      resolveTargetElement(root, {
        agentId: 'operations',
        status: 'working',
        currentCaseId: 'case-uuid-a',
        targetRef: 'case:case-uuid-a:task:task-1',
      }),
    ).toBe(taskEl);

    // Nested task targetRef whose task isn't on the board → falls back to parent case card
    expect(
      resolveTargetElement(root, {
        agentId: 'compensation',
        status: 'awaiting_review',
        currentCaseId: 'case-uuid-b',
        targetRef: 'case:case-uuid-b:task:missing-task',
      }),
    ).toBe(cardB);

    // case:<uuid> targetRef matches data-case-id
    expect(
      resolveTargetElement(root, {
        agentId: 'verifier',
        status: 'waiting',
        currentCaseId: null,
        targetRef: 'case:case-uuid-b',
      }),
    ).toBe(cardB);

    // Idle / done / human_control agents never anchor a presence tab
    for (const status of ['idle', 'done', 'human_control'] as const) {
      expect(
        resolveTargetElement(root, {
          agentId: 'concierge',
          status,
          currentCaseId: 'case-uuid-a',
          targetRef: 'case:ARB-1042',
        }),
      ).toBeNull();
    }
  });

  it('docks presence tabs strictly above the card without covering card text and lines up multiple agents', () => {
    const cardRect = { left: 200, top: 80, width: 180, height: 140 };
    const roster = ['concierge', 'operations', 'compensation', 'verifier', 'night_ops', 'quality_check'];
    const targets: ResolvedAnchorTarget[] = [
      { agentId: 'compensation', caseId: 'c1', targetRef: 'case:ARB-1042', rect: cardRect },
      { agentId: 'operations', caseId: 'c1', targetRef: 'case:ARB-1042', rect: cardRect },
      { agentId: 'night_ops', caseId: 'c1', targetRef: 'case:ARB-1042', rect: cardRect },
    ];
    const widths = new Map([
      ['operations', 44],
      ['compensation', 46],
      ['night_ops', 44],
    ]);

    const layout = computePresenceLayout(targets, roster, widths);
    expect(layout.tabs.map((t) => t.agentId)).toEqual(['operations', 'compensation', 'night_ops']);

    const [ops, cmp, nig] = layout.tabs;
    // All tabs sit strictly above the card top edge (zero overlap with card text).
    for (const tab of layout.tabs) {
      expect(tab.y + tab.height).toBeLessThanOrEqual(cardRect.top - PRESENCE_GEOMETRY.tabVerticalGap);
    }
    // Right-to-left alignment in roster order: operations rightmost, then compensation, then night_ops.
    expect(ops!.x + ops!.width).toBe(cardRect.left + cardRect.width - PRESENCE_GEOMETRY.tabRightInset);
    expect(cmp!.x + cmp!.width + PRESENCE_GEOMETRY.tabGap).toBe(ops!.x);
    expect(nig!.x + nig!.width + PRESENCE_GEOMETRY.tabGap).toBe(cmp!.x);

    // One focus ring frames the card with exact outset.
    expect(layout.rings).toHaveLength(1);
    expect(layout.rings[0]).toMatchObject({
      caseId: 'c1',
      primaryAgentId: 'operations',
      agentIds: ['operations', 'compensation', 'night_ops'],
      x: cardRect.left - PRESENCE_GEOMETRY.ringOutset,
      y: cardRect.top - PRESENCE_GEOMETRY.ringOutset,
      width: cardRect.width + PRESENCE_GEOMETRY.ringOutset * 2,
      height: cardRect.height + PRESENCE_GEOMETRY.ringOutset * 2,
    });
  });

  it('computes untransformed layout rect relative to ancestor via offsetParent chain', () => {
    const ancestor = document.createElement('div');
    const lane = document.createElement('section');
    const card = document.createElement('li');

    Object.defineProperties(lane, {
      offsetLeft: { value: 360 },
      offsetTop: { value: 40 },
      offsetParent: { value: ancestor },
      scrollLeft: { value: 0 },
      scrollTop: { value: 0 },
    });
    Object.defineProperties(card, {
      offsetLeft: { value: 10 },
      offsetTop: { value: 28 },
      offsetWidth: { value: 170 },
      offsetHeight: { value: 132 },
      offsetParent: { value: lane },
    });

    expect(getRelativeLayoutRect(card, ancestor)).toEqual({
      left: 370,
      top: 68,
      width: 170,
      height: 132,
    });
  });
});

describe('5-minute handling timer (server CaseSla)', () => {
  it('returns the server handling window while unhandled and stops once handled or resolved', () => {
    const open = buildCard({ operationalStatus: 'in_progress' });
    const win = readHandlingWindow(open);
    expect(win).toEqual({
      startedAtMs: Date.parse(open.sla.startedAt),
      deadlineMs: Date.parse(open.sla.handlingDueAt),
      budgetMs: HANDLING_BUDGET_MS,
    });
    expect(hasLiveSlaClock(open)).toBe(true);

    const handledSla = computeCaseSla({
      startedAt: at(0),
      triagedAt: at(4),
      firstReplyAt: at(25),
      handledAt: at(140),
      handlingClass: 'B_handled_fix_pending',
      now: at(150),
    });
    const handled = buildCard({ operationalStatus: 'waiting_provider' }, { sla: handledSla });
    expect(readHandlingWindow(handled)).toBeNull();
    expect(hasLiveSlaClock(handled)).toBe(false);

    const resolved = buildCard({ operationalStatus: 'resolved' });
    expect(readHandlingWindow(resolved)).toBeNull();
    expect(hasLiveSlaClock(resolved)).toBe(false);
  });

  it('formats countdowns in m:ss', () => {
    expect(formatCountdownMmSs(300_000)).toBe('5:00');
    expect(formatCountdownMmSs(65_000)).toBe('1:05');
    expect(formatCountdownMmSs(0)).toBe('0:00');
  });
});

describe('board announcements diff', () => {
  it('reports card moves, entries, exits, and new agent presence', () => {
    const cardA = buildCard({ reference: 'ARB-1001', operationalStatus: 'in_progress' });
    const cardB = buildCard({ reference: 'ARB-1002', operationalStatus: 'new' });
    const cardC = buildCard({ reference: 'ARB-1003', operationalStatus: 'reviewing' });

    const before = summarizeBoard([cardA, cardB], new Map([[cardA.case.id, ['operations']]]));
    const movedA = { ...cardA, column: 'verifying' as const };
    const after = summarizeBoard(
      [movedA, cardC],
      new Map([[movedA.case.id, ['operations', 'verifier']]]),
    );

    expect(diffBoardSnapshots(before, after)).toEqual([
      { kind: 'moved', reference: 'ARB-1001', column: 'verifying' },
      { kind: 'entered', reference: 'ARB-1003', column: 'reviewing' },
      { kind: 'left', reference: 'ARB-1002' },
      { kind: 'presence', reference: 'ARB-1001', agents: ['verifier'] },
    ]);
  });
});
