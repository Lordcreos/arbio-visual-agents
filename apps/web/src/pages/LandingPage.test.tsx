import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AGENT_REGISTRY, ROLE_HOME, type UiLocale } from '@arbio/contracts';
import {
  AuthProvider,
  type AuthClientLike,
  type AuthSessionSnapshot,
  type MeData,
} from '../auth/AuthProvider';
import { I18nProvider } from '../i18n';
import type { ApiClient } from '../lib/api-client';
import { ThemeProvider } from '../theme/ThemeProvider';
import { LandingPage } from './LandingPage';

const GUEST_ME: MeData = {
  userId: '11111111-1111-4111-8111-111111111111',
  organizationId: '22222222-2222-4222-8222-222222222222',
  role: 'guest',
  displayName: 'Sarah Whitfield',
  uiLocale: 'en',
  home: ROLE_HOME.guest,
};

const AUDITOR_ME: MeData = {
  userId: '33333333-3333-4333-8333-333333333333',
  organizationId: '22222222-2222-4222-8222-222222222222',
  role: 'auditor',
  displayName: 'Sam Auditor',
  uiLocale: 'en',
  home: ROLE_HOME.auditor,
};

function renderLanding(options?: {
  locale?: UiLocale;
  session?: AuthSessionSnapshot | null;
  me?: MeData;
}) {
  const session = options?.session ?? null;
  const me = options?.me ?? GUEST_ME;

  const authClient: AuthClientLike = {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session },
        error: null,
      }),
      setSession: vi.fn().mockResolvedValue({
        data: { user: null, session: null },
        error: null,
      }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
      onAuthStateChange: vi.fn().mockReturnValue({
        data: { subscription: { unsubscribe: vi.fn() } },
      }),
    },
  };

  const apiClient = {
    getMe: vi.fn().mockResolvedValue(me),
  } as unknown as ApiClient;

  return render(
    <ThemeProvider initialTheme="dark">
      <I18nProvider initialLocale={options?.locale ?? 'en'}>
        <AuthProvider authClient={authClient} apiClient={apiClient}>
          <MemoryRouter initialEntries={['/']}>
            <LandingPage />
          </MemoryRouter>
        </AuthProvider>
      </I18nProvider>
    </ThemeProvider>,
  );
}

describe('LandingPage (/)', () => {
  it('renders the hero, honest SLA targets, all 7 registry agents, dual-surface architecture, and 3 provenance levels', async () => {
    renderLanding();

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: /Quiet hospitality operations, orchestrated by autonomous intelligence\./i,
      }),
    ).toBeInTheDocument();

    // Honest SLA targets
    expect(screen.getByText('≤20s')).toBeInTheDocument();
    expect(screen.getByText('≤60s')).toBeInTheDocument();
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(screen.getByText('Anytime')).toBeInTheDocument();

    // Dual-track resolution core invariant
    expect(screen.getByText('Compensation never closes a repair')).toBeInTheDocument();

    // All 7 agents from contract registry rendered with codes
    for (const agent of AGENT_REGISTRY) {
      const card = document.querySelector(`[data-landing-agent="${agent.id}"]`);
      expect(card).not.toBeNull();
      expect(card).toHaveTextContent(agent.code);
    }

    // 3 distinct provenance levels
    expect(document.querySelector('[data-provenance-level="guest"]')).toHaveTextContent(
      'Guest Statement',
    );
    expect(document.querySelector('[data-provenance-level="ai"]')).toHaveTextContent(
      'AI Observation',
    );
    expect(document.querySelector('[data-provenance-level="verified"]')).toHaveTextContent(
      'Verified Fact',
    );

    // Unauthenticated primary CTAs point to /login
    const signInLinks = screen.getAllByRole('link', { name: /Sign [Ii]n/i });
    expect(signInLinks.length).toBeGreaterThanOrEqual(2);
    for (const link of signInLinks) {
      expect(link).toHaveAttribute('href', '/login');
    }
  });

  it('switches the interactive dual-track architecture preview between scenarios', async () => {
    const user = userEvent.setup();
    renderLanding();

    const tablist = screen.getByRole('tablist', { name: /Two independent resolution tracks/i });
    const heatingTab = within(tablist).getByRole('tab', { name: 'No hot water' });
    const lockTab = within(tablist).getByRole('tab', { name: 'Smart lock access' });

    expect(heatingTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/Maintenance dispatch & repair verification/i)).toBeInTheDocument();

    await user.click(lockTab);
    expect(lockTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/Access recovery & stay coordination/i)).toBeInTheDocument();
  });

  it('links authenticated users directly to their ROLE_HOME portal', async () => {
    renderLanding({
      session: { access_token: 'auditor-token', user: { id: AUDITOR_ME.userId } },
      me: AUDITOR_ME,
    });

    const portalLinks = await screen.findAllByRole('link', { name: /Open Portal/i });
    expect(portalLinks.length).toBeGreaterThanOrEqual(2);
    for (const link of portalLinks) {
      expect(link).toHaveAttribute('href', ROLE_HOME.auditor);
    }
  });

  it.each([
    ['es', /Operaciones hoteleras silenciosas/i, 'La compensación nunca cierra una reparación'],
    ['de', /Ruhiger Hospitality-Betrieb/i, 'Kulanz schließt niemals eine Reparatur'],
  ] as const)('localizes all copy cleanly for %s', (locale, headingPattern, ruleText) => {
    renderLanding({ locale });
    expect(screen.getByRole('heading', { level: 1, name: headingPattern })).toBeInTheDocument();
    expect(screen.getByText(ruleText)).toBeInTheDocument();
  });

  it('contains zero fabricated vanity metrics, fake testimonials, or unverified compliance claims', () => {
    const { container } = renderLanding();
    const text = container.textContent ?? '';
    expect(text).not.toMatch(/14,200/);
    expect(text).not.toMatch(/4\.96/);
    expect(text).not.toMatch(/Maximilian/i);
    expect(text).not.toMatch(/SOC2/i);
  });
});
