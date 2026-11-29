import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Message, ReviewDecision, ServiceRequest } from '@arbio/contracts';
import { ApiClientError } from '../../lib/api-client';
import { AuditCaseScreen } from './AuditCaseScreen';
import { CONFLICT_KIND, classifyConflict } from './hooks/use-case-actions';
import {
  AUDITOR,
  ORG,
  T0,
  at,
  buildCard,
  buildCaseResponse,
  buildEvent,
  buildEvidence,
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
    expect(alert).toHaveTextContent('This proposal changed elsewhere.');
    expect(alert).toHaveTextContent('Version on the server: v3.');
    expect(await screen.findByRole('button', { name: 'Approve €15.00' })).toBeEnabled();
    expect(getAuditCase).toHaveBeenCalledTimes(2);
  });

  it('distinguishes an incomplete proposal 409 from a version conflict and shows the honest reason (F-01)', async () => {
    const user = userEvent.setup();
    const card = buildCard();
    const review = buildReview(card.case.id);
    const getAuditCase = vi
      .fn()
      .mockResolvedValue(buildCaseResponse({ card, reviews: [review] }));
    const submitReviewDecision = vi.fn().mockRejectedValue(
      new ApiClientError({
        status: 409,
        code: 'conflict',
        messageKey: 'errors.conflict',
        detail: 'Refund approval proposal is missing exact amountMinor, currency, or paymentRecordId',
        currentVersion: 13,
      }),
    );
    await renderCase({ getAuditCase, submitReviewDecision }, card.case.id);

    await user.click(await screen.findByRole('button', { name: 'Approve €25.00' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveAttribute('data-notice', 'error');
    expect(alert).toHaveTextContent(
      'This proposal cannot be approved because required execution data is missing or inconsistent. Request changes so the agent can fix it.',
    );
    expect(alert).toHaveTextContent(
      'Refund approval proposal is missing exact amountMinor, currency, or paymentRecordId',
    );
    expect(alert).not.toHaveTextContent('changed elsewhere');
    expect(alert).not.toHaveTextContent('Version on the server');
    expect(getAuditCase).toHaveBeenCalledTimes(2);
  });

  it('distinguishes already-decided and policy-outdated 409 responses on approval', async () => {
    const user = userEvent.setup();
    const card = buildCard();
    const review = buildReview(card.case.id);
    const getAuditCase = vi
      .fn()
      .mockResolvedValue(buildCaseResponse({ card, reviews: [review] }));
    const submitReviewDecision = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 409,
          code: 'conflict',
          messageKey: 'errors.conflict',
          detail: 'Proposal already decided (previous decision="approve" at proposalVersion=2 by auditor)',
          currentVersion: 4,
        }),
      )
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 409,
          code: 'conflict',
          messageKey: 'errors.conflict',
          detail: 'Policy version 1 is outdated (active policy version is 2)',
          currentVersion: 4,
        }),
      );
    await renderCase({ getAuditCase, submitReviewDecision }, card.case.id);

    await user.click(await screen.findByRole('button', { name: 'Approve €25.00' }));
    const alreadyDecided = await screen.findByRole('alert');
    expect(alreadyDecided).toHaveAttribute('data-notice', 'conflict');
    expect(alreadyDecided).toHaveTextContent('This proposal was already decided. The latest state is loaded.');
    expect(alreadyDecided).not.toHaveTextContent('changed elsewhere');

    await user.click(screen.getByRole('button', { name: 'Approve €25.00' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'The compensation policy changed since this proposal was created. Request changes so the agent recalculates under the active policy.',
      );
    });
  });

  it('takes control with the real API tool-output payload, shows the banner + composer, and hands back only with a summary (F-02)', async () => {
    const user = userEvent.setup();
    const card = buildCard();
    const humanCard = { ...card, case: { ...card.case, controlMode: 'human' as const } };
    const getAuditCase = vi
      .fn()
      .mockResolvedValueOnce(buildCaseResponse({ card }))
      .mockResolvedValueOnce(buildCaseResponse({ card: humanCard }))
      .mockResolvedValue(buildCaseResponse({ card }));
    const takeoverConversation = vi.fn().mockResolvedValue({
      mode: 'human' as const,
      controlVersion: 1,
      ownerUserId: AUDITOR.userId,
      replayed: false,
    });
    const releaseConversation = vi.fn().mockResolvedValue({
      mode: 'agents' as const,
      controlVersion: 2,
      ownerUserId: null,
      replayed: false,
    });
    await renderCase({ getAuditCase, takeoverConversation, releaseConversation }, card.case.id);

    expect(screen.queryByLabelText('Message to the guest')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Take control' }));
    expect(takeoverConversation).toHaveBeenCalledWith(
      card.case.conversationId,
      expect.objectContaining({ idempotencyKey: expect.any(String), caseId: card.case.id }),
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
      expect.objectContaining({
        handbackSummary: 'Guest accepted the plumber slot.',
        caseId: card.case.id,
      }),
    );
    expect(await screen.findByText('Conversation handed back to the agents.')).toBeInTheDocument();
  });

  it('shows honest control-state copy on takeover 409 instead of a proposal version conflict', async () => {
    const user = userEvent.setup();
    const card = buildCard();
    const humanCard = { ...card, case: { ...card.case, controlMode: 'human' as const } };
    const getAuditCase = vi
      .fn()
      .mockResolvedValueOnce(buildCaseResponse({ card }))
      .mockResolvedValue(buildCaseResponse({ card: humanCard }));
    const takeoverConversation = vi.fn().mockRejectedValue(
      new ApiClientError({
        status: 409,
        code: 'conflict',
        messageKey: 'errors.conflict',
        detail: 'Conversation is already under your human control',
      }),
    );
    await renderCase({ getAuditCase, takeoverConversation }, card.case.id);

    await user.click(await screen.findByRole('button', { name: 'Take control' }));
    const status = await screen.findByRole('status');
    expect(status).toHaveAttribute('data-notice', 'info');
    expect(status).toHaveTextContent('You already hold control of this conversation. The latest state is loaded.');
    expect(status).not.toHaveTextContent('proposal');
    await waitFor(() => expect(getAuditCase).toHaveBeenCalledTimes(2));
  });

  it('classifies backend 409 conflict details deterministically across actions', () => {
    const conflictErr = (detail: string | null) =>
      new ApiClientError({ status: 409, code: 'conflict', messageKey: 'errors.conflict', detail });

    expect(
      classifyConflict(
        'decision',
        conflictErr('Refund approval proposal is missing exact amountMinor, currency, or paymentRecordId'),
      ),
    ).toBe(CONFLICT_KIND.PROPOSAL_INCOMPLETE);
    expect(classifyConflict('decision', conflictErr('Compensation amount mismatch: 2500 vs 3000'))).toBe(
      CONFLICT_KIND.PROPOSAL_INCOMPLETE,
    );
    expect(classifyConflict('decision', conflictErr('Approved paymentRecordId does not belong to this case reservation'))).toBe(
      CONFLICT_KIND.PROPOSAL_INCOMPLETE,
    );
    expect(
      classifyConflict('decision', conflictErr('Proposal parameters no longer match proposalHash; refresh and re-review')),
    ).toBe(CONFLICT_KIND.VERSION_STALE);
    expect(classifyConflict('decision', conflictErr('Stale proposal version: expected 1, current is 2'))).toBe(
      CONFLICT_KIND.VERSION_STALE,
    );
    expect(classifyConflict('decision', conflictErr('Proposal already decided (previous decision="reject")'))).toBe(
      CONFLICT_KIND.ALREADY_DECIDED,
    );
    expect(classifyConflict('decision', conflictErr('Policy version 1 is outdated (active policy version is 2)'))).toBe(
      CONFLICT_KIND.POLICY_OUTDATED,
    );
    expect(classifyConflict('takeover', conflictErr('Conversation is already under human control by another auditor'))).toBe(
      CONFLICT_KIND.CONTROL_OTHER_AUDITOR,
    );
    expect(classifyConflict('release', conflictErr('Conversation is not currently under human control'))).toBe(
      CONFLICT_KIND.CONTROL_NOT_HELD,
    );
    expect(classifyConflict('escalate', conflictErr('Stale case version: expected 3, current is 4'))).toBe(
      CONFLICT_KIND.CASE_STALE,
    );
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

  it('renders PhotoEvidencePanel with thumbnails, lightbox navigation, AI vision summary, and unverified provenance', async () => {
    const user = userEvent.setup();
    const card = buildCard({ reference: 'ARB-6001' });
    const photoOne = buildEvidence(card.case.id, {
      data: {
        source: 'guest_photo',
        observedBy: 'model',
        verifiedFact: false,
        attachmentId: uuid(),
        mimeType: 'image/jpeg',
        byteSize: 312_000,
        analysisStatus: 'completed',
        analysisModel: 'gemini-3.8-flash',
        signedUrl: 'https://storage.arbio.local/signed/leak-1.jpg',
        caseSummary: 'Water pooling under bathroom sink matches reported pipe leak.',
        observation: {
          photoIndex: 0,
          sceneType: 'bathroom',
          observations: ['Visible water pooling beneath the basin trap'],
          issuesDetected: [
            {
              type: 'water_leak',
              severity: 'high',
              description: 'Active drip from cold-water supply valve',
            },
          ],
          consistentWithGuestClaim: 'yes',
          safetyHazard: true,
          peopleVisible: false,
          textInImage: null,
          confidence: 0.91,
        },
      },
    });
    const photoTwo = buildEvidence(card.case.id, {
      data: {
        source: 'guest_photo',
        observedBy: 'guest',
        verifiedFact: false,
        attachmentId: uuid(),
        mimeType: 'image/png',
        byteSize: 180_000,
        analysisStatus: 'completed',
        signedUrl: 'https://storage.arbio.local/signed/leak-2.png',
      },
    });

    await renderCase(
      {
        getAuditCase: vi.fn().mockResolvedValue(
          buildCaseResponse({ card, evidence: [photoOne, photoTwo] }),
        ),
      },
      card.case.id,
    );

    const panel = await screen.findByRole('region', { name: 'Photo evidence' });
    expect(screen.getAllByText('2 photos').length).toBeGreaterThanOrEqual(1);

    // Thumbnails render with signedUrl
    const firstImg = within(panel).getByAltText('Guest photo 1');
    expect(firstImg).toHaveAttribute('src', 'https://storage.arbio.local/signed/leak-1.jpg');
    expect(within(panel).getByAltText('Guest photo 2')).toHaveAttribute(
      'src',
      'https://storage.arbio.local/signed/leak-2.png',
    );

    // Unmistakable AI provenance callout (violet/neutral — NEVER emerald) + structured vision findings
    const provenance = panel.querySelector('[data-vision-provenance="unverified"]');
    expect(provenance).not.toBeNull();
    expect(provenance).toHaveTextContent('AI observation from guest photo — unverified fact');
    expect(provenance?.className).not.toContain('success');
    expect(within(panel).getByText('Gemini Vision Observation')).toBeInTheDocument();
    expect(within(panel).getByText('water_leak · high')).toBeInTheDocument();
    expect(within(panel).getByText('Water pooling under bathroom sink matches reported pipe leak.')).toBeInTheDocument();
    expect(within(panel).getByText('Visible water pooling beneath the basin trap')).toBeInTheDocument();
    expect(within(panel).getByText('Active drip from cold-water supply valve')).toBeInTheDocument();
    expect(within(panel).getByText('High')).toBeInTheDocument();
    expect(within(panel).getByText('Consistent')).toBeInTheDocument();
    expect(within(panel).getByText('Potential safety hazard flagged')).toBeInTheDocument();

    // Open lightbox, navigate to next photo, close with Escape
    await user.click(within(panel).getByRole('button', { name: 'Open photo 1 of 2 in full view' }));
    const dialog = await screen.findByRole('dialog', { name: 'Guest photo evidence' });
    expect(within(dialog).getByText('Photo 1 of 2')).toBeInTheDocument();
    expect(within(dialog).getByAltText('Guest photo 1')).toHaveAttribute(
      'src',
      'https://storage.arbio.local/signed/leak-1.jpg',
    );

    await user.click(within(dialog).getByRole('button', { name: 'Next photo' }));
    expect(within(dialog).getByText('Photo 2 of 2')).toBeInTheDocument();
    expect(within(dialog).getByAltText('Guest photo 2')).toHaveAttribute(
      'src',
      'https://storage.arbio.local/signed/leak-2.png',
    );

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('omits PhotoEvidencePanel when no photo or vision evidence exists and supports flat vision evidence payloads', async () => {
    const card = buildCard({ reference: 'ARB-6002' });
    const { unmount } = await renderCase(
      { getAuditCase: vi.fn().mockResolvedValue(buildCaseResponse({ card, evidence: [] })) },
      card.case.id,
    );
    await screen.findByText('ARB-6002');
    expect(screen.queryByRole('region', { name: 'Photo evidence' })).not.toBeInTheDocument();
    unmount();

    const flatVision = buildEvidence(card.case.id, {
      kind: 'operator_report',
      storagePath: null,
      data: {
        source: 'guest_photo',
        observedBy: 'model',
        verifiedFact: false,
        observations: ['Stained duvet cover visible on bed'],
        issuesDetected: [{ type: 'cleanliness', severity: 'medium', description: 'Needs fresh linen set' }],
        consistentWithGuestClaim: 'partly',
        caseSummary: 'Bed linen shows localized stain.',
      },
    });
    await renderCase(
      { getAuditCase: vi.fn().mockResolvedValue(buildCaseResponse({ card, evidence: [flatVision] })) },
      card.case.id,
    );
    const panel = await screen.findByRole('region', { name: 'Photo evidence' });
    expect(within(panel).getByText('AI observation from guest photo — unverified fact')).toBeInTheDocument();
    expect(within(panel).getByText('Stained duvet cover visible on bed')).toBeInTheDocument();
    expect(within(panel).getByText('Partly consistent')).toBeInTheDocument();
    expect(within(panel).getByText('Medium')).toBeInTheDocument();
  });

  it('shows auditor quick-reply chips only in human control and populates textarea without auto-sending', async () => {
    const user = userEvent.setup();
    const card = buildCard({ reference: 'ARB-7001', controlMode: 'human' });
    const sendAuditorMessage = vi.fn().mockResolvedValue({
      message: {
        id: uuid(),
        organizationId: ORG,
        conversationId: card.case.conversationId,
        caseId: card.case.id,
        seq: 2,
        authorType: 'auditor',
        authorUserId: AUDITOR.userId,
        agentId: null,
        channel: 'web',
        visibility: 'guest_visible',
        body: "I've taken over your case and am reviewing everything now.",
        language: 'en',
        deliveryStatus: 'sent',
        createdAt: T0,
      },
      replayed: false,
    });

    await renderCase(
      {
        getAuditCase: vi.fn().mockResolvedValue(buildCaseResponse({ card })),
        sendAuditorMessage,
      },
      card.case.id,
    );

    const group = await screen.findByRole('group', { name: 'Quick replies' });
    const textarea = screen.getByLabelText('Message to the guest');
    expect(textarea).toHaveValue('');

    // Clicking a chip populates textarea without auto-sending
    await user.click(within(group).getByRole('button', { name: 'Taken over' }));
    expect(textarea).toHaveValue("I've taken over your case and am reviewing everything now.");
    expect(sendAuditorMessage).not.toHaveBeenCalled();

    // Clicking another chip replaces draft cleanly, still without sending
    await user.click(within(group).getByRole('button', { name: 'Request photo' }));
    expect(textarea).toHaveValue(
      'Could you share a photo of the issue so our technician brings the right parts?',
    );
    expect(sendAuditorMessage).not.toHaveBeenCalled();

    // Auditor stays in full control and sends explicitly
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(sendAuditorMessage).toHaveBeenCalledTimes(1);
    expect(sendAuditorMessage).toHaveBeenCalledWith(
      card.case.conversationId,
      expect.objectContaining({
        body: 'Could you share a photo of the issue so our technician brings the right parts?',
        caseId: card.case.id,
      }),
    );
  });

  it('localizes PhotoEvidencePanel provenance and quick-reply chips in Spanish', async () => {
    const user = userEvent.setup();
    const card = buildCard({ reference: 'ARB-7002', controlMode: 'human' });
    const ev = buildEvidence(card.case.id, {
      data: {
        source: 'guest_photo',
        observedBy: 'model',
        verifiedFact: false,
        mimeType: 'image/jpeg',
        byteSize: 120_000,
        signedUrl: 'https://storage.arbio.local/signed/es-1.jpg',
        observations: ['Humedad visible bajo el fregadero'],
        consistentWithGuestClaim: 'yes',
      },
    });
    renderAudit(
      <AuditCaseScreen caseId={card.case.id} />,
      { getAuditCase: vi.fn().mockResolvedValue(buildCaseResponse({ card, evidence: [ev] })) },
      { path: `/audit/case/${card.case.id}`, route: '/audit/case/:id', locale: 'es' },
    );

    const panel = await screen.findByRole('region', { name: 'Evidencia fotográfica' });
    expect(
      within(panel).getByText('Observación de IA a partir de foto del huésped — hecho no verificado'),
    ).toBeInTheDocument();

    const quickGroup = screen.getByRole('group', { name: 'Respuestas rápidas' });
    await user.click(within(quickGroup).getByRole('button', { name: 'Asumí el caso' }));
    expect(screen.getByLabelText('Mensaje al huésped')).toHaveValue(
      'He asumido tu caso personalmente y estoy revisando todos los detalles ahora mismo.',
    );
  });

  it('renders unmistakable 4-way conversation bubbles, Cobalt Take control, and locked composer cue', async () => {
    const card = buildCard({ reference: 'ARB-7551', controlMode: 'agents', priority: 'urgent' });
    const baseMsg = {
      organizationId: ORG,
      conversationId: card.case.conversationId,
      caseId: card.case.id,
      channel: 'chat' as const,
      clientMessageId: null,
      deliveryStatus: 'sent' as const,
      createdAt: T0,
    };
    const messages = [
      Message.parse({
        ...baseMsg,
        id: uuid(),
        seq: 1,
        authorType: 'guest',
        authorUserId: uuid(),
        agentId: null,
        visibility: 'public',
        body: 'We noticed dark mould near the bathroom vent.',
      }),
      Message.parse({
        ...baseMsg,
        id: uuid(),
        seq: 2,
        authorType: 'agent',
        authorUserId: null,
        agentId: 'concierge',
        visibility: 'public',
        body: 'Thank you for letting us know right away. I have escalated your case.',
      }),
      Message.parse({
        ...baseMsg,
        id: uuid(),
        seq: 3,
        authorType: 'agent',
        authorUserId: null,
        agentId: 'triage',
        visibility: 'internal',
        body: 'Policy T2 triggered: mould requires immediate human escalation.',
      }),
      Message.parse({
        ...baseMsg,
        id: uuid(),
        seq: 4,
        authorType: 'auditor',
        authorUserId: AUDITOR.userId,
        agentId: null,
        visibility: 'public',
        body: 'Hi Sarah, this is Marta reviewing alternative suites for you now.',
      }),
    ];

    await renderCase(
      { getAuditCase: vi.fn().mockResolvedValue(buildCaseResponse({ card, messages })) },
      card.case.id,
    );

    const takeControlBtn = await screen.findByRole('button', { name: 'Take control' });
    expect(takeControlBtn.className).toContain('bg-accent');

    const transcript = screen.getByRole('region', { name: 'Conversation' });
    const guestItem = transcript.querySelector('[data-message-kind="guest"]')!;
    const agentItem = transcript.querySelector('[data-message-kind="agent"]')!;
    const internalItem = transcript.querySelector('[data-message-kind="internal"]')!;
    const auditorItem = transcript.querySelector('[data-message-kind="auditor"]')!;

    expect(guestItem).toHaveTextContent('We noticed dark mould near the bathroom vent.');
    expect(agentItem).toHaveTextContent('CON');
    expect(agentItem.innerHTML).toContain('bg-accent');
    expect(internalItem.className).toContain('border-dashed');
    expect(internalItem.className).toContain('border-changed');
    expect(internalItem).toHaveTextContent('Internal note');
    expect(auditorItem.innerHTML).toContain('bg-human');
    expect(auditorItem.innerHTML).toContain('text-on-human');

    // Locked composer cue appears while agents control the thread, without exposing an active textarea
    expect(transcript.querySelector('[data-composer-locked="true"]')).toHaveTextContent(
      'Take control to reply to the guest',
    );
    expect(screen.queryByLabelText('Message to the guest')).not.toBeInTheDocument();
  });

  it('hides Take control on resolved cases, formats flat proposals + audit drawer, differentiates executed approval, humanizes provider ObjectIds, and filters noisy run events', async () => {
    const user = userEvent.setup();
    const card = buildCard({ reference: 'ARB-8100' });
    const compId = uuid();
    const payId = uuid();
    const evidenceId = 'dfa10310-1234-4567-89ab-cdef0123df21';
    const flatReview = buildReview(card.case.id, {
      action: 'request_refund',
      params: {
        amountMinor: 6833,
        currency: 'EUR',
        percentOfAccommodation: 12.5,
        caseId: card.case.id,
        compensationId: compId,
        paymentRecordId: payId,
      },
      evidenceIds: [evidenceId],
      verifierResult: { passed: true, reasons: ['OK: triage_within_60s'] },
    });
    const sr = ServiceRequest.parse({
      id: uuid(),
      organizationId: ORG,
      caseId: card.case.id,
      taskId: uuid(),
      kind: 'maintenance',
      providerRef: '9b16942684b928b98f33f5f4',
      description: 'Inspect boiler pressure valve',
      status: 'requested',
      scheduledFor: null,
      acceptedAt: null,
      simulation: null,
      createdAt: T0,
      updatedAt: at(30),
    });
    const events = [
      buildEvent({ seq: 1, caseId: card.case.id, type: 'case.status_changed', createdAt: at(10) }),
      buildEvent({ seq: 2, caseId: card.case.id, type: 'case.status_changed', createdAt: at(20) }),
      buildEvent({ seq: 3, caseId: card.case.id, type: 'run.started', createdAt: at(25) }),
      buildEvent({ seq: 4, caseId: card.case.id, type: 'run.completed', createdAt: at(30) }),
    ];
    const submitReviewDecision = vi.fn().mockResolvedValue({
      requestStatus: 'approved',
      executed: true,
      proposalVersion: 2,
      replayed: false,
    });

    const { unmount } = await renderCase(
      {
        getAuditCase: vi.fn().mockResolvedValue(
          buildCaseResponse({
            card,
            reviews: [flatReview],
            serviceRequests: [sr],
            events,
          }),
        ),
        submitReviewDecision,
      },
      card.case.id,
    );

    // Hero euro amount, formatted percent, tucked UUIDs, truncated evidence, humanized Verifier
    const pass = await screen.findByRole('article', { name: 'Proposal from Compensation' });
    expect(within(pass).getByTestId('proposal-amount')).toHaveTextContent('€68.33');
    expect(within(pass).getByText('12.5%')).toBeInTheDocument();
    expect(within(pass).getByText('dfa10310…df21')).toBeInTheDocument();
    expect(within(pass).getByText('Triage within 60s')).toBeInTheDocument();
    const drawer = pass.querySelector('[data-audit-metadata-drawer]');
    expect(drawer).not.toBeNull();
    expect(drawer).toHaveTextContent('Audit metadata (3)');
    expect(within(pass).queryByText('amountMinor')).not.toBeInTheDocument();

    // Executed approval shows honest submitted-to-provider copy
    await user.click(screen.getByRole('button', { name: 'Approve €68.33' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Proposal v2 approved and submitted to the provider for execution.',
    );

    // Raw 24-hex provider ObjectId is humanized
    const serviceSection = screen.getByRole('region', { name: 'Service requests' });
    expect(serviceSection).toHaveTextContent('Assigned provider (#9b1694)');
    expect(serviceSection).not.toHaveTextContent('9b16942684b928b98f33f5f4');

    // Consecutive duplicate TwoTracks events are collapsed
    const tracksSection = screen.getByRole('region', { name: 'Two tracks' });
    expect(within(tracksSection).getByText('Status changed ×2')).toBeInTheDocument();

    // Timeline hides run.started / run.completed behind a compact toggle
    const timeline = screen.getByRole('region', { name: 'Timeline' });
    expect(within(timeline).queryByText('Run started')).not.toBeInTheDocument();
    await user.click(within(timeline).getByRole('button', { name: 'Show agent runs (+2)' }));
    expect(within(timeline).getByText('Run started')).toBeInTheDocument();
    expect(within(timeline).getByText('Run completed')).toBeInTheDocument();

    unmount();

    // Resolved case hides Take control button
    const resolvedCard = buildCard({
      reference: 'ARB-8101',
      operationalStatus: 'resolved',
      resolvedAt: at(120),
    });
    await renderCase(
      { getAuditCase: vi.fn().mockResolvedValue(buildCaseResponse({ card: resolvedCard })) },
      resolvedCard.case.id,
    );
    await screen.findByText('ARB-8101');
    expect(screen.queryByRole('button', { name: 'Take control' })).not.toBeInTheDocument();
  });
});
