import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  SaveIntakeDraftResponse,
  SubmitIntakeResponse,
  type GuestCatalog,
  type IntakeCategory,
} from '@arbio/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../../i18n';
import { ApiClientError, MultipartUploadResponse } from '../../../lib/api-client';
import { buildApi, buildCatalog, buildReservation, IDS } from '../__tests__/fixtures';
import { IntakeFlow } from './IntakeFlow';

const ATTACHMENT_ID_1 = 'd37480aa-6394-4fb7-92d4-9fef7b8c9d08';
const ATTACHMENT_ID_2 = 'e48591bb-74a5-4fc8-a3e5-af008c9dae09';
const EVIDENCE_ID_1 = 'f596a2cc-85b6-4fd9-b4f6-bf119daebf10';

const savedDraft = SaveIntakeDraftResponse.parse({ intakeId: IDS.intake, intakeVersion: 1 });
const submitted = SubmitIntakeResponse.parse({
  intakeId: IDS.intake,
  conversationId: IDS.conversation,
  caseId: IDS.case,
  caseReference: 'AV-2611-0281',
  replayed: false,
});

function buildIntakeUploadResponse(count = 2) {
  const attachments = [ATTACHMENT_ID_1, ATTACHMENT_ID_2].slice(0, count).map((attachmentId) => ({
    attachmentId,
    targetType: 'intake' as const,
    targetId: IDS.intake,
    messageId: null,
    status: 'finalized' as const,
    mimeType: 'image/jpeg' as const,
    byteSize: 1024,
    sha256: 'a'.repeat(64),
    exifStripped: true as const,
    createdAt: '2026-11-28T10:00:00+01:00',
  }));
  return MultipartUploadResponse.parse({
    attachments,
    evidenceIds: [EVIDENCE_ID_1],
    replayed: false,
  });
}

function createPhotoFile(name: string, type = 'image/jpeg'): File {
  return new File(['photo-bytes'], name, { type });
}

interface RenderFlowOptions {
  readonly locale?: 'en' | 'de';
  readonly initialCategory?: IntakeCategory | null;
  readonly catalog?: GuestCatalog | null;
}

function renderFlow(
  overrides: Parameters<typeof buildApi>[0],
  localeOrOptions: 'en' | 'de' | RenderFlowOptions = 'en',
) {
  const options: RenderFlowOptions =
    typeof localeOrOptions === 'string' ? { locale: localeOrOptions } : localeOrOptions;
  const api = buildApi(overrides);
  const onSubmitted = vi.fn();
  const catalog = options.catalog === undefined ? buildCatalog() : options.catalog;
  const rendered = render(
    <I18nProvider initialLocale={options.locale ?? 'en'}>
      <IntakeFlow
        api={api}
        catalog={catalog}
        catalogFailed={false}
        onRetryCatalog={vi.fn()}
        reservation={buildReservation()}
        guestName="Sarah Whitfield"
        initialCategory={options.initialCategory}
        onSubmitted={onSubmitted}
      />
    </I18nProvider>,
  );
  return { api, onSubmitted, ...rendered };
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

  it('preselects initialCategory directly on the Detail step and lets the guest go Back to switch categories', async () => {
    const user = userEvent.setup();
    renderFlow({}, { initialCategory: 'wifi' });

    expect(screen.getByRole('heading', { level: 1, name: 'What exactly is happening?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /The internet is very slow/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { level: 1, name: 'How can we help?' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Apartment & equipment/ }));
    expect(screen.getByRole('button', { name: /No hot water/ })).toBeInTheDocument();
  });

  it('applies initialCategory automatically once catalog finishes loading', () => {
    const { rerender, api, onSubmitted } = renderFlow({}, { initialCategory: 'wifi', catalog: null });
    expect(screen.getByText('Loading…')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <IntakeFlow
          api={api}
          catalog={buildCatalog()}
          catalogFailed={false}
          onRetryCatalog={vi.fn()}
          reservation={buildReservation()}
          guestName="Sarah Whitfield"
          initialCategory="wifi"
          onSubmitted={onSubmitted}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'What exactly is happening?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /The internet is very slow/ })).toBeInTheDocument();
  });

  it('uploads attached photos with targetType intake before submitIntake and shows photo count on the pass', async () => {
    const user = userEvent.setup();
    const callOrder: string[] = [];
    const saveIntakeDraft = vi.fn().mockImplementation(async () => {
      callOrder.push('saveIntakeDraft');
      return savedDraft;
    });
    const uploadGuestMedia = vi.fn().mockImplementation(async () => {
      callOrder.push('uploadGuestMedia');
      return buildIntakeUploadResponse(2);
    });
    const submitIntake = vi.fn().mockImplementation(async () => {
      callOrder.push('submitIntake');
      return submitted;
    });

    const { onSubmitted } = renderFlow({ saveIntakeDraft, uploadGuestMedia, submitIntake });

    await user.click(screen.getByRole('button', { name: /Apartment & equipment/ }));
    await user.click(screen.getByRole('button', { name: /No hot water/ }));
    const radiators = screen.getByRole('group', { name: 'Are the radiators cold too?' });
    await user.click(within(radiators).getByRole('button', { name: 'Yes' }));

    const photo1 = createPhotoFile('boiler.jpg');
    const photo2 = createPhotoFile('thermostat.png', 'image/png');
    await user.upload(screen.getByLabelText('Attach photos'), [photo1, photo2]);

    const passPhotos = document.querySelector('[data-draft-pass-photos]');
    expect(passPhotos).not.toBeNull();
    expect(passPhotos).toHaveTextContent('2/5');

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Check your pass' })).toBeInTheDocument();
    expect(document.querySelector('[data-draft-pass-photos]')).toHaveTextContent('2/5');

    await user.click(screen.getByRole('button', { name: 'Looks right' }));
    await screen.findByRole('heading', { level: 1, name: 'How do you want to continue?' });
    await user.click(screen.getByRole('button', { name: /^Chat/ }));

    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
    expect(callOrder).toEqual(['saveIntakeDraft', 'uploadGuestMedia', 'submitIntake']);
    expect(uploadGuestMedia).toHaveBeenCalledTimes(1);
    expect(uploadGuestMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        targetType: 'intake',
        targetId: IDS.intake,
        files: [photo1, photo2],
        clientUploadId: expect.any(String),
      }),
    );
    expect(submitIntake).toHaveBeenCalledTimes(1);
    expect(onSubmitted).toHaveBeenCalledWith(submitted, 'chat');
  });

  it('surfaces photo upload failure and retries with the same clientUploadId before submitting', async () => {
    const user = userEvent.setup();
    const saveIntakeDraft = vi.fn().mockResolvedValue(savedDraft);
    const uploadGuestMedia = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({ status: 0, code: 'upstream_failed', messageKey: 'errors.network', detail: null }),
      )
      .mockResolvedValueOnce(buildIntakeUploadResponse(1));
    const submitIntake = vi.fn().mockResolvedValue(submitted);

    const { onSubmitted } = renderFlow({ saveIntakeDraft, uploadGuestMedia, submitIntake });

    await user.click(screen.getByRole('button', { name: /Apartment & equipment/ }));
    await user.click(screen.getByRole('button', { name: /No hot water/ }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    const photo = createPhotoFile('leak.jpg');
    await user.upload(screen.getByLabelText('Attach photos'), photo);

    await user.click(screen.getByRole('button', { name: 'Looks right' }));
    await screen.findByRole('heading', { level: 1, name: 'How do you want to continue?' });
    await user.click(screen.getByRole('button', { name: /^Chat/ }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("We couldn't upload your photos");
    expect(submitIntake).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Retry photo upload' }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));

    expect(uploadGuestMedia).toHaveBeenCalledTimes(2);
    const firstUpload = uploadGuestMedia.mock.calls[0]?.[0] as { clientUploadId: string };
    const secondUpload = uploadGuestMedia.mock.calls[1]?.[0] as { clientUploadId: string };
    expect(firstUpload.clientUploadId).toBe(secondUpload.clientUploadId);
    expect(saveIntakeDraft).toHaveBeenCalledTimes(1);
    expect(submitIntake).toHaveBeenCalledTimes(1);
  });

  it('lets the guest submit without photos if photo upload fails', async () => {
    const user = userEvent.setup();
    const saveIntakeDraft = vi.fn().mockResolvedValue(savedDraft);
    const uploadGuestMedia = vi
      .fn()
      .mockRejectedValue(
        new ApiClientError({ status: 503, code: 'upstream_failed', messageKey: 'errors.upstream_failed', detail: null }),
      );
    const submitIntake = vi.fn().mockResolvedValue(submitted);

    const { onSubmitted } = renderFlow({ saveIntakeDraft, uploadGuestMedia, submitIntake });

    await user.click(screen.getByRole('button', { name: /Apartment & equipment/ }));
    await user.click(screen.getByRole('button', { name: /No hot water/ }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    await user.upload(screen.getByLabelText('Attach photos'), createPhotoFile('shower.jpg'));
    await user.click(screen.getByRole('button', { name: 'Looks right' }));
    await screen.findByRole('heading', { level: 1, name: 'How do you want to continue?' });
    await user.click(screen.getByRole('button', { name: /^Chat/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't upload your photos");
    expect(submitIntake).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Submit without photos' }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));

    expect(uploadGuestMedia).toHaveBeenCalledTimes(1);
    expect(submitIntake).toHaveBeenCalledTimes(1);
    expect(onSubmitted).toHaveBeenCalledWith(submitted, 'chat');
  });

  it('renders Stitch modal progress rail, DRAFT Case pass with amber provenance badge, separate Repair/Compensation rows, and Detail-step photo dropzone', async () => {
    const user = userEvent.setup();
    renderFlow({}, { initialCategory: 'apartment_equipment' });

    // 5-step progress indicator (step number lives inside the circular badge only, no duplicate "1 Issue")
    const progressNav = screen.getByRole('navigation', { name: 'Progress' });
    expect(within(progressNav).getByText('Issue')).toBeInTheDocument();
    expect(within(progressNav).getByText('Detail')).toBeInTheDocument();
    expect(within(progressNav).getByText('Questions')).toBeInTheDocument();
    expect(within(progressNav).getByText('Check')).toBeInTheDocument();
    expect(within(progressNav).getByText('Channel')).toBeInTheDocument();
    expect(within(progressNav).queryByText('1 Issue')).not.toBeInTheDocument();

    // Right-side Case pass panel with DRAFT tag, amber provenance badge, and separate tracks
    const passArticle = screen.getByRole('article', { name: 'Your case pass' });
    expect(within(passArticle).getByText('DRAFT')).toBeInTheDocument();
    expect(within(passArticle).getByText('Sarah Whitfield')).toBeInTheDocument();
    expect(within(passArticle).getByText('Lindenhof Balcony 21 · Berlin')).toBeInTheDocument();
    expect(within(passArticle).getByText('Your statement · not yet verified')).toBeInTheDocument();
    expect(within(passArticle).getByText('Repair')).toBeInTheDocument();
    expect(within(passArticle).getByText('Compensation')).toBeInTheDocument();
    expect(within(passArticle).getAllByText('Not started')).toHaveLength(2);

    // Optional photo dropzone is available directly on the Detail step with Stitch copy
    expect(screen.getByText('Attach up to 5 photos')).toBeInTheDocument();
    expect(screen.getByText('JPG, PNG, WebP · max 8 MB')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Browse files' })).toBeInTheDocument();

    const photo = createPhotoFile('damp-wall.jpg');
    await user.upload(screen.getByLabelText('Attach photos'), photo);
    expect(screen.getByText('1 / 5 attached')).toBeInTheDocument();
    expect(document.querySelector('[data-draft-pass-photos]')).toHaveTextContent('1/5');
  });
});
