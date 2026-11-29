import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ROLE_HOME, type Role } from '@arbio/contracts';
import { App } from '../App';
import {
  AuthProvider,
  type AuthClientLike,
  type AuthSessionSnapshot,
  type MeData,
} from '../auth/AuthProvider';
import { WebConfigError } from '../config/env';
import { I18nProvider } from '../i18n';
import { ApiClientError, type ApiClient } from '../lib/api-client';
import { ThemeProvider } from '../theme/ThemeProvider';
import { AppRouter } from './AppRouter';

const GUEST_ME: MeData = {
  userId: '11111111-1111-4111-8111-111111111111',
  organizationId: '22222222-2222-4222-8222-222222222222',
  role: 'guest',
  displayName: 'Alex Guest',
  uiLocale: 'en',
  home: ROLE_HOME.guest,
};

const AUDITOR_ME: MeData = {
  userId: '33333333-3333-4333-8333-333333333333',
  organizationId: '22222222-2222-4222-8222-222222222222',
  role: 'auditor',
  displayName: 'Sam Auditor',
  uiLocale: 'en',
  home: ROLE_HOME.auditor,
};

function createFakeAuth(initialSession: AuthSessionSnapshot | null): AuthClientLike {
  return {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: initialSession },
        error: null,
      }),
      setSession: vi.fn().mockResolvedValue({
        data: { user: null, session: null },
        error: null,
      }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
      onAuthStateChange: vi.fn().mockReturnValue({
        data: { subscription: { unsubscribe: vi.fn() } },
      }),
    },
  };
}

function createFakeApi(me: MeData): ApiClient {
  // Guest pages call the API on mount; here it is honestly unavailable (no fake data).
  const unavailable = () =>
    vi.fn().mockRejectedValue(
      new ApiClientError({ status: 503, code: 'upstream_failed', messageKey: 'errors.upstream_failed', detail: null }),
    );
  return {
    requestOtp: vi.fn().mockResolvedValue({ ok: true, messageKey: 'auth.otp.sent_if_registered' }),
    verifyOtp: vi.fn().mockResolvedValue({
      accessToken: 'otp-signed-in-token',
      refreshToken: 'otp-refresh-token',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      expiresIn: 3600,
      tokenType: 'bearer',
      user: me,
    }),
    getMe: vi.fn().mockResolvedValue(me),
    getGuestReservations: unavailable(),
    getGuestCatalog: unavailable(),
    getGuestCases: unavailable(),
    getGuestCase: unavailable(),
  } as unknown as ApiClient;
}

function renderWithRouter(
  initialPath: string,
  options: {
    session: AuthSessionSnapshot | null;
    me: MeData;
  },
) {
  const authClient = createFakeAuth(options.session);
  const apiClient = createFakeApi(options.me);

  render(
    <ThemeProvider initialTheme="light">
      <I18nProvider initialLocale="en">
        <AuthProvider authClient={authClient} apiClient={apiClient}>
          <MemoryRouter initialEntries={[initialPath]}>
            <AppRouter />
          </MemoryRouter>
        </AuthProvider>
      </I18nProvider>
    </ThemeProvider>,
  );

  return { authClient, apiClient };
}

describe('AppRouter auth & route guards', () => {
  it('renders the commercial LandingPage at / for unauthenticated visitors and links to /login', async () => {
    const user = userEvent.setup();
    renderWithRouter('/', { session: null, me: GUEST_ME });

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: /Quiet hospitality operations, orchestrated by autonomous intelligence\./i,
      }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('renders LandingPage at / for authenticated users with direct portal entry to ROLE_HOME', async () => {
    const user = userEvent.setup();
    const auditorSession: AuthSessionSnapshot = {
      access_token: 'auditor-token',
      user: { id: AUDITOR_ME.userId },
    };

    renderWithRouter('/', { session: auditorSession, me: AUDITOR_ME });

    const openPortalLinks = await screen.findAllByRole('link', { name: 'Open Portal' });
    expect(openPortalLinks[0]).toHaveAttribute('href', ROLE_HOME.auditor);

    await user.click(openPortalLinks[0]!);
    expect(await screen.findByRole('heading', { name: 'Auditor console' })).toBeInTheDocument();
  });

  it('redirects unauthenticated users from protected routes to /login', async () => {
    renderWithRouter('/audit', { session: null, me: AUDITOR_ME });

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('redirects authenticated users across mismatched role routes using ROLE_HOME', async () => {
    const guestSession: AuthSessionSnapshot = {
      access_token: 'guest-token',
      user: { id: GUEST_ME.userId },
    };

    renderWithRouter('/audit', { session: guestSession, me: GUEST_ME });
    expect(await screen.findByRole('heading', { name: "We couldn't load your stay" })).toBeInTheDocument();
  });

  it('allows auditors into /audit and renders all seven contract registry agents', async () => {
    const auditorSession: AuthSessionSnapshot = {
      access_token: 'auditor-token',
      user: { id: AUDITOR_ME.userId },
    };

    renderWithRouter('/audit', { session: auditorSession, me: AUDITOR_ME });

    expect(await screen.findByRole('heading', { name: 'Auditor console' })).toBeInTheDocument();
    expect(screen.getByText('Triage')).toBeInTheDocument();
    expect(screen.getByText('Concierge')).toBeInTheDocument();
    expect(screen.getByText('Operations')).toBeInTheDocument();
    expect(screen.getByText('Stays')).toBeInTheDocument();
    expect(screen.getByText('Compensation')).toBeInTheDocument();
    expect(screen.getByText('Verifier')).toBeInTheDocument();
    expect(screen.getByText('Sentinel')).toBeInTheDocument();
  });

  it('signs in with 2-step server email OTP, hydrates session, and navigates to ROLE_HOME', async () => {
    const user = userEvent.setup();
    const { authClient, apiClient } = renderWithRouter('/login', {
      session: null,
      me: AUDITOR_ME,
    });

    await screen.findByRole('heading', { name: 'Sign in' });
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Email'), 'auditor@arbio.test');
    await user.click(screen.getByRole('button', { name: 'Send code' }));

    const codeInput = await screen.findByLabelText('6-digit code');
    expect(codeInput).toHaveFocus();
    expect(apiClient.requestOtp).toHaveBeenCalledWith({
      email: 'auditor@arbio.test',
    });

    await user.type(codeInput, '482910');
    await user.click(screen.getByRole('button', { name: 'Verify and sign in' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Auditor console' })).toBeInTheDocument();
    });

    expect(apiClient.verifyOtp).toHaveBeenCalledWith({
      email: 'auditor@arbio.test',
      code: '482910',
    });
    expect(authClient.auth.setSession).toHaveBeenCalledWith({
      access_token: 'otp-signed-in-token',
      refresh_token: 'otp-refresh-token',
    });
  });

  it('renders parameterized case placeholder routes for authorized roles', async () => {
    const cases: Array<{ path: string; me: MeData; heading: string; role: Role }> = [
      { path: '/guest/case/ARB-1042', me: GUEST_ME, heading: "We couldn't load this case", role: 'guest' },
      { path: '/audit/case/ARB-2099', me: AUDITOR_ME, heading: 'Audit case ARB-2099', role: 'auditor' },
    ];

    for (const entry of cases) {
      const { unmount } = render(
        <ThemeProvider initialTheme="light">
          <I18nProvider initialLocale="en">
            <AuthProvider
              authClient={createFakeAuth({
                access_token: `${entry.role}-token`,
                user: { id: entry.me.userId },
              })}
              apiClient={createFakeApi(entry.me)}
            >
              <MemoryRouter initialEntries={[entry.path]}>
                <AppRouter />
              </MemoryRouter>
            </AuthProvider>
          </I18nProvider>
        </ThemeProvider>,
      );

      expect(await screen.findByRole('heading', { name: entry.heading })).toBeInTheDocument();
      unmount();
    }
  });

  it('fails loudly in the UI when required VITE_* configuration is missing', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <App
        envResult={{
          ok: false,
          error: new WebConfigError(['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY']),
        }}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Application configuration is missing');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY',
    );
    expect(consoleSpy).toHaveBeenCalledTimes(1);
  });
});
