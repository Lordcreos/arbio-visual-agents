import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SaveIntakeDraftResponse, SubmitIntakeResponse } from '@arbio/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../../i18n';
import { ApiClientError } from '../../../lib/api-client';
import { buildApi, buildCatalog, buildReservation, IDS } from '../__tests__/fixtures';
import { IntakeFlow } from './IntakeFlow';

const savedDraft = SaveIntakeDraftResponse.parse({ intakeId: IDS.intake, intakeVersion: 1 });
const submitted = SubmitIntakeResponse.parse({
  intakeId: IDS.intake,
  conversationId: IDS.conversation,
  caseId: IDS.case,
  caseReference: 'AV-2611-0281',
  replayed: false,
});

function renderFlow(overrides: Parameters<typeof buildApi>[0], locale: 'en' | 'de' = 'en') {
  const api = buildApi(overrides);
  const onSubmitted = vi.fn();
  render(
    <I18nProvider initialLocale={locale}>
      <IntakeFlow
        api={api}
        catalog={buildCatalog()}
        catalogFailed={false}
        onRetryCatalog={vi.fn()}
        reservation={buildReservation()}
        guestName="Sarah Whitfield"
        onSubmitted={onSubmitted}
      />
    </I18nProvider>,
  );
  return { api, onSubmitted };
}

async function answerUntilChannel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /Apartment & equipment/ }));
  await user.click(screen.getByRole('button', { name: /No hot water/ }));
  const radiators = screen.getByRole('group', { name: 'Are the radiators cold too?' });
  await user.click(within(radiators).getByRole('button', { name: 'Yes' }));
  await user.click(screen.getByRole('button', { name: 'This morning' }));
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  expect(screen.getByRole('heading', { level: 1, name: 'Check your pass' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Looks right' }));
  await screen.findByRole('heading', { level: 1, name: 'How do you want to continue?' });
}

describe('IntakeFlow (WP-P2)', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('keeps the urgent path visible from the first screen', () => {
    renderFlow({});
    expect(screen.getByRole('heading', { level: 1, name: 'How can we help?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Get priority help/ })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /&|Wi-Fi|Something else/ }).length).toBeGreaterThanOrEqual(3);
  });

  it('a double click on Chat submits exactly once with a stable clientRequestId (AC23)', async () => {
    const user = userEvent.setup();
    const saveIntakeDraft = vi.fn().mockResolvedValue(savedDraft);
    let resolveSubmit: (value: typeof submitted) => void = () => undefined;
    const submitIntake = vi.fn().mockImplementation(
      () => new Promise<typeof submitted>((resolve) => (resolveSubmit = resolve)),
    );
    const { onSubmitted } = renderFlow({ saveIntakeDraft, submitIntake });

    await answerUntilChannel(user);
    expect(saveIntakeDraft).toHaveBeenCalledTimes(1);
    expect(saveIntakeDraft.mock.calls[0]?.[1]).toMatchObject({
      reservationId: IDS.reservation,
      reportedUrgency: 'normal',
      preferredLanguage: 'en',
      intakeVersion: 0,
      summary: {
        category: 'apartment_equipment',
        subcategory: 'hot_water',
        answers: [
          { questionId: 'radiators_also_cold', value: true },
          { questionId: 'since_when', value: 'this_morning' },
        ],
      },
    });

    await user.dblClick(screen.getByRole('button', { name: /^Chat/ }));
    resolveSubmit(submitted);

    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
    expect(submitIntake).toHaveBeenCalledTimes(1);
    expect(submitIntake.mock.calls[0]?.[1]).toMatchObject({ channel: 'chat', intakeVersion: 1 });
    expect(saveIntakeDraft).toHaveBeenCalledTimes(1);
    expect(onSubmitted).toHaveBeenCalledWith(submitted, 'chat');
  });

  it('a retry after a failed submit reuses the same clientRequestId and does not re-save', async () => {
    const user = userEvent.setup();
    const saveIntakeDraft = vi.fn().mockResolvedValue(savedDraft);
    const submitIntake = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({ status: 0, code: 'upstream_failed', messageKey: 'errors.network', detail: null }),
      )
      .mockResolvedValueOnce(submitted);
    const { onSubmitted } = renderFlow({ saveIntakeDraft, submitIntake });

    await answerUntilChannel(user);
    await user.click(screen.getByRole('button', { name: /^Chat/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't open your case");

    await user.click(screen.getByRole('button', { name: /^Chat/ }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));

    const first = submitIntake.mock.calls[0]?.[1] as { clientRequestId: string };
    const second = submitIntake.mock.calls[1]?.[1] as { clientRequestId: string };
    expect(first.clientRequestId).toBe(second.clientRequestId);
    expect(saveIntakeDraft).toHaveBeenCalledTimes(1);
  });

  it('urgent shortcut sends a partial, urgent statement', async () => {
    const user = userEvent.setup();
    const saveIntakeDraft = vi.fn().mockResolvedValue(savedDraft);
    renderFlow({ saveIntakeDraft });

    await user.click(screen.getByRole('button', { name: /Get priority help/ }));
    await user.type(screen.getByRole('textbox', { name: 'Tell us in your own words' }), 'Smell of gas');
    await user.click(screen.getByRole('button', { name: 'Looks right' }));

    await waitFor(() => expect(saveIntakeDraft).toHaveBeenCalledTimes(1));
    expect(saveIntakeDraft.mock.calls[0]?.[1]).toMatchObject({
      reportedUrgency: 'urgent',
      summary: { category: 'other', subcategory: null, partial: true, freeText: 'Smell of gas' },
    });
  });

  it('renders the flow in German', () => {
    renderFlow({}, 'de');
    expect(screen.getByRole('heading', { level: 1, name: 'Wie können wir helfen?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Vorrangige Hilfe anfordern/ })).toBeInTheDocument();
  });

  it('expands and collapses the mobile pass stub on tap', async () => {
    const user = userEvent.setup();
    renderFlow({});
    const toggle = screen.getByRole('button', { name: 'Show pass details' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelector('#mobile-draft-pass')).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelector('#mobile-draft-pass')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: 'Hide pass details' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Show pass details' })).toHaveAttribute('aria-expanded', 'false'));
  });
});
