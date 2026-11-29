import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_IDS, KANBAN_COLUMNS, Message, ReviewDecision, computeCaseSla } from '@arbio/contracts';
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
  buildCaseResponse,
  buildEvent,
  buildReview,
  buildSeen,
  renderAudit,
  uuid,
} from './test/fixtures';

beforeEach(() => {
  window.localStorage.clear();
});

function stage(name: string) {
  return screen.getByRole('region', { name: new RegExp(`^${name}`) });
}

describe('AuditBoardScreen (Full-Viewport 6-Col Kanban + Operations Tab + Floating Ticket Modal)', () => {
  it('shows honest loading state, defaults to full-viewport 6-column Stages, and reveals full AgentStrip in Operations tab', async () => {
    const user = userEvent.setup();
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

    resolveBoard(
      buildBoard({
        cases: [card],
        agents: buildAgents({
          operations: { status: 'working', currentCaseId: card.case.id, currentAction: 'Asking the plumber' },
        }),
      }),
    );

    // Compact inline live agent dock on Stages view
    const compactDock = await screen.findByRole('region', { name: 'Agents' });
    expect(within(compactDock).getAllByRole('listitem')).toHaveLength(AGENT_IDS.length);

    // Full 7-agent AgentStrip + KPIs + ReviewQueue + Activity live in dedicated Overview tab
    await user.click(screen.getByRole('button', { name: /Overview/ }));
    const strip = await screen.findByRole('region', { name: 'Agents' });
    expect(within(strip).getAllByRole('listitem')).toHaveLength(AGENT_IDS.length);
    expect(await within(strip).findByText('Working')).toBeInTheDocument();
    expect(within(strip).getByText('Asking the plumber')).toBeInTheDocument();
    expect(within(strip).getAllByText('Idle')).toHaveLength(AGENT_IDS.length - 1);
  });

  it.each([4, 7, 8])('generates the inline agent dock and presence cursors from a roster of %i agents', async (count) => {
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

    await screen.findByRole('region', { name: /^In progress/ });
    const dock = screen.getByRole('region', { name: 'Agents' });
    expect(within(dock).getAllByRole('listitem')).toHaveLength(count);
    expect(dock.querySelector('ul')).toHaveAttribute('data-agent-count', String(count));

    const expectedName = count === 4 ? 'Stays' : count === 7 ? 'Sentinel' : 'Night ops';
    const expectedCode = count === 4 ? 'STA' : count === 7 ? 'SEN' : 'NIG';
    expect(within(dock).getByText(expectedCode)).toBeInTheDocument();

    const tab = document.querySelector(`[data-presence="${last}"]`);
    expect(tab).toHaveTextContent(expectedCode);
    expect(tab?.getAttribute('style')).toContain('--color-agent-fallback');
    expect(screen.getByRole('button', { name: /Apartment equipment/ })).toHaveAccessibleName(
      new RegExp(`${expectedName} on this case`),
    );
  });

  it('opens a floating Jira/Linear quick-inspect modal on card click with full description, triage/SLA, timeline, and workspace link', async () => {
    const user = userEvent.setup();
    const working = buildCard(
      { reference: 'ARB-1042', caseType: 'boiler_cold' },
      { guestName: 'Andreas Steiner', unitName: 'Kanalblick Top 12' },
    );
    const guestMsg = Message.parse({
      id: uuid(),
      organizationId: ORG,
      conversationId: working.case.conversationId,
      caseId: working.case.id,
      authorType: 'guest',
      authorUserId: uuid(),
      agentId: null,
      channel: 'chat',
      visibility: 'public',
      body: 'The heating in the living room stopped working last night.',
      locale: 'en',
      clientMessageId: uuid(),
      deliveryStatus: 'sent',
      seq: 1,
      attachmentIds: [],
      createdAt: T0,
    });
    const ev = buildEvent({
      seq: 21,
      caseId: working.case.id,
      type: 'case.triaged',
      actor: { type: 'agent', agentId: 'triage', runId: uuid() },
    });
    const getAuditCase = vi.fn().mockResolvedValue(
      buildCaseResponse({
        card: working,
        messages: [guestMsg],
        reviews: [],
        events: [ev],
      }),
    );

    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(
        buildBoard({
          cases: [working],
          agents: buildAgents({
            operations: {
              status: 'working',
              currentCaseId: working.case.id,
              currentAction: 'Dispatching heating technician',
            },
          }),
        }),
      ),
      getAuditEvents: vi.fn().mockResolvedValue({ events: [ev], nextAfterSeq: 21 }),
      getAuditCase,
    });

    const inProgress = await screen.findByRole('region', { name: /^In progress/ });
    const cardButton = within(inProgress).getByRole('button', { name: /Apartment equipment/ });
    expect(cardButton).toHaveAccessibleName(/Operations on this case/);
    expect(within(stage('New')).getByText('No cases')).toBeInTheDocument();

    // Clicking the minimalist Kanban card opens the floating modal with full details
    await user.click(cardButton);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAttribute('data-case-quick-modal', working.case.id);
    expect(within(dialog).getByText('ARB-1042')).toBeInTheDocument();
    expect(within(dialog).getByText('Andreas Steiner')).toBeInTheDocument();
    expect(within(dialog).getByText(/Decided in 4\.2s of 20s/)).toBeInTheDocument();
    expect(await within(dialog).findByText('The heating in the living room stopped working last night.')).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Open full workspace' })).toHaveAttribute(
      'href',
      `/audit/case/${working.case.id}`,
    );

    // Pressing Escape closes the floating modal cleanly
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('lists pending reviews in the dedicated Operations tab with badge count and exact amount', async () => {
    const user = userEvent.setup();
    const card = buildCard({ reference: 'ARB-1042' });
    const review = buildReview(card.case.id);
    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(
        buildBoard({ cases: [{ ...card, pendingReviewIds: [review.id] }], pendingReviews: [review] }),
      ),
      getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
    });

    // Overview tab displays the pending approvals count badge while on Kanban
    const opsTab = await screen.findByRole('button', { name: /Overview.*1/ });
    await user.click(opsTab);

    const queue = await screen.findByRole('region', { name: /Needs your decision/ });
    const link = within(queue).getByRole('link', { name: 'Review ARB-1042' });
    expect(link).toHaveTextContent('Issue coupon');
    expect(link).toHaveTextContent('€25.00');
  });

  it('moves a card only after a persisted event, then holds "changed" until server Seen', async () => {
    const user = userEvent.setup();
    const before = buildCard({ reference: 'ARB-1042', operationalStatus: 'in_progress', version: 3 });
    const afterCase = { ...before.case, operationalStatus: 'verifying' as const, version: 4 };
    const after = {
      ...before,
      column: 'verifying' as const,
      case: afterCase,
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

    const verifying = await screen.findByRole('region', { name: /^Verifying/ });
    const moved = await within(verifying).findByRole('button', { name: /Apartment equipment/ }, { timeout: 2000 });
    expect(moved).toHaveAccessibleName(/Changed since you last looked/);
    expect(getAuditBoard).toHaveBeenCalledTimes(2);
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
      expect(within(verifying).getByRole('button', { name: /Apartment equipment/ })).toHaveFocus(),
    );
  });

  it('renders focus ring on active agent card and full triage/SLA clocks inside floating modal', async () => {
    const user = userEvent.setup();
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

    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(
        buildBoard({
          cases: [pendingTriage, activeHandling],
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
      getAuditCase: vi.fn().mockResolvedValue({
        card: pendingTriage,
        messages: [],
        reviews: [],
        events: [],
        evidence: [],
      }),
    });

    await screen.findByRole('region', { name: /^In progress/ });
    const ring = document.querySelector(`[data-agent-focus-ring="${activeHandling.case.id}"]`);
    expect(ring).not.toBeNull();
    expect(ring).toHaveAttribute('data-focus-agent', 'operations');

    // Open New card to inspect 20s triage & 60s first-reply countdowns in modal
    await user.click(within(stage('New')).getByRole('button', { name: /Apartment equipment/ }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector('[data-triage="pending"]')).not.toBeNull();
    expect(dialog.querySelector('[data-sla-first-reply="pending"]')).not.toBeNull();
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

  it('spotlights an acting agent cursor, focus ring, and target card when hovered in the inline agent dock', async () => {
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
    const opsAgentPill = document.querySelector('[data-agent="operations"]')!;
    const opsTab = document.querySelector('[data-presence-tab="operations"]')!;
    const opsRing = document.querySelector(`[data-agent-focus-ring="${cardA.case.id}"]`)!;

    expect(opsTab).toHaveAttribute('data-presence-working', 'true');
    expect(opsTab).not.toHaveAttribute('data-spotlight');

    await user.hover(opsAgentPill);
    expect(opsAgentPill).toHaveAttribute('data-spotlight', 'true');
    expect(opsTab).toHaveAttribute('data-spotlight', 'true');
    expect(opsRing).toHaveAttribute('data-spotlight', 'true');

    await user.unhover(opsAgentPill);
    expect(opsAgentPill).not.toHaveAttribute('data-spotlight');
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
    expect(screen.getByRole('button', { name: /Übersicht/ })).toBeInTheDocument();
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

    const filtersGroup = screen.getByRole('group', { name: 'Quick filters' });
    await user.click(within(filtersGroup).getByRole('button', { name: /Needs decision/ }));
    expect(countEl()).toHaveTextContent('Showing 1 of 3 cases');
    expect(within(boardPanel()).getByText('ARB-4001')).toBeInTheDocument();
    expect(within(boardPanel()).queryByText('ARB-4002')).not.toBeInTheDocument();

    await user.click(within(filtersGroup).getByRole('button', { name: /Escalated \/ Human/ }));
    expect(countEl()).toHaveTextContent('Showing 1 of 3 cases');
    expect(within(boardPanel()).getByText('ARB-4002')).toBeInTheDocument();

    await user.click(within(filtersGroup).getByRole('button', { name: /Urgent \/ High/ }));
    expect(countEl()).toHaveTextContent('Showing 1 of 3 cases');
    expect(within(boardPanel()).getByText('ARB-4002')).toBeInTheDocument();

    await user.click(within(filtersGroup).getByRole('button', { name: /Changed/ }));
    expect(countEl()).toHaveTextContent('Showing 1 of 3 cases');
    expect(within(boardPanel()).getByText('ARB-4003')).toBeInTheDocument();

    await user.click(within(filtersGroup).getByRole('button', { name: /^All/ }));
    expect(countEl()).toHaveTextContent('Showing 3 of 3 cases');

    const search = screen.getByLabelText('Search cases');
    await user.type(search, 'LOFT MITTE');
    expect(countEl()).toHaveTextContent('Showing 1 of 3 cases');
    expect(within(boardPanel()).getByText('ARB-4002')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Departures' }));
    const table = screen.getByRole('table', { name: 'Cases ordered by SLA due time' });
    const refs = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[1]?.textContent);
    expect(refs).toEqual(['ARB-4002']);

    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(countEl()).toHaveTextContent('Showing 3 of 3 cases');
    await user.type(search, 'router_offline');
    expect(countEl()).toHaveTextContent('Showing 1 of 3 cases');

    await user.clear(search);
    await user.type(search, 'nonexistent-unit-xyz');
    expect(countEl()).toHaveTextContent('Showing 0 of 3 cases');
    expect(screen.getByText('No cases match your current filters')).toBeInTheDocument();
    const resetButtons = screen.getAllByRole('button', { name: 'Reset filters' });
    await user.click(resetButtons.at(-1)!);
    expect(countEl()).toHaveTextContent('Showing 3 of 3 cases');
    expect(search).toHaveValue('');
  });

  it('renders all 6 Kanban columns simultaneously in an xl:grid-cols-6 layout with live Figma agent cursor', async () => {
    const activeCard = buildCard(
      { reference: 'ARB-6101', operationalStatus: 'in_progress', priority: 'urgent' },
      { guestName: 'Sarah Whitfield', unitName: 'Lindenhof Balcony 21' },
    );

    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(
        buildBoard({
          cases: [activeCard],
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

    // All 6 columns sit inside a full-viewport xl:grid-cols-6 board
    const grid = document.querySelector('[data-stages-grid]')!;
    expect(grid.className).toContain('xl:grid-cols-6');
    for (const column of KANBAN_COLUMNS) {
      const col = document.querySelector(`[data-column="${column}"]`)!;
      expect(col).not.toBeNull();
    }

    // Active card shows minimalist 1-line live action chip + floating Figma pointer cursor
    const activeEl = document.querySelector(`[data-case-id="${activeCard.case.id}"]`)!;
    expect(activeEl).toHaveAttribute('data-has-active-agent', 'true');
    const floatingCursor = document.querySelector('[data-presence="operations"]')!;
    expect(floatingCursor).toHaveTextContent('OPS');
    expect(floatingCursor).toHaveTextContent('Routed appliance_broken via night_shift_fallback');
    const opsConsole = activeEl.querySelector('[data-agent-console="operations"]')!;
    expect(opsConsole).toHaveTextContent('OPS');
    expect(opsConsole).toHaveTextContent('Routed appliance_broken via night_shift_fallback');
  });

  it('shows transient "Moved by <Agent>" indicator and trail cursor on persisted cross-column move', async () => {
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
    await within(verifying).findByRole('button', { name: /Apartment equipment/ }, { timeout: 2000 });

    const movedIndicator = verifying.querySelector('[data-moved-by="operations"]');
    expect(movedIndicator).not.toBeNull();
    expect(movedIndicator).toHaveTextContent('Moved by Operations');

    const trailCursor = document.querySelector('[data-presence-trail="operations"]');
    expect(trailCursor).not.toBeNull();
    expect(trailCursor).toHaveTextContent('OPS');
    expect(trailCursor).toHaveTextContent('Repair dispatched');
  });

  it('supports 1-click Cobalt Approve, Inspect link, and honest 409 handling in Operations tab ReviewQueue', async () => {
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

    await user.click(await screen.findByRole('button', { name: /Overview/ }));
    const queue = await screen.findByRole('region', { name: /Needs your decision/ });
    const inspectLink = within(queue).getByRole('link', { name: 'Inspect ARB-6201' });
    expect(inspectLink).toHaveAttribute('href', `/audit/case/${cardA.case.id}`);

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

  it('opens CaseQuickModal alongside a live Supabase Realtime board without duplicate channel subscription crashes (W2-B1)', async () => {
    const user = userEvent.setup();
    const card = buildCard({ reference: 'ARB-2098' });
    const subscribedNames = new Set<string>();
    const channels = new Map<string, { subscribed: boolean }>();

    const mockSupabase = {
      channel: vi.fn((name: string) => {
        const state = channels.get(name) ?? { subscribed: false };
        channels.set(name, state);
        const handle = {
          on: vi.fn(() => {
            if (state.subscribed) {
              throw new Error(
                `cannot add 'postgres_changes' callbacks for realtime:${name} after 'subscribe()'.`,
              );
            }
            return handle;
          }),
          subscribe: vi.fn((cb?: (status: string) => void) => {
            state.subscribed = true;
            subscribedNames.add(name);
            cb?.('SUBSCRIBED');
            return handle;
          }),
        };
        return handle;
      }),
      removeChannel: vi.fn().mockResolvedValue('ok'),
    } as unknown as SupabaseClient;

    renderAudit(
      <AuditBoardScreen />,
      {
        getAuditBoard: vi.fn().mockResolvedValue(buildBoard({ cases: [card] })),
        getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
        getAuditCase: vi.fn().mockResolvedValue(buildCaseResponse({ card })),
      },
      { supabaseClient: mockSupabase },
    );

    const inProgress = await screen.findByRole('region', { name: /^In progress/ });
    await user.click(within(inProgress).getByRole('button', { name: /Apartment equipment/ }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAttribute('data-case-quick-modal', card.case.id);
    expect(subscribedNames.size).toBe(1);
    expect([...subscribedNames][0]).toMatch(/^audit-action-events:audit-board:/);
  });

  it('displays live 7-agent status dock with case refs in Stages, compact multi-agent cursors on shared cards, and Spanish caseType labels', async () => {
    const sharedCard = buildCard({
      reference: 'ARB-2557',
      category: 'other',
      caseType: 'stay_extension',
      operationalStatus: 'in_progress',
    });

    renderAudit(
      <AuditBoardScreen />,
      {
        getAuditBoard: vi.fn().mockResolvedValue(
          buildBoard({
            cases: [sharedCard],
            agents: buildAgents({
              concierge: {
                status: 'working',
                currentCaseId: sharedCard.case.id,
                currentAction: 'R-STAY-EXT: drafting reply',
                targetRef: `case:${sharedCard.case.reference}`,
              },
              operations: {
                status: 'waiting',
                currentCaseId: sharedCard.case.id,
                currentAction: 'Attic 5th floor, Top 12 — lift to 4th floor',
                targetRef: `case:${sharedCard.case.reference}`,
              },
            }),
          }),
        ),
        getAuditEvents: vi.fn().mockResolvedValue({ events: [], nextAfterSeq: 0 }),
      },
      { locale: 'es' },
    );

    const inProgress = await screen.findByRole('region', { name: /^En curso/ });
    const dock = screen.getByRole('region', { name: 'Agentes' });
    expect(within(dock).getAllByText('ARB-2557')).toHaveLength(2);
    expect(within(dock).getByText('Trabajando')).toBeInTheDocument();

    // Spanish localized caseType title instead of English slug
    expect(within(inProgress).getByRole('button', { name: /Extensión de estancia/ })).toBeInTheDocument();

    // 2+ agents on the same card render as compact code-only pills to prevent overlap
    const conTab = document.querySelector('[data-presence-tab="concierge"]');
    const opsTab = document.querySelector('[data-presence-tab="operations"]');
    expect(conTab).toHaveAttribute('data-presence-compact', 'true');
    expect(opsTab).toHaveAttribute('data-presence-compact', 'true');
  });

  it('aligns Activity KPI count with ActivityFeed limit and displays flat euro amounts + short fallback ref in ReviewQueue', async () => {
    const user = userEvent.setup();
    const externalCaseId = '12345678-1111-4111-8111-111111111111';
    const flatReview = buildReview(externalCaseId, {
      action: 'request_refund',
      params: { amountMinor: 6833, currency: 'EUR', caseId: externalCaseId },
    });
    const manyEvents = Array.from({ length: 43 }, (_, idx) =>
      buildEvent({ seq: idx + 1, type: 'case.status_changed' }),
    );

    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(
        buildBoard({
          cases: [buildCard()],
          pendingReviews: [flatReview],
          lastEventSeq: 43,
        }),
      ),
      getAuditEvents: vi.fn().mockResolvedValue({ events: manyEvents, nextAfterSeq: 43 }),
    });

    await user.click(await screen.findByRole('button', { name: /Overview/ }));
    const kpiCount = document.querySelector('[data-activity-kpi-count]');
    expect(kpiCount).toHaveTextContent('30 / 43');

    const queue = screen.getByRole('region', { name: /Needs your decision/ });
    expect(within(queue).getByText('12345678')).toBeInTheDocument();
    expect(within(queue).getByText('€68.33')).toBeInTheDocument();
    expect(within(queue).getByRole('button', { name: 'Approve 12345678' })).toHaveTextContent('Approve €68.33');
  });
});
