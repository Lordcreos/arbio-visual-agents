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

export function BrandMark() {
  return (
    <span
      aria-hidden="true"
      className="flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-accent text-on-accent shadow-xs ring-1 ring-inset ring-on-accent/15"
    >
      <svg viewBox="0 0 32 32" fill="none" className="size-5">
        <path
          d="M8.5 23.5V15.5C8.5 11.358 11.858 8 16 8C20.142 8 23.5 11.358 23.5 15.5V23.5"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <path
          d="M12.75 23.5V16.75C12.75 14.955 14.205 13.5 16 13.5C17.795 13.5 19.25 14.955 19.25 16.75V23.5"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeOpacity="0.72"
        />
        <circle cx="16" cy="18.75" r="1.8" fill="currentColor" />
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

  return (
    <div className="flex min-h-dvh flex-col bg-surface text-text">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-xl focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-on-accent"
      >
        {t('app.skip_to_content')}
      </a>

      <header className="apple-glass sticky top-0 z-30 border-b border-border/80">
        <div className="mx-auto flex h-14 w-full max-w-[1600px] items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3.5">
            <Link
              to={homePath}
              className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-lg text-[17px] font-semibold tracking-[-0.025em] text-text transition-opacity duration-150 hover:opacity-75"
            >
              <BrandMark />
              <span className="truncate">{t('app.name')}</span>
            </Link>

            {me && (
              <>
                <span aria-hidden="true" className="hidden h-4 w-px shrink-0 bg-border sm:block" />
                <nav aria-label={t('nav.primary_label')} className="hidden sm:block">
                  <Link
                    to={homePath}
                    className="inline-flex min-h-9 items-center gap-2 rounded-full bg-surface-sunken/85 px-3.5 text-sm font-medium tracking-[-0.01em] text-text transition-colors duration-150 ease-standard hover:bg-surface-sunken"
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
            className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full border border-border bg-surface-raised/90 px-3.5 text-sm font-medium text-text transition-[background-color,transform] duration-150 ease-standard hover:bg-surface-sunken active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 sm:hidden"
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
                className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-surface-sunken px-3.5 text-sm font-medium text-text sm:hidden"
              >
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
                {t(navLabelKey)}
              </Link>
            )}

            <ShellPreferences />

            {me && (
              <>
                <span aria-hidden="true" className="hidden h-4 w-px shrink-0 bg-border sm:block" />

                <div
                  aria-label={t('app.signed_in_as', {
                    name: me.displayName,
                    role: t(ROLE_LABEL_KEYS[me.role]),
                  })}
                  className="flex items-center gap-2.5 rounded-xl bg-surface-sunken/70 px-3 py-2 sm:bg-transparent sm:p-0"
                >
                  <span
                    aria-hidden="true"
                    className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-surface-sunken text-xs font-semibold text-text"
                  >
                    {initialsFromName(me.displayName)}
                  </span>
                  <div className="flex min-w-0 flex-col leading-tight sm:hidden lg:flex">
                    <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-text">
                      {me.displayName}
                    </span>
                    <span className="truncate text-xs text-text-muted">
                      {t(ROLE_LABEL_KEYS[me.role])}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleSignOut}
                  className="inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-border bg-surface-raised/85 px-3.5 text-sm font-medium text-text transition-[background-color,border-color,transform] duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 sm:min-h-9"
                >
                  <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="size-3.5 shrink-0">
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
        className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 outline-none sm:px-6 sm:py-8"
      >
        <Outlet />
      </main>
    </div>
  );
}
