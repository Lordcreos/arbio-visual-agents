import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditBoardScreen } from './AuditBoardScreen';
import {
  buildAgentRoster,
  buildAgents,
  buildBoard,
  buildCard,
  buildEvent,
  buildReview,
  buildTriage,
  renderAudit,
} from './test/fixtures';

beforeEach(() => {
  window.localStorage.clear();
});

function stage(name: string) {
  return screen.getByRole('region', { name: new RegExp(`^${name}`) });
}

describe('AuditBoardScreen (WP-P4)', () => {
  it('shows exactly the four agents with their live state and the honest loading state', async () => {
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
    expect(within(strip).getAllByRole('listitem')).toHaveLength(4);
    expect(within(strip).getAllByText('Status not loaded')).toHaveLength(4);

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
    expect(within(strip).getAllByText('Idle')).toHaveLength(3);
  });

  it.each([4, 7])('generates the strip and presence tabs from a roster of %i agents', async (count) => {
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

    // Known ids use their i18n name + code; unknown ids fall back to humanized name + derived code.
    const expectedName = count === 4 ? 'Verifier' : 'Housekeeping lead';
    const expectedCode = count === 4 ? 'VER' : 'HOU';
    expect(within(strip).getByRole('heading', { name: expectedName })).toBeInTheDocument();
    const tab = document.querySelector(`[data-presence="${last}"]`);
    expect(tab).toHaveTextContent(expectedCode);
    expect(tab?.getAttribute('style')).toContain('--color-agent-fallback');
    expect(screen.getByRole('link', { name: /Apartment equipment/ })).toHaveAccessibleName(
      new RegExp(`${expectedName} on this case`),
    );
  });

  it('places cards in their persisted stage with triage latency, presence and failsafe notice', async () => {
    const working = buildCard({ reference: 'ARB-1042' });
    const failsafe = buildCard({ reference: 'ARB-1043', operationalStatus: 'waiting_human', category: 'noise' });
    const failsafeCard = {
      ...failsafe,
      triage: buildTriage(failsafe.case.id, {
        decision: 'human_escalation',
        decidedBy: 'timeout_failsafe',
        latencyMs: 60_000,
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
    expect(within(inProgress).getByText(/Decided in 4\.2s of 60s/)).toBeInTheDocument();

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

  it('moves a card only after a persisted event, then holds "changed" until Seen', async () => {
    const user = userEvent.setup();
    const before = buildCard({ reference: 'ARB-1042', operationalStatus: 'in_progress', version: 3 });
    const after = {
      ...before,
      column: 'verifying' as const,
      case: { ...before.case, operationalStatus: 'verifying' as const, version: 4 },
    };
    const event = buildEvent({ seq: 11, caseId: before.case.id, type: 'case.status_changed' });
    const getAuditBoard = vi
      .fn()
      .mockResolvedValueOnce(buildBoard({ cases: [before], lastEventSeq: 10 }))
      .mockResolvedValue(buildBoard({ cases: [after], lastEventSeq: 11 }));
    renderAudit(<AuditBoardScreen />, {
      getAuditBoard,
      getAuditEvents: vi.fn().mockResolvedValue({ events: [event], nextAfterSeq: 11 }),
    });

    // Event arrives → snapshot refetched → card now in Verifying, marked changed.
    const verifying = await screen.findByRole('region', { name: /^Verifying/ });
    const moved = await within(verifying).findByRole('link', { name: /Apartment equipment/ }, { timeout: 2000 });
    expect(moved).toHaveAccessibleName(/Changed since you last looked/);
    expect(getAuditBoard).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Status changed')).toBeInTheDocument();

    await user.click(within(verifying).getByRole('button', { name: 'Mark ARB-1042 as seen' }));
    expect(within(verifying).queryByRole('button', { name: /as seen/ })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(within(verifying).getByRole('link', { name: /Apartment equipment/ })).toHaveFocus(),
    );
  });

  it('toggles to Departures ordered by SLA due time', async () => {
    const user = userEvent.setup();
    const low = buildCard({ reference: 'ARB-2001', priority: 'low' });
    const urgent = buildCard({ reference: 'ARB-2002', priority: 'urgent' });
    renderAudit(<AuditBoardScreen />, {
      getAuditBoard: vi.fn().mockResolvedValue(buildBoard({ cases: [low, urgent] })),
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
  });
});
