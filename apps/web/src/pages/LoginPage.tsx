import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { ROLE_HOME } from '@arbio/contracts';
import { AuthSignInError, useAuth } from '../auth/AuthProvider';
import { ShellPreferences } from '../components/ShellPreferences';
import { useI18n } from '../i18n';

export function LoginPage() {
  const { signIn, errorKey: authErrorKey } = useAuth();
  const { t, tDynamic } = useI18n();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitErrorKey, setSubmitErrorKey] = useState<string | null>(null);

  const visibleErrorKey = submitErrorKey ?? authErrorKey;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    if (!email.trim() || !password) {
      setSubmitErrorKey('errors.invalid_credentials');
      return;
    }

    setSubmitting(true);
    setSubmitErrorKey(null);
    try {
      const profile = await signIn(email, password);
      await navigate(ROLE_HOME[profile.role], { replace: true });
    } catch (err) {
      if (err instanceof AuthSignInError) {
        setSubmitErrorKey(err.messageKey);
      } else {
        setSubmitErrorKey('errors.auth_failed');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-bg text-text">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-accent-text"
      >
        {t('app.skip_to_content')}
      </a>

      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <span className="text-base font-semibold text-text">{t('app.name')}</span>
          <ShellPreferences />
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="flex flex-1 items-center justify-center p-4"
      >
        <section className="w-full max-w-md rounded-lg border border-border bg-surface p-6">
          <h1 className="text-xl font-semibold text-text">{t('login.title')}</h1>
          <p className="mt-1 text-sm text-text-muted">{t('login.subtitle')}</p>

          {visibleErrorKey && (
            <div
              role="alert"
              id="login-error"
              className="mt-4 rounded-md border border-status-error bg-status-error-bg px-3 py-2 text-sm text-status-error"
            >
              {tDynamic(visibleErrorKey)}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4" noValidate>
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="login-email"
                className="text-sm font-medium text-text"
              >
                {t('login.email_label')}
              </label>
              <input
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
                className="min-h-11 rounded-md border border-border bg-surface px-3 py-2 text-sm text-text placeholder:text-text-muted"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="login-password"
                className="text-sm font-medium text-text"
              >
                {t('login.password_label')}
              </label>
              <input
                id="login-password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t('login.password_placeholder')}
                aria-invalid={visibleErrorKey ? true : undefined}
                aria-describedby={visibleErrorKey ? 'login-error' : undefined}
                className="min-h-11 rounded-md border border-border bg-surface px-3 py-2 text-sm text-text placeholder:text-text-muted"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="mt-2 inline-flex min-h-11 w-full items-center justify-center rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-text hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? t('login.submitting') : t('login.submit')}
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
