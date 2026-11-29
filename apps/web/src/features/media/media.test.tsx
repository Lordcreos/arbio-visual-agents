import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractFilesFromClipboard,
  formatPhotoSize,
  MAX_PHOTO_BYTES,
  MAX_PHOTOS_PER_TARGET,
  PHOTO_VALIDATION_ERROR_CODES,
  PhotoGallery,
  PhotoUploader,
  validatePhotoFiles,
  type MediaPhotoItem,
} from './index';

function makeFile(name: string, size: number, type: string): File {
  const file = new File(['x'], name, { type, lastModified: 1_700_000_000_000 });
  Object.defineProperty(file, 'size', { value: size, configurable: true });
  return file;
}

describe('media validation helpers', () => {
  it('accepts valid jpg, jpeg, png, webp, and heic files (including empty-MIME heic)', () => {
    const files = [
      makeFile('bathroom.jpg', 1024, 'image/jpeg'),
      makeFile('sink.jpeg', 2048, 'image/jpeg'),
      makeFile('lock.png', 3072, 'image/png'),
      makeFile('window.webp', 4096, 'image/webp'),
      makeFile('balcony.heic', 5120, ''),
    ];

    const result = validatePhotoFiles(files, 0);
    expect(result.accepted).toHaveLength(5);
    expect(result.rejected).toHaveLength(0);
    expect(result.remainingSlots).toBe(0);
  });

  it('rejects unsupported types, empty files, oversized files (> 8 MiB), and excess files (> 5 total)', () => {
    const valid1 = makeFile('ok-1.jpg', 1000, 'image/jpeg');
    const valid2 = makeFile('ok-2.png', 2000, 'image/png');
    const excess = makeFile('ok-3.webp', 3000, 'image/webp');
    const badMime = makeFile('invoice.pdf', 1000, 'application/pdf');
    const spoofedMime = makeFile('trick.jpg', 1000, 'image/svg+xml');
    const tooLarge = makeFile('huge.jpg', MAX_PHOTO_BYTES + 1, 'image/jpeg');
    const empty = makeFile('empty.png', 0, 'image/png');

    const result = validatePhotoFiles(
      [badMime, spoofedMime, tooLarge, empty, valid1, valid2, excess],
      3,
    );

    expect(result.accepted).toEqual([valid1, valid2]);
    expect(result.remainingSlots).toBe(0);
    expect(result.rejected.map((r) => [r.fileName, r.code])).toEqual([
      ['invoice.pdf', PHOTO_VALIDATION_ERROR_CODES.UNSUPPORTED_TYPE],
      ['trick.jpg', PHOTO_VALIDATION_ERROR_CODES.UNSUPPORTED_TYPE],
      ['huge.jpg', PHOTO_VALIDATION_ERROR_CODES.FILE_TOO_LARGE],
      ['empty.png', PHOTO_VALIDATION_ERROR_CODES.EMPTY_FILE],
      ['ok-3.webp', PHOTO_VALIDATION_ERROR_CODES.TOO_MANY_FILES],
    ]);
  });

  it('formats byte sizes into concise labels', () => {
    expect(formatPhotoSize(512)).toBe('512 B');
    expect(formatPhotoSize(42 * 1024)).toBe('42 KB');
    expect(formatPhotoSize(2.5 * 1024 * 1024)).toBe('2.5 MB');
  });

  it('extracts files from clipboard items and files fallback', () => {
    const pasted = makeFile('paste.png', 1024, 'image/png');
    const fromItems = extractFilesFromClipboard({
      items: [{ kind: 'file', getAsFile: () => pasted }],
      files: [],
    } as unknown as DataTransfer);
    expect(fromItems).toEqual([pasted]);

    const fromFiles = extractFilesFromClipboard({
      items: [],
      files: [pasted],
    } as unknown as DataTransfer);
    expect(fromFiles).toEqual([pasted]);
  });
});

describe('PhotoUploader', () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  let createObjectURLSpy: ReturnType<typeof vi.fn>;
  let revokeObjectURLSpy: ReturnType<typeof vi.fn>;
  let urlCounter = 0;

  beforeEach(() => {
    urlCounter = 0;
    createObjectURLSpy = vi.fn(() => `blob:test-photo-${++urlCounter}`);
    revokeObjectURLSpy = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectURLSpy,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectURLSpy,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(URL, 'createObjectURL', {
      value: originalCreateObjectURL,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: originalRevokeObjectURL,
      configurable: true,
      writable: true,
    });
  });

  function ControlledUploader({
    initialFiles = [],
    existingCount = 0,
  }: {
    initialFiles?: File[];
    existingCount?: number;
  }) {
    const [files, setFiles] = useState<File[]>(initialFiles);
    return (
      <PhotoUploader
        files={files}
        onFilesChange={setFiles}
        existingCount={existingCount}
      />
    );
  }

  it('adds valid photos via file picker, shows previews, revokes URL on remove and unmount', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<ControlledUploader />);

    const input = screen.getByLabelText('Attach photos') as HTMLInputElement;
    const file1 = makeFile('leak.jpg', 250_000, 'image/jpeg');
    const file2 = makeFile('tile.png', 180_000, 'image/png');

    fireEvent.change(input, { target: { files: [file1, file2] } });

    expect(await screen.findByAltText('leak.jpg')).toHaveAttribute('src', 'blob:test-photo-1');
    expect(screen.getByAltText('tile.png')).toHaveAttribute('src', 'blob:test-photo-2');
    expect(screen.getByText('2 of 5 photos')).toBeInTheDocument();

    // Remove the first file -> its blob URL is revoked immediately
    await user.click(screen.getByRole('button', { name: 'Remove leak.jpg' }));
    expect(screen.queryByAltText('leak.jpg')).not.toBeInTheDocument();
    expect(revokeObjectURLSpy).toHaveBeenCalledWith('blob:test-photo-1');

    // Unmount -> remaining blob URL is revoked
    unmount();
    expect(revokeObjectURLSpy).toHaveBeenCalledWith('blob:test-photo-2');
  });

  it('supports drag-and-drop and clipboard paste, and surfaces validation errors', async () => {
    render(<ControlledUploader />);

    const dropzone = screen.getByRole('region', { name: 'Photo upload dropzone' });
    const droppedValid = makeFile('drop.webp', 120_000, 'image/webp');
    const droppedInvalid = makeFile('notes.pdf', 10_000, 'application/pdf');

    fireEvent.dragEnter(dropzone, { dataTransfer: { files: [droppedValid] } });
    expect(dropzone).toHaveAttribute('data-drag-active', 'true');

    fireEvent.drop(dropzone, { dataTransfer: { files: [droppedValid, droppedInvalid] } });
    expect(dropzone).toHaveAttribute('data-drag-active', 'false');

    expect(await screen.findByAltText('drop.webp')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('notes.pdf is not a supported format');

    const pastedFile = makeFile('clipboard.png', 64_000, 'image/png');
    fireEvent.paste(dropzone, {
      clipboardData: {
        items: [{ kind: 'file', getAsFile: () => pastedFile }],
        files: [pastedFile],
      },
    });

    expect(await screen.findByAltText('clipboard.png')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('disables the picker when existingCount reaches MAX_PHOTOS_PER_TARGET', () => {
    render(<ControlledUploader existingCount={MAX_PHOTOS_PER_TARGET} />);
    expect(screen.getByRole('button', { name: 'Choose photos' })).toBeDisabled();
    expect(screen.getByText('Photo limit reached (5/5)')).toBeInTheDocument();
  });
});

describe('PhotoGallery & PhotoLightbox', () => {
  const samplePhotos: MediaPhotoItem[] = [
    {
      attachmentId: '11111111-1111-4111-8111-111111111111',
      signedUrl: 'https://storage.arbio.test/photo-1.jpg',
      expiresAt: '2026-11-28T15:00:00.000Z',
      mimeType: 'image/jpeg',
      byteSize: 420 * 1024,
      createdAt: '2026-11-28T14:15:00.000Z',
      caption: 'Water pooling beneath radiator valve',
      provenance: 'Guest photo · AI observation (unverified)',
      aiReviewed: true,
    },
    {
      attachmentId: '22222222-2222-4222-8222-222222222222',
      signedUrl: 'https://storage.arbio.test/photo-2.png',
      expiresAt: '2026-11-28T15:00:00.000Z',
      mimeType: 'image/png',
      byteSize: 1.5 * 1024 * 1024,
      createdAt: '2026-11-28T14:16:00.000Z',
      caption: 'Close-up of shutoff valve',
      aiReviewed: false,
    },
  ];

  it('renders thumbnails with metadata and AI-reviewed badge, and supports lightbox keyboard navigation', async () => {
    const user = userEvent.setup();
    render(<PhotoGallery photos={samplePhotos} />);

    expect(screen.getByText('420 KB')).toBeInTheDocument();
    expect(screen.getByText('1.5 MB')).toBeInTheDocument();
    expect(screen.getByText('AI-reviewed')).toBeInTheDocument();

    // Open lightbox on first photo
    await user.click(screen.getByRole('button', { name: 'Inspect photo 1 of 2' }));

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    expect(screen.getByText('Water pooling beneath radiator valve')).toBeInTheDocument();
    expect(screen.getByText('Guest photo · AI observation (unverified)')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open in new tab' })).toHaveAttribute(
      'href',
      'https://storage.arbio.test/photo-1.jpg',
    );
    expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute(
      'href',
      'https://storage.arbio.test/photo-1.jpg',
    );

    // ArrowRight moves to photo 2
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByText('2 / 2')).toBeInTheDocument();
    expect(screen.getByText('Close-up of shutoff valve')).toBeInTheDocument();

    // ArrowLeft returns to photo 1
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByText('1 / 2')).toBeInTheDocument();

    // Escape closes the lightbox
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('auto-refreshes an expired signed URL on thumbnail error and supports manual retry fallback', async () => {
    const user = userEvent.setup();
    const onRefreshUrl = vi
      .fn<(id: string) => Promise<string | void>>()
      .mockResolvedValueOnce('https://storage.arbio.test/photo-1-refreshed.jpg')
      .mockResolvedValueOnce('https://storage.arbio.test/photo-1-refreshed-2.jpg');

    render(<PhotoGallery photos={[samplePhotos[0]!]} onRefreshUrl={onRefreshUrl} />);

    const img = screen.getByAltText('Case photo 1');
    fireEvent.error(img);

    await waitFor(() => {
      expect(onRefreshUrl).toHaveBeenCalledTimes(1);
      expect(onRefreshUrl).toHaveBeenCalledWith(samplePhotos[0]!.attachmentId);
    });

    await waitFor(() => {
      expect(screen.getByAltText('Case photo 1')).toHaveAttribute(
        'src',
        'https://storage.arbio.test/photo-1-refreshed.jpg',
      );
    });

    // If the refreshed image also errors, show manual Refresh button (no infinite auto-loop)
    fireEvent.error(screen.getByAltText('Case photo 1'));
    expect(onRefreshUrl).toHaveBeenCalledTimes(1);

    const retryButton = await screen.findByRole('button', { name: 'Refresh' });
    await user.click(retryButton);

    await waitFor(() => {
      expect(onRefreshUrl).toHaveBeenCalledTimes(2);
      expect(screen.getByAltText('Case photo 1')).toHaveAttribute(
        'src',
        'https://storage.arbio.test/photo-1-refreshed-2.jpg',
      );
    });
  });
});
