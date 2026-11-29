import { useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import {
  ChevronDown,
  LayoutGrid,
  LogOut,
  Menu,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import { AGENT_IDS, ROLE_HOME, type Role } from '@arbio/contracts';
import { useAuth } from '../auth/AuthProvider';
import { useI18n } from '../i18n';
import { cn } from '../lib/cn';
import { ShellPreferences } from './ShellPreferences';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { TooltipProvider } from './ui/tooltip';

const ROLE_LABEL_KEYS: Readonly<Record<Role, 'roles.guest' | 'roles.auditor' | 'roles.admin'>> = {
  guest: 'roles.guest',
  auditor: 'roles.auditor',
  admin: 'roles.admin',
};

const AGENT_DOT_COLORS: readonly string[] = [
  'bg-agent-triage',
  'bg-agent-concierge',
  'bg-agent-operations',
  'bg-agent-stays',
  'bg-agent-compensation',
  'bg-agent-verifier',
  'bg-agent-sentinel',
];

function initialsFromName(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  if (!first) return '·';
  if (parts.length === 1) return first.slice(0, 2).toUpperCase();
  const last = parts[parts.length - 1] ?? first;
  return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
}

/** Bespoke architectural double-vaulted archway emblem for Arbio Visual Agents. */
export function BrandMark({ size = 'md' }: { readonly size?: 'sm' | 'md' | 'lg' }) {
  const boxClass =
    size === 'lg'
      ? 'size-12 rounded-[14px]'
      : size === 'sm'
        ? 'size-7 rounded-[8px]'
        : 'size-8 rounded-[9px]';
  const svgClass = size === 'lg' ? 'size-7' : size === 'sm' ? 'size-[18px]' : 'size-5';

  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex shrink-0 items-center justify-center bg-accent text-on-accent shadow-[0_1px_2px_oklch(0_0_0/0.16),0_1px_0_oklch(1_0_0/0.22)_inset]',
        boxClass,
      )}
    >
      <svg viewBox="0 0 32 32" fill="none" className={svgClass}>
        <path
          d="M8.5 23.5V15.5C8.5 11.358 11.858 8 16 8C20.142 8 23.5 11.358 23.5 15.5V23.5"
          stroke="currentColor"
          strokeWidth="2.5"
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
      if (!menuRef.current?.contains(target) && !menuButtonRef.current?.contains(target)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [menuOpen]);

  const homePath = me ? ROLE_HOME[me.role] : '/login';
  const roleLabel = me ? t(ROLE_LABEL_KEYS[me.role]) : '';
  const isAuditRoute = location.pathname.startsWith('/audit');
  const isGuestRoute = location.pathname.startsWith('/guest');
  const isGuestCaseRoute = location.pathname.startsWith('/guest/case/');
  const initials = me ? initialsFromName(me.displayName) : '·';

  const handleSignOut = async () => {
    setMenuOpen(false);
    await signOut();
    await navigate('/login', { replace: true });
  };

  const navLinkClass = (active: boolean) =>
    cn(
      'flex min-h-10 items-center gap-2.5 rounded-xl px-3 text-[13.5px] font-medium tracking-[-0.01em] transition-colors duration-150 ease-standard motion-reduce:transition-none',
      active
        ? 'bg-accent text-on-accent font-semibold shadow-2xs'
        : 'text-text-muted hover:bg-surface-sunken/85 hover:text-text',
    );

  // ── Auditor & Admin Operations Workspace: Real Linear/Attio Left Navigation Sidebar ──
  if (isAuditRoute) {
    return (
      <TooltipProvider delayDuration={200}>
        <div className="flex min-h-dvh bg-surface text-text">
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-xl focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-on-accent"
          >
            {t('app.skip_to_content')}
          </a>

          {/* Desktop Enterprise Left Sidebar (Linear / Attio style) */}
          <aside className="sticky top-0 hidden h-dvh w-[196px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar lg:flex 2xl:w-[208px]">
            {/* Brand & Workspace Lockup */}
            <div className="flex h-16 items-center gap-2.5 border-b border-sidebar-border/80 px-4">
              <Link
                to={homePath}
                className="flex min-w-0 items-center gap-2.5 rounded-xl py-1 transition-opacity duration-150 hover:opacity-85"
              >
                <BrandMark size="md" />
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-[14px] leading-tight font-semibold tracking-[-0.02em] text-text">
                    {t('app.name')}
                  </span>
                  <span className="truncate font-code text-[10.5px] leading-tight font-medium text-text-subtle">
                    {t('nav.workspace_label')}
                  </span>
                </div>
              </Link>
            </div>

            {/* Primary Navigation */}
            <nav
              aria-label={t('nav.primary_label')}
              className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 py-4"
            >
              <div className="flex flex-col gap-1">
                <p className="px-3 pb-1 font-code text-[10.5px] font-semibold tracking-[0.06em] text-text-subtle uppercase">
                  {t('nav.workspace_label')}
                </p>
                <Link to="/audit" className={navLinkClass(location.pathname.startsWith('/audit'))}>
                  <LayoutGrid className="size-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{t('nav.audit_board')}</span>
                </Link>
                {me?.role === 'admin' && (
                  <Link to="/guest" className={navLinkClass(isGuestRoute)}>
                    <Sparkles className="size-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{t('nav.guest_home')}</span>
                  </Link>
                )}
              </div>

              {/* Compact 7-Agent Fleet Status Indicator */}
              <div className="mt-auto rounded-xl border border-border/80 bg-surface-raised/80 p-3 shadow-2xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-semibold text-text">
                    {t('audit.board.agents_heading')}
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-success-tint px-2 py-0.5 font-code text-[10.5px] font-semibold text-success tabular-nums">
                    <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                    {AGENT_IDS.length}
                  </span>
                </div>
                <div className="mt-2.5 flex items-center gap-1.5" aria-hidden="true">
                  {AGENT_DOT_COLORS.map((dotClass, idx) => (
                    <span
                      key={idx}
                      className={cn('size-2 rounded-full ring-1 ring-surface-raised', dotClass)}
                    />
                  ))}
                </div>
              </div>
            </nav>

            {/* Sidebar Footer: Preferences & Account Card */}
            <div className="flex flex-col gap-2.5 border-t border-sidebar-border/80 p-3">
              <ShellPreferences compact />

              {me && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-border/80 bg-surface-raised px-2.5 py-2 shadow-2xs">
                  <div
                    className="flex min-w-0 items-center gap-2.5"
                    aria-label={t('app.signed_in_as', { name: me.displayName, role: roleLabel })}
                  >
                    <span
                      aria-hidden="true"
                      className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-sunken text-[11px] font-semibold text-text ring-1 ring-border"
                    >
                      {initials}
                    </span>
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-[12.5px] leading-tight font-semibold text-text">
                        {me.displayName}
                      </span>
                      <span className="truncate text-[11px] leading-tight text-text-muted">
                        {roleLabel}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    aria-label={t('app.sign_out')}
                    title={t('app.sign_out')}
                    className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-text-muted transition-colors duration-150 hover:bg-surface-sunken hover:text-text"
                  >
                    <LogOut className="size-4" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          </aside>

          {/* Main Content Column */}
          <div className="flex min-w-0 flex-1 flex-col">
            {/* Mobile & Tablet Top Bar (hidden on desktop where Sidebar is mounted) */}
            <header className="apple-glass sticky top-0 z-30 border-b border-border/75 lg:hidden">
              <div className="relative flex h-14 items-center justify-between gap-3 px-4 sm:px-6">
                <Link to={homePath} className="flex min-w-0 items-center gap-2.5">
                  <BrandMark size="sm" />
                  <span className="truncate text-[15px] font-semibold tracking-[-0.02em] text-text">
                    {t('app.name')}
                  </span>
                </Link>

                <button
                  ref={menuButtonRef}
                  type="button"
                  aria-expanded={menuOpen}
                  aria-controls="shell-mobile-menu"
                  aria-label={t(menuOpen ? 'app.menu_close' : 'app.menu_open')}
                  onClick={() => setMenuOpen((open) => !open)}
                  className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-xl border border-border bg-surface-raised px-3 text-sm font-medium text-text shadow-2xs"
                >
                  {menuOpen ? <X className="size-4" aria-hidden="true" /> : <Menu className="size-4" aria-hidden="true" />}
                  <span>{t('app.menu')}</span>
                </button>

                <div
                  ref={menuRef}
                  id="shell-mobile-menu"
                  className={cn(
                    menuOpen ? 'flex' : 'hidden',
                    'absolute inset-x-4 top-[calc(100%+8px)] z-40 flex-col gap-3 rounded-2xl border border-border bg-surface-raised p-4 shadow-lift',
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <ShellPreferences />
                  </div>
                  {me && (
                    <div className="flex items-center justify-between gap-3 border-t border-border/75 pt-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-sunken text-xs font-semibold text-text"
                        >
                          {initials}
                        </span>
                        <div className="flex min-w-0 flex-col">
                          <span className="truncate text-sm font-semibold text-text">{me.displayName}</span>
                          <span className="truncate text-xs text-text-muted">{roleLabel}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleSignOut()}
                        className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-border bg-surface-sunken/70 px-3.5 text-sm font-medium text-text"
                      >
                        <LogOut className="size-4" aria-hidden="true" />
                        {t('app.sign_out')}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </header>

            <main
              id="main-content"
              tabIndex={-1}
              className="mx-auto w-full max-w-[1680px] flex-1 px-4 py-5 outline-none sm:px-5 sm:py-5 2xl:px-6 2xl:py-6"
            >
              <Outlet />
            </main>
          </div>
        </div>
      </TooltipProvider>
    );
  }

  // ── Guest Luxury Concierge Shell: Serene Editorial Floating Header ──
  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex min-h-dvh flex-col bg-surface text-text">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-xl focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-on-accent"
        >
          {t('app.skip_to_content')}
        </a>

        <header className="apple-glass sticky top-0 z-30 border-b border-border/70">
          <div
            className={cn(
              'relative mx-auto flex w-full max-w-[1220px] items-center justify-between gap-3 px-4 sm:px-6',
              isGuestCaseRoute ? 'h-14 sm:h-16' : 'h-16',
            )}
          >
            <div className="flex min-w-0 items-center gap-3">
              <Link
                to={homePath}
                className="flex min-w-0 items-center gap-2.5 rounded-xl py-1 transition-opacity duration-150 hover:opacity-85"
              >
                <BrandMark size="md" />
                <span className="truncate text-[15px] font-semibold tracking-[-0.02em] text-text">
                  {t('app.name')}
                </span>
              </Link>

              <span aria-hidden="true" className="hidden h-4 w-px bg-border sm:inline-block" />

              <nav aria-label={t('nav.primary_label')} className="hidden items-center gap-1 sm:flex">
                <Link
                  to="/guest"
                  className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-surface-sunken/80 px-3 py-1 text-[12px] font-medium text-text-muted transition-colors hover:text-text"
                >
                  <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                  {t('nav.concierge_badge')}
                </Link>
              </nav>
            </div>

            {/* Desktop Controls: Globe Dropdown + Single Moon/Sun Toggle + Avatar Menu */}
            <div className="hidden items-center gap-2 sm:flex">
              <ShellPreferences />

              {me && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={t('app.signed_in_as', { name: me.displayName, role: roleLabel })}
                      className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-xl border border-border/80 bg-surface-raised py-1 pr-2.5 pl-1.5 text-left shadow-2xs transition-colors duration-150 hover:border-border-strong hover:bg-surface-sunken/70"
                    >
                      <span
                        aria-hidden="true"
                        className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-[11px] font-semibold text-text"
                      >
                        {initials}
                      </span>
                      <span className="max-w-[14ch] truncate text-[13px] font-semibold text-text">
                        {me.displayName}
                      </span>
                      <ChevronDown className="size-3.5 text-text-subtle" aria-hidden="true" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52">
                    <DropdownMenuLabel className="normal-case">
                      <span className="block truncate text-[13px] font-semibold text-text">{me.displayName}</span>
                      <span className="block truncate text-[11px] font-normal text-text-muted">{roleLabel}</span>
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => void handleSignOut()}>
                      <LogOut className="size-3.5 text-text-muted" aria-hidden="true" />
                      <span>{t('app.sign_out')}</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>

            {/* Mobile Menu Button */}
            <button
              ref={menuButtonRef}
              type="button"
              aria-expanded={menuOpen}
              aria-controls="guest-mobile-menu"
              aria-label={t(menuOpen ? 'app.menu_close' : 'app.menu_open')}
              onClick={() => setMenuOpen((open) => !open)}
              className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-xl border border-border bg-surface-raised px-3 text-sm font-medium text-text shadow-2xs sm:hidden"
            >
              {menuOpen ? <X className="size-4" aria-hidden="true" /> : <Menu className="size-4" aria-hidden="true" />}
              <span>{t('app.menu')}</span>
            </button>

            <div
              ref={menuRef}
              id="guest-mobile-menu"
              className={cn(
                menuOpen ? 'flex' : 'hidden',
                'absolute inset-x-4 top-[calc(100%+8px)] z-40 flex-col gap-3 rounded-2xl border border-border bg-surface-raised p-4 shadow-lift sm:hidden',
              )}
            >
              <ShellPreferences compact />
              {me && (
                <div className="flex items-center justify-between gap-3 border-t border-border/75 pt-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-sunken text-xs font-semibold text-text"
                    >
                      {initials}
                    </span>
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-sm font-semibold text-text">{me.displayName}</span>
                      <span className="flex items-center gap-1 truncate text-xs text-text-muted">
                        <UserCheck className="size-3" aria-hidden="true" />
                        {roleLabel}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-border bg-surface-sunken/70 px-3.5 text-sm font-medium text-text"
                  >
                    <LogOut className="size-4" aria-hidden="true" />
                    {t('app.sign_out')}
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className={cn(
            'mx-auto w-full max-w-[1220px] flex-1 outline-none',
            isGuestCaseRoute ? 'px-3 py-2.5 sm:px-6 sm:py-6' : 'px-4 py-5 sm:px-6 sm:py-8',
          )}
        >
          <Outlet />
        </main>
      </div>
    </TooltipProvider>
  );
}
