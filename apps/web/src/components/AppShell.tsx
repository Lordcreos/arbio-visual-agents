import { useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { ROLE_HOME, type Role } from '@arbio/contracts';
import { useAuth } from '../auth/AuthProvider';
import { useI18n } from '../i18n';
import { cn } from '../lib/cn';
import { ShellPreferences } from './ShellPreferences';

const ROLE_LABEL_KEYS: Readonly<Record<Role, 'roles.guest' | 'roles.auditor' | 'roles.admin'>> = {
  guest: 'roles.guest',
  auditor: 'roles.auditor',
  admin: 'roles.admin',
};

function initialsFromName(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  if (!first) return '·';
  if (parts.length === 1) return first.slice(0, 2).toUpperCase();
  const last = parts[parts.length - 1] ?? first;
  return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
}

function BrandMonogram() {
  return (
    <span
      aria-hidden="true"
      className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-board-border bg-board text-signal"
    >
      <svg viewBox="0 0 20 20" fill="none" className="size-4">
        <path
          d="M10 3L16 16.5H13.3L12.1 13.5H7.9L6.7 16.5H4L10 3ZM10 7.2L8.6 11.2H11.4L10 7.2Z"
          fill="currentColor"
        />
      </svg>
    </span>
  );
}

export function AppShell() {
  const { me, signOut } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);

  // Compact phone menu: closes on navigation, Escape and outside clicks.
  useEffect(() => setMenuOpen(false), [location.pathname]);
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

  const handleSignOut = async () => {
    await signOut();
    await navigate('/login', { replace: true });
  };

  const homePath = me ? ROLE_HOME[me.role] : '/login';
  const navLabelKey = me?.role === 'guest' ? 'nav.guest_home' : 'nav.audit_board';
  const isAuditBoard = location.pathname === '/audit';
  const containerWidthClass = isAuditBoard ? 'max-w-[1560px]' : 'max-w-[1200px]';

  return (
    <div className="flex min-h-dvh flex-col bg-surface text-text">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-bold focus:text-on-accent"
      >
        {t('app.skip_to_content')}
      </a>

      <header className="sticky top-0 z-30 border-b border-border bg-surface-raised">
        <div
          className={cn(
            'mx-auto flex min-h-[60px] w-full items-center justify-between gap-3 px-4 py-1.5 sm:px-6',
            containerWidthClass,
          )}
        >
          <div className="flex min-w-0 items-center gap-3">
            <Link
              to={homePath}
              className="inline-flex min-h-11 min-w-0 items-center gap-2.5 rounded-sm font-board text-lg font-bold tracking-[0.06em] text-text uppercase transition-colors duration-150 hover:text-text-muted sm:text-xl"
            >
              <BrandMonogram />
              <span className="truncate">{t('app.name')}</span>
            </Link>

            {me && (
              <>
                <span aria-hidden="true" className="hidden h-5 w-px shrink-0 bg-border sm:block" />
                <nav aria-label={t('nav.primary_label')} className="hidden sm:block">
                  <Link
                    to={homePath}
                    className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border bg-surface-sunken/70 px-3 font-board text-sm font-bold tracking-[0.08em] text-text uppercase transition-colors duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken"
                  >
                    <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
                    {t(navLabelKey)}
                  </Link>
                </nav>
              </>
            )}
          </div>

          <button
            ref={menuButtonRef}
            type="button"
            aria-expanded={menuOpen}
            aria-controls="app-shell-menu"
            aria-label={t(menuOpen ? 'app.menu_close' : 'app.menu_open')}
            onClick={() => setMenuOpen((open) => !open)}
            className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md border border-border-strong bg-surface-raised px-3 text-sm font-bold text-text transition-[background-color,transform] duration-150 ease-standard hover:bg-surface-sunken active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 sm:hidden"
          >
            {menuOpen ? (
              <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="size-4">
                <path
                  d="M3.5 3.5l9 9M12.5 3.5l-9 9"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <span aria-hidden="true" className="flex w-4 flex-col gap-[3px]">
                <span className="h-0.5 rounded-full bg-current" />
                <span className="h-0.5 rounded-full bg-current" />
                <span className="h-0.5 rounded-full bg-current" />
              </span>
            )}
            {t('app.menu')}
          </button>

          <div
            ref={menuRef}
            id="app-shell-menu"
            className={cn(
              menuOpen ? 'flex' : 'hidden',
              'absolute inset-x-0 top-full z-40 flex-col items-stretch gap-3 border-b border-border bg-surface-raised px-4 py-4 shadow-raised',
              'sm:static sm:z-auto sm:flex sm:flex-row sm:items-center sm:gap-2.5 sm:border-0 sm:bg-transparent sm:p-0 sm:shadow-none',
            )}
          >
            {me && (
              <Link
                to={homePath}
                className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border bg-surface-sunken px-3 font-board text-sm font-bold tracking-[0.08em] text-text uppercase sm:hidden"
              >
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
                {t(navLabelKey)}
              </Link>
            )}

            <ShellPreferences />

            {me && (
              <>
                <span aria-hidden="true" className="hidden h-5 w-px shrink-0 bg-border sm:block" />

                <div
                  aria-label={t('app.signed_in_as', {
                    name: me.displayName,
                    role: t(ROLE_LABEL_KEYS[me.role]),
                  })}
                  className="flex items-center gap-2.5 rounded-md border border-border bg-surface-sunken/70 px-2.5 py-1.5 sm:border-0 sm:bg-transparent sm:p-0"
                >
                  <span
                    aria-hidden="true"
                    className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-border-strong bg-surface-sunken font-code text-xs font-semibold text-text"
                  >
                    {initialsFromName(me.displayName)}
                  </span>
                  <div className="flex min-w-0 flex-col leading-tight sm:hidden lg:flex">
                    <span className="truncate text-xs font-bold text-text">{me.displayName}</span>
                    <span className="truncate font-code text-[11px] font-semibold tracking-wider text-text-muted uppercase">
                      {t(ROLE_LABEL_KEYS[me.role])}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleSignOut}
                  className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-border-strong bg-surface-raised px-3.5 py-2 text-sm font-bold text-text transition-[background-color,border-color,transform] duration-150 ease-standard hover:border-text/45 hover:bg-surface-sunken active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100"
                >
                  <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="size-4 shrink-0">
                    <path
                      d="M6.5 2.5h-3a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3M10.5 11.5L14 8l-3.5-3.5M14 8H6"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  {t('app.sign_out')}
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className={cn('mx-auto w-full flex-1 px-4 py-4 outline-none sm:px-6 sm:py-7', containerWidthClass)}
      >
        <Outlet />
      </main>
    </div>
  );
}
