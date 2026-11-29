import { useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import {
  ChevronDown,
  LayoutGrid,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import { AGENT_REGISTRY, ROLE_HOME, type AgentId, type Role } from '@arbio/contracts';
import { useAuth } from '../auth/AuthProvider';
import { useI18n } from '../i18n';
import { useAuditExtrasI18n } from '../features/audit/lib/audit-extras-i18n';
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

const AGENT_DOT_COLORS: Readonly<Record<AgentId, string>> = {
  triage: 'bg-agent-triage',
  concierge: 'bg-agent-concierge',
  operations: 'bg-agent-operations',
  stays: 'bg-agent-stays',
  compensation: 'bg-agent-compensation',
  verifier: 'bg-agent-verifier',
  sentinel: 'bg-agent-sentinel',
};

function initialsFromName(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  const first = parts[0];
  if (!first) return '·';
  if (parts.length === 1) return first.slice(0, 2).toUpperCase();
  const last = parts[parts.length - 1] ?? first;
  return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
}

/** Bespoke architectural double-vaulted archway emblem for Arcova. */
export function BrandMark({ size = 'md' }: { readonly size?: 'sm' | 'md' | 'lg' }) {
  const boxClass =
    size === 'lg'
      ? 'size-11 rounded-xl'
      : size === 'sm'
        ? 'size-7 rounded-lg'
        : 'size-8 rounded-[9px]';
  const svgClass = size === 'lg' ? 'size-6' : size === 'sm' ? 'size-[18px]' : 'size-5';

  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex shrink-0 items-center justify-center border border-accent-hover/50 bg-accent text-on-accent',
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
  const { tx } = useAuditExtrasI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 1440,
  );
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
  const isAuditBoardRoot = location.pathname === '/audit' || location.pathname === '/audit/';
  const isGuestRoute = location.pathname.startsWith('/guest');
  const initials = me ? initialsFromName(me.displayName) : '·';

  const handleSignOut = async () => {
    setMenuOpen(false);
    await signOut();
    await navigate('/login', { replace: true });
  };

  const navLinkClass = (active: boolean) =>
    cn(
      'flex min-h-11 items-center gap-2.5 rounded-[10px] border px-3 text-[13px] font-medium tracking-[-0.01em] transition-colors duration-150 ease-standard motion-reduce:transition-none',
      active
        ? 'border-accent-hover/40 bg-accent font-semibold text-on-accent'
        : 'border-transparent text-text-muted hover:border-border hover:bg-surface-raised hover:text-text',
    );

  // ── Auditor & Admin Operations Workspace: Obsidian Atelier 220px Sidebar ──
  if (isAuditRoute) {
    return (
      <TooltipProvider delayDuration={200}>
        <div className="flex min-h-dvh bg-surface text-text">
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-[10px] focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-on-accent"
          >
            {t('app.skip_to_content')}
          </a>

          {/* Desktop Operations Left Sidebar (slim 188px rail, collapsible to 64px for full-bleed Kanban) */}
          <aside
            className={cn(
              'sticky top-0 hidden h-dvh shrink-0 flex-col overflow-x-hidden border-r border-sidebar-border bg-sidebar transition-[width] duration-150 ease-standard motion-reduce:transition-none lg:flex',
              sidebarCollapsed ? 'w-[64px]' : 'w-[188px]',
            )}
          >
            {/* Brand & Workspace Lockup */}
            <div
              className={cn(
                'flex h-14 shrink-0 items-center border-b border-sidebar-border',
                sidebarCollapsed ? 'justify-center px-2' : 'justify-between gap-1 px-2.5',
              )}
            >
              {!sidebarCollapsed && (
                <Link
                  to={homePath}
                  className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-[10px] px-1 transition-opacity duration-150 hover:opacity-85"
                >
                  <BrandMark size="sm" />
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-[13px] leading-tight font-semibold tracking-[-0.015em] text-text">
                      {t('app.name')}
                    </span>
                    <span className="truncate font-code text-[9.5px] leading-tight font-medium tracking-[0.04em] text-text-subtle uppercase">
                      {t('nav.workspace_label')}
                    </span>
                  </div>
                </Link>
              )}
              <button
                type="button"
                onClick={() => setSidebarCollapsed((c) => !c)}
                aria-label={sidebarCollapsed ? tx('sidebar.expand') : tx('sidebar.collapse')}
                title={sidebarCollapsed ? tx('sidebar.expand') : tx('sidebar.collapse')}
                className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-text-muted transition-colors duration-150 hover:bg-surface-raised hover:text-text"
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen className="size-4" aria-hidden="true" />
                ) : (
                  <PanelLeftClose className="size-4" aria-hidden="true" />
                )}
              </button>
            </div>

            {/* Primary Navigation */}
            <nav
              aria-label={t('nav.primary_label')}
              className={cn(
                'flex min-w-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto py-3',
                sidebarCollapsed ? 'items-center px-2' : 'px-2.5',
              )}
            >
              <div className={cn('flex min-w-0 flex-col gap-1', sidebarCollapsed && 'items-center')}>
                {!sidebarCollapsed && (
                  <p className="px-2.5 pb-1 font-code text-[9.5px] font-semibold tracking-[0.06em] text-text-subtle uppercase">
                    {t('nav.workspace_label')}
                  </p>
                )}
                <Link
                  to="/audit"
                  title={t('nav.audit_board')}
                  aria-label={t('nav.audit_board')}
                  className={cn(
                    navLinkClass(location.pathname.startsWith('/audit')),
                    sidebarCollapsed && 'size-10 min-h-10 justify-center px-0',
                  )}
                >
                  <LayoutGrid className="size-4 shrink-0" aria-hidden="true" />
                  {!sidebarCollapsed && <span className="truncate">{t('nav.audit_board')}</span>}
                </Link>
                {me?.role === 'admin' && (
                  <Link
                    to="/guest"
                    title={t('nav.guest_home')}
                    aria-label={t('nav.guest_home')}
                    className={cn(
                      navLinkClass(isGuestRoute),
                      sidebarCollapsed && 'size-10 min-h-10 justify-center px-0',
                    )}
                  >
                    <Sparkles className="size-4 shrink-0" aria-hidden="true" />
                    {!sidebarCollapsed && <span className="truncate">{t('nav.guest_home')}</span>}
                  </Link>
                )}
              </div>

              {/* Compact 7-Agent Fleet Indicator */}
              {!sidebarCollapsed && (
                <div className="mt-auto min-w-0 overflow-hidden rounded-xl border border-border bg-surface-raised p-2">
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <span className="truncate text-[11px] font-semibold text-text">
                      {t('audit.board.agents_heading')}
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-success/30 bg-success-tint px-1.5 py-0.5 font-code text-[10px] font-semibold text-success tabular-nums">
                      <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                      {AGENT_REGISTRY.length}
                    </span>
                  </div>
                  <div
                    className="mt-2 flex max-w-full flex-wrap items-center justify-between gap-1 rounded-lg border border-border bg-surface-sunken px-2 py-1.5"
                    aria-hidden="true"
                  >
                    {AGENT_REGISTRY.map((agent) => (
                      <span
                        key={agent.id}
                        title={agent.code}
                        className={cn(
                          'size-2 shrink-0 rounded-full',
                          AGENT_DOT_COLORS[agent.id],
                        )}
                      />
                    ))}
                  </div>
                </div>
              )}
            </nav>

            {/* Sidebar Footer: Preferences & Account Card */}
            <div
              className={cn(
                'flex min-w-0 shrink-0 flex-col gap-2 border-t border-sidebar-border',
                sidebarCollapsed ? 'items-center p-2' : 'p-2.5',
              )}
            >
              {!sidebarCollapsed && <ShellPreferences compact />}

              {me && (
                <div
                  className={cn(
                    'flex min-w-0 items-center rounded-xl border border-border bg-surface-raised',
                    sidebarCollapsed ? 'justify-center p-0.5' : 'justify-between gap-1 py-1 pr-1 pl-2',
                  )}
                >
                  {!sidebarCollapsed && (
                    <div
                      className="flex min-w-0 items-center gap-1.5"
                      aria-label={t('app.signed_in_as', { name: me.displayName, role: roleLabel })}
                    >
                      <span
                        aria-hidden="true"
                        className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-surface-sunken font-code text-[9.5px] font-semibold text-text"
                      >
                        {initials}
                      </span>
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate text-[11.5px] leading-tight font-semibold text-text">
                          {me.displayName}
                        </span>
                        <span className="truncate text-[10px] leading-tight text-text-muted">
                          {roleLabel}
                        </span>
                      </div>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    aria-label={t('app.sign_out')}
                    title={t('app.sign_out')}
                    className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-[10px] text-text-muted transition-colors duration-150 hover:bg-board-high hover:text-text"
                  >
                    <LogOut className="size-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          </aside>

          {/* Main Content Column */}
          <div className="flex min-w-0 flex-1 flex-col">
            {/* Mobile & Tablet Top Bar (hidden on desktop where Sidebar is mounted) */}
            <header className="apple-glass sticky top-0 z-30 border-b border-border lg:hidden">
              <div className="relative flex h-16 items-center justify-between gap-3 px-4 sm:px-6">
                <Link to={homePath} className="flex min-h-11 min-w-0 items-center gap-2.5">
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
                  className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-border bg-surface-raised px-3 text-sm font-medium text-text"
                >
                  {menuOpen ? <X className="size-4" aria-hidden="true" /> : <Menu className="size-4" aria-hidden="true" />}
                  <span>{t('app.menu')}</span>
                </button>

                <div
                  ref={menuRef}
                  id="shell-mobile-menu"
                  className={cn(
                    menuOpen ? 'flex' : 'hidden',
                    'absolute inset-x-4 top-[calc(100%+8px)] z-40 flex-col gap-3 rounded-2xl border border-border-strong bg-surface-raised p-4 shadow-lift',
                  )}
                >
                  <nav aria-label={t('nav.primary_label')} className="flex flex-col gap-1">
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
                  </nav>

                  <div className="border-t border-border pt-3">
                    <ShellPreferences compact />
                  </div>

                  {me && (
                    <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-surface-sunken font-code text-xs font-semibold text-text"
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
                        className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-[10px] border border-border bg-surface-sunken px-3.5 text-sm font-medium text-text hover:border-border-strong"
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
                'w-full flex-1 outline-none',
                isAuditBoardRoot
                  ? 'px-3 py-2 sm:px-3.5 sm:py-2'
                  : 'mx-auto max-w-[1680px] px-4 py-5 sm:px-6 sm:py-6',
              )}
            >
              <Outlet />
            </main>
          </div>
        </div>
      </TooltipProvider>
    );
  }

  // ── Guest Luxury Concierge Shell: Serene Editorial Top Header ──
  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex min-h-dvh flex-col bg-surface text-text">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-[10px] focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-on-accent"
        >
          {t('app.skip_to_content')}
        </a>

        <header className="apple-glass sticky top-0 z-30 border-b border-border">
          <div className="relative mx-auto flex h-16 w-full max-w-[1220px] items-center justify-between gap-3 px-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <Link
                to={homePath}
                className="flex min-h-11 min-w-0 items-center gap-2.5 rounded-[10px] py-1 transition-opacity duration-150 hover:opacity-85"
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
                  className="inline-flex min-h-11 items-center rounded-[10px]"
                >
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success-tint px-3 py-1 text-[12px] font-medium text-success transition-colors hover:border-success/50">
                    <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                    {t('nav.concierge_badge')}
                  </span>
                </Link>
              </nav>
            </div>

            {/* Desktop Controls: Globe Dropdown + Theme Toggle + Account Menu (≥44px tap targets) */}
            <div className="hidden shrink-0 items-center gap-2 sm:flex">
              <ShellPreferences />

              {me && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={t('app.signed_in_as', { name: me.displayName, role: roleLabel })}
                      className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-[10px] border border-border bg-surface-raised py-1 pr-3 pl-2 text-left transition-colors duration-150 hover:border-border-strong hover:bg-board-high"
                    >
                      <span
                        aria-hidden="true"
                        className="flex size-7 shrink-0 items-center justify-center rounded-full border border-accent-hover/40 bg-accent font-code text-[10.5px] font-semibold text-on-accent"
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
              className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-border bg-surface-raised px-3 text-sm font-medium text-text sm:hidden"
            >
              {menuOpen ? <X className="size-4" aria-hidden="true" /> : <Menu className="size-4" aria-hidden="true" />}
              <span>{t('app.menu')}</span>
            </button>

            <div
              ref={menuRef}
              id="guest-mobile-menu"
              className={cn(
                menuOpen ? 'flex' : 'hidden',
                'absolute inset-x-4 top-[calc(100%+8px)] z-40 flex-col gap-3 rounded-2xl border border-border-strong bg-surface-raised p-4 shadow-lift sm:hidden',
              )}
            >
              <ShellPreferences compact />
              {me && (
                <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className="flex size-8 shrink-0 items-center justify-center rounded-full border border-accent-hover/40 bg-accent font-code text-xs font-semibold text-on-accent"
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
                    className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-[10px] border border-border bg-surface-sunken px-3.5 text-sm font-medium text-text hover:border-border-strong"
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
          className="mx-auto w-full max-w-[1220px] flex-1 px-4 py-5 outline-none sm:px-6 sm:py-8"
        >
          <Outlet />
        </main>
      </div>
    </TooltipProvider>
  );
}
