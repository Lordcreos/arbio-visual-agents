import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { GuestCaseResponse, GuestUpdatesResponse, ROLE_HOME, SendMessageResponse } from '@arbio/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, type AuthClientLike } from '../../../auth/AuthProvider';
import { I18nProvider } from '../../../i18n';
import { ApiClientError, type ApiClient } from '../../../lib/api-client';
import { buildApi, buildPublicCase, IDS } from '../__tests__/fixtures';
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

    expect(await screen.findByText('AV-S04-0281')).toBeInTheDocument();
    const pass = screen.getByRole('article', { name: 'Your case pass' });
    expect(within(pass).getByText('Determining the fastest way to help')).toBeInTheDocument();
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
