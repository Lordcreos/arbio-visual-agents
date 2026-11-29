import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cpu,
  Eye,
  FileWarning,
  ImageOff,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import type { Evidence } from '@arbio/contracts';
import { useAuth } from '../../../../auth/AuthProvider';
import { Badge, type BadgeProps } from '../../../../components/ui/badge';
import { Button } from '../../../../components/ui/Button';
import { Card } from '../../../../components/ui/card';
import { useI18n, type TranslationKey } from '../../../../i18n';
import { cn } from '../../../../lib/cn';
import { formatDateTime, formatTime } from '../../../../lib/format';
import {
  formatByteSize,
  parseStoredPhotoEvidenceData,
  type StoredPhotoEvidenceData,
  type VisionConsistency,
  type VisionIssueSeverity,
  type VisionIssueType,
} from '../../../../lib/media-types';
import { formatPercent } from '../../lib/labels';

export interface EvidencePanelProps {
  readonly evidence: readonly Evidence[];
}

interface ParsedPhotoEvidence {
  readonly record: Evidence;
  readonly data: StoredPhotoEvidenceData;
}

const CONSISTENCY_KEY: Readonly<Record<VisionConsistency, TranslationKey>> = {
  yes: 'audit.evidence.consistency.yes',
  partly: 'audit.evidence.consistency.partly',
  no: 'audit.evidence.consistency.no',
  unclear: 'audit.evidence.consistency.unclear',
};

const CONSISTENCY_VARIANT: Readonly<Record<VisionConsistency, NonNullable<BadgeProps['variant']>>> = {
  yes: 'accent',
  partly: 'changed',
  no: 'blocked',
  unclear: 'waiting',
};

const ISSUE_TYPE_KEY: Readonly<Record<VisionIssueType, TranslationKey>> = {
  cleanliness: 'audit.evidence.issue_type.cleanliness',
  damage: 'audit.evidence.issue_type.damage',
  mould: 'audit.evidence.issue_type.mould',
  pest: 'audit.evidence.issue_type.pest',
  water_leak: 'audit.evidence.issue_type.water_leak',
  appliance: 'audit.evidence.issue_type.appliance',
  safety_hazard: 'audit.evidence.issue_type.safety_hazard',
  other: 'audit.evidence.issue_type.other',
};

const SEVERITY_KEY: Readonly<Record<VisionIssueSeverity, TranslationKey>> = {
  low: 'audit.evidence.severity.low',
  medium: 'audit.evidence.severity.medium',
  high: 'audit.evidence.severity.high',
};

const SEVERITY_VARIANT: Readonly<Record<VisionIssueSeverity, NonNullable<BadgeProps['variant']>>> = {
  low: 'default',
  medium: 'changed',
  high: 'blocked',
};

function provenanceKey(status: StoredPhotoEvidenceData['analysisStatus']): TranslationKey {
  if (status === 'completed') return 'audit.evidence.provenance_badge';
  if (status === 'failed') return 'audit.evidence.provenance_failed';
  return 'audit.evidence.provenance_pending';
}

function provenanceVariant(status: StoredPhotoEvidenceData['analysisStatus']): NonNullable<BadgeProps['variant']> {
  if (status === 'completed') return 'accent';
  if (status === 'failed') return 'blocked';
  return 'waiting';
}

function hasSafetyHazard(data: StoredPhotoEvidenceData): boolean {
  const obs = data.observation;
  if (!obs) return false;
  return obs.safetyHazard || obs.issuesDetected.some((issue) => issue.type === 'safety_hazard');
}

/**
 * Auditor Photo Evidence & AI Visual Observation Panel.
 * Displays guest-submitted photos alongside unverified AI visual observations, explicit
 * provenance badges, safety hazard alerts, and untrusted OCR text quarantine.
 */
export function EvidencePanel({ evidence }: EvidencePanelProps) {
  const { t, locale } = useI18n();
  const { apiClient } = useAuth();

  const photoItems = useMemo<ParsedPhotoEvidence[]>(() => {
    const parsed: ParsedPhotoEvidence[] = [];
    for (const record of evidence) {
      if (record.kind !== 'photo') continue;
      const data = parseStoredPhotoEvidenceData(record.data);
      if (data) {
        parsed.push({ record, data });
      }
    }
    return parsed;
  }, [evidence]);

  const caseSummary = useMemo(() => {
    for (const item of photoItems) {
      const summary = item.data.caseSummary?.trim();
      if (summary) return summary;
    }
    return null;
  }, [photoItems]);

  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [urlOverrides, setUrlOverrides] = useState<Readonly<Record<string, string>>>({});
  const [failedIds, setFailedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [refreshingIds, setRefreshingIds] = useState<ReadonlySet<string>>(() => new Set());

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const triggerRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const lastTriggerIdRef = useRef<string | null>(null);

  const activeItem = activeIndex !== null ? (photoItems[activeIndex] ?? null) : null;

  const resolveUrl = useCallback(
    (data: StoredPhotoEvidenceData): string | null =>
      urlOverrides[data.attachmentId] ?? data.signedUrl ?? null,
    [urlOverrides],
  );

  const markFailed = useCallback((attachmentId: string) => {
    setFailedIds((prev) => {
      if (prev.has(attachmentId)) return prev;
      const next = new Set(prev);
      next.add(attachmentId);
      return next;
    });
  }, []);

  const refreshPhotoUrl = useCallback(
    async (attachmentId: string) => {
      setRefreshingIds((prev) => {
        if (prev.has(attachmentId)) return prev;
        const next = new Set(prev);
        next.add(attachmentId);
        return next;
      });
      try {
        const refreshed = await apiClient.getAuditMediaReadUrl(attachmentId);
        setUrlOverrides((prev) => ({ ...prev, [attachmentId]: refreshed.signedUrl }));
        setFailedIds((prev) => {
          if (!prev.has(attachmentId)) return prev;
          const next = new Set(prev);
          next.delete(attachmentId);
          return next;
        });
      } catch {
        markFailed(attachmentId);
      } finally {
        setRefreshingIds((prev) => {
          if (!prev.has(attachmentId)) return prev;
          const next = new Set(prev);
          next.delete(attachmentId);
          return next;
        });
      }
    },
    [apiClient, markFailed],
  );

  const closeLightbox = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog) {
      if (typeof dialog.close === 'function' && dialog.open) {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
    }
    setActiveIndex(null);
    const triggerId = lastTriggerIdRef.current;
    if (triggerId) {
      triggerRefs.current.get(triggerId)?.focus();
    }
  }, []);

  const openLightbox = useCallback(
    (index: number) => {
      const target = photoItems[index];
      if (!target) return;
      lastTriggerIdRef.current = target.data.attachmentId;
      setActiveIndex(index);
    },
    [photoItems],
  );

  const showPrevious = useCallback(() => {
    setActiveIndex((current) => {
      if (current === null || current <= 0) return current;
      const nextIndex = current - 1;
      const target = photoItems[nextIndex];
      if (target) lastTriggerIdRef.current = target.data.attachmentId;
      return nextIndex;
    });
  }, [photoItems]);

  const showNext = useCallback(() => {
    setActiveIndex((current) => {
      if (current === null || current >= photoItems.length - 1) return current;
      const nextIndex = current + 1;
      const target = photoItems[nextIndex];
      if (target) lastTriggerIdRef.current = target.data.attachmentId;
      return nextIndex;
    });
  }, [photoItems]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || activeItem === null) return;
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    }
  }, [activeItem]);

  useEffect(() => {
    if (activeItem === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeLightbox();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        showPrevious();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        showNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeItem, closeLightbox, showNext, showPrevious]);

  return (
    <Card className="p-5 sm:p-6">
      <section aria-labelledby="audit-evidence-heading" className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Camera className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
            <h2
              id="audit-evidence-heading"
              className="truncate text-[16px] leading-snug font-semibold tracking-[-0.018em] text-text"
            >
              {t('audit.evidence.heading')}
            </h2>
          </div>
          <Badge variant="default" className="font-code text-[11px] font-semibold tabular-nums">
            {photoItems.length}
          </Badge>
        </div>

        {caseSummary && (
          <div className="rounded-xl border border-border/80 bg-surface-sunken/50 px-4 py-3">
            <p className="text-[11.5px] font-semibold tracking-[0.01em] text-text-muted">
              {t('audit.evidence.case_summary_label')}
            </p>
            <p className="mt-1 text-sm leading-relaxed text-text">{caseSummary}</p>
          </div>
        )}

        {photoItems.length === 0 ? (
          <p className="rounded-xl border border-border/70 bg-surface-sunken/40 px-4 py-3 text-sm text-text-muted">
            {t('audit.evidence.empty')}
          </p>
        ) : (
          <ul className="flex flex-col gap-4">
            {photoItems.map(({ record, data }, index) => {
              const obs = data.observation ?? null;
              const safetyHazard = hasSafetyHazard(data);
              const url = resolveUrl(data);
              const imageFailed = !url || failedIds.has(data.attachmentId);
              const refreshing = refreshingIds.has(data.attachmentId);

              return (
                <li
                  key={record.id}
                  data-evidence-photo={data.attachmentId}
                  className={cn(
                    'flex flex-col gap-4 rounded-xl border bg-surface-sunken/35 p-4',
                    safetyHazard ? 'border-alert' : 'border-border/80',
                  )}
                >
                  {/* Provenance & Technical Metadata Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge variant={provenanceVariant(data.analysisStatus)} className="py-1 text-xs font-semibold">
                      <Eye className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>{t(provenanceKey(data.analysisStatus))}</span>
                    </Badge>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {data.exifStripped && (
                        <Badge variant="outline" className="py-0.5 text-[11px]">
                          <ShieldCheck className="size-3 shrink-0 text-text-muted" aria-hidden="true" />
                          <span>{t('audit.evidence.exif_stripped')}</span>
                        </Badge>
                      )}
                      {obs?.peopleVisible && (
                        <Badge variant="waiting" className="py-0.5 text-[11px]">
                          <User className="size-3 shrink-0" aria-hidden="true" />
                          <span>{t('audit.evidence.people_visible')}</span>
                        </Badge>
                      )}
                    </div>
                  </div>

                  {/* Safety Hazard Callout */}
                  {safetyHazard && (
                    <div
                      role="alert"
                      className="flex items-start gap-3 rounded-xl border border-alert bg-changed-tint px-4 py-3 text-alert-text"
                    >
                      <ShieldAlert className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold">{t('audit.evidence.safety_alert_title')}</p>
                        <p className="mt-0.5 text-[13px] leading-snug">{t('audit.evidence.safety_alert_body')}</p>
                      </div>
                    </div>
                  )}

                  {/* Photo Thumbnail + Observation Details */}
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                    <div className="flex shrink-0 flex-col gap-2 sm:w-36">
                      {imageFailed ? (
                        <div className="flex aspect-square flex-col items-center justify-center gap-2 rounded-xl border border-border bg-surface-raised p-3 text-center">
                          <ImageOff className="size-5 text-text-subtle" aria-hidden="true" />
                          <Button
                            variant="secondary"
                            size="md"
                            disabled={refreshing}
                            onClick={() => void refreshPhotoUrl(data.attachmentId)}
                            className="min-h-11 w-full px-2.5 text-xs"
                          >
                            <RefreshCw
                              className={
                                refreshing
                                  ? 'size-3.5 shrink-0 animate-spin motion-reduce:animate-none'
                                  : 'size-3.5 shrink-0'
                              }
                              aria-hidden="true"
                            />
                            <span className="truncate">{t('audit.evidence.refresh_photo')}</span>
                          </Button>
                        </div>
                      ) : (
                        <button
                          ref={(node) => {
                            triggerRefs.current.set(data.attachmentId, node);
                          }}
                          type="button"
                          aria-label={t('audit.evidence.open_photo', { index: index + 1 })}
                          onClick={() => openLightbox(index)}
                          className="group relative aspect-square min-h-11 min-w-11 w-full cursor-pointer overflow-hidden rounded-xl border border-border/85 bg-surface-raised transition-colors duration-150 ease-standard hover:border-border-strong motion-reduce:transition-none"
                        >
                          <img
                            src={url}
                            alt={t('audit.evidence.open_photo', { index: index + 1 })}
                            loading="lazy"
                            onError={() => markFailed(data.attachmentId)}
                            className="size-full object-cover transition-transform duration-200 ease-standard group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
                          />
                        </button>
                      )}

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-code text-[11px] text-text-subtle tabular-nums">
                        <span>{formatByteSize(data.byteSize)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="truncate">{data.mimeType}</span>
                        <span aria-hidden="true">·</span>
                        <time
                          dateTime={record.recordedAt}
                          title={formatDateTime(record.recordedAt, locale)}
                          className="inline-flex items-center gap-1"
                        >
                          <Clock className="size-3 shrink-0" aria-hidden="true" />
                          <span>{formatTime(record.recordedAt, locale)}</span>
                        </time>
                      </div>
                    </div>

                    <div className="flex min-w-0 flex-1 flex-col gap-3">
                      {obs && (
                        <>
                          {/* Key Structured Signals */}
                          <dl className="grid grid-cols-1 gap-3 rounded-xl border border-border/75 bg-surface-raised px-3.5 py-3 text-sm sm:grid-cols-3">
                            <div className="min-w-0">
                              <dt className="text-[11.5px] font-medium text-text-muted">
                                {t('audit.evidence.scene_label')}
                              </dt>
                              <dd className="mt-1 font-medium text-text">{obs.sceneType}</dd>
                            </div>
                            <div className="min-w-0">
                              <dt className="text-[11.5px] font-medium text-text-muted">
                                {t('audit.evidence.consistency_label')}
                              </dt>
                              <dd className="mt-1">
                                <Badge variant={CONSISTENCY_VARIANT[obs.consistentWithGuestClaim]}>
                                  {t(CONSISTENCY_KEY[obs.consistentWithGuestClaim])}
                                </Badge>
                              </dd>
                            </div>
                            <div className="min-w-0">
                              <dt className="text-[11.5px] font-medium text-text-muted">
                                {t('audit.evidence.confidence_label')}
                              </dt>
                              <dd className="mt-1 font-code text-[13.5px] font-semibold text-text tabular-nums">
                                {formatPercent(obs.confidence, locale)}
                              </dd>
                            </div>
                          </dl>

                          {/* Detected Issues */}
                          {obs.issuesDetected.length > 0 && (
                            <div className="flex flex-col gap-2">
                              <p className="text-[11.5px] font-semibold tracking-[0.01em] text-text-muted">
                                {t('audit.evidence.issues_heading')}
                              </p>
                              <ul className="flex flex-col gap-2">
                                {obs.issuesDetected.map((issue, issueIdx) => {
                                  const isHazardIssue = issue.type === 'safety_hazard';
                                  return (
                                    <li
                                      key={`${issue.type}-${issueIdx}`}
                                      className={cn(
                                        'flex flex-col gap-1 rounded-xl border px-3.5 py-2.5 text-sm',
                                        isHazardIssue
                                          ? 'border-alert bg-changed-tint text-alert-text'
                                          : 'border-border/75 bg-surface-raised text-text',
                                      )}
                                    >
                                      <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-semibold">{t(ISSUE_TYPE_KEY[issue.type])}</span>
                                        <Badge variant={SEVERITY_VARIANT[issue.severity]}>
                                          {t(SEVERITY_KEY[issue.severity])}
                                        </Badge>
                                      </div>
                                      <p
                                        className={cn(
                                          'text-[13px] leading-snug',
                                          isHazardIssue ? 'text-alert-text' : 'text-text-muted',
                                        )}
                                      >
                                        {issue.description}
                                      </p>
                                    </li>
                                  );
                                })}
                              </ul>
                            </div>
                          )}

                          {/* Observations Bullet List */}
                          {obs.observations.length > 0 && (
                            <div className="flex flex-col gap-1.5">
                              <p className="text-[11.5px] font-semibold tracking-[0.01em] text-text-muted">
                                {t('audit.evidence.observations_heading')}
                              </p>
                              <ul className="list-disc space-y-1 pl-5 text-[13.5px] leading-snug text-text">
                                {obs.observations.map((line, obsIdx) => (
                                  <li key={obsIdx}>{line}</li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {/* Untrusted OCR Text Quarantine */}
                          {obs.textInImage && (
                            <div className="flex flex-col gap-1.5 rounded-xl border border-dashed border-border-strong bg-surface-sunken/60 px-3.5 py-2.5">
                              <p className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-text-muted">
                                <FileWarning className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
                                <span>{t('audit.evidence.text_in_image_label')}</span>
                              </p>
                              <p className="font-code text-xs leading-relaxed break-words whitespace-pre-wrap text-text">
                                {obs.textInImage}
                              </p>
                            </div>
                          )}
                        </>
                      )}

                      {/* Prompt Injection Warning */}
                      {data.promptInjectionInImageDetected && (
                        <div className="flex items-start gap-2.5 rounded-xl border border-alert bg-changed-tint px-3.5 py-2.5 text-[13px] text-alert-text">
                          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                          <p className="font-medium leading-snug">
                            {t('audit.evidence.prompt_injection_warning')}
                          </p>
                        </div>
                      )}

                      {/* Model Telemetry Footer */}
                      {(data.analysisModel || data.analysisLatencyMs != null) && (
                        <p className="inline-flex flex-wrap items-center gap-1.5 font-code text-[11px] text-text-subtle tabular-nums">
                          <Cpu className="size-3 shrink-0" aria-hidden="true" />
                          {data.analysisModel && <span>{data.analysisModel}</span>}
                          {data.analysisModel && data.analysisLatencyMs != null && (
                            <span aria-hidden="true">·</span>
                          )}
                          {data.analysisLatencyMs != null && <span>{data.analysisLatencyMs} ms</span>}
                        </p>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {activeItem && activeIndex !== null && (
        <dialog
          ref={dialogRef}
          aria-label={t('audit.evidence.open_photo', { index: activeIndex + 1 })}
          onCancel={(event) => {
            event.preventDefault();
            closeLightbox();
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              closeLightbox();
            }
          }}
          className="m-auto max-h-[92dvh] w-[min(94vw,60rem)] overflow-hidden rounded-2xl border border-border bg-surface-raised p-0 text-text shadow-lift backdrop:bg-surface/80 backdrop:backdrop-blur-md"
        >
          <div className="flex max-h-[92dvh] flex-col">
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border/80 px-4 py-2.5 sm:px-5">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="font-code text-xs font-semibold text-text tabular-nums">
                  {activeIndex + 1} / {photoItems.length}
                </span>
                <Badge variant={provenanceVariant(activeItem.data.analysisStatus)} className="text-[11px]">
                  {t(provenanceKey(activeItem.data.analysisStatus))}
                </Badge>
                <span className="font-code text-xs text-text-muted tabular-nums">
                  {formatByteSize(activeItem.data.byteSize)}
                </span>
                <time
                  dateTime={activeItem.record.recordedAt}
                  title={formatDateTime(activeItem.record.recordedAt, locale)}
                  className="font-code text-xs text-text-muted tabular-nums"
                >
                  {formatTime(activeItem.record.recordedAt, locale)}
                </time>
              </div>

              <button
                type="button"
                aria-label={t('audit.evidence.close_photo')}
                onClick={closeLightbox}
                className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-border/80 bg-surface-sunken/70 text-text transition-colors duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken motion-reduce:transition-none"
              >
                <X className="size-4.5" aria-hidden="true" />
              </button>
            </header>

            <div className="relative flex min-h-64 flex-1 items-center justify-center overflow-auto bg-surface-sunken/50 p-4">
              {(() => {
                const activeUrl = resolveUrl(activeItem.data);
                const activeFailed = !activeUrl || failedIds.has(activeItem.data.attachmentId);
                const activeRefreshing = refreshingIds.has(activeItem.data.attachmentId);

                if (activeFailed) {
                  return (
                    <div className="flex max-w-xs flex-col items-center gap-3 rounded-xl border border-border bg-surface-raised p-6 text-center shadow-raised">
                      <ImageOff className="size-7 text-text-subtle" aria-hidden="true" />
                      <Button
                        variant="secondary"
                        size="md"
                        disabled={activeRefreshing}
                        onClick={() => void refreshPhotoUrl(activeItem.data.attachmentId)}
                      >
                        <RefreshCw
                          className={
                            activeRefreshing
                              ? 'size-4 shrink-0 animate-spin motion-reduce:animate-none'
                              : 'size-4 shrink-0'
                          }
                          aria-hidden="true"
                        />
                        <span>{t('audit.evidence.refresh_photo')}</span>
                      </Button>
                    </div>
                  );
                }

                return (
                  <img
                    src={activeUrl}
                    alt={t('audit.evidence.open_photo', { index: activeIndex + 1 })}
                    onError={() => markFailed(activeItem.data.attachmentId)}
                    className="max-h-[70dvh] max-w-full rounded-xl object-contain"
                  />
                );
              })()}
            </div>

            {photoItems.length > 1 && (
              <footer className="flex items-center justify-between gap-3 border-t border-border/80 px-4 py-2.5 sm:px-5">
                <Button
                  variant="secondary"
                  size="md"
                  disabled={activeIndex <= 0}
                  onClick={showPrevious}
                >
                  <ChevronLeft className="size-4 shrink-0" aria-hidden="true" />
                  <span>{t('guest.photos.lightbox_prev')}</span>
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  disabled={activeIndex >= photoItems.length - 1}
                  onClick={showNext}
                >
                  <span>{t('guest.photos.lightbox_next')}</span>
                  <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
                </Button>
              </footer>
            )}
          </div>
        </dialog>
      )}
    </Card>
  );
}
