import { useEffect, useId, useRef, useState } from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Clock,
  ImageOff,
  ShieldAlert,
  Sparkles,
  X,
  ZoomIn,
} from 'lucide-react';
import type { Evidence } from '@arbio/contracts';
import { Badge } from '../../../../components/ui/badge';
import { Card } from '../../../../components/ui/card';
import { cn } from '../../../../lib/cn';
import { formatDateTime, formatTime, resolveIntlLocale } from '../../../../lib/format';
import {
  useAuditExtrasI18n,
  type AuditExtraKey,
} from '../../lib/audit-extras-i18n';
import { formatPercent } from '../../lib/labels';

const SEVERITY_LEVEL = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
} as const;

type SeverityLevel = (typeof SEVERITY_LEVEL)[keyof typeof SEVERITY_LEVEL];

const CONSISTENCY_LEVEL = {
  YES: 'yes',
  PARTLY: 'partly',
  NO: 'no',
  UNCLEAR: 'unclear',
} as const;

type ConsistencyLevel = (typeof CONSISTENCY_LEVEL)[keyof typeof CONSISTENCY_LEVEL];

const ISSUE_TYPE_KEYS: Readonly<Record<string, AuditExtraKey>> = {
  cleanliness: 'photo.issue_type.cleanliness',
  damage: 'photo.issue_type.damage',
  mould: 'photo.issue_type.mould',
  pest: 'photo.issue_type.pest',
  water_leak: 'photo.issue_type.water_leak',
  appliance: 'photo.issue_type.appliance',
  safety_hazard: 'photo.issue_type.safety_hazard',
  other: 'photo.issue_type.other',
};

export interface ExtractedPhotoItem {
  readonly id: string;
  readonly attachmentId: string | null;
  readonly signedUrl: string | null;
  readonly mimeType: string | null;
  readonly byteSize: number | null;
  readonly createdAt: string;
  readonly analysisStatus: string | null;
  readonly summary: string;
}

export interface ExtractedVisionIssue {
  readonly type: string;
  readonly severity: SeverityLevel;
  readonly description: string;
}

export interface ExtractedVisionItem {
  readonly id: string;
  readonly photoIndex: number | null;
  readonly sceneType: string | null;
  readonly observations: readonly string[];
  readonly issuesDetected: readonly ExtractedVisionIssue[];
  readonly consistentWithGuestClaim: ConsistencyLevel | null;
  readonly caseSummary: string | null;
  readonly safetyHazard: boolean;
  readonly promptInjectionInImageDetected: boolean;
  readonly confidence: number | null;
  readonly model: string | null;
  readonly analyzedAt: string | null;
}

export interface ExtractedPhotoEvidence {
  readonly photos: readonly ExtractedPhotoItem[];
  readonly visionItems: readonly ExtractedVisionItem[];
  readonly hasPendingAnalysis: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeImageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('/')
  ) {
    return trimmed;
  }
  return null;
}

function parseSeverity(value: unknown): SeverityLevel {
  if (value === SEVERITY_LEVEL.HIGH) return SEVERITY_LEVEL.HIGH;
  if (value === SEVERITY_LEVEL.MEDIUM) return SEVERITY_LEVEL.MEDIUM;
  return SEVERITY_LEVEL.LOW;
}

function parseConsistency(value: unknown): ConsistencyLevel | null {
  if (
    value === CONSISTENCY_LEVEL.YES ||
    value === CONSISTENCY_LEVEL.PARTLY ||
    value === CONSISTENCY_LEVEL.NO ||
    value === CONSISTENCY_LEVEL.UNCLEAR
  ) {
    return value;
  }
  return null;
}

function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function parseIssues(value: unknown): ExtractedVisionIssue[] {
  if (!Array.isArray(value)) return [];
  const parsed: ExtractedVisionIssue[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const description = typeof raw.description === 'string' ? raw.description.trim() : '';
    const type = typeof raw.type === 'string' ? raw.type.trim() : 'other';
    if (!description && !type) continue;
    parsed.push({
      type: type || 'other',
      severity: parseSeverity(raw.severity),
      description: description || type,
    });
  }
  return parsed;
}

function hasVisionPayload(ev: Evidence): boolean {
  const data = ev.data;
  const rawSource: unknown = ev.source;
  const sourceIsGuestPhoto = rawSource === 'guest_photo' || data.source === 'guest_photo';
  const nestedObs = isRecord(data.observation) ? data.observation : null;

  const hasVisionKeys =
    data.observedBy === 'model' ||
    nestedObs !== null ||
    Array.isArray(data.observations) ||
    Array.isArray(data.issuesDetected) ||
    typeof data.caseSummary === 'string' ||
    parseConsistency(data.consistentWithGuestClaim) !== null;

  if (hasVisionKeys) return true;
  if (sourceIsGuestPhoto && ev.kind !== 'photo') return true;
  return false;
}

function extractVisionFromEvidence(ev: Evidence): ExtractedVisionItem | null {
  if (!hasVisionPayload(ev)) return null;

  const data = ev.data;
  const obs = isRecord(data.observation) ? data.observation : data;
  const observations = parseStringArray(obs.observations ?? data.observations);
  const issuesDetected = parseIssues(obs.issuesDetected ?? data.issuesDetected);
  const consistentWithGuestClaim = parseConsistency(
    obs.consistentWithGuestClaim ?? data.consistentWithGuestClaim,
  );
  const caseSummary =
    typeof data.caseSummary === 'string' && data.caseSummary.trim().length > 0
      ? data.caseSummary.trim()
      : typeof obs.caseSummary === 'string' && obs.caseSummary.trim().length > 0
        ? obs.caseSummary.trim()
        : null;
  const sceneType =
    typeof obs.sceneType === 'string' && obs.sceneType.trim().length > 0
      ? obs.sceneType.trim()
      : typeof data.sceneType === 'string' && data.sceneType.trim().length > 0
        ? data.sceneType.trim()
        : null;
  const safetyHazard = obs.safetyHazard === true || data.safetyHazard === true;
  const promptInjectionInImageDetected = data.promptInjectionInImageDetected === true;
  const confidence =
    typeof obs.confidence === 'number' && Number.isFinite(obs.confidence)
      ? Math.max(0, Math.min(1, obs.confidence))
      : typeof data.confidence === 'number' && Number.isFinite(data.confidence)
        ? Math.max(0, Math.min(1, data.confidence))
        : null;
  const model =
    typeof data.analysisModel === 'string' && data.analysisModel.trim().length > 0
      ? data.analysisModel.trim()
      : typeof data.model === 'string' && data.model.trim().length > 0
        ? data.model.trim()
        : null;
  const analyzedAt = typeof data.analyzedAt === 'string' ? data.analyzedAt : null;
  const photoIndex =
    typeof obs.photoIndex === 'number' && Number.isInteger(obs.photoIndex) ? obs.photoIndex : null;

  const hasContent =
    observations.length > 0 ||
    issuesDetected.length > 0 ||
    consistentWithGuestClaim !== null ||
    caseSummary !== null ||
    sceneType !== null ||
    safetyHazard;

  if (!hasContent && data.observedBy !== 'model') return null;

  return {
    id: ev.id,
    photoIndex,
    sceneType,
    observations,
    issuesDetected,
    consistentWithGuestClaim,
    caseSummary,
    safetyHazard,
    promptInjectionInImageDetected,
    confidence,
    model,
    analyzedAt,
  };
}

/** Extracts guest photo attachments and AI vision observations from case `evidence` records. */
export function extractPhotoEvidence(evidence: readonly Evidence[]): ExtractedPhotoEvidence {
  const photos: ExtractedPhotoItem[] = [];
  const visionItems: ExtractedVisionItem[] = [];
  let hasPendingAnalysis = false;

  for (const ev of evidence) {
    if (ev.kind === 'photo') {
      const signedUrl = safeImageUrl(ev.data.signedUrl);
      const mimeType = typeof ev.data.mimeType === 'string' ? ev.data.mimeType : null;
      const byteSize =
        typeof ev.data.byteSize === 'number' && Number.isFinite(ev.data.byteSize) && ev.data.byteSize > 0
          ? ev.data.byteSize
          : null;
      const createdAt = typeof ev.data.createdAt === 'string' ? ev.data.createdAt : ev.recordedAt;
      const attachmentId = typeof ev.data.attachmentId === 'string' ? ev.data.attachmentId : null;
      const analysisStatus = typeof ev.data.analysisStatus === 'string' ? ev.data.analysisStatus : null;

      if (analysisStatus === 'pending') hasPendingAnalysis = true;

      photos.push({
        id: ev.id,
        attachmentId,
        signedUrl,
        mimeType,
        byteSize,
        createdAt,
        analysisStatus,
        summary: ev.summary,
      });
    }

    const vision = extractVisionFromEvidence(ev);
    if (vision) visionItems.push(vision);
  }

  return { photos, visionItems, hasPendingAnalysis };
}

export function countPhotoEvidence(evidence: readonly Evidence[] | undefined): number {
  if (!evidence || evidence.length === 0) return 0;
  let count = 0;
  for (const ev of evidence) {
    if (ev.kind === 'photo') count += 1;
  }
  return count;
}

function formatMimeShort(mimeType: string | null): string | null {
  if (!mimeType) return null;
  const parts = mimeType.split('/');
  const subtype = parts[1];
  if (!subtype) return mimeType.toUpperCase();
  if (subtype === 'jpeg') return 'JPEG';
  return subtype.toUpperCase();
}

function formatBytes(bytes: number | null, localeTag: string): string | null {
  if (bytes === null) return null;
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${new Intl.NumberFormat(localeTag, { maximumFractionDigits: 0 }).format(kb)} KB`;
  }
  const mb = kb / 1024;
  return `${new Intl.NumberFormat(localeTag, { maximumFractionDigits: 1 }).format(mb)} MB`;
}

function humanizeScene(scene: string): string {
  const clean = scene.replace(/[_-]+/g, ' ').trim();
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function severityBadgeVariant(severity: SeverityLevel) {
  if (severity === SEVERITY_LEVEL.HIGH) return 'blocked' as const;
  if (severity === SEVERITY_LEVEL.MEDIUM) return 'changed' as const;
  return 'default' as const;
}

function consistencyBadgeVariant(consistency: ConsistencyLevel) {
  // Never emerald: AI visual consistency is an unverified model observation, never a verified fact.
  if (consistency === CONSISTENCY_LEVEL.YES) return 'accent' as const;
  if (consistency === CONSISTENCY_LEVEL.PARTLY) return 'changed' as const;
  if (consistency === CONSISTENCY_LEVEL.NO) return 'blocked' as const;
  return 'default' as const;
}

interface PhotoLightboxProps {
  readonly photos: readonly ExtractedPhotoItem[];
  readonly activeIndex: number;
  readonly onChangeIndex: (nextIndex: number) => void;
  readonly onClose: () => void;
}

function PhotoLightbox({ photos, activeIndex, onChangeIndex, onClose }: PhotoLightboxProps) {
  const { tx, locale } = useAuditExtrasI18n();
  const titleId = useId();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const current = photos[activeIndex];
  const total = photos.length;
  const localeTag = resolveIntlLocale(locale);

  useEffect(() => {
    closeButtonRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'ArrowLeft' && total > 1) {
        event.preventDefault();
        onChangeIndex((activeIndex - 1 + total) % total);
      } else if (event.key === 'ArrowRight' && total > 1) {
        event.preventDefault();
        onChangeIndex((activeIndex + 1) % total);
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [activeIndex, total, onChangeIndex, onClose]);

  if (!current) return null;

  const mimeShort = formatMimeShort(current.mimeType);
  const sizeText = formatBytes(current.byteSize, localeTag);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-human/85 p-4 backdrop-blur-xs sm:p-6"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-border bg-surface-raised text-text shadow-lift">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/80 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 id={titleId} className="text-[15px] font-semibold tracking-[-0.015em] text-text">
              {tx('photo.lightbox_title')}
            </h3>
            <Badge variant="secondary" className="font-code text-[11px] font-semibold tabular-nums">
              {tx('photo.lightbox_counter', { current: activeIndex + 1, total })}
            </Badge>
            {mimeShort && (
              <Badge variant="default" className="font-code text-[10.5px]">
                {mimeShort}
              </Badge>
            )}
            {sizeText && (
              <span className="font-code text-[11.5px] text-text-muted tabular-nums">{sizeText}</span>
            )}
          </div>

          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label={tx('photo.lightbox_close')}
            className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-border bg-surface-sunken/70 text-text transition-colors duration-150 ease-standard hover:bg-surface-sunken motion-reduce:transition-none"
          >
            <X className="size-4.5" aria-hidden="true" />
          </button>
        </div>

        <div className="relative flex min-h-60 flex-1 items-center justify-center bg-surface-sunken/60 p-4">
          {total > 1 && (
            <button
              type="button"
              onClick={() => onChangeIndex((activeIndex - 1 + total) % total)}
              aria-label={tx('photo.lightbox_prev')}
              className="absolute left-3 z-10 inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-full border border-border/80 bg-surface-raised/95 text-text shadow-raised transition-colors duration-150 hover:bg-surface-sunken motion-reduce:transition-none"
            >
              <ChevronLeft className="size-5" aria-hidden="true" />
            </button>
          )}

          {current.signedUrl ? (
            <img
              src={current.signedUrl}
              alt={tx('photo.uploaded_alt', { index: activeIndex + 1 })}
              className="max-h-[68vh] max-w-full rounded-xl object-contain"
            />
          ) : (
            <div className="flex flex-col items-center gap-2 py-12 text-text-muted">
              <ImageOff className="size-8 opacity-65" aria-hidden="true" />
              <p className="text-sm">{tx('photo.preview_unavailable')}</p>
            </div>
          )}

          {total > 1 && (
            <button
              type="button"
              onClick={() => onChangeIndex((activeIndex + 1) % total)}
              aria-label={tx('photo.lightbox_next')}
              className="absolute right-3 z-10 inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-full border border-border/80 bg-surface-raised/95 text-text shadow-raised transition-colors duration-150 hover:bg-surface-sunken motion-reduce:transition-none"
            >
              <ChevronRight className="size-5" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 bg-surface-sunken/35 px-4 py-2.5 text-[12px] text-text-muted sm:px-5">
          <span className="inline-flex items-center gap-1.5 font-code tabular-nums">
            <Clock className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
            <span>{formatDateTime(current.createdAt, locale)}</span>
          </span>
          {current.attachmentId && (
            <span className="truncate font-code text-[11px] text-text-subtle">{current.attachmentId}</span>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Photo Evidence & Gemini Vision summary panel for `AuditCaseScreen`.
 * Renders guest photo thumbnails with an accessible lightbox and structured AI observations
 * clearly marked with unverified-fact provenance. Returns `null` when no photo or vision evidence exists.
 */
export function PhotoEvidencePanel({ evidence }: { readonly evidence: readonly Evidence[] }) {
  const { tx, locale } = useAuditExtrasI18n();
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const triggerRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const lastOpenedIndexRef = useRef<number | null>(null);

  const { photos, visionItems, hasPendingAnalysis } = extractPhotoEvidence(evidence);
  if (photos.length === 0 && visionItems.length === 0) return null;

  const localeTag = resolveIntlLocale(locale);
  const distinctSummaries: string[] = [];
  for (const item of visionItems) {
    if (item.caseSummary && !distinctSummaries.includes(item.caseSummary)) {
      distinctSummaries.push(item.caseSummary);
    }
  }
  const anySafetyHazard = visionItems.some((item) => item.safetyHazard);
  const anyPromptInjection = visionItems.some((item) => item.promptInjectionInImageDetected);
  const allDetectedIssues = visionItems.flatMap((item) => item.issuesDetected);

  const openLightbox = (index: number) => {
    lastOpenedIndexRef.current = index;
    setLightboxIndex(index);
  };

  const closeLightbox = () => {
    setLightboxIndex(null);
    const restoreIdx = lastOpenedIndexRef.current;
    if (restoreIdx !== null) {
      requestAnimationFrame(() => triggerRefs.current[restoreIdx]?.focus());
    }
  };

  return (
    <Card className="p-5 sm:p-6">
      <section aria-labelledby="photo-evidence-heading" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-surface-sunken/70 text-accent-text"
            >
              <Camera className="size-4" />
            </span>
            <h2
              id="photo-evidence-heading"
              className="truncate text-[16px] leading-snug font-semibold tracking-[-0.018em] text-text"
            >
              {tx('photo.heading')}
            </h2>
            {photos.length > 0 && (
              <Badge variant="secondary" className="font-code text-[11px] font-semibold tabular-nums">
                {tx(photos.length === 1 ? 'photo.header_badge_one' : 'photo.header_badge_many', {
                  count: photos.length,
                })}
              </Badge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {visionItems.length > 0 && (
              <span
                data-vision-provenance="unverified"
                className="inline-flex items-center gap-1.5 rounded-full border border-agent-triage/35 bg-agent-triage/10 px-3 py-1 font-code text-[11px] leading-tight font-medium text-agent-triage-text"
              >
                <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-agent-triage" />
                <span>{tx('photo.provenance_callout')}</span>
              </span>
            )}
            {hasPendingAnalysis && visionItems.length === 0 && (
              <Badge variant="waiting" className="text-[11px]">
                <Clock className="size-3 shrink-0" aria-hidden="true" />
                <span>{tx('photo.analysis_pending')}</span>
              </Badge>
            )}
          </div>
        </div>

        {/* 2-Column Crisp Photo Grid */}
        {photos.length > 0 && (
          <ul className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            {photos.map((photo, index) => {
              const mimeShort = formatMimeShort(photo.mimeType);
              const sizeText = formatBytes(photo.byteSize, localeTag);
              const timeText = formatTime(photo.createdAt, locale);
              const metaParts = [mimeShort, sizeText, timeText].filter(
                (part): part is string => Boolean(part),
              );

              return (
                <li key={photo.id} className="min-w-0">
                  <button
                    ref={(node) => {
                      triggerRefs.current[index] = node;
                    }}
                    type="button"
                    onClick={() => openLightbox(index)}
                    aria-label={tx('photo.open_lightbox', { index: index + 1, total: photos.length })}
                    className="group flex min-h-11 w-full cursor-pointer flex-col overflow-hidden rounded-xl border border-border/85 bg-surface-sunken/45 text-left transition-[border-color,box-shadow] duration-150 ease-standard hover:border-border-strong hover:shadow-raised motion-reduce:transition-none"
                  >
                    <div className="relative aspect-[4/3] w-full overflow-hidden bg-surface-sunken">
                      {photo.signedUrl ? (
                        <img
                          src={photo.signedUrl}
                          alt={tx('photo.uploaded_alt', { index: index + 1 })}
                          loading="lazy"
                          className="size-full object-cover transition-transform duration-200 ease-standard group-hover:scale-[1.03] motion-reduce:transform-none motion-reduce:transition-none"
                        />
                      ) : (
                        <div className="flex size-full flex-col items-center justify-center gap-1.5 px-2 text-center text-text-muted">
                          <ImageOff className="size-5 opacity-60" aria-hidden="true" />
                          <span className="text-[11.5px] font-medium">{tx('photo.preview_unavailable')}</span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-border/70 bg-surface-sunken/70 px-3 py-2 text-[11.5px] text-text-muted">
                      <span className="truncate font-code font-medium tabular-nums">
                        {metaParts.join(' · ')}
                      </span>
                      <ZoomIn
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-text-subtle transition-colors duration-150 group-hover:text-text motion-reduce:transition-none"
                      />
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {/* Recessed Gemini Vision Observation Box (violet/neutral provenance — NEVER emerald) */}
        {visionItems.length > 0 && (
          <div className="flex flex-col gap-3.5 rounded-xl border border-agent-triage/25 bg-surface-sunken/55 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="inline-flex items-center gap-2 text-[12px] font-semibold tracking-[0.04em] text-agent-triage-text uppercase">
                <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-agent-triage" />
                <span>{tx('photo.vision_heading')}</span>
              </h3>

              <div className="flex flex-wrap items-center gap-1.5">
                {allDetectedIssues.map((issue, idx) => (
                  <span
                    key={`${issue.type}:${issue.severity}:${idx}`}
                    className={cn(
                      'inline-flex items-center rounded-md border px-2 py-0.5 font-code text-[11px] font-medium',
                      issue.severity === SEVERITY_LEVEL.HIGH
                        ? 'border-agent-triage/35 bg-agent-triage/12 text-agent-triage-text'
                        : issue.severity === SEVERITY_LEVEL.MEDIUM
                          ? 'border-changed/35 bg-changed-tint text-changed-text'
                          : 'border-border/80 bg-surface-raised text-text-muted',
                    )}
                  >
                    {issue.type} · {issue.severity}
                  </span>
                ))}
                {anySafetyHazard && (
                  <Badge variant="blocked" className="text-[11px] font-semibold">
                    <ShieldAlert className="size-3 shrink-0" aria-hidden="true" />
                    <span>{tx('photo.safety_hazard')}</span>
                  </Badge>
                )}
                {anyPromptInjection && (
                  <Badge variant="changed" className="text-[11px]">
                    <Sparkles className="size-3 shrink-0" aria-hidden="true" />
                    <span>{tx('photo.prompt_injection_warning')}</span>
                  </Badge>
                )}
              </div>
            </div>

            <p className="text-[12px] leading-snug text-text-muted">{tx('photo.provenance_note')}</p>

            {distinctSummaries.length > 0 && (
              <div className="rounded-lg border border-border/75 bg-surface-raised px-3.5 py-2.5">
                <p className="text-[11.5px] font-semibold text-text-muted">{tx('photo.case_summary_label')}</p>
                {distinctSummaries.map((summary) => (
                  <p key={summary} className="mt-1 text-[13.5px] leading-relaxed text-text">
                    {summary}
                  </p>
                ))}
              </div>
            )}

            <ul className="flex flex-col gap-3">
              {visionItems.map((item) => {
                const consistencyKey = item.consistentWithGuestClaim
                  ? (`photo.consistency.${item.consistentWithGuestClaim}` as const)
                  : null;

                return (
                  <li
                    key={item.id}
                    className="flex flex-col gap-2.5 rounded-lg border border-border/75 bg-surface-raised p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.sceneType && (
                          <Badge variant="secondary" className="text-[11px] font-semibold">
                            <span className="text-text-muted">{tx('photo.scene_label')}:</span>
                            <span>{humanizeScene(item.sceneType)}</span>
                          </Badge>
                        )}
                        {item.consistentWithGuestClaim && consistencyKey && (
                          <Badge
                            variant={consistencyBadgeVariant(item.consistentWithGuestClaim)}
                            className="text-[11px] font-semibold"
                          >
                            <span>{tx('photo.consistency_label')}:</span>
                            <span>{tx(consistencyKey)}</span>
                          </Badge>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 font-code text-[11px] text-text-subtle tabular-nums">
                        {item.confidence !== null && (
                          <span>
                            {tx('photo.confidence_meta', {
                              percent: formatPercent(item.confidence, locale),
                            })}
                          </span>
                        )}
                        {item.model && <span>{tx('photo.model_meta', { model: item.model })}</span>}
                      </div>
                    </div>

                    {item.observations.length > 0 && (
                      <div className="flex flex-col gap-1">
                        <p className="text-[11.5px] font-semibold text-text-muted">
                          {tx('photo.observations_label')}
                        </p>
                        <ul className="list-disc space-y-1 pl-4 text-[13px] leading-snug text-text">
                          {item.observations.map((obs, obsIdx) => (
                            <li key={`${item.id}:obs:${obsIdx}`}>{obs}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {item.issuesDetected.length > 0 ? (
                      <div className="flex flex-col gap-1.5">
                        <p className="text-[11.5px] font-semibold text-text-muted">
                          {tx('photo.issues_label')}
                        </p>
                        <ul className="flex flex-col gap-1.5">
                          {item.issuesDetected.map((issue, issueIdx) => {
                            const issueTypeKey = ISSUE_TYPE_KEYS[issue.type];
                            const issueLabel = issueTypeKey ? tx(issueTypeKey) : humanizeScene(issue.type);
                            const severityKey = `photo.severity.${issue.severity}` as const;

                            return (
                              <li
                                key={`${item.id}:issue:${issueIdx}`}
                                className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border/70 bg-surface-sunken/45 px-3 py-2 text-[13px]"
                              >
                                <div className="min-w-0 flex-1">
                                  <span className="font-semibold text-text">{issueLabel}</span>
                                  <span className="mx-1.5 text-text-subtle">·</span>
                                  <span className="text-text-muted">{issue.description}</span>
                                </div>
                                <Badge
                                  variant={severityBadgeVariant(issue.severity)}
                                  className="shrink-0 text-[10.5px] font-semibold"
                                >
                                  {tx(severityKey)}
                                </Badge>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ) : (
                      <p className="text-[12.5px] text-text-muted">{tx('photo.no_issues')}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>

      {lightboxIndex !== null && (
        <PhotoLightbox
          photos={photos}
          activeIndex={lightboxIndex}
          onChangeIndex={setLightboxIndex}
          onClose={closeLightbox}
        />
      )}
    </Card>
  );
}
