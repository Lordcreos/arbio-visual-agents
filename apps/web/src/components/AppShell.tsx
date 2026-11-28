import { Link, Outlet, useNavigate } from 'react-router';
import { ROLE_HOME, type Role } from '@arbio/contracts';
import { useAuth } from '../auth/AuthProvider';
import { useI18n } from '../i18n';
import { ShellPreferences } from './ShellPreferences';

const ROLE_LABEL_KEYS: Readonly<Record<Role, 'roles.guest' | 'roles.auditor' | 'roles.admin'>> = {
  guest: 'roles.guest',
  auditor: 'roles.auditor',
  admin: 'roles.admin',
};

export function AppShell() {
  const { me, signOut } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();

  const handleSignOut = async () => {
    await signOut();
    await navigate('/login', { replace: true });
  };

  const homePath = me ? ROLE_HOME[me.role] : '/login';
  const navLabelKey = me?.role === 'guest' ? 'nav.guest_home' : 'nav.audit_board';

  return (
    <div className="flex min-h-dvh flex-col bg-surface text-text">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-bold focus:text-on-accent"
      >
        {t('app.skip_to_content')}
      </a>

      <header className="border-b border-border bg-surface-raised">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-4">
            <Link
              to={homePath}
              className="inline-flex min-h-11 items-center font-board text-xl font-bold tracking-wide text-text uppercase"
            >
              {t('app.name')}
            </Link>

            {me && (
              <nav aria-label={t('nav.primary_label')}>
                <Link
                  to={homePath}
                  className="inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium text-text-muted hover:bg-surface-sunken hover:text-text"
                >
                  {t(navLabelKey)}
                </Link>
              </nav>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {me && (
              <span className="text-xs text-text-muted">
                {t('app.signed_in_as', {
                  name: me.displayName,
                  role: t(ROLE_LABEL_KEYS[me.role]),
                })}
              </span>
            )}

            <ShellPreferences />

            {me && (
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border-strong bg-surface-raised px-4 py-2 text-sm font-bold text-text hover:bg-surface-sunken"
              >
                {t('app.sign_out')}
              </button>
            )}
          </div>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-6xl flex-1 px-4 py-8"
      >
        <Outlet />
      </main>
    </div>
  );
}
