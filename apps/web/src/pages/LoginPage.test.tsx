import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_HOME } from '@arbio/contracts';
import {
  AuthProvider,
  type AuthClientLike,
  type MeData,
} from '../auth/AuthProvider';
import { I18nProvider } from '../i18n';
import { ApiClientError, type ApiClient } from '../lib/api-client';
import { ThemeProvider } from '../theme/ThemeProvider';
import {
  LoginPage,
  OTP_RESEND_COOLDOWN_SECONDS,
  clearEmailCooldowns,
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
  requestOtpError?: ApiClientError | null;
  verifyOtpError?: ApiClientError | null;
}) {
  const setSession = vi.fn().mockResolvedValue({ data: { user: null, session: null }, error: null });
  const authClient: AuthClientLike = {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: null },
        error: null,
      }),
      setSession,
      signOut: vi.fn().mockResolvedValue({ error: null }),
      onAuthStateChange: vi.fn().mockReturnValue({
        data: { subscription: { unsubscribe: vi.fn() } },
      }),
    },
  };

  const requestOtp = overrides?.requestOtpError
    ? vi.fn().mockRejectedValue(overrides.requestOtpError)
    : vi.fn().mockResolvedValue({ ok: true as const, messageKey: 'auth.otp.sent_if_registered' as const });

  const verifyOtp = overrides?.verifyOtpError
    ? vi.fn().mockRejectedValue(overrides.verifyOtpError)
    : vi.fn().mockResolvedValue({
        accessToken: 'guest-otp-token',
        refreshToken: 'guest-otp-refresh',
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        expiresIn: 3600,
        tokenType: 'bearer' as const,
        user: GUEST_ME,
      });

  const apiClient = {
    getMe: vi.fn().mockResolvedValue(GUEST_ME),
    requestOtp,
    verifyOtp,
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

  return { authClient, apiClient, setSession, requestOtp, verifyOtp };
}

describe('LoginPage (server-side email OTP)', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    clearEmailCooldowns();
  });

  afterEach(() => {
    vi.useRealTimers();
    window.sessionStorage.clear();
  });

  it('normalizes pasted OTP text to at most 6 numeric digits', () => {
    expect(normalizeOtpDigits('Your code is 482 910!')).toBe('482910');
    expect(normalizeOtpDigits('12-34-56-78')).toBe('123456');
    expect(normalizeOtpDigits('abc')).toBe('');
  });

  it('advances to step 2 without revealing whether an email is registered', async () => {
    const user = userEvent.setup();
    const { requestOtp } = renderLogin();

    await screen.findByLabelText('Email');
    await user.type(screen.getByLabelText('Email'), 'unknown@arbio.test');
    await user.click(screen.getByRole('button', { name: 'Send code' }));

    expect(requestOtp).toHaveBeenCalledWith({ email: 'unknown@arbio.test' });

    const codeInput = await screen.findByLabelText('6-digit code');
    expect(codeInput).toHaveAttribute('inputmode', 'numeric');
    expect(codeInput).toHaveAttribute('autocomplete', 'one-time-code');
    expect(screen.getByRole('status')).toHaveTextContent(
      'If an account exists for unknown@arbio.test, we sent a 6-digit code.',
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('supports pasting formatted 6-digit codes and handles otp_invalid errors honestly', async () => {
    const user = userEvent.setup();
    const { verifyOtp } = renderLogin({
      verifyOtpError: new ApiClientError({
        status: 401,
        code: 'otp_invalid',
        messageKey: 'errors.otp_invalid',
        detail: 'Invalid or expired code',
      }),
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

    expect(verifyOtp).toHaveBeenCalledWith({
      email: 'guest@arbio.test',
      code: '123456',
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That code is invalid or has expired. Check the 6 digits or request a new code.',
    );
  });

  it('displays lockout duration when the server responds with otp_locked', async () => {
    const user = userEvent.setup();
    renderLogin({
      verifyOtpError: new ApiClientError({
        status: 429,
        code: 'otp_locked',
        messageKey: 'errors.otp_locked',
        detail: 'Locked',
        retryAfterSeconds: 45,
      }),
    });

    await screen.findByLabelText('Email');
    await user.type(screen.getByLabelText('Email'), 'guest@arbio.test');
    await user.click(screen.getByRole('button', { name: 'Send code' }));

    await user.type(await screen.findByLabelText('6-digit code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Verify and sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many wrong codes for this email. Try again in 45s.',
    );
  });

  it('shows rate-limit error with a live countdown when OTP sending is throttled', async () => {
    vi.useFakeTimers();
    renderLogin({
      requestOtpError: new ApiClientError({
        status: 429,
        code: 'rate_limited',
        messageKey: 'errors.rate_limited',
        detail: 'Too many requests',
        retryAfterSeconds: 42,
      }),
    });

    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'guest@arbio.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Too many code requests. Please wait 42s before trying again.',
    );
    expect(screen.getByRole('button', { name: 'Send code in 42s' })).toBeDisabled();
    expect(screen.queryByLabelText('6-digit code')).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Too many code requests. Please wait 40s before trying again.',
    );
    expect(screen.getByRole('button', { name: 'Send code in 40s' })).toBeDisabled();
  });

  it('tells the user with a live countdown when requesting a code again before the 60s cooldown expires', async () => {
    vi.useFakeTimers();
    const { requestOtp } = renderLogin();

    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'guest@arbio.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(requestOtp).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });

    // User goes back to email step and requests a code again for the same email within the 60s cooldown.
    fireEvent.click(screen.getByRole('button', { name: 'Change email' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));

    expect(requestOtp).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'A code was already requested for this email. Wait 45s before requesting another.',
    );
    expect(screen.getByRole('button', { name: 'Send code in 45s' })).toBeDisabled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'A code was already requested for this email. Wait 42s before requesting another.',
    );

    // User can still jump straight to entering the code they already received.
    fireEvent.click(screen.getByRole('button', { name: 'I already have the code' }));
    expect(screen.getByLabelText('6-digit code')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resend code in 42s' })).toBeDisabled();
  });

  it('enforces a 60s resend countdown, allows resending after cooldown, and supports changing email', async () => {
    vi.useFakeTimers();
    const { requestOtp } = renderLogin();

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

    expect(requestOtp).toHaveBeenCalledTimes(2);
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

  it('stays clean without debug state tabs, fake logged-in nav bars, or floating help widgets', async () => {
    renderLogin();

    await screen.findByRole('heading', { name: 'Sign in' });
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Help & Concierge/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send code' }).className).toContain('bg-accent');
  });
});
