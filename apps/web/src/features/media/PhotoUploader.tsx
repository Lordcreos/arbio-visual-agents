import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
} from 'react';
import { AlertCircle, Camera, ImagePlus, Upload, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Button } from '../../components/ui/Button';
import {
  DURATION_ENTER_S,
  EASE_OUT,
  TRANSITION_EXIT,
  TRANSITION_INSTANT,
} from '../../components/ui/motion';
import { cn } from '../../lib/cn';
import {
  formatPhotoSize,
  interpolateMediaLabel,
  MAX_PHOTO_BYTES,
  MAX_PHOTOS_PER_TARGET,
  PHOTO_INPUT_ACCEPT,
  PHOTO_VALIDATION_ERROR_CODES,
  validatePhotoFiles,
  type PhotoValidationRejection,
} from './media-types';

export const PHOTO_UPLOADER_VARIANTS = {
  DROPZONE: 'dropzone',
  COMPACT: 'compact',
} as const;
export type PhotoUploaderVariant =
  (typeof PHOTO_UPLOADER_VARIANTS)[keyof typeof PHOTO_UPLOADER_VARIANTS];

export interface PhotoUploaderLabels {
  readonly dropzoneLabel: string;
  readonly fileInputLabel: string;
  readonly dropzoneTitle: string;
  readonly dropzoneHint: string;
  readonly dropActiveTitle: string;
  readonly chooseButton: string;
  readonly addMoreButton: string;
  readonly limitReached: string;
  readonly countSummary: string;
  readonly removePhoto: string;
  readonly uploading: string;
  readonly errorUnsupportedType: string;
  readonly errorTooLarge: string;
  readonly errorEmptyFile: string;
  readonly errorTooManyFiles: string;
  readonly dismissError: string;
}

export const DEFAULT_PHOTO_UPLOADER_LABELS: PhotoUploaderLabels = {
  dropzoneLabel: 'Photo upload dropzone',
  fileInputLabel: 'Attach photos',
  dropzoneTitle: 'Add photos or drop them here',
  dropzoneHint: 'JPG, PNG, WebP or HEIC · Up to {{maxFiles}} photos, {{maxSizeMb}} MB each · Paste supported',
  dropActiveTitle: 'Drop photos to attach',
  chooseButton: 'Choose photos',
  addMoreButton: 'Add photos',
  limitReached: 'Photo limit reached ({{count}}/{{maxFiles}})',
  countSummary: '{{count}} of {{maxFiles}} photos',
  removePhoto: 'Remove {{name}}',
  uploading: 'Uploading photos…',
  errorUnsupportedType: '{{name}} is not a supported format (JPG, PNG, WebP, or HEIC).',
  errorTooLarge: '{{name}} exceeds the {{maxSizeMb}} MB limit.',
  errorEmptyFile: '{{name}} is empty and could not be attached.',
  errorTooManyFiles: 'You can attach up to {{maxFiles}} photos total.',
  dismissError: 'Dismiss notice',
};

export interface PhotoUploaderProps {
  readonly files: readonly File[];
  readonly onFilesChange: (nextFiles: File[]) => void;
  /** Number of photos already persisted on the target intake or case. */
  readonly existingCount?: number;
  readonly maxFiles?: number;
  readonly maxBytes?: number;
  readonly disabled?: boolean;
  readonly isUploading?: boolean;
  readonly variant?: PhotoUploaderVariant;
  readonly labels?: Partial<PhotoUploaderLabels>;
  readonly onValidationError?: (rejections: readonly PhotoValidationRejection[]) => void;
  readonly className?: string;
}

/**
 * Extracts image files from a clipboard `DataTransfer` (supports both `.files` and `.items`).
 * Useful inside parent chat composers to pipe pasted screenshots directly into photo validation.
 */
export function extractFilesFromClipboard(clipboardData: DataTransfer | null | undefined): File[] {
  if (!clipboardData) return [];

  const collected: File[] = [];
  if (clipboardData.items && clipboardData.items.length > 0) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) collected.push(file);
      }
    }
  }

  if (collected.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    for (const file of Array.from(clipboardData.files)) {
      collected.push(file);
    }
  }

  return collected;
}

function formatRejectionMessage(
  rejection: PhotoValidationRejection,
  labels: PhotoUploaderLabels,
  maxFiles: number,
  maxSizeMb: number,
): string {
  switch (rejection.code) {
    case PHOTO_VALIDATION_ERROR_CODES.UNSUPPORTED_TYPE:
      return interpolateMediaLabel(labels.errorUnsupportedType, {
        name: rejection.fileName,
        maxFiles,
        maxSizeMb,
      });
    case PHOTO_VALIDATION_ERROR_CODES.FILE_TOO_LARGE:
      return interpolateMediaLabel(labels.errorTooLarge, {
        name: rejection.fileName,
        maxFiles,
        maxSizeMb,
      });
    case PHOTO_VALIDATION_ERROR_CODES.EMPTY_FILE:
      return interpolateMediaLabel(labels.errorEmptyFile, {
        name: rejection.fileName,
        maxFiles,
        maxSizeMb,
      });
    case PHOTO_VALIDATION_ERROR_CODES.TOO_MANY_FILES:
      return interpolateMediaLabel(labels.errorTooManyFiles, {
        name: rejection.fileName,
        maxFiles,
        maxSizeMb,
      });
  }
}

function safeCreateObjectUrl(file: File): string | null {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }
  return URL.createObjectURL(file);
}

function safeRevokeObjectUrl(url: string): void {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

export function PhotoUploader({
  files,
  onFilesChange,
  existingCount = 0,
  maxFiles = MAX_PHOTOS_PER_TARGET,
  maxBytes = MAX_PHOTO_BYTES,
  disabled = false,
  isUploading = false,
  variant = PHOTO_UPLOADER_VARIANTS.DROPZONE,
  labels: labelOverrides,
  onValidationError,
  className,
}: PhotoUploaderProps) {
  const inputId = useId();
  const reduceMotion = useReducedMotion();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const objectUrlsRef = useRef<Map<File, string>>(new Map());

  const [isDragging, setIsDragging] = useState(false);
  const [validationMessages, setValidationMessages] = useState<string[]>([]);
  const [previewUrls, setPreviewUrls] = useState<ReadonlyMap<File, string>>(() => new Map());

  const labels: PhotoUploaderLabels = {
    ...DEFAULT_PHOTO_UPLOADER_LABELS,
    ...labelOverrides,
  };

  const maxSizeMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
  const totalCount = Math.max(0, existingCount) + files.length;
  const remainingSlots = Math.max(0, maxFiles - totalCount);
  const isAtLimit = remainingSlots === 0;
  const isInteractive = !disabled && !isUploading && !isAtLimit;

  // Sync object URLs with the active file list and revoke any removed entries immediately.
  useEffect(() => {
    const map = objectUrlsRef.current;
    const currentSet = new Set(files);
    let changed = false;

    for (const [trackedFile, url] of map.entries()) {
      if (!currentSet.has(trackedFile)) {
        safeRevokeObjectUrl(url);
        map.delete(trackedFile);
        changed = true;
      }
    }

    for (const file of files) {
      if (!map.has(file)) {
        const url = safeCreateObjectUrl(file);
        if (url !== null) {
          map.set(file, url);
          changed = true;
        }
      }
    }

    if (changed) {
      setPreviewUrls(new Map(map));
    }
  }, [files]);

  // Revoke all remaining object URLs on unmount to prevent memory leaks.
  useEffect(() => {
    const map = objectUrlsRef.current;
    return () => {
      for (const url of map.values()) {
        safeRevokeObjectUrl(url);
      }
      map.clear();
    };
  }, []);

  const addCandidateFiles = (incoming: readonly File[] | FileList) => {
    if (disabled || isUploading) return;
    const result = validatePhotoFiles(incoming, totalCount, { maxFiles, maxBytes });

    if (result.rejected.length > 0) {
      const seen = new Set<string>();
      const messages: string[] = [];
      for (const rejection of result.rejected) {
        const formatted = formatRejectionMessage(rejection, labels, maxFiles, maxSizeMb);
        if (!seen.has(formatted)) {
          seen.add(formatted);
          messages.push(formatted);
        }
      }
      setValidationMessages(messages);
      onValidationError?.(result.rejected);
    } else if (result.accepted.length > 0) {
      setValidationMessages([]);
    }

    if (result.accepted.length > 0) {
      onFilesChange([...files, ...result.accepted]);
    }
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files;
    if (selected && selected.length > 0) {
      addCandidateFiles(selected);
    }
    // Reset so re-selecting the same file after removing it fires onChange again.
    event.target.value = '';
  };

  const handleOpenPicker = () => {
    if (!isInteractive) return;
    inputRef.current?.click();
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!isInteractive) return;
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!isInteractive) return;
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (!isInteractive) return;
    const dropped = event.dataTransfer.files;
    if (dropped && dropped.length > 0) {
      addCandidateFiles(dropped);
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (!isInteractive) return;
    const pastedFiles = extractFilesFromClipboard(event.clipboardData);
    if (pastedFiles.length > 0) {
      event.preventDefault();
      addCandidateFiles(pastedFiles);
    }
  };

  const handleRemoveFile = (indexToRemove: number) => {
    if (disabled || isUploading) return;
    const removed = files[indexToRemove];
    if (removed) {
      const existingUrl = objectUrlsRef.current.get(removed);
      if (existingUrl) {
        safeRevokeObjectUrl(existingUrl);
        objectUrlsRef.current.delete(removed);
        setPreviewUrls(new Map(objectUrlsRef.current));
      }
    }
    setValidationMessages([]);
    onFilesChange(files.filter((_file, index) => index !== indexToRemove));
  };

  const countText = isAtLimit
    ? interpolateMediaLabel(labels.limitReached, { count: totalCount, maxFiles })
    : interpolateMediaLabel(labels.countSummary, { count: totalCount, maxFiles });

  const hintText = interpolateMediaLabel(labels.dropzoneHint, {
    maxFiles,
    maxSizeMb,
  });

  return (
    <div
      className={cn('flex flex-col gap-3', className)}
      onPaste={handlePaste}
      data-photo-uploader
    >
      <input
        id={inputId}
        ref={inputRef}
        type="file"
        accept={PHOTO_INPUT_ACCEPT}
        multiple
        disabled={!isInteractive}
        onChange={handleFileInputChange}
        aria-label={labels.fileInputLabel}
        className="sr-only"
      />

      {variant === PHOTO_UPLOADER_VARIANTS.COMPACT ? (
        <div
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          data-drag-active={isDragging ? 'true' : 'false'}
          className={cn(
            'flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3 py-2',
            'transition-[border-color,background-color,box-shadow] duration-150 ease-standard motion-reduce:transition-none',
            isDragging
              ? 'border-accent bg-accent/8 ring-2 ring-accent/20'
              : 'border-border/90 bg-surface-sunken/55',
            !isInteractive && 'opacity-70',
          )}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <Button
              type="button"
              variant="secondary"
              size="md"
              disabled={!isInteractive}
              onClick={handleOpenPicker}
              className="min-h-11 shrink-0"
            >
              <Camera className="size-4" aria-hidden="true" />
              <span>{files.length > 0 ? labels.addMoreButton : labels.chooseButton}</span>
            </Button>
            <span className="font-code text-xs text-text-muted tabular-nums">
              {isUploading ? labels.uploading : countText}
            </span>
          </div>
          {isDragging && (
            <span className="text-xs font-medium text-accent-text">{labels.dropActiveTitle}</span>
          )}
        </div>
      ) : (
        <div
          role="region"
          aria-label={labels.dropzoneLabel}
          tabIndex={0}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          data-drag-active={isDragging ? 'true' : 'false'}
          className={cn(
            'group relative flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed px-5 py-6 text-center',
            'transition-[border-color,background-color,box-shadow] duration-150 ease-standard motion-reduce:transition-none',
            isDragging
              ? 'border-accent bg-accent/8 shadow-raised ring-2 ring-accent/20'
              : 'border-border-strong/85 bg-surface-sunken/45 hover:border-border-strong hover:bg-surface-sunken/70',
            !isInteractive && 'opacity-70',
          )}
        >
          <div
            aria-hidden="true"
            className={cn(
              'inline-flex size-11 items-center justify-center rounded-full border shadow-2xs',
              'transition-colors duration-150 ease-standard motion-reduce:transition-none',
              isDragging
                ? 'border-accent/35 bg-accent/15 text-accent-text'
                : 'border-border/90 bg-surface-raised text-text-muted',
            )}
          >
            {isDragging ? <Upload className="size-5" /> : <ImagePlus className="size-5" />}
          </div>

          <div className="flex max-w-[44ch] flex-col gap-1">
            <p className="text-sm font-semibold tracking-[-0.01em] text-text">
              {isUploading
                ? labels.uploading
                : isDragging
                  ? labels.dropActiveTitle
                  : labels.dropzoneTitle}
            </p>
            <p className="text-xs leading-relaxed text-text-muted">{hintText}</p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-0.5">
            <Button
              type="button"
              variant="secondary"
              size="md"
              disabled={!isInteractive}
              onClick={handleOpenPicker}
              className="min-h-11"
            >
              <Camera className="size-4" aria-hidden="true" />
              <span>{files.length > 0 ? labels.addMoreButton : labels.chooseButton}</span>
            </Button>
            <span className="font-code text-xs text-text-subtle tabular-nums">{countText}</span>
          </div>
        </div>
      )}

      <AnimatePresence initial={false}>
        {validationMessages.length > 0 && (
          <motion.div
            key="validation-alert"
            role="alert"
            initial={reduceMotion ? false : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0, transition: TRANSITION_INSTANT } : { opacity: 0, y: -4, transition: TRANSITION_EXIT }}
            transition={reduceMotion ? TRANSITION_INSTANT : { duration: DURATION_ENTER_S, ease: EASE_OUT }}
            className="flex items-start justify-between gap-2 rounded-xl border border-changed/35 bg-changed-tint px-3.5 py-2.5 text-xs text-changed-text"
          >
            <div className="flex items-start gap-2 pt-0.5">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <ul className="flex flex-col gap-1">
                {validationMessages.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            </div>
            <button
              type="button"
              onClick={() => setValidationMessages([])}
              aria-label={labels.dismissError}
              className="inline-flex size-11 -my-2 -mr-2 shrink-0 cursor-pointer items-center justify-center rounded-lg text-changed-text hover:bg-changed/15"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {files.length > 0 && (
        <ul
          aria-label={countText}
          className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-5"
        >
          {files.map((file, index) => {
            const previewUrl = previewUrls.get(file) ?? null;
            const fileName = file.name || `photo-${index + 1}`;
            const removeLabel = interpolateMediaLabel(labels.removePhoto, { name: fileName });

            return (
              <li
                key={`${file.name}-${file.size}-${file.lastModified}-${index}`}
                className="group relative flex flex-col overflow-hidden rounded-xl border border-border/90 bg-surface-raised shadow-2xs"
              >
                <div className="relative aspect-[4/3] w-full overflow-hidden bg-surface-sunken">
                  {previewUrl ? (
                    <img
                      src={previewUrl}
                      alt={fileName}
                      className="size-full object-cover"
                    />
                  ) : (
                    <div className="flex size-full items-center justify-center text-text-subtle">
                      <ImagePlus className="size-5" aria-hidden="true" />
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={disabled || isUploading}
                    onClick={() => handleRemoveFile(index)}
                    aria-label={removeLabel}
                    className={cn(
                      'absolute top-0 right-0 inline-flex size-11 cursor-pointer items-center justify-center',
                      'disabled:cursor-not-allowed disabled:opacity-45',
                    )}
                  >
                    <span className="inline-flex size-7 items-center justify-center rounded-full border border-border/80 bg-surface-raised/90 text-text shadow-xs backdrop-blur-sm transition-transform duration-150 ease-standard group-hover:scale-105 motion-reduce:transition-none motion-reduce:group-hover:scale-100">
                      <X className="size-3.5" aria-hidden="true" />
                    </span>
                  </button>
                </div>

                <div className="flex items-center justify-between gap-1.5 px-2.5 py-1.5">
                  <span className="truncate text-[11.5px] font-medium text-text" title={fileName}>
                    {fileName}
                  </span>
                  <span className="shrink-0 font-code text-[10.5px] text-text-subtle tabular-nums">
                    {formatPhotoSize(file.size)}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
