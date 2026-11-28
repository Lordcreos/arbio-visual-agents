import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationControl, ReviewDecision } from '@arbio/contracts';
import { ApiClientError } from '../../lib/api-client';
import { AuditCaseScreen } from './AuditCaseScreen';
import {
  AUDITOR,
  ORG,
  T0,
  buildCard,
  buildCaseResponse,
  buildReview,
  renderAudit,
  uuid,
} from './test/fixtures';

beforeEach(() => {
  window.localStorage.clear();
});

async function renderCase(api: Parameters<typeof renderAudit>[1], caseId: string) {
  return renderAudit(<AuditCaseScreen caseId={caseId} />, api, {
    path: `/audit/case/${caseId}`,
    route: '/audit/case/:id',
  });
}

function decisionFor(requestId: string, decision: 'approve' | 'request_changes', version: number) {
  return ReviewDecision.parse({
    id: uuid(),
    organizationId: ORG,
    requestId,
    auditorUserId: AUDITOR.userId,
    decision,
    reason: decision === 'approve' ? null : 'Needs a smaller amount',
    proposalVersion: version,
    correlationId: 'corr-1',
    createdAt: T0,
  });
}

describe('AuditCaseScreen (WP-P5)', () => {
  it('shows the exact proposal: action, amount, params, policy version, evidence and Verifier', async () => {
    const card = buildCard({ reference: 'ARB-1042' });
    const review = buildReview(card.case.id);
    await renderCase(
      { getAuditCase: vi.fn().mockResolvedValue(buildCaseResponse({ card, reviews: [review] })) },
      card.case.id,
    );

    const pass = await screen.findByRole('article', { name: 'Proposal from Compensation' });
    expect(within(pass).getByTestId('proposal-amount')).toHaveTextContent('€25.00');
    expect(within(pass).getByText('Proposal v2', { exact: false })).toBeInTheDocument();
    expect(within(pass).getByText('rsv-0a1b2c3d4e5f')).toBeInTheDocument();
    expect(within(pass).getByText('demo_policy v1')).toBeInTheDocument();
    expect(within(pass).getByText('Checks passed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve €25.00' })).toBeEnabled();
    expect(screen.getByText(/Decided in 4\.2s of 20s/)).toBeInTheDocument();
    expect(screen.getByText(/Sent in 25s of 60s/)).toBeInTheDocument();
  });

  it('approving twice sends one decision with the expected version and says nothing was paid', async () => {
    const user = userEvent.setup();
    const card = buildCard();
    const review = buildReview(card.case.id);
    let release: () => void = () => undefined;
    const submitReviewDecision = vi.fn(
      () =>
        new Promise<ReturnType<typeof decisionFor>>((resolve) => {
          release = () => resolve(decisionFor(review.id, 'approve', 2));
        }),
    );
    const getAuditCase = vi
      .fn()
      .mockResolvedValueOnce(buildCaseResponse({ card, reviews: [review] }))
      .mockResolvedValue(buildCaseResponse({ card, reviews: [{ ...review, status: 'approved' }] }));
    await renderCase({ getAuditCase, submitReviewDecision }, card.case.id);

    const approve = await screen.findByRole('button', { name: 'Approve €25.00' });
    await user.click(approve);
    await user.click(approve);
    release();

    expect(await screen.findByRole('status', { name: '' })).toHaveTextContent(
      'Execution authorised for proposal v2. The backend revalidates before executing; nothing has been paid or issued yet.',
    );
    expect(submitReviewDecision).toHaveBeenCalledTimes(1);
    expect(submitReviewDecision).toHaveBeenCalledWith(
      review.id,
      expect.objectContaining({
        decision: 'approve',
        expectedProposalVersion: 2,
        expectedProposalHash: review.proposalHash,
        reason: null,
      }),
    );
    await waitFor(() => expect(getAuditCase).toHaveBeenCalledTimes(2));
  });

  it('requires a reason before requesting changes and refocuses the field', async () => {
    const user = userEvent.setup();
    const card = buildCard();
    const review = buildReview(card.case.id);
    const submitReviewDecision = vi.fn().mockResolvedValue(decisionFor(review.id, 'request_changes', 2));
    await renderCase(
      {
        getAuditCase: vi.fn().mockResolvedValue(buildCaseResponse({ card, reviews: [review] })),
        submitReviewDecision,
      },
      card.case.id,
    );

    await user.click(await screen.findByRole('button', { name: 'Request changes' }));
    await user.click(screen.getByRole('button', { name: 'Send decision' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Write a reason before sending.');
    const field = screen.getByLabelText(/Reason \(required\)/);
    expect(field).toHaveFocus();
    expect(submitReviewDecision).not.toHaveBeenCalled();

    await user.type(field, 'Needs a smaller amount');
    await user.click(screen.getByRole('button', { name: 'Send decision' }));
    expect(submitReviewDecision).toHaveBeenCalledWith(
      review.id,
      expect.objectContaining({ decision: 'request_changes', reason: 'Needs a smaller amount' }),
    );
    expect(await screen.findByText(/Changes requested for proposal v2/)).toBeInTheDocument();
  });

  it('on conflict reloads the proposal and shows the newer version', async () => {
    const user = userEvent.setup();
    const card = buildCard();
    const review = buildReview(card.case.id);
    const newer = { ...review, proposalVersion: 3, params: { amount: { amountMinor: 1500, currency: 'EUR' } } };
    const getAuditCase = vi
      .fn()
      .mockResolvedValueOnce(buildCaseResponse({ card, reviews: [review] }))
      .mockResolvedValue(buildCaseResponse({ card, reviews: [newer] }));
    const submitReviewDecision = vi.fn().mockRejectedValue(
      new ApiClientError({
        status: 409,
        code: 'conflict',
        messageKey: 'errors.conflict',
        detail: 'stale proposal',
        currentVersion: 3,
      }),
    );
    await renderCase({ getAuditCase, submitReviewDecision }, card.case.id);

    await user.click(await screen.findByRole('button', { name: 'Approve €25.00' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This proposal changed or was already decided elsewhere.');
    expect(alert).toHaveTextContent('Version on the server: v3.');
    expect(await screen.findByRole('button', { name: 'Approve €15.00' })).toBeEnabled();
    expect(getAuditCase).toHaveBeenCalledTimes(2);
  });

  it('takes control, shows the unequivocal banner + composer, and hands back only with a summary', async () => {
    const user = userEvent.setup();
    const card = buildCard();
    const humanCard = { ...card, case: { ...card.case, controlMode: 'human' as const } };
    const control = ConversationControl.parse({
      conversationId: card.case.conversationId,
      organizationId: ORG,
      mode: 'human',
      ownerUserId: AUDITOR.userId,
      controlVersion: 1,
      leaseExpiresAt: null,
      handbackSummary: null,
      updatedAt: T0,
    });
    const getAuditCase = vi
      .fn()
      .mockResolvedValueOnce(buildCaseResponse({ card }))
      .mockResolvedValueOnce(buildCaseResponse({ card: humanCard }))
      .mockResolvedValue(buildCaseResponse({ card }));
    const takeoverConversation = vi.fn().mockResolvedValue(control);
    const releaseConversation = vi.fn().mockResolvedValue({ ...control, mode: 'agents', controlVersion: 2 });
    await renderCase({ getAuditCase, takeoverConversation, releaseConversation }, card.case.id);

    expect(screen.queryByLabelText('Message to the guest')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Take control' }));
    expect(takeoverConversation).toHaveBeenCalledWith(
      card.case.conversationId,
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(await screen.findByRole('heading', { name: 'You are in control · agents paused' })).toBeInTheDocument();
    expect(screen.getByLabelText('Message to the guest')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Hand back to agents' }));
    await user.click(screen.getAllByRole('button', { name: 'Hand back to agents' }).at(-1)!);
    expect(screen.getByText('Write a short summary before handing back.')).toBeInTheDocument();
    expect(releaseConversation).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/Hand-back summary/), 'Guest accepted the plumber slot.');
    await user.click(screen.getAllByRole('button', { name: 'Hand back to agents' }).at(-1)!);
    expect(releaseConversation).toHaveBeenCalledWith(
      card.case.conversationId,
      expect.objectContaining({ handbackSummary: 'Guest accepted the plumber slot.' }),
    );
    expect(await screen.findByText('Conversation handed back to the agents.')).toBeInTheDocument();
  });

  it('shows the honest error state when the case cannot be loaded', async () => {
    const id = uuid();
    await renderCase(
      {
        getAuditCase: vi.fn().mockRejectedValue(
          new ApiClientError({ status: 404, code: 'not_found', messageKey: 'errors.not_found', detail: null }),
        ),
      },
      id,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('The requested resource could not be found.');
    expect(screen.getByRole('heading', { name: `Audit case ${id}` })).toBeInTheDocument();
  });
});
