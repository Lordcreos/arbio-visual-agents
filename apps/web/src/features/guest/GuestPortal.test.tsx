import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useParams } from 'react-router';
import {
  GuestReservationsResponse,
  ROLE_HOME,
  StartGuestConversationResponse,
  type PublicCase,
  type UiLocale,
} from '@arbio/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, type AuthClientLike } from '../../auth/AuthProvider';
import { I18nProvider } from '../../i18n';
import { ApiClientError, MultipartUploadResponse, type ApiClient } from '../../lib/api-client';
import { buildApi, buildCatalog, buildPublicCase, buildReservation, IDS } from './__tests__/fixtures';
import { GuestPortal } from './GuestPortal';

const SECOND_RESERVATION_ID = '6c1e2a55-7a0d-4c58-9f4f-3c7a3a1d2b11';
const SECOND_CASE_ID = '8d2f3b66-1e4c-4b62-8d8f-4a9b2c3d4e22';
const QUICK_CHAT_CASE_ID = '9e405d77-3a6e-4d84-9fa1-6cbd4e5f6a99';
const CASE_ATTACHMENT_ID_1 = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const CASE_ATTACHMENT_ID_2 = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
const CASE_EVIDENCE_ID_1 = '3c4d5e6f-7a8b-4c9d-ae1f-2a3b4c5d6e7f';

function buildQuickChatUploadResponse(count = 2) {
  const attachments = [CASE_ATTACHMENT_ID_1, CASE_ATTACHMENT_ID_2].slice(0, count).map((attachmentId) => ({
    attachmentId,
    targetType: 'case' as const,
    targetId: QUICK_CHAT_CASE_ID,
    messageId: IDS.message1,
    status: 'finalized' as const,
    mimeType: 'image/jpeg' as const,
    byteSize: 2048,
    sha256: 'b'.repeat(64),
    exifStripped: true as const,
    createdAt: '2026-11-28T10:00:05+01:00',
  }));
  return MultipartUploadResponse.parse({
    attachments,
    evidenceIds: [CASE_EVIDENCE_ID_1],
    replayed: false,
  });
}

const GUEST_ME = {
  userId: '11111111-1111-4111-8111-111111111111',
  organizationId: '22222222-2222-4222-8222-222222222222',
  role: 'guest' as const,
  displayName: 'Sarah Whitfield',
  uiLocale: 'en',
  home: ROLE_HOME.guest,
};

function createFakeAuth(): AuthClientLike {
  return {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { access_token: 'guest-jwt-token', user: { id: GUEST_ME.userId } } },
        error: null,
      }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
      onAuthStateChange: vi.fn().mockReturnValue({
        data: { subscription: { unsubscribe: vi.fn() } },
      }),
    },
  };
}

function CaseRouteStub() {
  const { caseId } = useParams();
  return <div data-testid="case-route">Case route: {caseId}</div>;
}

function renderPortal(options?: {
  readonly apiOverrides?: Partial<ApiClient>;
  readonly reservations?: ReturnType<typeof buildReservation>[];
  readonly cases?: PublicCase[];
  readonly locale?: UiLocale;
}) {
  const reservations = options?.reservations ?? [buildReservation()];
  const cases = options?.cases ?? [];
  const api = buildApi({
    getMe: vi.fn().mockResolvedValue(GUEST_ME),
    getGuestReservations: vi.fn().mockResolvedValue({ reservations }),
    getGuestCatalog: vi.fn().mockResolvedValue(buildCatalog()),
    getGuestCases: vi.fn().mockResolvedValue({ cases }),
    ...options?.apiOverrides,
  });

  render(
    <I18nProvider initialLocale={options?.locale ?? 'en'}>
      <AuthProvider authClient={createFakeAuth()} apiClient={api}>
        <MemoryRouter initialEntries={['/guest']}>
          <Routes>
            <Route path="/guest" element={<GuestPortal />} />
            <Route path="/guest/case/:caseId" element={<CaseRouteStub />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </I18nProvider>,
  );

  return { api };
}

describe('GuestPortal — Stay & Help Center (WP-W3)', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the active stay hero, rich open case cards, and all 6 self-service help guides', async () => {
    const reservation = {
      ...buildReservation(),
      guestFirstName: 'Sarah',
      openCaseIds: [IDS.case, SECOND_CASE_ID],
    };
    const openCaseOne = buildPublicCase({
      id: IDS.case,
      reference: 'ARB-1300',
      category: 'apartment_equipment',
      subcategory: 'hot_water',
      status: 'service_requested',
      humanInControl: false,
    });
    const openCaseTwo = buildPublicCase({
      id: SECOND_CASE_ID,
      reference: 'ARB-1301',
      category: 'wifi',
      subcategory: 'slow',
      status: 'human_agent',
      humanInControl: true,
    });

    renderPortal({ reservations: [reservation], cases: [openCaseOne, openCaseTwo] });

    // Active stay hero
    expect(await screen.findByRole('heading', { level: 1, name: 'Lindenhof Balcony 21' })).toBeInTheDocument();
    expect(screen.getByText('Berlin')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Get help' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Urgent or unsafe?' })).toBeInTheDocument();

    // Rich open case cards with reference, category, live status, timestamp, and link
    const caseLinkOne = screen.getByRole('link', { name: /ARB-1300/ });
    expect(caseLinkOne).toHaveAttribute('href', `/guest/case/${IDS.case}`);
    expect(within(caseLinkOne).getByText('No hot water')).toBeInTheDocument();
    expect(within(caseLinkOne).getByText('Apartment & equipment')).toBeInTheDocument();
    expect(within(caseLinkOne).getByText('Service requested')).toBeInTheDocument();
    expect(within(caseLinkOne).getByText(/Updated/)).toBeInTheDocument();

    const caseLinkTwo = screen.getByRole('link', { name: /ARB-1301/ });
    expect(caseLinkTwo).toHaveAttribute('href', `/guest/case/${SECOND_CASE_ID}`);
    expect(within(caseLinkTwo).getByText('The internet is very slow')).toBeInTheDocument();
    expect(within(caseLinkTwo).getByText('Team member active')).toBeInTheDocument();

    // All 6 real stay help guides
    expect(screen.getByRole('button', { name: /Wi-Fi & Internet/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Access & Check-in/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Hot Water & Heating/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Cleaning & Supplies/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Check-out, Extensions & Booking/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Safety & Emergencies/ })).toBeInTheDocument();

    // Floating Help launcher
    expect(screen.getByRole('button', { name: 'Open Help & Concierge assistant' })).toBeInTheDocument();
  });

  it('filters help guides and support topics live with search and handles empty results', async () => {
    const user = userEvent.setup();
    renderPortal();

    await screen.findByRole('heading', { level: 1, name: 'Lindenhof Balcony 21' });
    const searchInput = screen.getByRole('searchbox', { name: 'Search help guides and support topics' });

    await user.type(searchInput, 'hot water');
    expect(screen.getByRole('button', { name: /Hot Water & Heating/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cleaning & Supplies/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Apartment & equipment/ })).toBeInTheDocument();

    // Empty match offers direct Concierge handoff
    await user.clear(searchInput);
    await user.type(searchInput, 'umbrella stand');
    expect(screen.getByText('No guides match "umbrella stand"')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Ask our Concierge directly' }));
    const dialog = await screen.findByRole('dialog');
    const quickChatBox = within(dialog).getByRole('textbox', { name: 'How can we help?' });
    expect(quickChatBox).toHaveValue('umbrella stand');
  });

  it('expands a help guide with its safety note and opens the Help Assistant on the matching topic', async () => {
    const user = userEvent.setup();
    renderPortal();

    await screen.findByRole('heading', { level: 1, name: 'Lindenhof Balcony 21' });
    const hotWaterBtn = screen.getByRole('button', { name: /Hot Water & Heating/ });
    expect(hotWaterBtn).toHaveAttribute('aria-expanded', 'false');

    await user.click(hotWaterBtn);
    expect(hotWaterBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/Never open, adjust, or tamper with gas lines/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Still need help\? Open a support case/ }));
    const dialog = await screen.findByRole('dialog');
    // Jumped directly to the subcategory step for Apartment & equipment
    expect(within(dialog).getByRole('heading', { name: 'What exactly is happening?' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /No hot water/ })).toBeInTheDocument();
  });

  it('opens Help Assistant from hero CTA and floating launcher, supports Escape close, and runs urgent shortcut', async () => {
    const user = userEvent.setup();
    renderPortal();

    await screen.findByRole('heading', { level: 1, name: 'Lindenhof Balcony 21' });

    // Open from Hero "Get help"
    await user.click(screen.getByRole('button', { name: 'Get help' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('tab', { name: /Guided Assistant/ })).toHaveAttribute('aria-selected', 'true');
    expect(within(dialog).getByRole('heading', { name: 'How can we help?' })).toBeInTheDocument();

    // Close via Escape
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Open via floating persistent launcher
    await user.click(screen.getByRole('button', { name: 'Open Help & Concierge assistant' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Open urgent path directly from Hero "Urgent or unsafe?"
    await user.click(screen.getByRole('button', { name: 'Urgent or unsafe?' }));
    const urgentDialog = await screen.findByRole('dialog');
    expect(within(urgentDialog).getByRole('heading', { name: 'Check your pass' })).toBeInTheDocument();
    expect(within(urgentDialog).getAllByText('Urgent').length).toBeGreaterThanOrEqual(1);
  });

  it('switches to Quick Chat, validates empty submit, and starts a conversation navigating to the case', async () => {
    const user = userEvent.setup();
    const responsePayload = StartGuestConversationResponse.parse({
      conversationId: IDS.conversation,
      caseId: QUICK_CHAT_CASE_ID,
      caseReference: 'ARB-1405',
      message: {
        id: IDS.message1,
        author: 'guest',
        channel: 'chat',
        body: 'The Wi-Fi router light is red.',
        seq: 1,
        createdAt: '2026-11-28T10:00:00+01:00',
      },
      replayed: false,
    });
    const startGuestConversation = vi.fn().mockResolvedValue(responsePayload);

    renderPortal({ apiOverrides: { startGuestConversation } });

    await screen.findByRole('heading', { level: 1, name: 'Lindenhof Balcony 21' });
    await user.click(screen.getByRole('button', { name: 'Get help' }));

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('tab', { name: /Quick Chat/ }));

    // Validation on empty submission
    await user.click(within(dialog).getByRole('button', { name: 'Start chat' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Please describe how we can help before starting the chat.',
    );
    expect(startGuestConversation).not.toHaveBeenCalled();

    // Submit real Quick Chat message
    const textarea = within(dialog).getByRole('textbox', { name: 'How can we help?' });
    await user.type(textarea, 'The Wi-Fi router light is red.');
    await user.click(within(dialog).getByRole('button', { name: 'Start chat' }));

    await waitFor(() => expect(startGuestConversation).toHaveBeenCalledTimes(1));
    expect(startGuestConversation).toHaveBeenCalledWith(
      IDS.reservation,
      expect.objectContaining({
        body: 'The Wi-Fi router light is red.',
        channel: 'chat',
        preferredLanguage: 'en',
        reportedUrgency: 'normal',
      }),
    );

    expect(await screen.findByTestId('case-route')).toHaveTextContent(`Case route: ${QUICK_CHAT_CASE_ID}`);
  });

  it('retries a failed Quick Chat message with the same clientMessageId and supports urgent flag', async () => {
    const user = userEvent.setup();
    const responsePayload = StartGuestConversationResponse.parse({
      conversationId: IDS.conversation,
      caseId: QUICK_CHAT_CASE_ID,
      caseReference: 'ARB-1409',
      message: {
        id: IDS.message1,
        author: 'guest',
        channel: 'chat',
        body: 'Water is leaking under the sink.',
        seq: 1,
        createdAt: '2026-11-28T10:15:00+01:00',
      },
      replayed: false,
    });
    const startGuestConversation = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({ status: 0, code: 'upstream_failed', messageKey: 'errors.network', detail: null }),
      )
      .mockResolvedValueOnce(responsePayload);

    renderPortal({ apiOverrides: { startGuestConversation } });

    await screen.findByRole('heading', { level: 1, name: 'Lindenhof Balcony 21' });
    await user.click(screen.getByRole('button', { name: 'Open Help & Concierge assistant' }));

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('tab', { name: /Quick Chat/ }));
    await user.type(
      within(dialog).getByRole('textbox', { name: 'How can we help?' }),
      'Water is leaking under the sink.',
    );
    await user.click(within(dialog).getByRole('checkbox', { name: /Mark as urgent or unsafe/ }));
    expect(within(dialog).getByText(/call 112 first/)).toBeInTheDocument();

    // First attempt fails honestly and keeps the message
    await user.click(within(dialog).getByRole('button', { name: 'Start chat' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Could not reach the server');
    expect(within(dialog).getByRole('textbox', { name: 'How can we help?' })).toHaveValue(
      'Water is leaking under the sink.',
    );

    // Retry reuses the same clientMessageId
    await user.click(within(dialog).getByRole('button', { name: 'Start chat' }));
    expect(await screen.findByTestId('case-route')).toHaveTextContent(`Case route: ${QUICK_CHAT_CASE_ID}`);

    expect(startGuestConversation).toHaveBeenCalledTimes(2);
    const firstPayload = startGuestConversation.mock.calls[0]?.[1] as {
      clientMessageId: string;
      reportedUrgency: string;
    };
    const secondPayload = startGuestConversation.mock.calls[1]?.[1] as {
      clientMessageId: string;
      reportedUrgency: string;
    };
    expect(firstPayload.clientMessageId).toBe(secondPayload.clientMessageId);
    expect(firstPayload.reportedUrgency).toBe('urgent');
  });

  it('switches cleanly between multiple reservations and localizes the Help Center in German', async () => {
    const user = userEvent.setup();
    const parsed = GuestReservationsResponse.parse({
      reservations: [
        {
          reservationId: IDS.reservation,
          unitName: 'Lindenhof Balcony 21',
          city: 'Berlin',
          arrivalDate: '2026-11-25',
          departureDate: '2026-11-29',
          lifecycleState: 'in_house',
          openCaseIds: [],
        },
        {
          reservationId: SECOND_RESERVATION_ID,
          unitName: 'Spreeview Loft 08',
          city: 'Berlin',
          arrivalDate: '2026-12-03',
          departureDate: '2026-12-06',
          lifecycleState: 'pre_arrival',
          openCaseIds: [],
        },
      ],
    });

    renderPortal({ reservations: parsed.reservations, locale: 'de' });

    expect(await screen.findByRole('heading', { level: 1, name: 'Lindenhof Balcony 21' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hilfe erhalten' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /WLAN & Internet/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Spreeview Loft 08/ }));
    expect(screen.getByRole('heading', { level: 1, name: 'Spreeview Loft 08' })).toBeInTheDocument();
  });

  it('opens HelpAssistantSheet from a Help Guide CTA with that category preselected and lets the guest switch categories via Back', async () => {
    const user = userEvent.setup();
    renderPortal();

    await screen.findByRole('heading', { level: 1, name: 'Lindenhof Balcony 21' });
    await user.click(screen.getByRole('button', { name: /Wi-Fi & Internet/ }));
    await user.click(screen.getByRole('button', { name: /Still need help\? Open a support case/ }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'What exactly is happening?' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /The internet is very slow/ })).toBeInTheDocument();

    // Guest can still go back and choose another category
    await user.click(within(dialog).getByRole('button', { name: 'Back' }));
    expect(within(dialog).getByRole('heading', { name: 'How can we help?' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /Apartment & equipment/ }));
    expect(within(dialog).getByRole('button', { name: /No hot water/ })).toBeInTheDocument();
  });

  it('submits Quick Chat with attached photos via startGuestConversation then uploadGuestMedia and navigates to the case', async () => {
    const user = userEvent.setup();
    const callOrder: string[] = [];
    const responsePayload = StartGuestConversationResponse.parse({
      conversationId: IDS.conversation,
      caseId: QUICK_CHAT_CASE_ID,
      caseReference: 'ARB-1412',
      message: {
        id: IDS.message1,
        author: 'guest',
        channel: 'chat',
        body: 'Router light is blinking red, photos attached.',
        seq: 1,
        createdAt: '2026-11-28T10:00:00+01:00',
      },
      replayed: false,
    });
    const startGuestConversation = vi.fn().mockImplementation(async () => {
      callOrder.push('startGuestConversation');
      return responsePayload;
    });
    const uploadGuestMedia = vi.fn().mockImplementation(async () => {
      callOrder.push('uploadGuestMedia');
      return buildQuickChatUploadResponse(2);
    });

    renderPortal({ apiOverrides: { startGuestConversation, uploadGuestMedia } });

    await screen.findByRole('heading', { level: 1, name: 'Lindenhof Balcony 21' });
    await user.click(screen.getByRole('button', { name: 'Get help' }));

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('tab', { name: /Quick Chat/ }));
    await user.type(
      within(dialog).getByRole('textbox', { name: 'How can we help?' }),
      'Router light is blinking red, photos attached.',
    );

    const photo1 = new File(['router-front'], 'router-front.jpg', { type: 'image/jpeg' });
    const photo2 = new File(['router-back'], 'router-back.png', { type: 'image/png' });
    await user.upload(within(dialog).getByLabelText('Attach photos'), [photo1, photo2]);
    expect(within(dialog).getByText('2 of 5 photos')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Start chat' }));

    expect(await screen.findByTestId('case-route')).toHaveTextContent(`Case route: ${QUICK_CHAT_CASE_ID}`);
    expect(callOrder).toEqual(['startGuestConversation', 'uploadGuestMedia']);
    expect(startGuestConversation).toHaveBeenCalledTimes(1);
    expect(uploadGuestMedia).toHaveBeenCalledTimes(1);
    expect(uploadGuestMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        targetType: 'case',
        targetId: QUICK_CHAT_CASE_ID,
        messageId: IDS.message1,
        files: [photo1, photo2],
        clientUploadId: expect.any(String),
      }),
    );
  });

  it('retries failed Quick Chat photo upload with the same clientUploadId without creating a duplicate case', async () => {
    const user = userEvent.setup();
    const responsePayload = StartGuestConversationResponse.parse({
      conversationId: IDS.conversation,
      caseId: QUICK_CHAT_CASE_ID,
      caseReference: 'ARB-1415',
      message: {
        id: IDS.message1,
        author: 'guest',
        channel: 'chat',
        body: 'Stain on the bedroom rug.',
        seq: 1,
        createdAt: '2026-11-28T10:30:00+01:00',
      },
      replayed: false,
    });
    const startGuestConversation = vi.fn().mockResolvedValue(responsePayload);
    const uploadGuestMedia = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({ status: 0, code: 'upstream_failed', messageKey: 'errors.network', detail: null }),
      )
      .mockResolvedValueOnce(buildQuickChatUploadResponse(1));

    renderPortal({ apiOverrides: { startGuestConversation, uploadGuestMedia } });

    await screen.findByRole('heading', { level: 1, name: 'Lindenhof Balcony 21' });
    await user.click(screen.getByRole('button', { name: 'Get help' }));

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('tab', { name: /Quick Chat/ }));
    await user.type(within(dialog).getByRole('textbox', { name: 'How can we help?' }), 'Stain on the bedroom rug.');
    await user.upload(
      within(dialog).getByLabelText('Attach photos'),
      new File(['rug-photo'], 'rug.jpg', { type: 'image/jpeg' }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Start chat' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      "Your chat is open, but we couldn't upload your photos",
    );
    expect(screen.queryByTestId('case-route')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Retry upload' }));
    expect(await screen.findByTestId('case-route')).toHaveTextContent(`Case route: ${QUICK_CHAT_CASE_ID}`);

    expect(startGuestConversation).toHaveBeenCalledTimes(1);
    expect(uploadGuestMedia).toHaveBeenCalledTimes(2);
    const firstUpload = uploadGuestMedia.mock.calls[0]?.[0] as { clientUploadId: string };
    const secondUpload = uploadGuestMedia.mock.calls[1]?.[0] as { clientUploadId: string };
    expect(firstUpload.clientUploadId).toBe(secondUpload.clientUploadId);
  });

  it('lets the guest continue to the opened Quick Chat case without photos if photo upload fails', async () => {
    const user = userEvent.setup();
    const responsePayload = StartGuestConversationResponse.parse({
      conversationId: IDS.conversation,
      caseId: QUICK_CHAT_CASE_ID,
      caseReference: 'ARB-1416',
      message: {
        id: IDS.message1,
        author: 'guest',
        channel: 'chat',
        body: 'Broken lamp in living room.',
        seq: 1,
        createdAt: '2026-11-28T10:35:00+01:00',
      },
      replayed: false,
    });
    const startGuestConversation = vi.fn().mockResolvedValue(responsePayload);
    const uploadGuestMedia = vi
      .fn()
      .mockRejectedValue(
        new ApiClientError({ status: 503, code: 'upstream_failed', messageKey: 'errors.upstream_failed', detail: null }),
      );

    renderPortal({ apiOverrides: { startGuestConversation, uploadGuestMedia } });

    await screen.findByRole('heading', { level: 1, name: 'Lindenhof Balcony 21' });
    await user.click(screen.getByRole('button', { name: 'Get help' }));

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('tab', { name: /Quick Chat/ }));
    await user.type(within(dialog).getByRole('textbox', { name: 'How can we help?' }), 'Broken lamp in living room.');
    await user.upload(
      within(dialog).getByLabelText('Attach photos'),
      new File(['lamp-photo'], 'lamp.jpg', { type: 'image/jpeg' }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Start chat' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      "Your chat is open, but we couldn't upload your photos",
    );

    await user.click(within(dialog).getByRole('button', { name: 'Continue to chat without photos' }));
    expect(await screen.findByTestId('case-route')).toHaveTextContent(`Case route: ${QUICK_CHAT_CASE_ID}`);
    expect(startGuestConversation).toHaveBeenCalledTimes(1);
    expect(uploadGuestMedia).toHaveBeenCalledTimes(1);
  });

  it('focuses Help Center search via ⌘K, shows numbered step cards and safe guidance in expanded guides, and reserves bottom clearance for the floating launcher', async () => {
    const user = userEvent.setup();
    renderPortal();

    await screen.findByRole('heading', { level: 1, name: 'Lindenhof Balcony 21' });

    // Generous bottom clearance so the floating launcher never covers bottom cards
    const container = screen.getByRole('heading', { level: 1, name: 'Lindenhof Balcony 21' }).closest('.pb-28');
    expect(container).not.toBeNull();

    // ⌘K shortcut focuses the Help Center searchbox and Escape clears it
    const searchInput = screen.getByRole('searchbox', { name: 'Search help guides and support topics' });
    expect(screen.getByText('⌘K')).toBeInTheDocument();
    await user.keyboard('{Meta>}k{/Meta}');
    expect(searchInput).toHaveFocus();

    await user.type(searchInput, 'heating');
    expect(screen.queryByText('⌘K')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear search' })).toBeInTheDocument();

    // Expand Hot Water & Heating guide -> numbered step cards, safe guidance, and clean footer bar
    const guideBtn = screen.getByRole('button', { name: /Hot Water & Heating/ });
    await user.click(guideBtn);
    const panel = document.getElementById('help-guide-panel-hot_water_heating');
    expect(panel).not.toBeNull();
    const listItems = within(panel as HTMLElement).getAllByRole('listitem');
    expect(listItems).toHaveLength(4);
    expect(within(panel as HTMLElement).getByText('Still need help?')).toBeInTheDocument();
    expect(within(panel as HTMLElement).getByText('Open a support case')).toBeInTheDocument();
    // Safe guidance: never instructs guests to reset fuse panels/breakers
    expect(within(panel as HTMLElement).queryByText(/reset once/i)).not.toBeInTheDocument();
    expect(within(panel as HTMLElement).getByText(/do not touch electrical panels or boiler controls/i)).toBeInTheDocument();
  });
});
