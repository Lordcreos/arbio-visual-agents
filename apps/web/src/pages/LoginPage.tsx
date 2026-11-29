import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
} from 'react';
import { Link, useNavigate } from 'react-router';
import { ArrowRight, CheckCircle2, Mail, ShieldCheck, Sparkles } from 'lucide-react';
import { AGENT_REGISTRY, ROLE_HOME } from '@arbio/contracts';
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

const SHOWCASE_AGENTS = [
  { key: 'triage', code: 'TRI', dotClass: 'bg-agent-triage', statusKey: 'agents.status.working' as const },
  { key: 'concierge', code: 'CON', dotClass: 'bg-agent-concierge', statusKey: 'agents.status.working' as const },
  { key: 'operations', code: 'OPS', dotClass: 'bg-agent-operations', statusKey: 'agents.status.waiting' as const },
  { key: 'verifier', code: 'VER', dotClass: 'bg-agent-verifier', statusKey: 'agents.status.done' as const },
] as const;

export function LoginPage() {
  const { requestEmailOtp, verifyEmailOtp } = useAuth();
  const { t, tDynamic } = useI18n();
  const navigate = useNavigate();

  const [step, setStep] = useState<LoginStep>(LOGIN_STEP.EMAIL);
  const [email, setEmail] = useState('');
  const [submittedEmail, setSubmittedEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeFocused, setCodeFocused] = useState(false);

  const [emailErrorKey, setEmailErrorKey] = useState<TranslationKey | null>(null);
  const [codeErrorKey, setCodeErrorKey] = useState<TranslationKey | null>(null);
  const [submitErrorKey, setSubmitErrorKey] = useState<string | null>(null);
  const [submitErrorRetrySeconds, setSubmitErrorRetrySeconds] = useState<number | null>(null);
  const [cooldownEmail, setCooldownEmail] = useState<string | null>(null);
  const [noticeKey, setNoticeKey] = useState<TranslationKey | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendSeconds, setResendSeconds] = useState(0);

  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const codeInputRef = useRef<HTMLInputElement | null>(null);

  const shouldFocusEmailRef = useRef(false);

  useEffect(() => {
    if (step === LOGIN_STEP.CODE) {
      codeInputRef.current?.focus();
    } else if (shouldFocusEmailRef.current) {
      shouldFocusEmailRef.current = false;
      emailInputRef.current?.focus();
    }
  }, [step]);

  useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setResendSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendSeconds > 0]);

  useEffect(() => {
    if (submitErrorRetrySeconds === null || submitErrorRetrySeconds <= 0) return;
    const timer = window.setInterval(() => {
      setSubmitErrorRetrySeconds((prev) => {
        if (prev === null || prev <= 1) return 0;
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [submitErrorRetrySeconds !== null && submitErrorRetrySeconds > 0]);

  const emailSendBlocked =
    step === LOGIN_STEP.EMAIL &&
    submitErrorRetrySeconds !== null &&
    submitErrorRetrySeconds > 0 &&
    (submitErrorKey === 'errors.otp_rate_limited' ||
      submitErrorKey === 'errors.otp_rate_limited_retry' ||
      submitErrorKey === 'errors.rate_limited' ||
      submitErrorKey === 'login.cooldown_active');

  const isLocalEmailCooldown =
    step === LOGIN_STEP.EMAIL &&
    submitErrorKey === 'login.cooldown_active' &&
    cooldownEmail !== null &&
    normalizeEmailKey(email) === normalizeEmailKey(cooldownEmail);

  const renderSubmitError = (): string | null => {
    if (!submitErrorKey) return null;
    const hasCountdown = submitErrorRetrySeconds !== null && submitErrorRetrySeconds > 0;
    if (submitErrorKey === 'errors.otp_locked' && hasCountdown) {
      return t('errors.otp_locked_retry', { seconds: submitErrorRetrySeconds });
    }
    if ((submitErrorKey === 'errors.otp_rate_limited' || submitErrorKey === 'errors.rate_limited') && hasCountdown) {
      return t('errors.otp_rate_limited_retry', { seconds: submitErrorRetrySeconds });
    }
    if (submitErrorKey === 'login.cooldown_active') {
      return t('login.cooldown_active', {
        seconds: hasCountdown ? submitErrorRetrySeconds : OTP_RESEND_COOLDOWN_SECONDS,
      });
    }
    if (hasCountdown) {
      return tDynamic(submitErrorKey, { seconds: submitErrorRetrySeconds }, 'errors.unknown');
    }
    return tDynamic(submitErrorKey, undefined, 'errors.unknown');
  };

  const applyOtpError = (err: unknown, fallbackKey: TranslationKey) => {
    if (err instanceof AuthOtpError) {
      setSubmitErrorKey(err.messageKey);
      setSubmitErrorRetrySeconds(err.retryAfterSeconds);
      if (
        (err.messageKey === 'errors.otp_rate_limited' ||
          err.messageKey === 'errors.otp_rate_limited_retry' ||
          err.messageKey === 'errors.rate_limited') &&
        err.retryAfterSeconds &&
        err.retryAfterSeconds > 0
      ) {
        setResendSeconds(err.retryAfterSeconds);
      }
      return;
    }
    setSubmitErrorKey(fallbackKey);
    setSubmitErrorRetrySeconds(null);
  };

  const handleRequestCode = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setEmailErrorKey(null);
    setSubmitErrorKey(null);
    setSubmitErrorRetrySeconds(null);
    setCooldownEmail(null);

    const trimmed = email.trim();
    if (!trimmed || !EMAIL_PATTERN.test(trimmed)) {
      setEmailErrorKey('errors.invalid_email');
      emailInputRef.current?.focus();
      return;
    }

    const activeCooldown = readEmailCooldownSeconds(trimmed);
    if (activeCooldown > 0) {
      setSubmittedEmail(trimmed);
      setCooldownEmail(trimmed);
      setResendSeconds(activeCooldown);
      setSubmitErrorKey('login.cooldown_active');
      setSubmitErrorRetrySeconds(activeCooldown);
      return;
    }

    setSubmitting(true);
    try {
      await requestEmailOtp(trimmed);
      writeEmailCooldown(trimmed, OTP_RESEND_COOLDOWN_SECONDS);
      setSubmittedEmail(trimmed);
      setCode('');
      setCodeErrorKey(null);
      setNoticeKey('login.code_sent_notice');
      setResendSeconds(OTP_RESEND_COOLDOWN_SECONDS);
      setStep(LOGIN_STEP.CODE);
    } catch (err) {
      applyOtpError(err, 'errors.otp_send_failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleContinueToExistingCode = () => {
    const targetEmail = (cooldownEmail ?? submittedEmail) || email.trim();
    const remaining = readEmailCooldownSeconds(targetEmail);
    setSubmittedEmail(targetEmail);
    setSubmitErrorKey(null);
    setSubmitErrorRetrySeconds(null);
    setCooldownEmail(null);
    setCodeErrorKey(null);
    setNoticeKey('login.code_sent_notice');
    setResendSeconds(remaining);
    setStep(LOGIN_STEP.CODE);
  };

  const handleVerifyCode = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCodeErrorKey(null);
    setSubmitErrorKey(null);
    setSubmitErrorRetrySeconds(null);

    const digits = normalizeOtpDigits(code);
    if (digits.length !== OTP_LENGTH) {
      setCodeErrorKey('errors.otp_incomplete');
      codeInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const me = await verifyEmailOtp(submittedEmail, digits);
      clearEmailCooldowns();
      await navigate(ROLE_HOME[me.role], { replace: true });
    } catch (err) {
      applyOtpError(err, 'errors.otp_invalid');
      codeInputRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendCode = async () => {
    if (resending || submitting || resendSeconds > 0) return;
    setSubmitErrorKey(null);
    setSubmitErrorRetrySeconds(null);
    setCodeErrorKey(null);
    setResending(true);

    try {
      await requestEmailOtp(submittedEmail);
      writeEmailCooldown(submittedEmail, OTP_RESEND_COOLDOWN_SECONDS);
      setCode('');
      setNoticeKey('login.code_resent_notice');
      setResendSeconds(OTP_RESEND_COOLDOWN_SECONDS);
      codeInputRef.current?.focus();
    } catch (err) {
      applyOtpError(err, 'errors.otp_send_failed');
    } finally {
      setResending(false);
    }
  };

  const handleChangeEmail = () => {
    shouldFocusEmailRef.current = true;
    setStep(LOGIN_STEP.EMAIL);
    setCode('');
    setCodeErrorKey(null);
    setSubmitErrorKey(null);
    setSubmitErrorRetrySeconds(null);
    setCooldownEmail(null);
    setNoticeKey(null);
    setEmail(submittedEmail || email);
  };

  const handleCodeChange = (raw: string) => {
    setCode(normalizeOtpDigits(raw));
    setCodeErrorKey(null);
    setSubmitErrorKey(null);
    setSubmitErrorRetrySeconds(null);
  };

  const handleCodePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text');
    const digits = normalizeOtpDigits(pasted);
    if (digits.length > 0) {
      event.preventDefault();
      setCode(digits);
      setCodeErrorKey(null);
      setSubmitErrorKey(null);
      setSubmitErrorRetrySeconds(null);
    }
  };

  const submitErrorMessage = renderSubmitError();
  const hasCodeError = Boolean(codeErrorKey || submitErrorMessage);
  const activeSlotIndex = Math.min(code.length, OTP_LENGTH - 1);

  return (
    <div className="grid min-h-dvh grid-cols-1 bg-surface text-text lg:grid-cols-[1.06fr_1fr]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-[10px] focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-on-accent"
      >
        {t('app.skip_to_content')}
      </a>

      {/* Left 51%: Obsidian Atelier Architectural Showcase (Desktop) */}
      <aside className="brand-showcase-panel relative hidden flex-col justify-between overflow-hidden p-10 lg:flex xl:p-14">
        <div className="flex items-center">
          <Link
            to="/"
            className="inline-flex min-h-11 items-center gap-3 rounded-[10px] pr-2 transition-opacity duration-150 hover:opacity-85"
          >
            <BrandMark size="md" />
            <span className="text-[15px] font-semibold tracking-[-0.02em]">{t('app.name')}</span>
          </Link>
        </div>

        <div className="my-auto flex max-w-[34rem] flex-col gap-7 py-10">
          <div className="flex flex-col gap-3.5">
            <p className="font-display text-[44px] leading-[1.08] font-normal tracking-[-0.015em] xl:text-[52px]">
              {t('login.hero_title')}
            </p>
            <p className="brand-showcase-muted max-w-[44ch] text-[15px] leading-relaxed">
              {t('login.hero_subtitle')}
            </p>
          </div>

          {/* Obsidian Atelier Multi-Agent Orchestration Card */}
          <div className="brand-showcase-card rounded-2xl p-5">
            <div className="flex items-center justify-between gap-2 pb-3.5">
              <span className="brand-showcase-muted inline-flex items-center gap-2 font-code text-[11px] font-semibold tracking-[0.06em] uppercase">
                <Sparkles className="size-3.5 text-accent-text" aria-hidden="true" />
                {t('login.hero_badge')}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success-tint px-2.5 py-0.5 font-code text-[11px] font-semibold text-success tabular-nums">
                <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                {AGENT_REGISTRY.length}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {SHOWCASE_AGENTS.map((agent) => (
                <div
                  key={agent.key}
                  className="brand-showcase-pill flex items-center justify-between gap-2 rounded-xl px-3 py-2.5"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className={cn('size-2 shrink-0 rounded-full', agent.dotClass)} aria-hidden="true" />
                    <span className="font-code text-[10.5px] font-semibold tracking-[0.04em] opacity-75">
                      {agent.code}
                    </span>
                    <span className="truncate text-[13px] font-medium">
                      {t(`agents.${agent.key}.name` as TranslationKey)}
                    </span>
                  </span>
                  <span className="brand-showcase-subtle shrink-0 font-code text-[11px]">
                    {t(agent.statusKey)}
                  </span>
                </div>
              ))}
            </div>

            <div className="brand-showcase-divider brand-showcase-muted mt-4 flex items-center justify-between gap-2 border-t pt-3 font-code text-[11px]">
              <span>{t('login.hero_sla')}</span>
              <ShieldCheck className="size-3.5 shrink-0 text-success" aria-hidden="true" />
            </div>
          </div>
        </div>

        <div className="brand-showcase-subtle flex items-center justify-between gap-3 text-xs">
          <span>
            {t('nav.guest_home')} · {t('nav.audit_board')}
          </span>
          <span className="font-code">
            {t('roles.guest')} · {t('roles.auditor')}
          </span>
        </div>
      </aside>

      {/* Right 49%: Clean Sign-In Workspace (Obsidian Atelier Dark / Atelier Alabaster Light) */}
      <div className="flex min-h-dvh flex-col bg-surface">
        <header className="flex h-16 items-center justify-between gap-3 px-5 sm:px-8">
          <Link
            to="/"
            className="flex min-h-11 min-w-0 items-center gap-2.5 rounded-[10px] transition-opacity duration-150 hover:opacity-85 lg:invisible"
          >
            <BrandMark size="sm" />
            <span className="truncate text-[15px] font-semibold tracking-[-0.02em] text-text">
              {t('app.name')}
            </span>
          </Link>
          <ShellPreferences />
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className="flex flex-1 flex-col items-center justify-center px-5 py-8 outline-none sm:px-8"
        >
          <section
            aria-labelledby="login-heading"
            className="w-full max-w-[420px] rounded-2xl border border-border bg-surface-raised p-7 shadow-raised sm:p-9"
          >
            <div className="flex flex-col items-center text-center">
              <BrandMark size="lg" />
              <h1
                id="login-heading"
                className="font-display mt-5 text-[34px] leading-[1.08] font-normal tracking-[-0.015em] text-text"
              >
                {t('login.title')}
              </h1>
              <p className="mt-2 max-w-[34ch] text-[14px] leading-relaxed text-text-muted">
                {t('login.subtitle')}
              </p>
            </div>

            {step === LOGIN_STEP.EMAIL ? (
              <form noValidate onSubmit={handleRequestCode} className="mt-7 flex flex-col gap-4">
                {submitErrorMessage && (
                  <div
                    role="alert"
                    className="rounded-[10px] border border-changed/40 bg-changed-tint px-3.5 py-2.5 text-[13px] leading-relaxed text-changed-text"
                  >
                    {submitErrorMessage}
                  </div>
                )}

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="login-email" className="text-[13px] font-semibold text-text">
                    {t('login.email_label')}
                  </label>
                  <div className="relative flex items-center">
                    <Mail
                      aria-hidden="true"
                      className="pointer-events-none absolute left-3.5 size-4 text-text-subtle"
                    />
                    <input
                      ref={emailInputRef}
                      id="login-email"
                      name="email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      required
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        setEmailErrorKey(null);
                        setSubmitErrorKey(null);
                        setSubmitErrorRetrySeconds(null);
                        setCooldownEmail(null);
                      }}
                      placeholder={t('login.email_placeholder')}
                      aria-invalid={emailErrorKey ? true : undefined}
                      aria-describedby={emailErrorKey ? 'login-email-error' : undefined}
                      className={cn(
                        'min-h-12 w-full rounded-[10px] border bg-surface-sunken py-2.5 pr-3.5 pl-10 text-[15px] text-text transition-[border-color,background-color] duration-150',
                        'placeholder:text-text-subtle focus:border-accent focus:bg-board-high focus:outline-none',
                        emailErrorKey ? 'border-changed' : 'border-border-strong',
                      )}
                    />
                  </div>
                  {emailErrorKey && (
                    <p id="login-email-error" role="alert" className="text-xs font-medium text-changed-text">
                      {t(emailErrorKey)}
                    </p>
                  )}
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  disabled={submitting || emailSendBlocked}
                  className="mt-1 min-h-12 w-full rounded-[10px]"
                >
                  <span>
                    {submitting
                      ? t('login.sending_code')
                      : emailSendBlocked
                        ? t('login.send_code_in', { seconds: submitErrorRetrySeconds })
                        : t('login.send_code')}
                  </span>
                  {!submitting && !emailSendBlocked && <ArrowRight className="size-4" aria-hidden="true" />}
                </Button>

                {isLocalEmailCooldown && (
                  <button
                    type="button"
                    onClick={handleContinueToExistingCode}
                    className="inline-flex min-h-11 w-full cursor-pointer items-center justify-center rounded-[10px] text-sm font-semibold text-accent-text transition-opacity hover:opacity-80"
                  >
                    {t('login.already_have_code')}
                  </button>
                )}
              </form>
            ) : (
              <div className="mt-7 flex flex-col gap-4">
                {noticeKey && (
                  <div
                    role="status"
                    className="flex items-start gap-2.5 rounded-[10px] border border-success/30 bg-success-tint px-3.5 py-2.5 text-[13px] leading-relaxed text-success"
                  >
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <span>{t(noticeKey, { email: submittedEmail })}</span>
                  </div>
                )}

                {submitErrorMessage && (
                  <div
                    role="alert"
                    className="rounded-[10px] border border-changed/40 bg-changed-tint px-3.5 py-2.5 text-[13px] leading-relaxed text-changed-text"
                  >
                    {submitErrorMessage}
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 rounded-[10px] border border-border bg-surface-sunken px-3.5 py-1 text-[13px]">
                  <span className="flex min-w-0 items-center gap-2 font-medium text-text">
                    <Mail className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
                    <span className="truncate font-code text-xs">{submittedEmail}</span>
                  </span>
                  <button
                    type="button"
                    onClick={handleChangeEmail}
                    className="inline-flex min-h-11 shrink-0 cursor-pointer items-center px-1.5 text-xs font-semibold text-accent-text hover:underline"
                  >
                    {t('login.change_email')}
                  </button>
                </div>

                <form noValidate onSubmit={handleVerifyCode} className="flex flex-col gap-4">
                  <div className="flex flex-col gap-2">
                    <label htmlFor="login-otp-code" className="text-[13px] font-semibold text-text">
                      {t('login.code_label')}
                    </label>

                    <div className="relative">
                      <input
                        ref={codeInputRef}
                        id="login-otp-code"
                        name="code"
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        autoComplete="one-time-code"
                        maxLength={OTP_LENGTH}
                        value={code}
                        onChange={(e) => handleCodeChange(e.target.value)}
                        onPaste={handleCodePaste}
                        onFocus={() => setCodeFocused(true)}
                        onBlur={() => setCodeFocused(false)}
                        aria-invalid={hasCodeError ? true : undefined}
                        aria-describedby={codeErrorKey ? 'login-otp-error' : 'login-otp-hint'}
                        className="absolute inset-0 z-10 h-full w-full cursor-text opacity-0"
                      />

                      <div aria-hidden="true" className="grid grid-cols-6 gap-2">
                        {OTP_SLOT_INDICES.map((slotIndex) => {
                          const digit = code[slotIndex] ?? '';
                          const isActive = codeFocused && slotIndex === activeSlotIndex;
                          const isFilled = digit !== '';
                          return (
                            <span
                              key={slotIndex}
                              className={cn(
                                'flex h-[52px] items-center justify-center rounded-[10px] border font-code text-xl font-semibold tabular-nums transition-[border-color,background-color,color] duration-150',
                                hasCodeError
                                  ? 'border-changed bg-changed-tint text-changed-text'
                                  : isActive
                                    ? 'border-accent bg-board-high text-text'
                                    : isFilled
                                      ? 'border-border-strong bg-surface-raised text-text'
                                      : 'border-border bg-surface-sunken text-text-subtle',
                              )}
                            >
                              {digit || '·'}
                            </span>
                          );
                        })}
                      </div>
                    </div>

                    {codeErrorKey ? (
                      <p id="login-otp-error" role="alert" className="text-xs font-medium text-changed-text">
                        {t(codeErrorKey)}
                      </p>
                    ) : (
                      <p id="login-otp-hint" className="text-xs leading-relaxed text-text-muted">
                        {t('login.code_hint')}
                      </p>
                    )}
                  </div>

                  <Button
                    type="submit"
                    variant="primary"
                    disabled={submitting}
                    className="mt-1 min-h-12 w-full rounded-[10px]"
                  >
                    {submitting ? t('login.verifying_code') : t('login.verify_code')}
                  </Button>

                  <button
                    type="button"
                    onClick={() => void handleResendCode()}
                    disabled={resending || submitting || resendSeconds > 0}
                    className="inline-flex min-h-11 w-full cursor-pointer items-center justify-center rounded-[10px] text-sm font-medium text-accent-text transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:text-text-muted disabled:opacity-60"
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
          </section>
        </main>

        <footer className="px-5 pb-6 text-center text-xs text-text-subtle sm:px-8">
          {t('roles.guest')} · {t('roles.auditor')}
        </footer>
      </div>
    </div>
  );
}
