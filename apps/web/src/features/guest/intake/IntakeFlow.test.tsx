import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SaveIntakeDraftResponse, SubmitIntakeResponse } from '@arbio/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../../i18n';
import { ApiClientError } from '../../../lib/api-client';
import { MAX_PHOTO_BYTES, MultipartUploadResponse } from '../../../lib/media-types';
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

  describe('Check step photo attachments', () => {
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    let blobSeq = 0;

    beforeEach(() => {
      blobSeq = 0;
      Object.defineProperty(URL, 'createObjectURL', {
        writable: true,
        configurable: true,
        value: vi.fn(() => `blob:mock-preview-${++blobSeq}`),
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        writable: true,
        configurable: true,
        value: vi.fn(),
      });
    });

    afterEach(() => {
      Object.defineProperty(URL, 'createObjectURL', {
        writable: true,
        configurable: true,
        value: originalCreateObjectUrl,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        writable: true,
        configurable: true,
        value: originalRevokeObjectUrl,
      });
    });

    const uploadSuccess = MultipartUploadResponse.parse({
      attachments: [
        {
          attachmentId: '11111111-1111-4111-8111-111111111111',
          targetType: 'intake',
          targetId: IDS.intake,
          messageId: null,
          status: 'finalized',
          mimeType: 'image/jpeg',
          byteSize: 2048,
          sha256: 'a'.repeat(64),
          exifStripped: true,
          createdAt: '2026-11-28T10:00:00.000Z',
        },
      ],
      evidenceIds: ['22222222-2222-4222-8222-222222222222'],
      replayed: false,
    });

    async function goToCheckStep(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole('button', { name: /Apartment & equipment/ }));
      await user.click(screen.getByRole('button', { name: /No hot water/ }));
      await user.click(screen.getByRole('button', { name: 'Continue' }));
      expect(screen.getByRole('heading', { level: 1, name: 'Check your pass' })).toBeInTheDocument();
    }

    function getPhotoFileInput(): HTMLInputElement {
      const input = document.querySelector<HTMLInputElement>('input[type="file"][data-photo-input="files"]');
      if (!input) throw new Error('Expected photo file input');
      return input;
    }

    it('exposes a single accessible "Add photos" button without duplicating hidden file inputs', async () => {
      const user = userEvent.setup();
      renderFlow({});
      await goToCheckStep(user);

      expect(screen.getAllByRole('button', { name: 'Add photos' })).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Take photo' })).toHaveLength(1);
      const inputs = document.querySelectorAll<HTMLInputElement>('input[type="file"]');
      expect(inputs.length).toBeGreaterThanOrEqual(2);
      for (const input of inputs) {
        expect(input).toHaveAttribute('aria-hidden', 'true');
        expect(input).toHaveAttribute('tabindex', '-1');
      }
    });

    it('shows preview thumbnail, allows removing before sending, and uploads kept photo after saveIntakeDraft before Channel step', async () => {
      const user = userEvent.setup();
      const callOrder: string[] = [];
      const saveIntakeDraft = vi.fn().mockImplementation(async () => {
        callOrder.push('saveIntakeDraft');
        return savedDraft;
      });
      const uploadGuestMedia = vi.fn().mockImplementation(async () => {
        callOrder.push('uploadGuestMedia');
        return uploadSuccess;
      });

      renderFlow({ saveIntakeDraft, uploadGuestMedia });
      await goToCheckStep(user);

      const firstPhoto = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'discard.jpg', { type: 'image/jpeg' });
      const keptPhoto = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'leak.jpg', { type: 'image/jpeg' });

      await user.upload(getPhotoFileInput(), firstPhoto);
      const firstImg = screen.getByRole('img', { name: 'discard.jpg' });
      expect(firstImg).toHaveAttribute('src', 'blob:mock-preview-1');

      // Remove before sending
      await user.click(screen.getByRole('button', { name: 'Remove discard.jpg' }));
      expect(screen.queryByRole('img', { name: 'discard.jpg' })).not.toBeInTheDocument();
      expect(uploadGuestMedia).not.toHaveBeenCalled();

      // Attach kept photo and confirm
      await user.upload(getPhotoFileInput(), keptPhoto);
      const keptImg = screen.getByRole('img', { name: 'leak.jpg' });
      expect(keptImg).toHaveAttribute('src', 'blob:mock-preview-2');

      await user.click(screen.getByRole('button', { name: 'Looks right' }));
      await screen.findByRole('heading', { level: 1, name: 'How do you want to continue?' });

      expect(callOrder).toEqual(['saveIntakeDraft', 'uploadGuestMedia']);
      expect(uploadGuestMedia).toHaveBeenCalledTimes(1);
      expect(uploadGuestMedia).toHaveBeenCalledWith(
        expect.objectContaining({
          targetType: 'intake',
          files: [keptPhoto],
        }),
      );
    });

    it('rejects oversized (>8 MB) and wrong-type (SVG) files with an honest alert without uploading', async () => {
      const user = userEvent.setup({ applyAccept: false });
      const uploadGuestMedia = vi.fn();
      renderFlow({ uploadGuestMedia });
      await goToCheckStep(user);

      const oversized = new File(['x'], 'huge.jpg', { type: 'image/jpeg' });
      Object.defineProperty(oversized, 'size', { value: MAX_PHOTO_BYTES + 1, configurable: true });
      await user.upload(getPhotoFileInput(), oversized);

      expect(screen.getByRole('alert')).toHaveTextContent('larger than 8 MB');
      expect(screen.queryByRole('img', { name: 'huge.jpg' })).not.toBeInTheDocument();

      const svg = new File(['<svg></svg>'], 'diagram.svg', { type: 'image/svg+xml' });
      await user.upload(getPhotoFileInput(), svg);

      expect(screen.getByRole('alert')).toHaveTextContent('Unsupported file type');
      expect(uploadGuestMedia).not.toHaveBeenCalled();
    });

    it('stays on Check step with an honest error on upload failure and retries with the same clientUploadId', async () => {
      const user = userEvent.setup();
      const saveIntakeDraft = vi.fn().mockResolvedValue(savedDraft);
      const uploadGuestMedia = vi
        .fn()
        .mockRejectedValueOnce(
          new ApiClientError({
            status: 503,
            code: 'upstream_failed',
            messageKey: 'errors.upstream_failed',
            detail: 'Storage unavailable',
          }),
        )
        .mockResolvedValueOnce(uploadSuccess);

      renderFlow({ saveIntakeDraft, uploadGuestMedia });
      await goToCheckStep(user);

      const photo = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'boiler.jpg', { type: 'image/jpeg' });
      await user.upload(getPhotoFileInput(), photo);

      await user.click(screen.getByRole('button', { name: 'Looks right' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('temporarily unavailable');
      expect(screen.getByRole('heading', { level: 1, name: 'Check your pass' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Retry boiler.jpg' })).toBeInTheDocument();

      // Retry by confirming again — reuses same clientUploadId and advances to Channel step
      await user.click(screen.getByRole('button', { name: 'Looks right' }));
      await screen.findByRole('heading', { level: 1, name: 'How do you want to continue?' });

      expect(uploadGuestMedia).toHaveBeenCalledTimes(2);
      const firstUploadId = (uploadGuestMedia.mock.calls[0]?.[0] as { clientUploadId: string }).clientUploadId;
      const secondUploadId = (uploadGuestMedia.mock.calls[1]?.[0] as { clientUploadId: string }).clientUploadId;
      expect(firstUploadId).toBe(secondUploadId);
    });
  });
});
