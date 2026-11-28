import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ROLE_HOME } from '@arbio/contracts';
import {
  AuthProvider,
  type AuthClientLike,
  type AuthErrorLike,
  type MeData,
} from '../auth/AuthProvider';
import { I18nProvider } from '../i18n';
import type { ApiClient } from '../lib/api-client';
import { ThemeProvider } from '../theme/ThemeProvider';
import {
  LoginPage,
  OTP_RESEND_COOLDOWN_SECONDS,
  normalizeOtpDigits,
} from './LoginPage';

const GUEST_ME: MeData = {
  userId: '11111111-1111-4111-8111-111111111111',
  organizationId: '22222222-2222-4222-8222-222222222222',
  role: 'guest',
  displayName: 'Sarah Whitfield',
  uiLocale: 'en',
  home: ROLE_HOME.guest,
};

function renderLogin(overrides?: {
  signInWithOtpError?: AuthErrorLike | null;
  verifyOtpError?: AuthErrorLike | null;
}) {
  const authClient: AuthClientLike = {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: null },
        error: null,
      }),
      signInWithOtp: vi.fn().mockResolvedValue({
        data: { user: null, session: null },
        error: overrides?.signInWithOtpError ?? null,
      }),
      verifyOtp: vi.fn().mockResolvedValue(
        overrides?.verifyOtpError
          ? { data: { user: null, session: null }, error: overrides.verifyOtpError }
          : {
              data: {
                user: { id: GUEST_ME.userId },
                session: {
                  access_token: 'guest-otp-token',
                  user: { id: GUEST_ME.userId },
                },
              },
              error: null,
            },
      ),
      signOut: vi.fn().mockResolvedValue({ error: null }),
      onAuthStateChange: vi.fn().mockReturnValue({
        data: { subscription: { unsubscribe: vi.fn() } },
      }),
    },
  };

  const apiClient = {
    getMe: vi.fn().mockResolvedValue(GUEST_ME),
  } as unknown as ApiClient;

  render(
    <ThemeProvider initialTheme="light">
      <I18nProvider initialLocale="en">
        <AuthProvider authClient={authClient} apiClient={apiClient}>
          <MemoryRouter initialEntries={['/login']}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/guest" element={<h1>Guest destination</h1>} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </I18nProvider>
    </ThemeProvider>,
  );

  return { authClient, apiClient };
}

describe('LoginPage (email OTP only)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('normalizes pasted OTP text to at most 6 numeric digits', () => {
    expect(normalizeOtpDigits('Your code is 482 910!')).toBe('482910');
    expect(normalizeOtpDigits('12-34-56-78')).toBe('123456');
    expect(normalizeOtpDigits('abc')).toBe('');
  });

  it('advances to step 2 without revealing whether an unregistered email exists', async () => {
    const user = userEvent.setup();
    const { authClient } = renderLogin({
      signInWithOtpError: {
        message: 'Signups not allowed for otp',
        code: 'otp_disabled',
        status: 422,
      },
    });

    await screen.findByLabelText('Email');
    await user.type(screen.getByLabelText('Email'), 'unknown@arbio.test');
    await user.click(screen.getByRole('button', { name: 'Send code' }));

    expect(authClient.auth.signInWithOtp).toHaveBeenCalledWith({
      email: 'unknown@arbio.test',
      options: { shouldCreateUser: false },
    });

    const codeInput = await screen.findByLabelText('6-digit code');
    expect(codeInput).toHaveAttribute('inputmode', 'numeric');
    expect(codeInput).toHaveAttribute('autocomplete', 'one-time-code');
    expect(screen.getByRole('status')).toHaveTextContent(
      'If an account exists for unknown@arbio.test, we sent a 6-digit code.',
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('supports pasting formatted 6-digit codes and handles invalid/expired OTP errors honestly', async () => {
    const user = userEvent.setup();
    const { authClient } = renderLogin({
      verifyOtpError: {
        message: 'Token has expired or is invalid',
        code: 'otp_expired',
        status: 403,
      },
    });

    await screen.findByLabelText('Email');
    await user.type(screen.getByLabelText('Email'), 'guest@arbio.test');
    await user.click(screen.getByRole('button', { name: 'Send code' }));

    const codeInput = await screen.findByLabelText('6-digit code');
    fireEvent.paste(codeInput, {
      clipboardData: { getData: () => 'Code: 123 456' },
    });
    expect(codeInput).toHaveValue('123456');

    await user.click(screen.getByRole('button', { name: 'Verify and sign in' }));

    expect(authClient.auth.verifyOtp).toHaveBeenCalledWith({
      email: 'guest@arbio.test',
      token: '123456',
      type: 'email',
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That code is invalid or has expired. Request a new code and try again.',
    );
  });

  it('shows rate-limit error honestly when OTP sending is throttled', async () => {
    const user = userEvent.setup();
    renderLogin({
      signInWithOtpError: {
        message: 'For security purposes, you can only request this after 60 seconds.',
        code: 'over_email_send_rate_limit',
        status: 429,
      },
    });

    await screen.findByLabelText('Email');
    await user.type(screen.getByLabelText('Email'), 'guest@arbio.test');
    await user.click(screen.getByRole('button', { name: 'Send code' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many code requests. Please wait before trying again.',
    );
    expect(screen.queryByLabelText('6-digit code')).not.toBeInTheDocument();
  });

  it('enforces a 60s resend countdown, allows resending after cooldown, and supports changing email', async () => {
    vi.useFakeTimers();
    const { authClient } = renderLogin();

    await act(async () => {
      await Promise.resolve();
    });

    const emailInput = screen.getByLabelText('Email');
    fireEvent.change(emailInput, { target: { value: 'guest@arbio.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));

    await act(async () => {
      await Promise.resolve();
    });

    const resendBtn = screen.getByRole('button', {
      name: `Resend code in ${OTP_RESEND_COOLDOWN_SECONDS}s`,
    });
    expect(resendBtn).toBeDisabled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(OTP_RESEND_COOLDOWN_SECONDS * 1000);
    });

    const readyResendBtn = screen.getByRole('button', { name: 'Resend code' });
    expect(readyResendBtn).toBeEnabled();

    fireEvent.click(readyResendBtn);
    await act(async () => {
      await Promise.resolve();
    });

    expect(authClient.auth.signInWithOtp).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole('button', {
        name: `Resend code in ${OTP_RESEND_COOLDOWN_SECONDS}s`,
      }),
    ).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(
      'If an account exists for guest@arbio.test, we sent a new 6-digit code.',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Change email' }));
    const restoredEmailInput = screen.getByLabelText('Email');
    expect(restoredEmailInput).toHaveFocus();
    expect(restoredEmailInput).toHaveValue('guest@arbio.test');
  });
});
