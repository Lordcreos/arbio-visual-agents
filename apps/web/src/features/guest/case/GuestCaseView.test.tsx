import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { GuestCaseResponse, GuestUpdatesResponse, ROLE_HOME, SendMessageResponse } from '@arbio/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, type AuthClientLike } from '../../../auth/AuthProvider';
import { I18nProvider } from '../../../i18n';
import {
  ApiClientError,
  createApiClient,
  GuestCaseMediaListResponse,
  MAX_PHOTO_BYTES,
  MediaSignedUrlResponse,
  MultipartUploadResponse,
  type ApiClient,
} from '../../../lib/api-client';
import { formatTime } from '../../../lib/format';
import { buildApi, buildPublicCase, IDS } from '../__tests__/fixtures';
import { GuestCaseView } from './GuestCaseView';
import { createGuestRealtimeSubscriber, GUEST_UPDATES_POLL_MS } from './use-guest-case';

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
    // Case pass reveals cleanly with honest waiting state and live 4-stage progress rail spinner.
    expect(pass).toHaveAttribute('data-pass-reveal');
    expect(document.querySelector('[data-honest-waiting]')).toHaveTextContent('Deciding who handles your case');
    expect(document.querySelector('[data-live-progress-rail]')).toBeInTheDocument();
    expect(document.querySelector('[data-progress-spinner]')).toBeInTheDocument();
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
    const first = sendGuestMessage.mock.calls[0]?.[1] as { clientMessageId: string; caseId?: string };
    const second = sendGuestMessage.mock.calls[1]?.[1] as { clientMessageId: string; caseId?: string };
    expect(second.clientMessageId).toBe(first.clientMessageId);
    expect(first.caseId).toBe(IDS.case);
    expect(second.caseId).toBe(IDS.case);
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
    expect(await screen.findByRole('heading', { level: 3, name: /taking longer than usual/ })).toBeInTheDocument();
    const chip = screen.getByText('Passed to a person');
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

    await user.click(within(bar!).getByRole('button', { name: 'Call in the browser' }));
    await waitFor(() => expect(createVoiceSession).toHaveBeenCalledTimes(1));
    expect(bar).toHaveAttribute('data-call-state', 'error');
    expect(within(bar!).getByRole('alert')).toBeInTheDocument();
  });
});

function makePhotoFile(name: string, size: number, type: string): File {
  const file = new File(['photo-bytes'], name, { type, lastModified: 1_700_000_000_000 });
  Object.defineProperty(file, 'size', { value: size, configurable: true });
  return file;
}

const ATTACHMENT_1 = '11111111-1111-4111-8111-111111111111';
const ATTACHMENT_2 = '22222222-2222-4222-8222-222222222222';
const EVIDENCE_1 = '33333333-3333-4333-8333-333333333333';
const SHA_64 = 'a'.repeat(64);

function buildUploadResponse(messageId: string | null = null) {
  return MultipartUploadResponse.parse({
    attachments: [
      {
        attachmentId: ATTACHMENT_1,
        targetType: 'case',
        targetId: IDS.case,
        messageId,
        status: 'finalized',
        mimeType: 'image/jpeg',
        byteSize: 240_000,
        sha256: SHA_64,
        exifStripped: true,
        createdAt: '2026-11-28T10:11:00.000Z',
      },
    ],
    evidenceIds: [EVIDENCE_1],
    replayed: false,
  });
}

function buildCaseMediaList(count = 1) {
  const items = [
    {
      attachmentId: ATTACHMENT_1,
      signedUrl: 'https://storage.arbio.test/case-photo-1.jpg',
      expiresAt: '2026-11-28T11:00:00.000Z',
      mimeType: 'image/jpeg' as const,
      byteSize: 240_000,
      createdAt: '2026-11-28T10:11:00.000Z',
    },
    {
      attachmentId: ATTACHMENT_2,
      signedUrl: 'https://storage.arbio.test/case-photo-2.png',
      expiresAt: '2026-11-28T11:00:00.000Z',
      mimeType: 'image/png' as const,
      byteSize: 1_200_000,
      createdAt: '2026-11-28T10:12:00.000Z',
    },
  ];
  return GuestCaseMediaListResponse.parse({
    caseId: IDS.case,
    photos: items.slice(0, count),
  });
}

describe('GuestCaseView chat photos, gallery & UX polish (WP-W4)', () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  let createObjectURLSpy: ReturnType<typeof vi.fn>;
  let revokeObjectURLSpy: ReturnType<typeof vi.fn>;
  let blobCounter = 0;

  beforeEach(() => {
    window.localStorage.clear();
    blobCounter = 0;
    createObjectURLSpy = vi.fn(() => `blob:case-photo-${++blobCounter}`);
    revokeObjectURLSpy = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectURLSpy,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectURLSpy,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(URL, 'createObjectURL', {
      value: originalCreateObjectURL,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: originalRevokeObjectURL,
      configurable: true,
      writable: true,
    });
  });

  it('attaches photos via file picker, drag-and-drop & paste, revokes blob URLs, and supports quick-reply chips', async () => {
    const user = userEvent.setup();
    const listGuestCaseMedia = vi.fn().mockResolvedValue(buildCaseMediaList(0));
    renderCase(apiFor(caseResponse({ status: 'being_handled' }), { listGuestCaseMedia }));

    await screen.findByRole('article', { name: 'Your case pass' });

    // Quick-reply chips appear on an open case and populate composer without auto-sending.
    const quickGroup = screen.getByRole('group', { name: 'Quick replies' });
    await user.click(within(quickGroup).getByRole('button', { name: "I'd like to speak with a person" }));
    const composer = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    expect(composer.value).toBe("I'd like to speak with a person");

    // File picker attaches a photo and creates a blob preview URL.
    const input = screen.getByLabelText('Attach photos to message') as HTMLInputElement;
    const picked = makePhotoFile('boiler.jpg', 240_000, 'image/jpeg');
    fireEvent.change(input, { target: { files: [picked] } });

    expect(await screen.findByAltText('boiler.jpg')).toHaveAttribute('src', 'blob:case-photo-1');
    expect(document.querySelector('[data-pending-photo-count]')).toHaveTextContent('1/5');

    // Drag-and-drop attaches a second photo and highlights the dropzone.
    const dropzone = document.querySelector('[data-composer-dropzone]') as HTMLElement;
    const dropped = makePhotoFile('valve.png', 180_000, 'image/png');
    fireEvent.dragEnter(dropzone, { dataTransfer: { files: [dropped] } });
    expect(dropzone).toHaveAttribute('data-drag-active', 'true');
    fireEvent.drop(dropzone, { dataTransfer: { files: [dropped] } });
    expect(dropzone).toHaveAttribute('data-drag-active', 'false');

    expect(await screen.findByAltText('valve.png')).toHaveAttribute('src', 'blob:case-photo-2');
    expect(document.querySelector('[data-pending-photo-count]')).toHaveTextContent('2/5');

    // Clipboard paste attaches a third photo.
    const pasted = makePhotoFile('gauge.webp', 95_000, 'image/webp');
    fireEvent.paste(composer, {
      clipboardData: {
        items: [{ kind: 'file', getAsFile: () => pasted }],
        files: [pasted],
      },
    });
    expect(await screen.findByAltText('gauge.webp')).toHaveAttribute('src', 'blob:case-photo-3');
    expect(document.querySelector('[data-pending-photo-count]')).toHaveTextContent('3/5');

    // Removing a pending photo immediately revokes its blob URL.
    await user.click(screen.getByRole('button', { name: 'Remove boiler.jpg' }));
    expect(screen.queryByAltText('boiler.jpg')).not.toBeInTheDocument();
    expect(revokeObjectURLSpy).toHaveBeenCalledWith('blob:case-photo-1');
    expect(document.querySelector('[data-pending-photo-count]')).toHaveTextContent('2/5');
  });

  it('sends text + photo in order (sendGuestMessage then uploadGuestMedia with messageId) and retries failed uploads idempotently', async () => {
    const user = userEvent.setup();
    const echo = SendMessageResponse.parse({
      replayed: false,
      message: {
        id: IDS.message3,
        author: 'guest',
        channel: 'chat',
        body: 'Here is the leak under the sink.',
        seq: 3,
        createdAt: '2026-11-28T10:11:00+01:00',
      },
    });
    const sendGuestMessage = vi.fn().mockResolvedValue(echo);
    const uploadGuestMedia = vi
      .fn()
      .mockRejectedValueOnce(new ApiClientError({ status: 503, code: 'upstream_failed', messageKey: 'errors.upstream_failed', detail: null }))
      .mockResolvedValueOnce(buildUploadResponse(IDS.message3));
    const listGuestCaseMedia = vi
      .fn()
      .mockResolvedValueOnce(buildCaseMediaList(0))
      .mockResolvedValue(buildCaseMediaList(1));

    renderCase(
      apiFor(caseResponse({ status: 'being_handled' }), {
        sendGuestMessage,
        uploadGuestMedia,
        listGuestCaseMedia,
      }),
    );

    await screen.findByRole('article', { name: 'Your case pass' });

    const file = makePhotoFile('sink-leak.jpg', 240_000, 'image/jpeg');
    fireEvent.change(screen.getByLabelText('Attach photos to message'), { target: { files: [file] } });
    await screen.findByAltText('sink-leak.jpg');

    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Here is the leak under the sink.');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(sendGuestMessage).toHaveBeenCalledTimes(1));
    expect(sendGuestMessage.mock.calls[0]?.[1]).toMatchObject({
      body: 'Here is the leak under the sink.',
      channel: 'chat',
      caseId: IDS.case,
    });
    await waitFor(() => expect(uploadGuestMedia).toHaveBeenCalledTimes(1));

    const firstUploadArg = uploadGuestMedia.mock.calls[0]?.[0] as {
      targetType: string;
      targetId: string;
      messageId?: string | null;
      files: File[];
      clientUploadId: string;
    };
    expect(firstUploadArg.targetType).toBe('case');
    expect(firstUploadArg.targetId).toBe(IDS.case);
    expect(firstUploadArg.messageId).toBe(IDS.message3);
    expect(firstUploadArg.files).toEqual([file]);

    // Honest partial error surfaced with Retry upload button.
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your message was sent, but the photos could not be uploaded.');
    await user.click(screen.getByRole('button', { name: 'Retry upload' }));

    await waitFor(() => expect(uploadGuestMedia).toHaveBeenCalledTimes(2));
    // Text message must NOT be sent twice; retry reuses the same clientUploadId & messageId.
    expect(sendGuestMessage).toHaveBeenCalledTimes(1);
    const secondUploadArg = uploadGuestMedia.mock.calls[1]?.[0] as {
      messageId?: string | null;
      clientUploadId: string;
    };
    expect(secondUploadArg.clientUploadId).toBe(firstUploadArg.clientUploadId);
    expect(secondUploadArg.messageId).toBe(IDS.message3);

    // Pending strip clears and case gallery refreshes with the newly uploaded photo.
    await waitFor(() => expect(document.querySelector('[data-pending-photos]')).toBeNull());
    const gallery = await screen.findByRole('list', { name: 'Case photos' });
    expect(within(gallery).getByRole('button', { name: 'Inspect photo 1 of 1' })).toBeInTheDocument();
  });

  it('allows photo-only uploads without text, shows uploading state, and refreshes the gallery', async () => {
    const user = userEvent.setup();
    let resolveUpload: (value: ReturnType<typeof buildUploadResponse>) => void = () => undefined;
    const uploadGuestMedia = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUpload = resolve;
        }),
    );
    const listGuestCaseMedia = vi
      .fn()
      .mockResolvedValueOnce(buildCaseMediaList(0))
      .mockResolvedValue(buildCaseMediaList(1));

    renderCase(
      apiFor(caseResponse({ status: 'being_handled' }), {
        uploadGuestMedia,
        listGuestCaseMedia,
      }),
    );

    await screen.findByRole('article', { name: 'Your case pass' });

    const sendButton = screen.getByRole('button', { name: 'Send' });
    expect(sendButton).toBeDisabled();

    const file = makePhotoFile('radiator.jpg', 240_000, 'image/jpeg');
    fireEvent.change(screen.getByLabelText('Attach photos to message'), { target: { files: [file] } });
    await screen.findByAltText('radiator.jpg');

    expect(sendButton).toBeEnabled();
    await user.click(sendButton);

    expect(await screen.findByText('Uploading photos…')).toBeInTheDocument();
    expect(uploadGuestMedia).toHaveBeenCalledTimes(1);
    const uploadArg = uploadGuestMedia.mock.calls[0]?.[0] as {
      targetType: string;
      targetId: string;
      messageId?: string | null;
      files: File[];
      clientUploadId: string;
    };
    expect(uploadArg.targetType).toBe('case');
    expect(uploadArg.targetId).toBe(IDS.case);
    expect(uploadArg.messageId).toBeUndefined();
    expect(uploadArg.files).toEqual([file]);
    expect(uploadArg.clientUploadId.length).toBeGreaterThan(0);

    resolveUpload(buildUploadResponse(null));

    await waitFor(() => expect(screen.queryByText('Uploading photos…')).not.toBeInTheDocument());
    expect(await screen.findByRole('list', { name: 'Case photos' })).toBeInTheDocument();
  });

  it('renders uploaded photos from listGuestCaseMedia inside the Case Pass with lightbox zoom and signed-URL refresh', async () => {
    const user = userEvent.setup();
    const listGuestCaseMedia = vi.fn().mockResolvedValue(buildCaseMediaList(2));
    const getGuestMediaUrl = vi.fn().mockResolvedValue(
      MediaSignedUrlResponse.parse({
        attachmentId: ATTACHMENT_1,
        signedUrl: 'https://storage.arbio.test/case-photo-1-refreshed.jpg',
        expiresAt: '2026-11-28T12:00:00.000Z',
        expiresInSeconds: 300,
        mimeType: 'image/jpeg',
      }),
    );

    renderCase(
      apiFor(
        caseResponse({
          status: 'being_handled',
          unitName: 'Lindenhof Balcony 21 · Prenzlauer Berg',
          timeline: [
            {
              id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a71',
              seq: 1,
              track: 'general',
              at: '2026-11-28T10:00:05+01:00',
              summary: { key: 'guest.updates.case_created', params: {} },
            },
            {
              id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a72',
              seq: 2,
              track: 'general',
              at: '2026-11-28T10:01:10+01:00',
              summary: { key: 'guest.timeline.updated', params: {} },
            },
            {
              id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a73',
              seq: 3,
              track: 'general',
              at: '2026-11-28T10:01:30+01:00',
              summary: { key: 'guest.timeline.updated', params: {} },
            },
          ],
        }),
        { listGuestCaseMedia, getGuestMediaUrl },
      ),
    );

    const pass = await screen.findByRole('article', { name: 'Your case pass' });
    // Header renders the title, wrapping apartment name, and reference badge cleanly without collision.
    const header = pass.querySelector('[data-case-pass-header]') as HTMLElement;
    expect(within(header).getByRole('heading', { level: 2, name: 'Case pass' })).toBeInTheDocument();
    expect(within(header).getByText('Lindenhof Balcony 21 · Prenzlauer Berg')).toBeInTheDocument();
    expect(within(header).getByText('AV-2611-0281')).toBeInTheDocument();

    // Collapsed consecutive generic updates display cleanly as "Case updated (×2)".
    expect(within(pass).getByText('Case updated (×2)')).toBeInTheDocument();

    // Gallery section loads and opens the PhotoLightbox on click.
    const gallery = await within(pass).findByRole('list', { name: 'Case photos' });
    expect(within(pass).getByText('2/5')).toBeInTheDocument();

    // Expired thumbnail auto-refreshes signed URL via api.getGuestMediaUrl.
    fireEvent.error(within(gallery).getByAltText('Case photo 1'));
    await waitFor(() => expect(getGuestMediaUrl).toHaveBeenCalledWith(ATTACHMENT_1));
    await waitFor(() =>
      expect(within(gallery).getByAltText('Case photo 1')).toHaveAttribute(
        'src',
        'https://storage.arbio.test/case-photo-1-refreshed.jpg',
      ),
    );

    await user.click(within(gallery).getByRole('button', { name: 'Inspect photo 1 of 2' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByText('1 / 2')).toBeInTheDocument();
  });

  it('surfaces localized validation errors for unsupported MIME types, oversized files (> 8 MiB), and > 5 total photos', async () => {
    const listGuestCaseMedia = vi.fn().mockResolvedValue(buildCaseMediaList(2));
    renderCase(apiFor(caseResponse({ status: 'being_handled' }), { listGuestCaseMedia }));

    const pass = await screen.findByRole('article', { name: 'Your case pass' });
    await within(pass).findByRole('list', { name: 'Case photos' });

    const input = screen.getByLabelText('Attach photos to message');
    const badMime = makePhotoFile('receipt.pdf', 12_000, 'application/pdf');
    const huge = makePhotoFile('4k-raw.jpg', MAX_PHOTO_BYTES + 1024, 'image/jpeg');
    const valid1 = makePhotoFile('ok-1.jpg', 100_000, 'image/jpeg');
    const valid2 = makePhotoFile('ok-2.jpg', 100_000, 'image/jpeg');
    const valid3 = makePhotoFile('ok-3.jpg', 100_000, 'image/jpeg');
    const overflow = makePhotoFile('extra-6th.jpg', 100_000, 'image/jpeg');

    fireEvent.change(input, { target: { files: [badMime, huge, valid1, valid2, valid3, overflow] } });

    const validationAlert = await screen.findByRole('alert');
    expect(validationAlert).toHaveTextContent('receipt.pdf is not a supported format (JPG, PNG, WebP, or HEIC).');
    expect(validationAlert).toHaveTextContent('4k-raw.jpg exceeds the 8 MB limit.');
    expect(validationAlert).toHaveTextContent('You can attach up to 5 photos total.');

    // Only the 3 slots remaining (2 existing + 3 pending = 5/5) were accepted.
    expect(screen.getByAltText('ok-1.jpg')).toBeInTheDocument();
    expect(screen.getByAltText('ok-2.jpg')).toBeInTheDocument();
    expect(screen.getByAltText('ok-3.jpg')).toBeInTheDocument();
    expect(screen.queryByAltText('extra-6th.jpg')).not.toBeInTheDocument();
    expect(document.querySelector('[data-pending-photo-count]')).toHaveTextContent('5/5');
    expect(screen.getByRole('button', { name: 'Photo limit reached (5/5)' })).toBeDisabled();
  });

  it('toggles the mobile collapsible Case details & evidence drawer and renders separated tracks & 2-col gallery (WP-S3)', async () => {
    const user = userEvent.setup();
    const listGuestCaseMedia = vi.fn().mockResolvedValue(buildCaseMediaList(2));
    renderCase(apiFor(caseResponse({ status: 'escalated_to_team' }), { listGuestCaseMedia }));

    const pass = await screen.findByRole('article', { name: 'Your case pass' });
    await within(pass).findByRole('list', { name: 'Case photos' });

    // Top sub-bar exposes monospace reference pill and compact status pill.
    const subbar = document.querySelector('[data-case-subbar]') as HTMLElement;
    expect(subbar).not.toBeNull();
    expect(within(subbar).getByText('AV-2611-0281')).toBeInTheDocument();
    expect(subbar.querySelector('[data-subbar-status]')).toHaveTextContent('Escalated to our team');

    // Collapsible details trigger starts collapsed on mobile with photo count badge and toggles in 1 tap.
    const toggle = within(pass).getByRole('button', { name: /Case details & evidence/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'case-details-content');
    expect(toggle).toHaveTextContent('2 photos');

    const drawer = document.getElementById('case-details-content') as HTMLElement;
    expect(drawer).toHaveAttribute('data-open', 'false');
    expect(drawer.className).toContain('hidden');
    expect(drawer.className).toContain('min-[1100px]:block');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(drawer).toHaveAttribute('data-open', 'true');
    expect(drawer.className).toContain('block');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(drawer).toHaveAttribute('data-open', 'false');

    // Two clearly separated track cards and a strict 2-column PhotoGallery inside the sidebar.
    expect(pass.querySelector('[data-track-card="repair"]')).toHaveTextContent('Compensation never closes the repair.');
    expect(pass.querySelector('[data-track-card="compensation"]')).not.toBeNull();
    const galleryList = within(pass).getByRole('list', { name: 'Case photos' });
    expect(galleryList.className).toContain('grid-cols-2');
    expect(galleryList.className).toContain('lg:grid-cols-2');
    expect(galleryList.className).not.toContain('lg:grid-cols-4');
  });

  it('wires the Case Pass "Upload more" action to open the chat photo picker and focus the composer, and positions the amber human handoff banner cleanly above quick-reply chips (WP-S3)', async () => {
    const user = userEvent.setup();
    const listGuestCaseMedia = vi.fn().mockResolvedValue(buildCaseMediaList(2));
    renderCase(
      apiFor(caseResponse({ status: 'human_agent', humanInControl: true }), { listGuestCaseMedia }),
    );

    const pass = await screen.findByRole('article', { name: 'Your case pass' });
    await within(pass).findByRole('list', { name: 'Case photos' });

    // Human handoff banner appears in warm amber cleanly before quick-reply chips in DOM order (zero overlap).
    const handoffBanner = document.querySelector('[data-human-handoff-banner]') as HTMLElement;
    const quickReplies = document.querySelector('[data-quick-replies]') as HTMLElement;
    expect(handoffBanner).not.toBeNull();
    expect(handoffBanner).toHaveTextContent('A person on our team has your case');
    expect(handoffBanner).toHaveTextContent("You're talking to a person from Arbio");
    expect(handoffBanner.compareDocumentPosition(quickReplies) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Clicking "Upload more" inside Case Pass triggers the hidden chat file input and focuses the composer.
    const fileInput = screen.getByLabelText('Attach photos to message') as HTMLInputElement;
    const clickSpy = vi.spyOn(fileInput, 'click');
    const uploadMoreButton = within(pass).getByRole('button', { name: 'Upload more' });
    await user.click(uploadMoreButton);

    expect(clickSpy).toHaveBeenCalledTimes(1);
    const composer = screen.getByRole('textbox', { name: 'Message' });
    await waitFor(() => expect(composer).toHaveFocus());
    clickSpy.mockRestore();
  });
});

describe('GuestCaseView Ola 2 UX, Rating, Persistence & Case Binding Fixes', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('binds sendGuestMessage to /api/guest/cases/:caseId/messages and forwards caseId on takeover/release/auditor messages (W1-B1, W2-B2)', async () => {
    const jsonResp = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });

    const msgResp = {
      replayed: false,
      caseId: IDS.case,
      message: {
        id: IDS.message3,
        author: 'guest',
        channel: 'chat',
        body: 'Any update?',
        seq: 3,
        createdAt: '2026-11-28T10:15:00.000Z',
      },
    };
    const controlResp = {
      mode: 'human',
      controlVersion: 2,
      ownerUserId: ME.userId,
      replayed: false,
    };
    const releaseResp = {
      mode: 'agents',
      controlVersion: 3,
      ownerUserId: null,
      replayed: false,
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResp(msgResp, 201))
      .mockResolvedValueOnce(jsonResp(controlResp, 200))
      .mockResolvedValueOnce(jsonResp(releaseResp, 200))
      .mockResolvedValueOnce(jsonResp({ ...msgResp, message: { ...msgResp.message, author: 'staff' } }, 201));

    const client = createApiClient({
      baseUrl: 'http://localhost:8787',
      getAccessToken: () => 'jwt-token',
      fetchImpl: fetchMock,
    });

    await client.sendGuestMessage(IDS.conversation, {
      body: 'Any update?',
      channel: 'chat',
      clientMessageId: 'guest-msg-1',
      caseId: IDS.case,
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`http://localhost:8787/api/guest/cases/${IDS.case}/messages`);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
      body: 'Any update?',
      caseId: IDS.case,
    });

    await client.takeoverConversation(IDS.conversation, {
      idempotencyKey: 'takeover-key-01',
      caseId: IDS.case,
    });
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toMatchObject({
      idempotencyKey: 'takeover-key-01',
      caseId: IDS.case,
    });

    await client.releaseConversation(IDS.conversation, {
      handbackSummary: 'Handled with guest.',
      idempotencyKey: 'release-key-01',
      caseId: IDS.case,
    });
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toMatchObject({
      handbackSummary: 'Handled with guest.',
      caseId: IDS.case,
    });

    await client.sendAuditorMessage(IDS.conversation, {
      body: 'Technician confirmed.',
      channel: 'chat',
      clientMessageId: 'staff-msg-1',
      caseId: IDS.case,
    });
    expect(JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body))).toMatchObject({
      body: 'Technician confirmed.',
      caseId: IDS.case,
    });
  });

  it('supports accessible 1-5 star rating via click & keyboard and sends rating on confirmation (W1-B3)', async () => {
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
      case: { ...resolved, canConfirmResolution: false, version: resolved.version + 1 },
      outcome: 'confirmed',
      evidenceId: IDS.message3,
      reopened: false,
      replayed: false,
      serverTime: iso(0),
    });

    renderCase(apiFor(caseResponse(resolved), { sendGuestResolutionFeedback }));

    const radiogroup = await screen.findByRole('radiogroup', { name: 'Rate how we handled your case' });
    const fourStars = within(radiogroup).getByRole('radio', { name: '4 stars' });
    await user.click(fourStars);
    expect(fourStars).toHaveAttribute('aria-checked', 'true');
    // Keyboard ArrowRight advances to 5 stars
    await user.keyboard('{ArrowRight}');
    const fiveStars = within(radiogroup).getByRole('radio', { name: '5 stars' });
    expect(fiveStars).toHaveAttribute('aria-checked', 'true');

    // No duplicate Reopen buttons when ResolvedBanner is visible
    expect(screen.getByRole('button', { name: /Issue came back\? Reopen case/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Still not fixed · reopen' })).toBeNull();

    await user.click(screen.getByRole('button', { name: "It's fixed" }));
    expect(await screen.findByText("Thanks. We've recorded that it's fixed.")).toBeInTheDocument();
    expect(document.querySelector('[data-resolution-rating="5"]')).toBeInTheDocument();
    expect(sendGuestResolutionFeedback).toHaveBeenCalledWith(
      IDS.case,
      expect.objectContaining({ outcome: 'confirmed', rating: 5 }),
    );
  });

  it('renders persisted confirmed thank-you state with stars after reload instead of re-asking (W1-I3)', async () => {
    const alreadyConfirmed = buildPublicCase({
      status: 'resolved',
      triage: { state: 'decided', handledBy: 'assistant', decidedAt: iso(-12 * 60_000) },
      canConfirmResolution: false,
      canReopen: true,
      canRequestHuman: false,
      timeline: [
        {
          id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a81',
          seq: 5,
          track: 'repair',
          at: iso(-5 * 60_000),
          summary: { key: 'guest.updates.case_resolved', params: {} },
        },
        {
          id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a82',
          seq: 6,
          track: 'repair',
          at: iso(-2 * 60_000),
          summary: { key: 'guest.updates.resolution_confirmed', params: { rating: 4 } },
        },
      ],
    });

    renderCase(apiFor(caseResponse(alreadyConfirmed)));

    expect(await screen.findByText("Thanks. We've recorded that it's fixed.")).toBeInTheDocument();
    expect(screen.queryByText('Is it working now?')).toBeNull();
    expect(document.querySelector('[data-resolution-rating="4"]')).toBeInTheDocument();
  });

  it('scopes ResolvedBanner reopen idempotencyKey by case version across repeated resolve -> reopen -> resolve cycles (W1-I5)', async () => {
    const user = userEvent.setup();
    const resolvedV5 = buildPublicCase({
      status: 'resolved',
      version: 5,
      canConfirmResolution: true,
      canReopen: true,
    });
    const reopenedV6 = buildPublicCase({
      status: 'reopened',
      version: 6,
      canConfirmResolution: false,
      canReopen: false,
    });
    const resolvedV7 = buildPublicCase({
      status: 'resolved',
      version: 7,
      canConfirmResolution: true,
      canReopen: true,
    });

    const sendGuestResolutionFeedback = vi
      .fn()
      .mockResolvedValueOnce({
        case: resolvedV7,
        outcome: 'still_broken',
        evidenceId: null,
        reopened: true,
        replayed: false,
        serverTime: iso(1000),
      })
      .mockResolvedValueOnce({
        case: reopenedV6,
        outcome: 'still_broken',
        evidenceId: null,
        reopened: true,
        replayed: false,
        serverTime: iso(2000),
      });

    renderCase(apiFor(caseResponse(resolvedV5), { sendGuestResolutionFeedback }));

    const reopenBtn = await screen.findByRole('button', { name: /Issue came back\? Reopen case/i });
    await user.click(reopenBtn);
    await waitFor(() => expect(sendGuestResolutionFeedback).toHaveBeenCalledTimes(1));

    // Version advanced from 5 -> 7; clicking reopen again generates a fresh idempotencyKey.
    await user.click(await screen.findByRole('button', { name: /Issue came back\? Reopen case/i }));
    await waitFor(() => expect(sendGuestResolutionFeedback).toHaveBeenCalledTimes(2));

    const firstKey = (sendGuestResolutionFeedback.mock.calls[0]?.[1] as { idempotencyKey: string }).idempotencyKey;
    const secondKey = (sendGuestResolutionFeedback.mock.calls[1]?.[1] as { idempotencyKey: string }).idempotencyKey;
    expect(secondKey).not.toBe(firstKey);
  });

  it('translates StatusHero lastAction keys cleanly via translateExtraTimelineKey and guest.updates.* (W1-P1) and renders friendly Staff badge (W3-#9)', async () => {
    const response = caseResponse({
      status: 'service_requested',
      triage: { state: 'decided', handledBy: 'assistant', decidedAt: iso(-5 * 60_000) },
      handling: {
        state: 'handled',
        firstReplyAt: iso(-4 * 60_000),
        handledAt: iso(-3 * 60_000),
        nextUpdateBy: iso(15 * 60_000),
        lastActionAt: iso(-2 * 60_000),
        lastAction: { key: 'guest.updates.service_requested', params: { kind: 'maintenance' } },
      },
      messages: [
        {
          id: IDS.message1,
          author: 'assistant',
          channel: 'chat',
          body: 'We requested a repair visit.',
          seq: 1,
          createdAt: iso(-4 * 60_000),
        },
        {
          id: IDS.message2,
          author: 'staff',
          channel: 'chat',
          body: 'I am confirming the technician slot now.',
          seq: 2,
          createdAt: iso(-2 * 60_000),
        },
      ],
    });

    renderCase(apiFor(response));
    const pass = await screen.findByRole('article', { name: 'Your case pass' });
    expect(within(pass).getByText('Repair visit requested')).toBeInTheDocument();
    expect(within(pass).queryByText('Case updated')).toBeNull();

    // Staff bubble displays "Arbio team" + friendly "Staff" badge (never internal "AUD")
    const log = screen.getByRole('log', { name: 'Conversation' });
    expect(within(log).getByText('Arbio team')).toBeInTheDocument();
    expect(within(log).getByText('Staff')).toBeInTheDocument();
    expect(within(log).queryByText('AUD')).toBeNull();
    // Assistant bubble does not repeat redundant "[AI]" badge next to "Concierge · AI"
    expect(within(log).getByText('Concierge · AI')).toBeInTheDocument();
    expect(within(log).queryByText('AI')).toBeNull();
  });

  it('detaches unauthorized Realtime channel cleanly on CHANNEL_ERROR and falls back to 2000ms polling (W2-I2)', async () => {
    expect(GUEST_UPDATES_POLL_MS).toBe(2000);
    let subscribeCb: ((status: string) => void) | null = null;
    const channelObj = {
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn((cb: (status: string) => void) => {
        subscribeCb = cb;
        return channelObj;
      }),
    };
    const removeChannel = vi.fn();
    const fakeSupabase = {
      channel: vi.fn(() => channelObj),
      removeChannel,
    };
    const getGuestUpdates = vi.fn().mockResolvedValue(noUpdates);
    const api = buildApi({ getGuestUpdates });

    const subscriber = createGuestRealtimeSubscriber(
      fakeSupabase as unknown as Parameters<typeof createGuestRealtimeSubscriber>[0],
      api,
      IDS.case,
      () => 0,
      2000,
    );

    const onStatusChange = vi.fn();
    const sub = subscriber({ onItem: vi.fn(), onStatusChange });
    expect(subscribeCb).not.toBeNull();

    // Simulate Supabase Realtime Unauthorized CHANNEL_ERROR
    subscribeCb!('CHANNEL_ERROR');
    expect(removeChannel).toHaveBeenCalledTimes(1);
    expect(removeChannel).toHaveBeenCalledWith(channelObj);

    // Subsequent CLOSED event from removal is ignored (no double detach or duplicate fallback)
    subscribeCb!('CLOSED');
    expect(removeChannel).toHaveBeenCalledTimes(1);

    await Promise.resolve();
    expect(onStatusChange).toHaveBeenCalledWith('SUBSCRIBED');
    sub.unsubscribe();
  });

  it('hides stale human_joined notification when humanInControl is false and hides redundant LIVE UPDATE toast when resolved (W2-I6, W3-#3)', async () => {
    // 1) Resolved case: even if updates contain case_resolved notification, no redundant LIVE UPDATE toast renders.
    const getGuestUpdatesResolved = vi
      .fn()
      .mockResolvedValueOnce(GuestUpdatesResponse.parse({ updates: [], nextAfterSeq: 1 }))
      .mockResolvedValue(
        GuestUpdatesResponse.parse({
          updates: [
            {
              id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a90',
              seq: 2,
              kind: 'case_changed',
              at: iso(0),
              notificationKind: 'case_resolved',
            },
          ],
          nextAfterSeq: 2,
        }),
      );
    const { unmount } = renderCase(
      apiFor(
        caseResponse({
          status: 'resolved',
          humanInControl: false,
          canConfirmResolution: true,
          canReopen: true,
        }),
        { getGuestUpdates: getGuestUpdatesResolved },
      ),
    );
    await screen.findByRole('article', { name: 'Your case pass' });
    expect(document.querySelector('[data-resolved-banner]')).not.toBeNull();
    expect(document.querySelector('[data-live-notification]')).toBeNull();
    unmount();

    // 2) Active case where humanInControl is false: stale human_joined banner is never shown.
    const getGuestUpdatesHandedBack = vi.fn().mockResolvedValue(
      GuestUpdatesResponse.parse({
        updates: [
          {
            id: '0e6f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a91',
            seq: 3,
            kind: 'case_changed',
            at: iso(0),
            notificationKind: 'human_joined',
          },
        ],
        nextAfterSeq: 3,
      }),
    );
    renderCase(
      apiFor(
        caseResponse({
          status: 'escalated_to_team',
          humanInControl: false,
        }),
        { getGuestUpdates: getGuestUpdatesHandedBack },
      ),
    );
    await screen.findByRole('article', { name: 'Your case pass' });
    expect(document.querySelector('[data-live-notification="human_joined"]')).toBeNull();
    expect(screen.queryByText('A person from Arbio has joined your case.')).toBeNull();
  });
});
