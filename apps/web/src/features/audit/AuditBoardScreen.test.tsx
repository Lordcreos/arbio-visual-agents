import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_IDS, KANBAN_COLUMNS, ReviewDecision, computeCaseSla } from '@arbio/contracts';
import { ApiClientError } from '../../lib/api-client';
import { AuditBoardScreen } from './AuditBoardScreen';
import {
  AUDITOR,
  ORG,
  T0,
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
  uuid,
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

  it('renders 6 fixed-width scrollable Kanban columns with live agent presence pills and mini-console telemetry', async () => {
    const activeCard = buildCard(
      { reference: 'ARB-6101', operationalStatus: 'in_progress', priority: 'urgent' },
      { guestName: 'Sarah Whitfield', unitName: 'Lindenhof Balcony 21' },
    );
    const triageCard = buildCard(
      { reference: 'ARB-6102', operationalStatus: 'reviewing', category: 'wifi', priority: 'medium' },
      {
        triage: buildTriage(uuid(), {
          reason: 'Router reset playbook matched automatically.',
        }),
      },
    );

    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(
        buildBoard({
          cases: [activeCard, triageCard],
          agents: buildAgents({
            operations: {
              status: 'working',
              currentCaseId: activeCard.case.id,
              currentAction: 'Routed appliance_broken via night_shift_fallback',
              targetRef: `case:${activeCard.case.reference}`,
            },
          }),
        }),
      ),
      getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
    });

    await screen.findByRole('region', { name: /^In progress/ });

    // All 6 real contract columns sit inside a non-overlapping horizontal scroll track with fixed desktop width
    const scrollWrap = document.querySelector('[data-stages-scroll]')!;
    expect(scrollWrap.className).toContain('min-w-0');
    expect(scrollWrap.className).toContain('overflow-x-auto');
    for (const column of KANBAN_COLUMNS) {
      const col = document.querySelector(`[data-column="${column}"]`)!;
      expect(col).not.toBeNull();
      expect(col.className).toContain('shrink-0');
      expect(col.className).toContain('sm:w-[280px]');
    }

    // Active card displays header live agent presence pill + live mini-console grounded in AgentCard.currentAction
    const activeEl = document.querySelector(`[data-case-id="${activeCard.case.id}"]`)!;
    expect(activeEl).toHaveAttribute('data-has-active-agent', 'true');
    const presencePill = activeEl.querySelector('[data-card-presence-pill="operations"]')!;
    expect(presencePill).toHaveTextContent('OPS');
    expect(presencePill).toHaveTextContent('Working');
    // Floating Figma-style cursor pill in PresenceOverlay displays agent code + currentAction
    const floatingCursor = document.querySelector('[data-presence="operations"]')!;
    expect(floatingCursor).toHaveTextContent('OPS');
    expect(floatingCursor).toHaveTextContent('Routed appliance_broken via night_shift_fallback');
    const opsConsole = activeEl.querySelector('[data-agent-console="operations"]')!;
    expect(opsConsole).toHaveTextContent('OPS>');
    expect(opsConsole).toHaveTextContent('Routed appliance_broken via night_shift_fallback');

    // Card without an active agent falls back to grounded triage reason telemetry
    const triageEl = document.querySelector(`[data-case-id="${triageCard.case.id}"]`)!;
    const triConsole = triageEl.querySelector('[data-agent-console="triage"]')!;
    expect(triConsole).toHaveTextContent('TRI>');
    expect(triConsole).toHaveTextContent('Router reset playbook matched automatically.');
  });

  it('shows transient "Moved by <Agent>" indicator and presence trail cursor on persisted cross-column move', async () => {
    const before = buildCard({ reference: 'ARB-6301', operationalStatus: 'in_progress', version: 3 });
    const afterCase = { ...before.case, operationalStatus: 'verifying' as const, version: 4 };
    const after = {
      ...before,
      column: 'verifying' as const,
      case: afterCase,
      seen: buildSeen(before.case, { seenCaseVersion: 3, seenEventSeq: 10 }),
    };
    const moveEvent = buildEvent({
      seq: 11,
      caseId: before.case.id,
      type: 'case.status_changed',
      actor: { type: 'agent', agentId: 'operations', runId: uuid() },
    });
    const getAuditBoard = vi
      .fn()
      .mockResolvedValueOnce(
        buildBoard({
          cases: [before],
          lastEventSeq: 10,
          agents: buildAgents({
            operations: {
              status: 'working',
              currentCaseId: before.case.id,
              currentAction: 'Routing repair',
              targetRef: `case:${before.case.reference}`,
            },
          }),
        }),
      )
      .mockResolvedValue(
        buildBoard({
          cases: [after],
          lastEventSeq: 11,
          agents: buildAgents({
            operations: {
              status: 'done',
              currentCaseId: after.case.id,
              currentAction: 'Repair dispatched',
              targetRef: `case:${after.case.reference}`,
              updatedAt: T0,
            },
          }),
        }),
      );

    renderAudit(<AuditBoardScreen />, {
      getAuditBoard,
      getAuditEvents: vi.fn().mockResolvedValue({ events: [moveEvent], nextAfterSeq: 11 }),
    });

    const verifying = await screen.findByRole('region', { name: /^Verifying/ });
    await within(verifying).findByRole('link', { name: /Apartment equipment/ }, { timeout: 2000 });

    const movedIndicator = verifying.querySelector('[data-moved-by="operations"]');
    expect(movedIndicator).not.toBeNull();
    expect(movedIndicator).toHaveTextContent('Moved by Operations');

    const trailCursor = document.querySelector('[data-presence-trail="operations"]');
    expect(trailCursor).not.toBeNull();
    expect(trailCursor).toHaveTextContent('OPS');
    expect(trailCursor).toHaveTextContent('Repair dispatched');
  });

  it('supports 1-click Cobalt Approve, Inspect link, and honest 409 handling in ReviewQueue', async () => {
    const user = userEvent.setup();
    const cardA = buildCard({ reference: 'ARB-6201' });
    const cardB = buildCard({ reference: 'ARB-6202', category: 'payments' });
    const reviewA = buildReview(cardA.case.id, { proposalVersion: 2 });
    const reviewB = buildReview(cardB.case.id, { proposalVersion: 1, action: 'request_refund' });

    const getAuditBoard = vi
      .fn()
      .mockResolvedValueOnce(
        buildBoard({
          cases: [
            { ...cardA, pendingReviewIds: [reviewA.id] },
            { ...cardB, pendingReviewIds: [reviewB.id] },
          ],
          pendingReviews: [reviewA, reviewB],
        }),
      )
      .mockResolvedValue(
        buildBoard({
          cases: [cardA, { ...cardB, pendingReviewIds: [reviewB.id] }],
          pendingReviews: [reviewB],
        }),
      );

    const submitReviewDecision = vi
      .fn()
      .mockResolvedValueOnce(
        ReviewDecision.parse({
          id: uuid(),
          organizationId: ORG,
          requestId: reviewA.id,
          auditorUserId: AUDITOR.userId,
          decision: 'approve',
          reason: null,
          proposalVersion: 2,
          correlationId: 'corr-queue-1',
          createdAt: T0,
        }),
      )
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 409,
          code: 'conflict',
          messageKey: 'errors.conflict',
          detail: 'Proposal already decided (previous decision="approve")',
        }),
      );

    renderAudit(<AuditBoardScreen />, {
      getAuditBoard,
      getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
      submitReviewDecision,
    });

    const queue = await screen.findByRole('region', { name: /Needs your decision/ });
    const inspectLink = within(queue).getByRole('link', { name: 'Inspect ARB-6201' });
    expect(inspectLink).toHaveAttribute('href', `/audit/case/${cardA.case.id}`);

    // 1-click Approve calls submitReviewDecision with idempotency key and refreshes board
    await user.click(within(queue).getByRole('button', { name: 'Approve ARB-6201' }));
    expect(submitReviewDecision).toHaveBeenCalledWith(
      reviewA.id,
      expect.objectContaining({
        requestId: reviewA.id,
        decision: 'approve',
        reason: null,
        expectedProposalVersion: 2,
        expectedProposalHash: reviewA.proposalHash,
        idempotencyKey: expect.any(String),
      }),
    );
    expect(await within(queue).findByRole('status')).toHaveTextContent(
      'Execution authorised for proposal v2. The backend revalidates before executing; nothing has been paid or issued yet.',
    );
    await waitFor(() => expect(getAuditBoard).toHaveBeenCalledTimes(2));

    // 409 conflict displays honest already-decided notice and refreshes board
    await user.click(within(queue).getByRole('button', { name: 'Approve ARB-6202' }));
    const conflictAlert = await within(queue).findByRole('alert');
    expect(conflictAlert).toHaveAttribute('data-review-queue-notice', 'conflict');
    expect(conflictAlert).toHaveTextContent('This proposal was already decided. The latest state is loaded.');
    await waitFor(() => expect(getAuditBoard).toHaveBeenCalledTimes(3));
  });

  it('focuses the case search input when pressing Ctrl+K', async () => {
    const user = userEvent.setup();
    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(buildBoard({ cases: [buildCard()] })),
      getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
    });

    const search = await screen.findByLabelText('Search cases');
    expect(search).not.toHaveFocus();
    await user.keyboard('{Control>}k{/Control}');
    expect(search).toHaveFocus();
  });
});
