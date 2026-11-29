import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_IDS, computeCaseSla } from '@arbio/contracts';
import { AuditBoardScreen } from './AuditBoardScreen';
import {
  at,
  buildAgentRoster,
  buildAgents,
  buildBoard,
  buildCard,
  buildEvent,
  buildReview,
  buildSeen,
  buildTriage,
  renderAudit,
} from './test/fixtures';

beforeEach(() => {
  window.localStorage.clear();
});

function stage(name: string) {
  return screen.getByRole('region', { name: new RegExp(`^${name}`) });
}

describe('AuditBoardScreen (WP-P4 / WP-P6 / contracts v2)', () => {
  it('shows all contract registry agents with their live state and the honest loading state', async () => {
    let resolveBoard: (v: ReturnType<typeof buildBoard>) => void = () => undefined;
    const card = buildCard();
    const getAuditBoard = vi.fn(
      () => new Promise<ReturnType<typeof buildBoard>>((r) => (resolveBoard = r)),
    );
    renderAudit(<AuditBoardScreen />, {
      getAuditBoard,
      getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
    });

    expect(await screen.findByText('Loading the live board…')).toBeInTheDocument();
    await waitFor(() => expect(getAuditBoard).toHaveBeenCalled());
    const strip = screen.getByRole('region', { name: 'Agents' });
    expect(within(strip).getAllByRole('listitem')).toHaveLength(AGENT_IDS.length);
    expect(within(strip).getAllByText('Status not loaded')).toHaveLength(AGENT_IDS.length);

    resolveBoard(
      buildBoard({
        cases: [card],
        agents: buildAgents({
          operations: { status: 'working', currentCaseId: card.case.id, currentAction: 'Asking the plumber' },
        }),
      }),
    );
    expect(await within(strip).findByText('Working')).toBeInTheDocument();
    expect(within(strip).getByText('Asking the plumber')).toBeInTheDocument();
    expect(within(strip).getAllByText('Idle')).toHaveLength(AGENT_IDS.length - 1);
  });

  it.each([4, 7, 8])('generates the strip and presence tabs from a roster of %i agents', async (count) => {
    const card = buildCard({ reference: 'ARB-1042' });
    const roster = buildAgentRoster(count);
    const last = roster[roster.length - 1]!.agentId;
    const agents = roster.map((a) =>
      a.agentId === last ? { ...a, status: 'working' as const, currentCaseId: card.case.id } : a,
    );
    const board = { ...buildBoard({ cases: [card] }), agents };
    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(board),
      getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
    });

    const strip = await screen.findByRole('region', { name: 'Agents' });
    await within(strip).findAllByText('Working');
    expect(within(strip).getAllByRole('listitem')).toHaveLength(count);
    expect(strip.querySelector('ul')).toHaveAttribute('data-agent-count', String(count));

    // Known ids use their i18n name + registry code; unknown ids fall back to humanized name + derived code.
    const expectedName = count === 4 ? 'Stays' : count === 7 ? 'Sentinel' : 'Night ops';
    const expectedCode = count === 4 ? 'STA' : count === 7 ? 'SEN' : 'NIG';
    expect(within(strip).getByRole('heading', { name: expectedName })).toBeInTheDocument();
    const tab = document.querySelector(`[data-presence="${last}"]`);
    expect(tab).toHaveTextContent(expectedCode);
    expect(tab?.getAttribute('style')).toContain('--color-agent-fallback');
    expect(screen.getByRole('link', { name: /Apartment equipment/ })).toHaveAccessibleName(
      new RegExp(`${expectedName} on this case`),
    );
  });

  it('places cards in their persisted stage with 20s triage latency, presence and failsafe notice', async () => {
    const working = buildCard({ reference: 'ARB-1042' });
    const failsafe = buildCard({ reference: 'ARB-1043', operationalStatus: 'waiting_human', category: 'noise' });
    const failsafeCard = {
      ...failsafe,
      triage: buildTriage(failsafe.case.id, {
        decision: 'human_escalation',
        decidedBy: 'timeout_failsafe',
        latencyMs: 60_000,
        deadlineMissed: true,
        decisionBudgetMissed: true,
        confidence: 0,
      }),
    };
    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(
        buildBoard({
          cases: [working, failsafeCard],
          agents: buildAgents({ operations: { status: 'working', currentCaseId: working.case.id } }),
        }),
      ),
      getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
    });

    const inProgress = await screen.findByRole('region', { name: /^In progress/ });
    const card = within(inProgress).getByRole('link', { name: /Apartment equipment/ });
    expect(card).toHaveAccessibleName(/Operations on this case/);
    expect(within(inProgress).getByText(/Decided in 4\.2s of 20s/)).toBeInTheDocument();

    const waiting = stage('Waiting');
    expect(within(waiting).getByText('Failsafe applied: no decision within the deadline')).toBeInTheDocument();
    expect(within(stage('New')).getByText('No cases')).toBeInTheDocument();
  });

  it('lists pending reviews in "Needs your decision" with the exact amount', async () => {
    const card = buildCard({ reference: 'ARB-1042' });
    const review = buildReview(card.case.id);
    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(
        buildBoard({ cases: [{ ...card, pendingReviewIds: [review.id] }], pendingReviews: [review] }),
      ),
      getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
    });

    const queue = await screen.findByRole('region', { name: /Needs your decision/ });
    const link = within(queue).getByRole('link', { name: 'Review ARB-1042' });
    expect(link).toHaveTextContent('Issue coupon');
    expect(link).toHaveTextContent('€25.00');
    expect(screen.getByText('Awaiting you')).toBeInTheDocument();
  });

  it('moves a card only after a persisted event, then holds "changed" until server Seen', async () => {
    const user = userEvent.setup();
    const before = buildCard({ reference: 'ARB-1042', operationalStatus: 'in_progress', version: 3 });
    const afterCase = { ...before.case, operationalStatus: 'verifying' as const, version: 4 };
    const after = {
      ...before,
      column: 'verifying' as const,
      case: afterCase,
      // Server seen marker still points to version 3 → card is changed until auditor marks it seen.
      seen: buildSeen(before.case, { seenCaseVersion: 3, seenEventSeq: 10 }),
    };
    const event = buildEvent({ seq: 11, caseId: before.case.id, type: 'case.status_changed' });
    const getAuditBoard = vi
      .fn()
      .mockResolvedValueOnce(buildBoard({ cases: [before], lastEventSeq: 10 }))
      .mockResolvedValue(buildBoard({ cases: [after], lastEventSeq: 11 }));
    const markCaseSeen = vi.fn().mockResolvedValue({
      seen: buildSeen(afterCase, { seenCaseVersion: 4, seenEventSeq: 11 }),
    });

    renderAudit(<AuditBoardScreen />, {
      getAuditBoard,
      getAuditEvents: vi.fn().mockResolvedValue({ events: [event], nextAfterSeq: 11 }),
      markCaseSeen,
    });

    // Event arrives → snapshot refetched → card now in Verifying, marked changed.
    const verifying = await screen.findByRole('region', { name: /^Verifying/ });
    const moved = await within(verifying).findByRole('link', { name: /Apartment equipment/ }, { timeout: 2000 });
    expect(moved).toHaveAccessibleName(/Changed since you last looked/);
    expect(getAuditBoard).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Status changed')).toBeInTheDocument();
    expect(document.querySelector('[data-board-live-region]')).toHaveTextContent('ARB-1042 moved to Verifying');

    await user.click(within(verifying).getByRole('button', { name: 'Mark ARB-1042 as seen' }));
    expect(markCaseSeen).toHaveBeenCalledWith(before.case.id, {
      seenCaseVersion: 4,
      seenEventSeq: 11,
    });
    await waitFor(() =>
      expect(within(verifying).queryByRole('button', { name: /as seen/ })).not.toBeInTheDocument(),
    );
    expect(document.querySelector('[data-board-live-region]')).toHaveTextContent('ARB-1042 marked as seen');
    await waitFor(() =>
      expect(within(verifying).getByRole('link', { name: /Apartment equipment/ })).toHaveFocus(),
    );
  });

  it('renders focus ring, 20s triage countdown, 60s first-reply countdown, and 5m handling SLA', async () => {
    const nowIso = new Date().toISOString();
    const tenSecAgo = new Date(Date.now() - 10_000).toISOString();
    const sixtySecAgo = new Date(Date.now() - 60_000).toISOString();

    const pendingTriageSla = computeCaseSla({
      startedAt: tenSecAgo,
      triagedAt: null,
      firstReplyAt: null,
      handledAt: null,
      handlingClass: null,
      now: nowIso,
    });
    const pendingTriage = buildCard(
      { reference: 'ARB-1099', operationalStatus: 'new', createdAt: tenSecAgo, updatedAt: nowIso },
      { triage: null, sla: pendingTriageSla },
    );

    const activeHandlingSla = computeCaseSla({
      startedAt: sixtySecAgo,
      triagedAt: new Date(Date.now() - 55_000).toISOString(),
      firstReplyAt: new Date(Date.now() - 35_000).toISOString(),
      handledAt: null,
      handlingClass: null,
      now: nowIso,
    });
    const activeHandling = buildCard(
      { reference: 'ARB-1098', operationalStatus: 'in_progress', createdAt: sixtySecAgo, updatedAt: nowIso },
      { sla: activeHandlingSla },
    );

    const handledSla = computeCaseSla({
      startedAt: sixtySecAgo,
      triagedAt: new Date(Date.now() - 55_000).toISOString(),
      firstReplyAt: new Date(Date.now() - 40_000).toISOString(),
      handledAt: new Date(Date.now() - 10_000).toISOString(),
      handlingClass: 'B_handled_fix_pending',
      now: nowIso,
    });
    const handledCard = buildCard(
      { reference: 'ARB-1097', operationalStatus: 'waiting_provider', createdAt: sixtySecAgo, updatedAt: nowIso },
      { sla: handledSla },
    );

    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(
        buildBoard({
          cases: [pendingTriage, activeHandling, handledCard],
          serverTime: nowIso,
          agents: buildAgents({
            operations: {
              status: 'working',
              currentCaseId: activeHandling.case.id,
              targetRef: `case:${activeHandling.case.reference}`,
            },
          }),
        }),
      ),
      getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
    });

    await screen.findByRole('region', { name: /^In progress/ });
    // Focus ring matches the card Operations is acting on (AC12).
    const ring = document.querySelector(`[data-agent-focus-ring="${activeHandling.case.id}"]`);
    expect(ring).not.toBeNull();
    expect(ring).toHaveAttribute('data-focus-agent', 'operations');

    // Triage countdown toward 20 s + 60 s first-reply countdown render on the new card.
    const newStage = stage('New');
    expect(newStage.querySelector('[data-triage="pending"]')).not.toBeNull();
    expect(newStage.querySelector('[data-triage-remaining]')).not.toBeNull();
    expect(newStage.querySelector('[data-triage-progress]')).not.toBeNull();
    expect(newStage.querySelector('[data-sla-first-reply="pending"]')).not.toBeNull();

    // 5-minute handling timer active on in-progress card, handled with class badge on waiting card.
    expect(stage('In progress').querySelector('[data-handling-timer="active"]')).not.toBeNull();
    const waitingStage = stage('Waiting');
    expect(waitingStage.querySelector('[data-handling-timer="handled"]')).not.toBeNull();
    expect(within(waitingStage).getByText('Class B · Fix pending')).toBeInTheDocument();
  });

  it('toggles to Departures ordered by server slaDueAt', async () => {
    const user = userEvent.setup();
    const later = buildCard({ reference: 'ARB-2001', priority: 'low' }, { slaDueAt: at(300) });
    const sooner = buildCard({ reference: 'ARB-2002', priority: 'urgent' }, { slaDueAt: at(60) });
    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(buildBoard({ cases: [later, sooner] })),
      getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
    });

    await user.click(await screen.findByRole('button', { name: 'Departures' }));
    const table = screen.getByRole('table', { name: 'Cases ordered by SLA due time' });
    const refs = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[1]?.textContent);
    expect(refs).toEqual(['ARB-2002', 'ARB-2001']);
  });

  it('shows an honest error with retry when the board endpoint fails', async () => {
    const user = userEvent.setup();
    const getAuditBoard = vi
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(buildBoard({ cases: [buildCard()] }));
    renderAudit(<AuditBoardScreen />, {
      getAuditBoard,
      getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('The board could not be loaded');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('region', { name: /^In progress/ })).toBeInTheDocument();
  });

  it('spotlights an acting agent cursor, focus ring, and target card when hovered in AgentStrip', async () => {
    const user = userEvent.setup();
    const cardA = buildCard({ reference: 'ARB-3001', operationalStatus: 'in_progress' });
    const cardB = buildCard({ reference: 'ARB-3002', operationalStatus: 'reviewing', category: 'noise' });

    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(
        buildBoard({
          cases: [cardA, cardB],
          agents: buildAgents({
            operations: {
              status: 'working',
              currentCaseId: cardA.case.id,
              targetRef: `case:${cardA.case.reference}`,
            },
            verifier: {
              status: 'waiting',
              currentCaseId: cardB.case.id,
              targetRef: `case:${cardB.case.reference}`,
            },
          }),
        }),
      ),
      getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
    });

    await screen.findByRole('region', { name: /^In progress/ });
    const opsAgentCard = document.querySelector('[data-agent="operations"]')!;
    const opsTab = document.querySelector('[data-presence-tab="operations"]')!;
    const opsRing = document.querySelector(`[data-agent-focus-ring="${cardA.case.id}"]`)!;

    expect(opsTab).toHaveAttribute('data-presence-working', 'true');
    expect(opsTab).not.toHaveAttribute('data-spotlight');

    await user.hover(opsAgentCard);
    expect(opsAgentCard).toHaveAttribute('data-spotlight', 'true');
    expect(opsTab).toHaveAttribute('data-spotlight', 'true');
    expect(opsRing).toHaveAttribute('data-spotlight', 'true');

    await user.unhover(opsAgentCard);
    expect(opsAgentCard).not.toHaveAttribute('data-spotlight');
    expect(opsTab).not.toHaveAttribute('data-spotlight');
  });

  it('renders German labels for the longest locale', async () => {
    renderAudit(
      <AuditBoardScreen />,
      {
        getAuditBoard: vi.fn().mockResolvedValue(buildBoard({ cases: [buildCard()] })),
        getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
      },
      { locale: 'de' },
    );
    expect(await screen.findByRole('region', { name: /^In Bearbeitung/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Abfahrten' })).toBeInTheDocument();
    expect(screen.getByLabelText('Fälle suchen')).toBeInTheDocument();
  });

  it('filters both Stages and Departures views by search query, quick filter pills, and resets cleanly', async () => {
    const user = userEvent.setup();
    const reviewId = '99999999-9999-4999-8999-999999999991';
    const decisionCard = buildCard(
      {
        reference: 'ARB-4001',
        priority: 'medium',
        category: 'apartment_equipment',
        caseType: 'no_hot_water',
        operationalStatus: 'in_progress',
      },
      {
        guestName: 'Mara Lindqvist',
        unitName: 'Balcony 21',
        pendingReviewIds: [reviewId],
      },
    );
    const review = buildReview(decisionCard.case.id, { id: reviewId });

    const humanCard = buildCard(
      {
        reference: 'ARB-4002',
        priority: 'urgent',
        category: 'noise',
        caseType: 'late_night_noise',
        operationalStatus: 'waiting_human',
        controlMode: 'human',
      },
      {
        guestName: 'Jonas Weber',
        unitName: 'Loft Mitte 4',
      },
    );

    const changedCard = buildCard(
      {
        reference: 'ARB-4003',
        priority: 'low',
        category: 'wifi',
        caseType: 'router_offline',
        operationalStatus: 'reviewing',
        version: 5,
      },
      {
        guestName: 'Sofia Navarro',
        unitName: 'Garden Studio 9',
        seen: null,
      },
    );

    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(
        buildBoard({
          cases: [decisionCard, humanCard, changedCard],
          pendingReviews: [review],
        }),
      ),
      getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
    });

    await screen.findByRole('region', { name: /^In progress/ });
    const countEl = () => document.querySelector('[data-board-filter-count]');
    const boardPanel = () => screen.getByRole('region', { name: 'Stages' });
    expect(countEl()).toHaveTextContent('Showing 3 of 3 cases');

    // Quick filter: Needs decision
    const filtersGroup = screen.getByRole('group', { name: 'Quick filters' });
    await user.click(within(filtersGroup).getByRole('button', { name: /Needs decision/ }));
    expect(countEl()).toHaveTextContent('Showing 1 of 3 cases');
    expect(within(boardPanel()).getByText('ARB-4001')).toBeInTheDocument();
    expect(within(boardPanel()).queryByText('ARB-4002')).not.toBeInTheDocument();
    expect(within(boardPanel()).queryByText('ARB-4003')).not.toBeInTheDocument();

    // Quick filter: Escalated / Human
    await user.click(within(filtersGroup).getByRole('button', { name: /Escalated \/ Human/ }));
    expect(countEl()).toHaveTextContent('Showing 1 of 3 cases');
    expect(within(boardPanel()).getByText('ARB-4002')).toBeInTheDocument();
    expect(within(boardPanel()).queryByText('ARB-4001')).not.toBeInTheDocument();

    // Quick filter: Urgent / High
    await user.click(within(filtersGroup).getByRole('button', { name: /Urgent \/ High/ }));
    expect(countEl()).toHaveTextContent('Showing 1 of 3 cases');
    expect(within(boardPanel()).getByText('ARB-4002')).toBeInTheDocument();

    // Quick filter: Changed
    await user.click(within(filtersGroup).getByRole('button', { name: /Changed/ }));
    expect(countEl()).toHaveTextContent('Showing 1 of 3 cases');
    expect(within(boardPanel()).getByText('ARB-4003')).toBeInTheDocument();

    // Back to All, then search by guest name / unit / case type (case-insensitive)
    await user.click(within(filtersGroup).getByRole('button', { name: /^All/ }));
    expect(countEl()).toHaveTextContent('Showing 3 of 3 cases');

    const search = screen.getByLabelText('Search cases');
    await user.type(search, 'LOFT MITTE');
    expect(countEl()).toHaveTextContent('Showing 1 of 3 cases');
    expect(within(boardPanel()).getByText('ARB-4002')).toBeInTheDocument();
    expect(within(boardPanel()).queryByText('ARB-4001')).not.toBeInTheDocument();

    // Departures view also uses the filtered cases
    await user.click(screen.getByRole('button', { name: 'Departures' }));
    const table = screen.getByRole('table', { name: 'Cases ordered by SLA due time' });
    const refs = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[1]?.textContent);
    expect(refs).toEqual(['ARB-4002']);

    // Clear search button restores full list, then search by caseType
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(countEl()).toHaveTextContent('Showing 3 of 3 cases');
    await user.type(search, 'router_offline');
    expect(countEl()).toHaveTextContent('Showing 1 of 3 cases');
    const filteredTable = screen.getByRole('table', { name: 'Cases ordered by SLA due time' });
    expect(within(filteredTable).getByText('ARB-4003')).toBeInTheDocument();

    // 0 matching results shows empty filtered state with one-click Reset filters
    await user.clear(search);
    await user.type(search, 'nonexistent-unit-xyz');
    expect(countEl()).toHaveTextContent('Showing 0 of 3 cases');
    expect(screen.getByText('No cases match your current filters')).toBeInTheDocument();
    const resetButtons = screen.getAllByRole('button', { name: 'Reset filters' });
    await user.click(resetButtons.at(-1)!);
    expect(countEl()).toHaveTextContent('Showing 3 of 3 cases');
    expect(search).toHaveValue('');
  });

  it('renders all 7 agents in a responsive wrapping grid without horizontal overflow clipping', async () => {
    const card = buildCard({ reference: 'ARB-5010' });
    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(
        buildBoard({
          cases: [card],
          agents: buildAgents({
            sentinel: { status: 'working', currentCaseId: card.case.id, currentAction: 'Monitoring sensor' },
          }),
        }),
      ),
      getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
    });

    const strip = await screen.findByRole('region', { name: 'Agents' });
    await within(strip).findByText('Monitoring sensor');
    const list = strip.querySelector('ul')!;
    expect(list.className).toContain('grid');
    expect(list.className).toContain('xl:grid-cols-7');
    expect(list.className).not.toContain('overflow-x-auto');
    expect(within(strip).getByRole('heading', { name: 'Stays' })).toBeInTheDocument();
    expect(within(strip).getByRole('heading', { name: 'Compensation' })).toBeInTheDocument();
    expect(within(strip).getByRole('heading', { name: 'Verifier' })).toBeInTheDocument();
    expect(within(strip).getByRole('heading', { name: 'Sentinel' })).toBeInTheDocument();
    expect(within(strip).getByText('ARB-5010')).toBeInTheDocument();
  });
});
