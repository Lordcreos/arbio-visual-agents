import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { GuestCaseResponse, GuestUpdatesResponse, ROLE_HOME, SendMessageResponse } from '@arbio/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, type AuthClientLike } from '../../../auth/AuthProvider';
import { I18nProvider } from '../../../i18n';
import { ApiClientError, type ApiClient } from '../../../lib/api-client';
import { formatTime } from '../../../lib/format';
import { buildApi, buildPublicCase, IDS } from '../__tests__/fixtures';
import { ConversationPanel, isNearBottom } from './ConversationPanel';
import { GuestCaseView } from './GuestCaseView';

const ME = {
  userId: '11111111-1111-4111-8111-111111111111',
  organizationId: '22222222-2222-4222-8222-222222222222',
  role: 'guest' as const,
  displayName: 'Sarah Whitfield',
  uiLocale: 'en',
  home: ROLE_HOME.guest,
};

const authClient: AuthClientLike = {
  auth: {
    getSession: vi.fn().mockResolvedValue({
      data: { session: { access_token: 'token', user: { id: ME.userId } } },
      error: null,
    }),
    signOut: vi.fn().mockResolvedValue({ error: null }),
    onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
  },
};

const noUpdates = GuestUpdatesResponse.parse({ updates: [], nextAfterSeq: 0 });

function renderCase(api: ApiClient) {
  return render(
    <I18nProvider initialLocale="en">
      <AuthProvider authClient={authClient} apiClient={api}>
        <MemoryRouter>
          <GuestCaseView caseId={IDS.case} />
        </MemoryRouter>
      </AuthProvider>
    </I18nProvider>,
  );
}

describe('GuestCaseView (WP-P3)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('shows the issued pass, honest triage and the two separate tracks', async () => {
    const response = GuestCaseResponse.parse({
      conversationId: IDS.conversation,
      case: buildPublicCase({
        status: 'service_requested',
        services: [{ kind: 'maintenance', status: 'requested', scheduledFor: null, simulated: true }],
      }),
    });
    const api = buildApi({
      getMe: vi.fn().mockResolvedValue(ME),
      getGuestCase: vi.fn().mockResolvedValue(response),
      getGuestUpdates: vi.fn().mockResolvedValue(noUpdates),
    });
    renderCase(api);

    expect((await screen.findAllByText('AV-2611-0281')).length).toBeGreaterThan(0);
    const pass = screen.getByRole('article', { name: 'Your case pass' });
    // StatusHero: present-tense sentence, owner and an honest "requested, not confirmed".
    expect(within(pass).getByRole('heading', { level: 3, name: /Repair visit: requested/ })).toBeInTheDocument();
    expect(within(pass).getByText('Assigning your case')).toBeInTheDocument();
    // AI disclosure is visible in the chat.
    expect(screen.getByText(/written by an AI assistant/)).toBeInTheDocument();
    expect(within(pass).getByRole('heading', { name: 'Repair' })).toBeInTheDocument();
    expect(within(pass).getByRole('heading', { name: 'Compensation' })).toBeInTheDocument();
    expect(within(pass).getByText('Repair visit: requested, not confirmed yet')).toBeInTheDocument();
    expect(within(pass).getByText('Test provider')).toBeInTheDocument();
    expect(within(pass).getByText('No compensation is being assessed for this case.')).toBeInTheDocument();
    // Case pass reveals cleanly and honest waiting state shows without decorative spinner loops.
    expect(pass).toHaveAttribute('data-pass-reveal');
    expect(document.querySelector('[data-honest-waiting]')).toHaveTextContent('Deciding who handles your case');
    expect(document.querySelector('.animate-spin')).toBeNull();
    // Conversation history from the snapshot (survives reload: it's server state).
    expect(screen.getByRole('log', { name: 'Conversation' })).toHaveTextContent('No hot water since 08:15.');
  });

  it('shows the human-in-control banner', async () => {
    const response = GuestCaseResponse.parse({
      conversationId: IDS.conversation,
      case: buildPublicCase({ status: 'human_agent', humanInControl: true }),
    });
    renderCase(
      buildApi({
        getMe: vi.fn().mockResolvedValue(ME),
        getGuestCase: vi.fn().mockResolvedValue(response),
        getGuestUpdates: vi.fn().mockResolvedValue(noUpdates),
      }),
    );
    expect(await screen.findByText("You're talking to a person from Arbio")).toBeInTheDocument();
  });

  it('shows an honest not-found state', async () => {
    renderCase(
      buildApi({
        getMe: vi.fn().mockResolvedValue(ME),
        getGuestCase: vi
          .fn()
          .mockRejectedValue(new ApiClientError({ status: 404, code: 'not_found', messageKey: 'errors.not_found', detail: null })),
      }),
    );
    expect(await screen.findByRole('heading', { name: 'Case not found' })).toBeInTheDocument();
  });

  it('retries a failed message with the same clientMessageId', async () => {
    const user = userEvent.setup();
    const response = GuestCaseResponse.parse({ conversationId: IDS.conversation, case: buildPublicCase() });
    const echo = SendMessageResponse.parse({
      replayed: true,
      message: {
        id: IDS.message3,
        author: 'guest',
        channel: 'chat',
        body: 'We leave at 11.',
        seq: 3,
        createdAt: '2026-11-28T09:05:00+01:00',
      },
    });
    const sendGuestMessage = vi
      .fn()
      .mockRejectedValueOnce(new ApiClientError({ status: 0, code: 'upstream_failed', messageKey: 'errors.network', detail: null }))
      .mockResolvedValueOnce(echo);
    renderCase(
      buildApi({
        getMe: vi.fn().mockResolvedValue(ME),
        getGuestCase: vi.fn().mockResolvedValue(response),
        getGuestUpdates: vi.fn().mockResolvedValue(noUpdates),
        sendGuestMessage,
      }),
    );

    await user.type(await screen.findByRole('textbox', { name: 'Message' }), 'We leave at 11.{Enter}');
    expect(await screen.findByText('Not sent')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(sendGuestMessage).toHaveBeenCalledTimes(2));
    const first = sendGuestMessage.mock.calls[0]?.[1] as { clientMessageId: string };
    const second = sendGuestMessage.mock.calls[1]?.[1] as { clientMessageId: string };
    expect(second.clientMessageId).toBe(first.clientMessageId);
    expect(await screen.findByText('We leave at 11.')).toBeInTheDocument();
    expect(screen.queryByText('Not sent')).not.toBeInTheDocument();
  });
});

const NOW = Date.parse('2026-11-28T10:10:00+01:00');
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function caseResponse(overrides: Parameters<typeof buildPublicCase>[0]) {
  return GuestCaseResponse.parse({ conversationId: IDS.conversation, serverTime: iso(0), case: buildPublicCase(overrides) });
}

function apiFor(response: ReturnType<typeof caseResponse>, extra: Partial<ApiClient> = {}) {
  return buildApi({
    getMe: vi.fn().mockResolvedValue(ME),
    getGuestCase: vi.fn().mockResolvedValue(response),
    getGuestUpdates: vi.fn().mockResolvedValue(noUpdates),
    ...extra,
  });
}

describe('GuestCaseView live status (GUEST_STATUS_UX UX-AC07/08/09)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('class A: resolved case asks for confirmation and records "It\'s fixed" idempotently', async () => {
    const user = userEvent.setup();
    const resolved = buildPublicCase({
      status: 'resolved',
      triage: { state: 'decided', handledBy: 'assistant', decidedAt: iso(-8 * 60_000) },
      canConfirmResolution: true,
      canReopen: true,
      canRequestHuman: false,
      handling: { state: 'handled', firstReplyAt: iso(-7 * 60_000), handledAt: iso(-6 * 60_000), nextUpdateBy: null },
    });
    const sendGuestResolutionFeedback = vi.fn().mockResolvedValue({
      case: resolved,
      outcome: 'confirmed',
      evidenceId: IDS.message3,
      reopened: false,
      replayed: false,
      serverTime: iso(0),
    });
    renderCase(apiFor(caseResponse(resolved), { sendGuestResolutionFeedback }));

    expect(await screen.findByRole('heading', { level: 3, name: /This case is resolved/ })).toBeInTheDocument();
    expect(document.querySelector('[data-next-update]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Talk to a person' })).toBeNull();
    await user.click(screen.getByRole('button', { name: "It's fixed" }));
    expect(await screen.findByText("Thanks. We've recorded that it's fixed.")).toBeInTheDocument();
    expect(sendGuestResolutionFeedback).toHaveBeenCalledTimes(1);
    expect(sendGuestResolutionFeedback.mock.calls[0]?.[1]).toMatchObject({ outcome: 'confirmed' });
  });

  it('class B: handled, waiting on building management, owned follow-up with a next-update time', async () => {
    const nextUpdateBy = iso(20 * 60_000);
    renderCase(
      apiFor(
        caseResponse({
          status: 'service_requested',
          triage: { state: 'decided', handledBy: 'assistant', decidedAt: iso(-6 * 60_000) },
          services: [{ kind: 'maintenance', status: 'requested', scheduledFor: null, simulated: true, requestedAt: iso(-4 * 60_000) }],
          benefits: [{ kind: 'coupon', status: 'under_review', value: null, code: null, expiresAt: null, simulated: true }],
          handling: {
            state: 'handled',
            firstReplyAt: iso(-5 * 60_000),
            handledAt: iso(-4 * 60_000),
            nextUpdateBy,
            ownerKind: 'assistant',
            waitingOn: 'building_management',
            currentStep: 'waiting_third_party',
          },
        }),
      ),
    );
    const pass = await screen.findByRole('article', { name: 'Your case pass' });
    const time = formatTime(nextUpdateBy, 'en');
    expect(within(pass).getByText('Handled · waiting on a third party')).toBeInTheDocument();
    expect(within(pass).getByText('Concierge AI assistant')).toBeInTheDocument();
    expect(within(pass).getByText(`Waiting on building management. We're following up and will update you by ${time}.`)).toBeInTheDocument();
    expect(within(pass).getByText('in ~20 min')).toBeInTheDocument();
    // Compensation stays a separate track and never shows an amount under review.
    expect(within(pass).getAllByText('Test provider').length).toBeGreaterThanOrEqual(2);
    expect(within(pass).queryByText(/€/)).toBeNull();
  });

  it('class C: a person already has the case — no duplicate request button', async () => {
    renderCase(
      apiFor(
        caseResponse({
          status: 'escalated_to_team',
          triage: { state: 'decided', handledBy: 'staff_team', decidedAt: iso(-60_000) },
          handling: { state: 'with_staff', firstReplyAt: iso(-50_000), handledAt: null, nextUpdateBy: iso(15 * 60_000), ownerKind: 'staff_team', waitingOn: 'staff_review' },
          canRequestHuman: false,
        }),
      ),
    );
    expect(await screen.findByRole('heading', { level: 3, name: /A person on our team has your case/ })).toBeInTheDocument();
    expect(screen.getByText('Arbio team')).toBeInTheDocument();
    expect(document.querySelector('[data-talk-to-person="done"]')).toHaveTextContent('A person on our team has your case');
    expect(screen.queryByRole('button', { name: 'Talk to a person' })).toBeNull();
  });

  it('fail-safe: a delayed case says so in the blocked tone, never the changed colour', async () => {
    renderCase(
      apiFor(
        caseResponse({
          status: 'escalated_to_team',
          triage: { state: 'decided', handledBy: 'assistant', decidedAt: iso(-6 * 60_000) },
          handling: { state: 'with_staff', firstReplyAt: iso(-5 * 60_000), handledAt: null, nextUpdateBy: iso(10 * 60_000), handlingDelayed: true, ownerKind: 'staff_team' },
        }),
      ),
    );
    const pass = await screen.findByRole('article', { name: 'Your case pass' });
    expect(within(pass).getByRole('heading', { level: 3, name: /taking longer than usual/ })).toBeInTheDocument();
    const chip = within(pass).getByText('Passed to a person');
    expect(chip.closest('[data-tone]')).toHaveAttribute('data-tone', 'blocked');
  });

  it('talk to a person: inline confirmation, double click sends once, then shows it is with the team', async () => {
    const user = userEvent.setup();
    const open = buildPublicCase({ status: 'being_handled', triage: { state: 'decided', handledBy: 'assistant', decidedAt: iso(-60_000) } });
    const escalated = buildPublicCase({ status: 'escalated_to_team', version: 9, triage: open.triage });
    let resolve: (value: unknown) => void = () => undefined;
    const requestGuestHuman = vi.fn().mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    renderCase(apiFor(caseResponse(open), { requestGuestHuman }));

    await user.click(await screen.findByRole('button', { name: 'Talk to a person' }));
    const panelHeading = screen.getByRole('heading', { level: 3, name: 'Talk to a person' });
    await waitFor(() => expect(panelHeading).toHaveFocus());
    await user.type(screen.getByLabelText('Anything urgent to add? (optional)'), 'Baby in the flat');
    const confirm = screen.getByRole('button', { name: 'Notify the team' });
    await user.dblClick(confirm);
    resolve({ case: escalated, humanTaskId: IDS.message3, replayed: false, serverTime: iso(0) });

    await waitFor(() => expect(document.querySelector('[data-talk-to-person="done"]')).not.toBeNull());
    expect(requestGuestHuman).toHaveBeenCalledTimes(1);
    expect(requestGuestHuman.mock.calls[0]?.[1]).toMatchObject({ note: 'Baby in the flat' });
  });

  it('offline: shows the last synced time and a refresh, never "live"', async () => {
    const getGuestCase = vi.fn().mockResolvedValue(caseResponse({ status: 'being_handled' }));
    renderCase(apiFor(caseResponse({ status: 'being_handled' }), { getGuestCase }));
    await screen.findByRole('article', { name: 'Your case pass' });
    window.dispatchEvent(new Event('offline'));
    const banner = await screen.findByText(/Connection lost · Showing your case as of/);
    expect(banner).toBeInTheDocument();
    expect(screen.queryByText('Live updates connected')).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Refresh now' }));
    await waitFor(() => expect(getGuestCase).toHaveBeenCalledTimes(2));
    window.dispatchEvent(new Event('online'));
  });

  it('shows a copyable goodwill voucher ticket only once a benefit is issued', async () => {
    renderCase(
      apiFor(
        caseResponse({
          status: 'service_requested',
          benefits: [
            {
              kind: 'coupon',
              status: 'issued',
              value: { amountMinor: 4000, currency: 'EUR' },
              code: 'ARBIO-CARE-40',
              expiresAt: '2027-02-28T23:59:59+01:00',
              simulated: true,
            },
          ],
        }),
      ),
    );
    const pass = await screen.findByRole('article', { name: 'Your case pass' });
    const ticket = pass.querySelector('[data-voucher-ticket]');
    expect(ticket).not.toBeNull();
    expect(ticket).toHaveTextContent('€40.00');
    expect(ticket).toHaveTextContent('ARBIO-CARE-40');
    expect(ticket).toHaveTextContent('Test provider');
    expect(within(ticket as HTMLElement).getByRole('button', { name: /ARBIO-CARE-40/ })).toBeInTheDocument();
  });

  it('opens the browser call bar only on explicit choice and reports voice errors loudly', async () => {
    const user = userEvent.setup();
    const createVoiceSession = vi
      .fn()
      .mockRejectedValueOnce(new ApiClientError({ status: 503, code: 'upstream_failed', messageKey: 'errors.upstream_failed', detail: null }));
    renderCase(apiFor(caseResponse({ status: 'being_handled' }), { createVoiceSession }));

    await screen.findByRole('article', { name: 'Your case pass' });
    expect(document.querySelector('[data-browser-call-bar]')).toBeNull();

    const callButtons = screen.getAllByRole('button', { name: 'Call in the browser' });
    await user.click(callButtons[0]!);

    const bar = document.querySelector('[data-browser-call-bar]') as HTMLElement | null;
    expect(bar).not.toBeNull();
    expect(bar).toHaveAttribute('data-call-state', 'idle');
    expect(createVoiceSession).not.toHaveBeenCalled();

    await user.click(within(bar!).getByRole('button', { name: 'Start call' }));
    await waitFor(() => expect(createVoiceSession).toHaveBeenCalledTimes(1));
    expect(bar).toHaveAttribute('data-call-state', 'error');
    expect(within(bar!).getByRole('alert')).toBeInTheDocument();
  });

  it('shows guest photo thumbnails, opens native dialog lightbox, and renders "Photos received" without internal analysis', async () => {
    const user = userEvent.setup();
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    const close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    });
    HTMLDialogElement.prototype.showModal = showModal;
    HTMLDialogElement.prototype.close = close;

    const listGuestCaseMedia = vi.fn().mockResolvedValue({
      caseId: IDS.case,
      photos: [
        {
          attachmentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          signedUrl: 'https://storage.example.test/signed-photo-1.jpg',
          expiresAt: '2026-11-28T11:00:00.000Z',
          mimeType: 'image/jpeg',
          byteSize: 245_000,
          createdAt: '2026-11-28T10:05:00.000Z',
        },
      ],
    });

    renderCase(
      apiFor(
        caseResponse({
          status: 'being_handled',
          timeline: [
            {
              id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
              seq: 4,
              at: '2026-11-28T10:05:00.000Z',
              track: 'repair',
              summary: { key: 'guest.updates.photos_received', params: { count: 1 } },
              simulated: false,
            },
          ],
        }),
        { listGuestCaseMedia },
      ),
    );

    const pass = await screen.findByRole('article', { name: 'Your case pass' });
    expect(await within(pass).findByText('Photos you sent')).toBeInTheDocument();
    expect(within(pass).getAllByText('Photos received (1)').length).toBeGreaterThanOrEqual(1);
    // Internal model analysis wording must never appear on the guest side.
    expect(within(pass).queryByText(/observed by AI/i)).toBeNull();
    expect(within(pass).queryByText(/confidence/i)).toBeNull();

    const thumbBtn = within(pass).getByRole('button', { name: 'View photo 1 of 1' });
    await user.click(thumbBtn);
    expect(showModal).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Close photo preview' }));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('attaches and uploads a photo from the case chat composer without requiring text', async () => {
    const user = userEvent.setup();
    const uploadGuestMedia = vi.fn().mockResolvedValue({
      attachments: [
        {
          attachmentId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          targetType: 'case',
          targetId: IDS.case,
          messageId: null,
          status: 'finalized',
          mimeType: 'image/jpeg',
          byteSize: 1024,
          sha256: 'a'.repeat(64),
          exifStripped: true,
          createdAt: '2026-11-28T10:08:00.000Z',
        },
      ],
      evidenceIds: ['cccccccc-cccc-4ccc-8ccc-cccccccccccc'],
      replayed: false,
    });
    const listGuestCaseMedia = vi.fn().mockResolvedValue({ caseId: IDS.case, photos: [] });

    renderCase(
      apiFor(caseResponse({ status: 'being_handled' }), {
        uploadGuestMedia,
        listGuestCaseMedia,
      }),
    );

    await screen.findByRole('article', { name: 'Your case pass' });
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"][data-photo-input="files"]');
    expect(fileInput).not.toBeNull();
    const jpeg = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])], 'leak.jpg', {
      type: 'image/jpeg',
    });
    await user.upload(fileInput!, jpeg);
    expect(await screen.findByText('leak.jpg')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Send photos' }));
    await waitFor(() => expect(uploadGuestMedia).toHaveBeenCalledTimes(1));
    expect(uploadGuestMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        targetType: 'case',
        targetId: IDS.case,
        messageId: null,
        files: [jpeg],
      }),
    );
  });

  it('groups repeated "Case updated" repair track rows and toggles the compact mobile status strip', async () => {
    const user = userEvent.setup();
    renderCase(
      apiFor(
        caseResponse({
          status: 'service_requested',
          timeline: [
            { id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a01', seq: 1, track: 'general', at: iso(-6 * 60_000), summary: { key: 'guest.timeline.case_created', params: {} } },
            { id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a02', seq: 2, track: 'repair', at: iso(-5 * 60_000), summary: { key: 'guest.timeline.updated', params: {} } },
            { id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a03', seq: 3, track: 'repair', at: iso(-4 * 60_000), summary: { key: 'guest.timeline.updated', params: {} }, simulated: true },
            { id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a04', seq: 4, track: 'repair', at: iso(-3 * 60_000), summary: { key: 'guest.timeline.updated', params: {} } },
            { id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a05', seq: 5, track: 'repair', at: iso(-2 * 60_000), summary: { key: 'guest.timeline.updated', params: {} } },
          ],
        }),
      ),
    );

    const pass = await screen.findByRole('article', { name: 'Your case pass' });
    const repeatedBadge = pass.querySelector('[data-repeat-count="4"]');
    expect(repeatedBadge).not.toBeNull();
    expect(repeatedBadge).toHaveTextContent('×4');
    expect(within(pass).getByText('Test provider')).toBeInTheDocument();

    const toggle = screen.getByRole('button', { name: 'Status & details' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(screen.getByRole('button', { name: 'Hide status' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('shows a "New messages" control instead of yanking scroll when the guest scrolled up', async () => {
    const user = userEvent.setup();
    const initialMessages = buildPublicCase().messages;
    const api = buildApi();
    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <ConversationPanel
          api={api}
          caseId={IDS.case}
          conversationId={IDS.conversation}
          messages={initialMessages}
          humanInControl={false}
          onSent={vi.fn()}
        />
      </I18nProvider>,
    );

    const log = screen.getByRole('log', { name: 'Conversation' });
    const scrollTo = vi.fn();
    log.scrollTo = scrollTo;
    Object.defineProperty(log, 'scrollHeight', { value: 900, configurable: true });
    Object.defineProperty(log, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(log, 'scrollTop', { value: 40, writable: true, configurable: true });
    expect(isNearBottom(log)).toBe(false);
    fireEvent.scroll(log);

    scrollTo.mockClear();
    rerender(
      <I18nProvider initialLocale="en">
        <ConversationPanel
          api={api}
          caseId={IDS.case}
          conversationId={IDS.conversation}
          messages={[
            ...initialMessages,
            {
              id: IDS.message3,
              author: 'assistant',
              channel: 'chat',
              body: 'A plumber can come at 14:00.',
              seq: 3,
              createdAt: iso(0),
            },
          ]}
          humanInControl={false}
          onSent={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(scrollTo).not.toHaveBeenCalled();
    const jumpBtn = await screen.findByRole('button', { name: 'Jump to latest messages' });
    expect(jumpBtn).toHaveTextContent('New messages');

    await user.click(jumpBtn);
    expect(scrollTo).toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Jump to latest messages' })).not.toBeInTheDocument(),
    );
  });
});
