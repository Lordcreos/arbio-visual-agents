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
import { BrandMark } from '../components/AppShell';
import { ShellPreferences } from '../components/ShellPreferences';
import { Button } from '../components/ui/Button';
import { useI18n, type TranslationKey } from '../i18n';
import { cn } from '../lib/cn';

export const OTP_LENGTH = 6;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;
const OTP_COOLDOWN_STORAGE_KEY = 'arbio.login.otp_cooldowns';

const LOGIN_STEP = {
  EMAIL: 'email',
  CODE: 'code',
} as const;
type LoginStep = (typeof LOGIN_STEP)[keyof typeof LOGIN_STEP];

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmailKey(email: string): string {
  return email.trim().toLowerCase();
}

function readCooldownMap(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.sessionStorage.getItem(OTP_COOLDOWN_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function readEmailCooldownSeconds(email: string, nowMs = Date.now()): number {
  const key = normalizeEmailKey(email);
  if (!key) return 0;
  const expiresAt = readCooldownMap()[key];
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return 0;
  const remaining = Math.ceil((expiresAt - nowMs) / 1000);
  return remaining > 0 ? remaining : 0;
}

export function writeEmailCooldown(email: string, seconds: number, nowMs = Date.now()): void {
  if (typeof window === 'undefined' || seconds <= 0) return;
  const key = normalizeEmailKey(email);
  if (!key) return;
  try {
    const map = readCooldownMap();
    map[key] = nowMs + seconds * 1000;
    window.sessionStorage.setItem(OTP_COOLDOWN_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

export function clearEmailCooldowns(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(OTP_COOLDOWN_STORAGE_KEY);
  } catch {
    // ignore
  }
}

const OTP_SLOT_INDICES = [0, 1, 2, 3, 4, 5] as const;

export function normalizeOtpDigits(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, OTP_LENGTH);
}

function ArbioEmblem() {
  return (
    <div
      aria-hidden="true"
      className="mx-auto flex size-14 items-center justify-center rounded-[16px] bg-accent text-on-accent shadow-raised ring-1 ring-inset ring-on-accent/20"
    >
      <svg viewBox="0 0 32 32" fill="none" className="size-8">
        <path
          d="M8.5 23.5V15.5C8.5 11.358 11.858 8 16 8C20.142 8 23.5 11.358 23.5 15.5V23.5"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <path
          d="M12.75 23.5V16.75C12.75 14.955 14.205 13.5 16 13.5C17.795 13.5 19.25 14.955 19.25 16.75V23.5"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeOpacity="0.72"
        />
        <circle cx="16" cy="18.75" r="1.8" fill="currentColor" />
      </svg>
    </div>
  );
}

function MailIcon({ className }: { readonly className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className={cn('size-4 shrink-0', className)}>
      <rect x="2" y="3.5" width="12" height="9" rx="1.75" stroke="currentColor" strokeWidth="1.4" />
      <path d="M2.5 4.5L8 8.75L13.5 4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function LoginPage() {
  const { requestEmailOtp, verifyEmailOtp, errorKey: authErrorKey } = useAuth();
  const { t, tDynamic } = useI18n();
  const navigate = useNavigate();

  const [step, setStep] = useState<LoginStep>(LOGIN_STEP.EMAIL);
  const [email, setEmail] = useState('');
  const [submittedEmail, setSubmittedEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeFocused, setCodeFocused] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendSeconds, setResendSeconds] = useState(0);
  const [statusNoticeKey, setStatusNoticeKey] = useState<TranslationKey | null>(null);
  const [submitErrorKey, setSubmitErrorKey] = useState<string | null>(null);
  const [submitErrorRetrySeconds, setSubmitErrorRetrySeconds] = useState<number | null>(null);
  const [cooldownEmail, setCooldownEmail] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const emailInputRef = useRef<HTMLInputElement>(null);
  const codeInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const hasMovedStepsRef = useRef(false);

  const visibleErrorKey = submitErrorKey ?? authErrorKey;
  const visibleErrorText =
    visibleErrorKey === 'login.cooldown_active' && submitErrorRetrySeconds !== null && submitErrorRetrySeconds > 0
      ? t('login.cooldown_active', { seconds: submitErrorRetrySeconds })
      : (visibleErrorKey === 'errors.otp_rate_limited' || visibleErrorKey === 'errors.rate_limited') &&
          submitErrorRetrySeconds !== null &&
          submitErrorRetrySeconds > 0
        ? t('errors.otp_rate_limited_retry', { seconds: submitErrorRetrySeconds })
        : visibleErrorKey === 'errors.otp_locked' && submitErrorRetrySeconds !== null && submitErrorRetrySeconds > 0
          ? t('errors.otp_locked_retry', { seconds: submitErrorRetrySeconds })
          : visibleErrorKey
            ? tDynamic(visibleErrorKey)
            : null;

  const isEmailCooldownActive =
    step === LOGIN_STEP.EMAIL &&
    cooldownEmail !== null &&
    normalizeEmailKey(email) === normalizeEmailKey(cooldownEmail) &&
    submitErrorRetrySeconds !== null &&
    submitErrorRetrySeconds > 0 &&
    (submitErrorKey === 'login.cooldown_active' || submitErrorKey === 'errors.otp_rate_limited');

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !menuButtonRef.current?.contains(target)) setMenuOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [menuOpen]);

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

  useEffect(() => {
    if (submitErrorRetrySeconds === null || submitErrorRetrySeconds <= 0) return;

    const timer = window.setInterval(() => {
      setSubmitErrorRetrySeconds((prev) => {
        if (prev === null || prev <= 1) {
          setSubmitErrorKey((currentKey) =>
            currentKey === 'login.cooldown_active' ||
            currentKey === 'errors.otp_rate_limited' ||
            currentKey === 'errors.otp_locked'
              ? null
              : currentKey,
          );
          setCooldownEmail(null);
          return null;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [submitErrorRetrySeconds !== null && submitErrorRetrySeconds > 0]);

  const handleRequestCode = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setSubmitErrorKey('errors.invalid_email');
      setSubmitErrorRetrySeconds(null);
      setCooldownEmail(null);
      emailInputRef.current?.focus();
      return;
    }

    const remaining = readEmailCooldownSeconds(trimmedEmail);
    if (remaining > 0) {
      setCooldownEmail(trimmedEmail);
      setSubmitErrorKey('login.cooldown_active');
      setSubmitErrorRetrySeconds(remaining);
      return;
    }

    setSubmitting(true);
    setSubmitErrorKey(null);
    setSubmitErrorRetrySeconds(null);
    setCooldownEmail(null);
    try {
      await requestEmailOtp(trimmedEmail);
      writeEmailCooldown(trimmedEmail, OTP_RESEND_COOLDOWN_SECONDS);
      setSubmittedEmail(trimmedEmail);
      setCode('');
      setResendSeconds(OTP_RESEND_COOLDOWN_SECONDS);
      setStatusNoticeKey('login.code_sent_notice');
      setStep(LOGIN_STEP.CODE);
    } catch (err) {
      if (err instanceof AuthOtpError) {
        const isRateLimited =
          err.messageKey === 'errors.otp_rate_limited' || err.messageKey === 'errors.rate_limited';
        if (isRateLimited) {
          const wait = err.retryAfterSeconds ?? OTP_RESEND_COOLDOWN_SECONDS;
          writeEmailCooldown(trimmedEmail, wait);
          setCooldownEmail(trimmedEmail);
          setSubmitErrorKey('errors.otp_rate_limited');
          setSubmitErrorRetrySeconds(wait);
        } else {
          setSubmitErrorKey(err.messageKey);
          setSubmitErrorRetrySeconds(err.retryAfterSeconds);
        }
      } else {
        setSubmitErrorKey('errors.otp_send_failed');
        setSubmitErrorRetrySeconds(null);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleAlreadyHaveCode = () => {
    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) return;
    const remaining = readEmailCooldownSeconds(trimmedEmail);
    setSubmittedEmail(trimmedEmail);
    setCode('');
    setResendSeconds(remaining);
    setStatusNoticeKey('login.code_sent_notice');
    setSubmitErrorKey(null);
    setSubmitErrorRetrySeconds(null);
    setCooldownEmail(null);
    setStep(LOGIN_STEP.CODE);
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

    const remaining = readEmailCooldownSeconds(submittedEmail);
    if (remaining > 0) {
      setResendSeconds(remaining);
      setSubmitErrorKey('login.cooldown_active');
      setSubmitErrorRetrySeconds(remaining);
      return;
    }

    setResending(true);
    setSubmitErrorKey(null);
    setSubmitErrorRetrySeconds(null);
    try {
      await requestEmailOtp(submittedEmail);
      writeEmailCooldown(submittedEmail, OTP_RESEND_COOLDOWN_SECONDS);
      setResendSeconds(OTP_RESEND_COOLDOWN_SECONDS);
      setStatusNoticeKey('login.code_resent_notice');
      codeInputRef.current?.focus();
    } catch (err) {
      if (err instanceof AuthOtpError) {
        const isRateLimited =
          err.messageKey === 'errors.otp_rate_limited' || err.messageKey === 'errors.rate_limited';
        if (isRateLimited) {
          const wait = err.retryAfterSeconds ?? OTP_RESEND_COOLDOWN_SECONDS;
          writeEmailCooldown(submittedEmail, wait);
          setResendSeconds(wait);
          setSubmitErrorKey('errors.otp_rate_limited');
          setSubmitErrorRetrySeconds(wait);
        } else {
          setSubmitErrorKey(err.messageKey);
          setSubmitErrorRetrySeconds(err.retryAfterSeconds);
        }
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
    setCooldownEmail(null);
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

  const activeSlotIndex = Math.min(code.length, OTP_LENGTH - 1);

  return (
    <div className="flex min-h-dvh flex-col bg-surface text-text">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-xl focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-on-accent"
      >
        {t('app.skip_to_content')}
      </a>

      {/* Slim floating translucent utility bar */}
      <header className="apple-glass sticky top-0 z-30 border-b border-border/60">
        <div className="relative mx-auto flex h-14 w-full max-w-[1200px] items-center justify-between gap-3 px-4 sm:px-6">
          <span className="flex min-w-0 items-center gap-2.5">
            <BrandMark />
            <span className="truncate text-[15px] font-semibold tracking-[-0.02em] text-text">
              {t('app.name')}
            </span>
          </span>

          <button
            ref={menuButtonRef}
            type="button"
            aria-expanded={menuOpen}
            aria-controls="login-shell-menu"
            aria-label={t(menuOpen ? 'app.menu_close' : 'app.menu_open')}
            onClick={() => setMenuOpen((open) => !open)}
            className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full border border-border bg-surface-raised/90 px-3.5 text-sm font-medium text-text transition-colors duration-150 hover:bg-surface-sunken sm:hidden"
          >
            {menuOpen ? (
              <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="size-4">
                <path
                  d="M3.5 3.5l9 9M12.5 3.5l-9 9"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <span aria-hidden="true" className="flex w-4 flex-col gap-[3.5px]">
                <span className="h-[1.5px] rounded-full bg-current" />
                <span className="h-[1.5px] rounded-full bg-current" />
                <span className="h-[1.5px] rounded-full bg-current" />
              </span>
            )}
            {t('app.menu')}
          </button>

          <div
            ref={menuRef}
            id="login-shell-menu"
            className={cn(
              menuOpen ? 'flex' : 'hidden',
              'absolute inset-x-4 top-[calc(100%+8px)] z-40 rounded-2xl border border-border bg-surface-raised p-3 shadow-raised',
              'sm:static sm:z-auto sm:flex sm:border-0 sm:bg-transparent sm:p-0 sm:shadow-none',
            )}
          >
            <ShellPreferences />
          </div>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="flex flex-1 flex-col items-center justify-center bg-[radial-gradient(ellipse_70%_45%_at_50%_0%,color-mix(in_oklch,var(--accent)_6%,transparent),transparent_70%)] px-4 py-10 outline-none sm:px-6 sm:py-16"
      >
        <section
          aria-labelledby="login-heading"
          className="w-full max-w-[420px] rounded-3xl border border-border/90 bg-surface-raised p-6 shadow-raised sm:p-9"
        >
          <div className="flex flex-col items-center text-center">
            <ArbioEmblem />
            <h1
              id="login-heading"
              className="mt-5 text-[28px] leading-[1.15] font-semibold tracking-[-0.025em] text-text"
            >
              {t('login.title')}
            </h1>
            <p className="mt-2 text-[15px] leading-relaxed text-text-muted">
              {t('login.subtitle')}
            </p>
          </div>

          <div className="mt-7 flex flex-col gap-4">
            {step === LOGIN_STEP.CODE && statusNoticeKey && (
              <div
                role="status"
                aria-live="polite"
                className="flex items-start gap-2.5 rounded-xl border border-border/80 bg-surface-sunken px-3.5 py-3 text-sm leading-snug text-text"
              >
                <MailIcon className="mt-0.5 text-text-muted" />
                <span>{t(statusNoticeKey, { email: submittedEmail })}</span>
              </div>
            )}

            {visibleErrorText && (
              <div
                role="alert"
                id="login-error"
                className="rounded-xl border border-changed/25 bg-changed-tint px-3.5 py-3 text-sm leading-snug font-medium text-changed-text"
              >
                {visibleErrorText}
              </div>
            )}

            {step === LOGIN_STEP.EMAIL ? (
              <form
                onSubmit={handleRequestCode}
                className="flex flex-col gap-4"
                noValidate
              >
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="login-email"
                    className="text-sm font-medium tracking-[-0.01em] text-text"
                  >
                    {t('login.email_label')}
                  </label>
                  <div className="relative flex items-center">
                    <MailIcon className="pointer-events-none absolute left-3.5 text-text-subtle" />
                    <input
                      ref={emailInputRef}
                      id="login-email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(e) => {
                        const next = e.target.value;
                        setEmail(next);
                        if (cooldownEmail && normalizeEmailKey(next) !== normalizeEmailKey(cooldownEmail)) {
                          setCooldownEmail(null);
                          if (submitErrorKey === 'login.cooldown_active' || submitErrorKey === 'errors.otp_rate_limited') {
                            setSubmitErrorKey(null);
                            setSubmitErrorRetrySeconds(null);
                          }
                        }
                      }}
                      placeholder={t('login.email_placeholder')}
                      aria-invalid={visibleErrorKey ? true : undefined}
                      aria-describedby={visibleErrorKey ? 'login-error' : undefined}
                      className="min-h-12 w-full rounded-xl border border-border-strong/85 bg-surface-raised py-2.5 pr-4 pl-10 text-base text-text transition-[border-color,background-color,box-shadow] duration-150 ease-standard placeholder:text-text-subtle hover:border-border-strong focus:border-focus"
                    />
                  </div>
                </div>

                <Button
                  type="submit"
                  disabled={submitting || isEmailCooldownActive}
                  className="mt-1 w-full"
                >
                  {submitting
                    ? t('login.sending_code')
                    : isEmailCooldownActive && submitErrorRetrySeconds !== null
                      ? t('login.send_code_in', { seconds: submitErrorRetrySeconds })
                      : t('login.send_code')}
                </Button>

                {isEmailCooldownActive && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleAlreadyHaveCode}
                    className="w-full"
                  >
                    {t('login.already_have_code')}
                  </Button>
                )}
              </form>
            ) : (
              <div className="flex flex-col gap-5">
                <div className="flex items-center justify-between gap-2 rounded-xl border border-border/80 bg-surface-sunken/70 px-3.5 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <MailIcon className="text-text-muted" />
                    <span className="min-w-0 truncate text-sm font-medium text-text">
                      {submittedEmail}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleChangeEmail}
                    disabled={submitting}
                    className="inline-flex min-h-11 shrink-0 cursor-pointer items-center rounded-lg px-2 text-sm font-medium text-accent-text transition-opacity duration-150 hover:opacity-75 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {t('login.change_email')}
                  </button>
                </div>

                <form
                  onSubmit={handleVerifyCode}
                  className="flex flex-col gap-4"
                  noValidate
                >
                  <div className="flex flex-col gap-2">
                    <label
                      htmlFor="login-otp"
                      className="text-sm font-medium tracking-[-0.01em] text-text"
                    >
                      {t('login.code_label')}
                    </label>

                    <div className="relative">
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
                        onFocus={() => setCodeFocused(true)}
                        onBlur={() => setCodeFocused(false)}
                        placeholder={t('login.code_placeholder')}
                        aria-invalid={visibleErrorKey ? true : undefined}
                        aria-describedby={
                          visibleErrorKey ? 'login-otp-hint login-error' : 'login-otp-hint'
                        }
                        className="absolute inset-0 z-10 h-full w-full cursor-text opacity-0"
                      />

                      <div aria-hidden="true" className="grid grid-cols-6 gap-1.5 sm:gap-2">
                        {OTP_SLOT_INDICES.map((slotIndex) => {
                          const digit = code[slotIndex] ?? '';
                          const isActive = codeFocused && slotIndex === activeSlotIndex;
                          const isFilled = digit !== '';
                          return (
                            <span
                              key={slotIndex}
                              className={cn(
                                'flex h-[52px] items-center justify-center rounded-xl border font-code text-xl font-semibold tabular-nums transition-[border-color,background-color,box-shadow] duration-150 ease-standard',
                                isActive
                                  ? 'border-focus bg-surface-raised text-text ring-3 ring-focus/25'
                                  : isFilled
                                    ? 'border-border-strong bg-surface-raised text-text'
                                    : 'border-border bg-surface-sunken/70 text-text-subtle',
                              )}
                            >
                              {digit || '·'}
                            </span>
                          );
                        })}
                      </div>
                    </div>

                    <p id="login-otp-hint" className="text-xs leading-relaxed text-text-muted">
                      {t('login.code_hint')}
                    </p>
                  </div>

                  <Button
                    type="submit"
                    disabled={submitting}
                    className="mt-1 w-full"
                  >
                    {submitting ? t('login.verifying_code') : t('login.verify_code')}
                  </Button>

                  <button
                    type="button"
                    onClick={handleResendCode}
                    disabled={resending || submitting || resendSeconds > 0}
                    className="inline-flex min-h-11 w-full cursor-pointer items-center justify-center rounded-xl text-sm font-medium text-accent-text transition-opacity duration-150 hover:opacity-75 disabled:cursor-not-allowed disabled:text-text-muted disabled:opacity-60"
                  >
                    {resending
                      ? t('login.sending_code')
                      : resendSeconds > 0
                        ? t('login.resend_in', { seconds: resendSeconds })
                        : t('login.resend')}
                  </button>
                </form>
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
