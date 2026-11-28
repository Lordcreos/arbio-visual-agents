import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
} from 'react';
import { useNavigate } from 'react-router';
import { AGENTS, ROLE_HOME } from '@arbio/contracts';
import { AuthOtpError, useAuth } from '../auth/AuthProvider';
import { ShellPreferences } from '../components/ShellPreferences';
import { Button } from '../components/ui/Button';
import { CasePass, CodeStrip, PassHead, PassSegment, Perforation } from '../components/ui/CasePass';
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

const SHOWCASE_AGENTS = [
  {
    agent: AGENTS.concierge,
    barClass: 'bg-agent-concierge',
    codeClass: 'text-agent-concierge',
  },
  {
    agent: AGENTS.operations,
    barClass: 'bg-agent-operations',
    codeClass: 'text-agent-operations',
  },
  {
    agent: AGENTS.compensation,
    barClass: 'bg-agent-compensation',
    codeClass: 'text-agent-compensation',
  },
  {
    agent: AGENTS.verifier,
    barClass: 'bg-agent-verifier',
    codeClass: 'text-agent-verifier',
  },
] as const;

const OTP_SLOT_INDICES = [0, 1, 2, 3, 4, 5] as const;

export function normalizeOtpDigits(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, OTP_LENGTH);
}

function BrandMonogram({ size = 'md' }: { readonly size?: 'sm' | 'md' }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex shrink-0 items-center justify-center rounded-sm border border-board-border bg-board-raised text-signal',
        size === 'md' ? 'size-9' : 'size-8 bg-board',
      )}
    >
      <svg viewBox="0 0 20 20" fill="none" className={size === 'md' ? 'size-5' : 'size-4'}>
        <path
          d="M10 3L16 16.5H13.3L12.1 13.5H7.9L6.7 16.5H4L10 3ZM10 7.2L8.6 11.2H11.4L10 7.2Z"
          fill="currentColor"
        />
      </svg>
    </span>
  );
}

function MailIcon({ className }: { readonly className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className={cn('size-4 shrink-0', className)}>
      <rect x="2" y="3.5" width="12" height="9" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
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
    <div className="flex min-h-dvh flex-col bg-surface text-text lg:flex-row">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-bold focus:text-on-accent"
      >
        {t('app.skip_to_content')}
      </a>

      {/* Left architectural Gate Board showcase (desktop) */}
      <aside
        aria-label={t('app.name')}
        className="relative hidden flex-col justify-between overflow-hidden border-r border-board-border bg-board p-10 text-board-text lg:flex lg:w-[46%] xl:w-[48%] xl:p-12"
      >
        <div aria-hidden="true" className="board-dot-grid pointer-events-none absolute inset-0 opacity-45" />

        {/* Top Brand Lockup & Live Operational Principle Badge */}
        <div className="relative z-10 flex items-center justify-between gap-4 border-b border-board-border/80 pb-6">
          <div className="flex items-center gap-3">
            <BrandMonogram size="md" />
            <div className="flex flex-col">
              <span className="font-board text-xl font-bold tracking-[0.14em] text-signal uppercase">
                {t('app.name')}
              </span>
              <span className="font-code text-[11px] tracking-wider text-board-text-muted uppercase">
                {t('nav.guest_home')} · {t('nav.audit_board')}
              </span>
            </div>
          </div>

          <span className="inline-flex shrink-0 items-center gap-2 rounded-sm border border-board-border bg-board-raised px-2.5 py-1 font-code text-[11px] font-semibold tracking-wider text-signal uppercase">
            <span aria-hidden="true" className="size-2 rounded-full bg-signal" />
            {t('audit.board.subtitle')}
          </span>
        </div>

        {/* Center 4-Agent Identity Preview Strip & Honest-State Principle */}
        <div className="relative z-10 my-8 flex flex-col gap-5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-board text-sm font-bold tracking-[0.14em] text-board-text-muted uppercase">
              {t('audit.board.agents_heading')}
            </span>
            <span className="font-code text-xs font-semibold text-signal tabular-nums">04</span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {SHOWCASE_AGENTS.map(({ agent, barClass, codeClass }) => (
              <div
                key={agent.id}
                className="flex flex-col gap-2 rounded-md border border-board-border bg-board-raised p-4"
              >
                <div className="flex items-center gap-2">
                  <span aria-hidden="true" className={cn('h-3.5 w-1.5 shrink-0 rounded-[2px]', barClass)} />
                  <span className={cn('font-code text-xs font-semibold tracking-wider', codeClass)}>
                    {tDynamic(`audit.agent_code.${agent.id}`)}
                  </span>
                  <span className="truncate font-board text-sm font-bold tracking-[0.08em] text-board-text uppercase">
                    {tDynamic(agent.labelKey)}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-board-text-muted">
                  {tDynamic(agent.roleKey)}
                </p>
              </div>
            ))}
          </div>

          <div className="flex flex-col gap-2.5 rounded-md border border-board-border bg-board-raised/85 p-4">
            <p className="text-sm font-medium text-board-text">{t('audit.case.verifier_note')}</p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-board-border/80 pt-2.5 font-code text-[11px] text-board-text-muted">
              <span>{t('audit.tracks.repair_rule')}</span>
              <span aria-hidden="true" className="text-board-border">
                /
              </span>
              <span>{t('audit.tracks.compensation_rule')}</span>
            </div>
          </div>
        </div>

        {/* Bottom Gate Strip */}
        <div className="relative z-10 flex items-center justify-between gap-4 border-t border-board-border/80 pt-5 font-code text-[11px] tracking-wider text-board-text-muted uppercase">
          <span>{t('audit.tracks.heading')}</span>
          <span className="text-signal">
            {t('roles.guest')} · {t('roles.auditor')}
          </span>
        </div>
      </aside>

      {/* Right Panel: Travel-Document Login Pass */}
      <div className="flex flex-1 flex-col justify-between bg-surface p-4 sm:p-6 lg:p-10">
        <header className="relative mx-auto flex w-full max-w-[480px] items-center justify-between gap-3 pb-4">
          <div className="flex min-w-0 items-center gap-2.5 lg:hidden">
            <BrandMonogram size="sm" />
            <span className="truncate font-board text-lg font-bold tracking-[0.06em] text-text uppercase">
              {t('app.name')}
            </span>
          </div>

          <span className="hidden items-center gap-2 rounded-sm border border-border bg-surface-sunken px-2.5 py-1 font-board text-xs font-bold tracking-[0.12em] text-text-muted uppercase lg:inline-flex">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
            {t('guest.pass.title')}
          </span>

          <button
            ref={menuButtonRef}
            type="button"
            aria-expanded={menuOpen}
            aria-controls="login-shell-menu"
            aria-label={t(menuOpen ? 'app.menu_close' : 'app.menu_open')}
            onClick={() => setMenuOpen((open) => !open)}
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-md border border-border-strong bg-surface-raised px-3 text-sm font-bold text-text hover:bg-surface-sunken sm:hidden"
          >
            <span aria-hidden="true" className="flex w-4 flex-col gap-[3px]">
              <span className="h-0.5 rounded-full bg-current" />
              <span className="h-0.5 rounded-full bg-current" />
              <span className="h-0.5 rounded-full bg-current" />
            </span>
            {t('app.menu')}
          </button>

          <div
            ref={menuRef}
            id="login-shell-menu"
            className={cn(
              menuOpen ? 'flex' : 'hidden',
              'absolute inset-x-0 top-full z-40 rounded-md border border-border bg-surface-raised p-3 shadow-raised',
              'sm:static sm:z-auto sm:flex sm:border-0 sm:bg-transparent sm:p-0 sm:shadow-none',
            )}
          >
            <ShellPreferences />
          </div>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className="my-auto flex w-full flex-col items-center py-4 outline-none"
        >
          <CasePass label={t('login.title')} className="w-full max-w-[480px]">
            <PassHead
              title={t('app.name')}
              meta={step === LOGIN_STEP.EMAIL ? '01 / 02' : '02 / 02'}
            />

            <PassSegment className="flex flex-col gap-4 pt-5">
              <div>
                <h1 className="font-board text-[32px] leading-[1.04] font-bold tracking-[0.03em] text-text uppercase sm:text-[38px]">
                  {t('login.title')}
                </h1>
                <p className="mt-1.5 text-sm leading-relaxed text-text-muted">{t('login.subtitle')}</p>
              </div>

              {step === LOGIN_STEP.CODE && statusNoticeKey && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-start gap-2.5 rounded-md border border-border bg-surface-sunken px-3.5 py-2.5 text-sm leading-snug text-text"
                >
                  <MailIcon className="mt-0.5 text-text-muted" />
                  <span>{t(statusNoticeKey, { email: submittedEmail })}</span>
                </div>
              )}

              {visibleErrorText && (
                <div
                  role="alert"
                  id="login-error"
                  className="rounded-md bg-blocked px-3.5 py-2.5 text-sm font-medium text-on-blocked"
                >
                  {visibleErrorText}
                </div>
              )}

              {step === LOGIN_STEP.EMAIL ? (
                <form
                  onSubmit={handleRequestCode}
                  className="mt-1 flex flex-col gap-4"
                  noValidate
                >
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="login-email"
                      className="text-xs font-bold tracking-[0.08em] text-text-muted uppercase"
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
                        className="min-h-12 w-full rounded-md border-[1.5px] border-border-strong bg-surface-raised py-2.5 pr-3.5 pl-10 font-code text-base text-text transition-colors duration-150 ease-standard placeholder:font-ui placeholder:text-text-subtle hover:border-text/45"
                      />
                    </div>
                  </div>

                  <Button
                    type="submit"
                    disabled={submitting || isEmailCooldownActive}
                    className="mt-1 w-full font-board text-lg tracking-[0.06em] uppercase"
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
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold tracking-[0.08em] text-text-muted uppercase">
                      {t('login.email_label')}
                    </span>
                    <button
                      type="button"
                      onClick={handleChangeEmail}
                      disabled={submitting}
                      className="inline-flex min-h-11 cursor-pointer items-center rounded-sm px-2 text-xs font-bold text-text underline underline-offset-4 transition-colors duration-150 hover:text-text-muted disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {t('login.change_email')}
                    </button>
                  </div>
                  <div className="flex items-center gap-2.5 rounded-md border border-border bg-surface-sunken px-3.5 py-2.5">
                    <MailIcon className="text-text-muted" />
                    <span className="min-w-0 truncate font-code text-sm font-semibold text-text">
                      {submittedEmail}
                    </span>
                  </div>
                </div>
              )}
            </PassSegment>

            <Perforation />

            {step === LOGIN_STEP.CODE && (
              <PassSegment className="pt-2 pb-5">
                <form
                  onSubmit={handleVerifyCode}
                  className="flex flex-col gap-4"
                  noValidate
                >
                  <div className="flex flex-col gap-2">
                    <label
                      htmlFor="login-otp"
                      className="text-xs font-bold tracking-[0.08em] text-text-muted uppercase"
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

                      <div aria-hidden="true" className="grid grid-cols-6 gap-2 sm:gap-2.5">
                        {OTP_SLOT_INDICES.map((slotIndex) => {
                          const digit = code[slotIndex] ?? '';
                          const isActive = codeFocused && slotIndex === activeSlotIndex;
                          const isFilled = digit !== '';
                          return (
                            <span
                              key={slotIndex}
                              className={cn(
                                'flex h-14 items-center justify-center rounded-md border-[1.5px] font-code text-xl font-bold tabular-nums transition-colors duration-150 ease-standard',
                                isActive
                                  ? 'border-focus bg-surface-raised text-text ring-2 ring-focus/35'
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

                    <p id="login-otp-hint" className="text-xs leading-relaxed text-text-muted">
                      {t('login.code_hint')}
                    </p>
                  </div>

                  <Button
                    type="submit"
                    disabled={submitting}
                    className="w-full font-board text-lg tracking-[0.06em] uppercase"
                  >
                    {submitting ? t('login.verifying_code') : t('login.verify_code')}
                  </Button>

                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleResendCode}
                    disabled={resending || submitting || resendSeconds > 0}
                    className="w-full font-code text-xs font-semibold tracking-wide tabular-nums"
                  >
                    {resending
                      ? t('login.sending_code')
                      : resendSeconds > 0
                        ? t('login.resend_in', { seconds: resendSeconds })
                        : t('login.resend')}
                  </Button>
                </form>
              </PassSegment>
            )}

            <div className="flex items-center justify-between gap-4 border-t border-border bg-surface-sunken/70 px-5 py-3.5">
              <CodeStrip
                value={submittedEmail || 'ARBIO-GATE-PASS-01'}
                className="h-7 max-w-[220px] flex-1 opacity-85"
              />
              <span className="shrink-0 font-code text-[11px] font-semibold tracking-wider text-text-muted uppercase">
                {t('roles.guest')} · {t('roles.auditor')}
              </span>
            </div>
          </CasePass>
        </main>

        <footer className="mx-auto flex w-full max-w-[480px] flex-wrap items-start justify-between gap-x-3 gap-y-1 pt-4 font-code text-[11px] leading-[1.45] text-text-subtle">
          <span className="min-w-0 flex-1 basis-[16rem] text-pretty">{t('audit.case.verifier_note')}</span>
          <span className="shrink-0 uppercase">{t('audit.tracks.heading')}</span>
        </footer>
      </div>
    </div>
  );
}
