import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
} from 'react';
import { useNavigate } from 'react-router';
import { ROLE_HOME } from '@arbio/contracts';
import { AuthOtpError, useAuth } from '../auth/AuthProvider';
import { ShellPreferences } from '../components/ShellPreferences';
import { useI18n, type TranslationKey } from '../i18n';

export const OTP_LENGTH = 6;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;

const LOGIN_STEP = {
  EMAIL: 'email',
  CODE: 'code',
} as const;
type LoginStep = (typeof LOGIN_STEP)[keyof typeof LOGIN_STEP];

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeOtpDigits(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, OTP_LENGTH);
}

export function LoginPage() {
  const { requestEmailOtp, verifyEmailOtp, errorKey: authErrorKey } = useAuth();
  const { t, tDynamic } = useI18n();
  const navigate = useNavigate();

  const [step, setStep] = useState<LoginStep>(LOGIN_STEP.EMAIL);
  const [email, setEmail] = useState('');
  const [submittedEmail, setSubmittedEmail] = useState('');
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendSeconds, setResendSeconds] = useState(0);
  const [statusNoticeKey, setStatusNoticeKey] = useState<TranslationKey | null>(null);
  const [submitErrorKey, setSubmitErrorKey] = useState<string | null>(null);
  const [submitErrorRetrySeconds, setSubmitErrorRetrySeconds] = useState<number | null>(null);

  const emailInputRef = useRef<HTMLInputElement>(null);
  const codeInputRef = useRef<HTMLInputElement>(null);
  const hasMovedStepsRef = useRef(false);

  const visibleErrorKey = submitErrorKey ?? authErrorKey;
  const visibleErrorText =
    visibleErrorKey === 'errors.otp_locked' && submitErrorRetrySeconds !== null
      ? t('errors.otp_locked_retry', { seconds: submitErrorRetrySeconds })
      : visibleErrorKey
        ? tDynamic(visibleErrorKey)
        : null;

  useEffect(() => {
    if (step === LOGIN_STEP.CODE) {
      hasMovedStepsRef.current = true;
      codeInputRef.current?.focus();
    } else if (hasMovedStepsRef.current) {
      emailInputRef.current?.focus();
    }
  }, [step]);

  useEffect(() => {
    if (step !== LOGIN_STEP.CODE || resendSeconds <= 0) return;

    const timer = window.setInterval(() => {
      setResendSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [step, resendSeconds > 0]);

  const handleRequestCode = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setSubmitErrorKey('errors.invalid_email');
      setSubmitErrorRetrySeconds(null);
      emailInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setSubmitErrorKey(null);
    setSubmitErrorRetrySeconds(null);
    try {
      await requestEmailOtp(trimmedEmail);
      setSubmittedEmail(trimmedEmail);
      setCode('');
      setResendSeconds(OTP_RESEND_COOLDOWN_SECONDS);
      setStatusNoticeKey('login.code_sent_notice');
      setStep(LOGIN_STEP.CODE);
    } catch (err) {
      if (err instanceof AuthOtpError) {
        setSubmitErrorKey(err.messageKey);
        setSubmitErrorRetrySeconds(err.retryAfterSeconds);
      } else {
        setSubmitErrorKey('errors.otp_send_failed');
        setSubmitErrorRetrySeconds(null);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyCode = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const digits = normalizeOtpDigits(code);
    if (digits.length !== OTP_LENGTH) {
      setSubmitErrorKey('errors.otp_incomplete');
      setSubmitErrorRetrySeconds(null);
      codeInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setSubmitErrorKey(null);
    setSubmitErrorRetrySeconds(null);
    try {
      const profile = await verifyEmailOtp(submittedEmail, digits);
      await navigate(ROLE_HOME[profile.role], { replace: true });
    } catch (err) {
      if (err instanceof AuthOtpError) {
        setSubmitErrorKey(err.messageKey);
        setSubmitErrorRetrySeconds(err.retryAfterSeconds);
      } else {
        setSubmitErrorKey('errors.otp_invalid');
        setSubmitErrorRetrySeconds(null);
      }
      codeInputRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendCode = async () => {
    if (resending || submitting || resendSeconds > 0 || !submittedEmail) return;

    setResending(true);
    setSubmitErrorKey(null);
    setSubmitErrorRetrySeconds(null);
    try {
      await requestEmailOtp(submittedEmail);
      setResendSeconds(OTP_RESEND_COOLDOWN_SECONDS);
      setStatusNoticeKey('login.code_resent_notice');
      codeInputRef.current?.focus();
    } catch (err) {
      if (err instanceof AuthOtpError) {
        setSubmitErrorKey(err.messageKey);
        setSubmitErrorRetrySeconds(err.retryAfterSeconds);
      } else {
        setSubmitErrorKey('errors.otp_send_failed');
        setSubmitErrorRetrySeconds(null);
      }
    } finally {
      setResending(false);
    }
  };

  const handleChangeEmail = () => {
    setStep(LOGIN_STEP.EMAIL);
    setCode('');
    setResendSeconds(0);
    setStatusNoticeKey(null);
    setSubmitErrorKey(null);
    setSubmitErrorRetrySeconds(null);
  };

  const handleCodePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text');
    const digits = normalizeOtpDigits(pasted);
    if (digits.length > 0) {
      event.preventDefault();
      setCode(digits);
      setSubmitErrorKey(null);
      setSubmitErrorRetrySeconds(null);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-surface text-text">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-bold focus:text-on-accent"
      >
        {t('app.skip_to_content')}
      </a>

      <header className="border-b border-border bg-surface-raised">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <span className="font-board text-xl font-bold tracking-wide text-text uppercase">
            {t('app.name')}
          </span>
          <ShellPreferences />
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="flex flex-1 items-center justify-center p-4"
      >
        <section className="w-full max-w-md rounded-lg border border-border bg-surface-raised p-6 shadow-raised">
          <h1 className="font-board text-2xl font-bold tracking-wide text-text uppercase">
            {t('login.title')}
          </h1>
          <p className="mt-1 text-sm text-text-muted">{t('login.subtitle')}</p>

          {step === LOGIN_STEP.CODE && statusNoticeKey && (
            <div
              role="status"
              aria-live="polite"
              className="mt-4 rounded-sm border border-border bg-surface-sunken px-3 py-2 text-sm text-text"
            >
              {t(statusNoticeKey, { email: submittedEmail })}
            </div>
          )}

          {visibleErrorText && (
            <div
              role="alert"
              id="login-error"
              className="mt-4 rounded-sm bg-blocked px-3 py-2 text-sm font-medium text-on-blocked"
            >
              {visibleErrorText}
            </div>
          )}

          {step === LOGIN_STEP.EMAIL ? (
            <form
              onSubmit={handleRequestCode}
              className="mt-6 flex flex-col gap-4"
              noValidate
            >
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="login-email"
                  className="text-xs font-bold tracking-wider text-text-muted uppercase"
                >
                  {t('login.email_label')}
                </label>
                <input
                  ref={emailInputRef}
                  id="login-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t('login.email_placeholder')}
                  aria-invalid={visibleErrorKey ? true : undefined}
                  aria-describedby={visibleErrorKey ? 'login-error' : undefined}
                  className="min-h-12 rounded-md border border-border-strong bg-surface-raised px-3 py-2 text-base text-text placeholder:text-text-subtle"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="mt-2 inline-flex min-h-12 w-full items-center justify-center rounded-md bg-accent px-5 py-2 text-base font-bold text-on-accent hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {submitting ? t('login.sending_code') : t('login.send_code')}
              </button>
            </form>
          ) : (
            <form
              onSubmit={handleVerifyCode}
              className="mt-6 flex flex-col gap-4"
              noValidate
            >
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="login-otp"
                  className="text-xs font-bold tracking-wider text-text-muted uppercase"
                >
                  {t('login.code_label')}
                </label>
                <input
                  ref={codeInputRef}
                  id="login-otp"
                  name="otp"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={OTP_LENGTH}
                  spellCheck={false}
                  required
                  value={code}
                  onChange={(e) => setCode(normalizeOtpDigits(e.target.value))}
                  onPaste={handleCodePaste}
                  placeholder={t('login.code_placeholder')}
                  aria-invalid={visibleErrorKey ? true : undefined}
                  aria-describedby={
                    visibleErrorKey ? 'login-otp-hint login-error' : 'login-otp-hint'
                  }
                  className="min-h-12 rounded-md border border-border-strong bg-surface-raised px-3 py-2 font-code text-xl font-semibold tracking-[0.35em] text-text tabular-nums placeholder:tracking-[0.35em] placeholder:text-text-subtle"
                />
                <p id="login-otp-hint" className="text-xs text-text-muted">
                  {t('login.code_hint')}
                </p>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="mt-1 inline-flex min-h-12 w-full items-center justify-center rounded-md bg-accent px-5 py-2 text-base font-bold text-on-accent hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {submitting ? t('login.verifying_code') : t('login.verify_code')}
              </button>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleResendCode}
                  disabled={resending || submitting || resendSeconds > 0}
                  className="inline-flex min-h-11 items-center justify-center rounded-md border border-border-strong bg-surface-raised px-3 py-2 text-sm font-bold text-text hover:bg-surface-sunken disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {resending
                    ? t('login.sending_code')
                    : resendSeconds > 0
                      ? t('login.resend_in', { seconds: resendSeconds })
                      : t('login.resend')}
                </button>

                <button
                  type="button"
                  onClick={handleChangeEmail}
                  disabled={submitting}
                  className="inline-flex min-h-11 items-center justify-center rounded-md px-3 py-2 text-sm font-bold text-text-muted hover:bg-surface-sunken hover:text-text disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {t('login.change_email')}
                </button>
              </div>
            </form>
          )}
        </section>
      </main>
    </div>
  );
}
