import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../../../i18n';
import { buildPublicCase } from '../__tests__/fixtures';
import {
  ACTIVITY_TONE,
  deriveLiveProgress,
  LiveProgressRail,
  PROGRESS_STAGE,
  PROGRESS_STAGE_STATE,
} from './LiveProgressRail';

const ISO_DECIDED = '2026-11-28T09:05:00+01:00';

function renderRail(overrides: Parameters<typeof buildPublicCase>[0] = {}, locale: 'en' | 'es' | 'de' = 'en') {
  return render(
    <I18nProvider initialLocale={locale}>
      <LiveProgressRail publicCase={buildPublicCase(overrides)} />
    </I18nProvider>,
  );
}

describe('LiveProgressRail', () => {
  it('maps received with decided triage to stage 1 without spinner', () => {
    const model = deriveLiveProgress(
      buildPublicCase({
        status: 'received',
        triage: { state: 'decided', handledBy: 'assistant', decidedAt: ISO_DECIDED },
      }),
    );
    expect(model.activeStage).toBe(PROGRESS_STAGE.RECEIVED);
    expect(model.showSpinner).toBe(false);
    expect(model.stages.map((s) => s.state)).toEqual([
      PROGRESS_STAGE_STATE.ACTIVE,
      PROGRESS_STAGE_STATE.UPCOMING,
      PROGRESS_STAGE_STATE.UPCOMING,
      PROGRESS_STAGE_STATE.UPCOMING,
    ]);
  });

  it('maps triaging and pending triage to stage 2 with active spinner', () => {
    renderRail({ status: 'triaging', triage: { state: 'pending', handledBy: null, decidedAt: null } });

    const rail = screen.getByRole('region', { name: 'Case progress' });
    expect(rail).toHaveAttribute('data-progress-stage', PROGRESS_STAGE.TRIAGING);
    expect(rail.querySelector('[data-progress-step="received"]')).toHaveAttribute('data-progress-state', 'done');
    expect(rail.querySelector('[data-progress-step="triaging"]')).toHaveAttribute('data-progress-state', 'active');
    expect(rail.querySelector('[data-progress-step="triaging"]')).toHaveAttribute('aria-current', 'step');
    expect(rail.querySelector('[data-progress-step="in_progress"]')).toHaveAttribute('data-progress-state', 'upcoming');
    expect(rail.querySelector('[data-progress-step="resolved"]')).toHaveAttribute('data-progress-state', 'upcoming');

    const pill = rail.querySelector('[data-live-activity-pill]');
    expect(pill).toHaveTextContent('Classifying your request');
    const spinner = pill?.querySelector('[data-progress-spinner]');
    expect(spinner).not.toBeNull();
    expect(spinner?.getAttribute('class')).toContain('animate-spin');
    expect(spinner?.getAttribute('class')).toContain('motion-reduce:animate-none');
  });

  it('shows live spinner for active stage 3 statuses (being_handled, service_requested, awaiting_staff_review, escalated_to_team, verifying, reopened)', () => {
    const cases = [
      { status: 'being_handled' as const, expectedText: 'AI agents coordinating your solution' },
      { status: 'service_requested' as const, expectedText: 'Coordinating with service provider' },
      { status: 'awaiting_staff_review' as const, expectedText: 'Team specialist reviewing' },
      { status: 'escalated_to_team' as const, expectedText: 'Assigned to an Arbio specialist' },
      { status: 'verifying' as const, expectedText: 'Awaiting your confirmation' },
      { status: 'reopened' as const, expectedText: 'Reopened · working on your case' },
    ];

    for (const item of cases) {
      const { unmount } = renderRail({
        status: item.status,
        triage: { state: 'decided', handledBy: 'assistant', decidedAt: ISO_DECIDED },
      });
      const rail = screen.getByRole('region', { name: 'Case progress' });
      expect(rail).toHaveAttribute('data-progress-stage', PROGRESS_STAGE.IN_PROGRESS);
      expect(rail.querySelector('[data-progress-step="received"]')).toHaveAttribute('data-progress-state', 'done');
      expect(rail.querySelector('[data-progress-step="triaging"]')).toHaveAttribute('data-progress-state', 'done');
      expect(rail.querySelector('[data-progress-step="in_progress"]')).toHaveAttribute('data-progress-state', 'active');
      expect(rail.querySelector('[data-progress-spinner]')).not.toBeNull();
      expect(within(rail).getByText(item.expectedText)).toBeInTheDocument();
      unmount();
    }
  });

  it('shows honest non-spinning activity pills for service_confirmed, waiting_on_you, and human_agent', () => {
    const confirmed = deriveLiveProgress(
      buildPublicCase({
        status: 'service_confirmed',
        triage: { state: 'decided', handledBy: 'assistant', decidedAt: ISO_DECIDED },
      }),
    );
    expect(confirmed.activeStage).toBe(PROGRESS_STAGE.IN_PROGRESS);
    expect(confirmed.showSpinner).toBe(false);
    expect(confirmed.activityTone).toBe(ACTIVITY_TONE.SUCCESS);

    const waiting = deriveLiveProgress(
      buildPublicCase({
        status: 'waiting_on_you',
        triage: { state: 'decided', handledBy: 'assistant', decidedAt: ISO_DECIDED },
      }),
    );
    expect(waiting.activeStage).toBe(PROGRESS_STAGE.IN_PROGRESS);
    expect(waiting.showSpinner).toBe(false);
    expect(waiting.activityTone).toBe(ACTIVITY_TONE.WAITING_GUEST);

    const human = deriveLiveProgress(
      buildPublicCase({
        status: 'human_agent',
        humanInControl: true,
        triage: { state: 'decided', handledBy: 'staff_team', decidedAt: ISO_DECIDED },
      }),
    );
    expect(human.activeStage).toBe(PROGRESS_STAGE.IN_PROGRESS);
    expect(human.showSpinner).toBe(false);
    expect(human.activityTone).toBe(ACTIVITY_TONE.HUMAN);
  });

  it('marks all 4 stages done with green checks and zero spinners when resolved', () => {
    renderRail(
      {
        status: 'resolved',
        triage: { state: 'decided', handledBy: 'assistant', decidedAt: ISO_DECIDED },
      },
      'es',
    );

    const rail = screen.getByRole('region', { name: 'Progreso de tu caso' });
    expect(rail).toHaveAttribute('data-progress-stage', PROGRESS_STAGE.RESOLVED);
    for (const stage of ['received', 'triaging', 'in_progress', 'resolved']) {
      expect(rail.querySelector(`[data-progress-step="${stage}"]`)).toHaveAttribute('data-progress-state', 'done');
    }
    expect(rail.querySelector('.animate-spin')).toBeNull();
    expect(within(rail).getByText('Todos los pasos completados')).toBeInTheDocument();
  });

  it('renders localized stage labels in German without hardcoded English strings', () => {
    renderRail(
      {
        status: 'being_handled',
        triage: { state: 'decided', handledBy: 'assistant', decidedAt: ISO_DECIDED },
      },
      'de',
    );

    const rail = screen.getByRole('region', { name: 'Fallfortschritt' });
    expect(within(rail).getByText('Erhalten')).toBeInTheDocument();
    expect(within(rail).getByText('Prüfung')).toBeInTheDocument();
    expect(within(rail).getByText('In Bearbeitung')).toBeInTheDocument();
    expect(within(rail).getByText('Gelöst')).toBeInTheDocument();
    expect(within(rail).getByText('KI-Agenten koordinieren deine Lösung')).toBeInTheDocument();
  });
});
