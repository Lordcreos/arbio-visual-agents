/**
 * Pure decision-integration helpers for guest photo evidence.
 *
 * Mandatory provenance invariant:
 * - Every vision observation is tagged `source: 'guest_photo'`, `observedBy: 'model'`,
 *   `verifiedFact: false` — NEVER treated as verified physical fact.
 *
 * Decision rules:
 * 1. Triage (`escalateOnly`): `safetyHazard: true` OR `mould|pest|water_leak` with `medium|high`
 *    severity can ONLY escalate a decision (never downgrade, never make a case autonomous).
 * 2. Operations: attaches photo refs + model observations (labelled as unverified guest photos)
 *    to service requests and human decision cards.
 * 3. Compensation: computes `PhotoEvidenceStrength` as an audit/rationale input, NEVER authorizing
 *    money beyond what `compensation_policy.yaml` already allows.
 * 4. Verifier: checks that outgoing guest replies do NOT claim to see issues unsupported by
 *    high-confidence observations, and do NOT state model observations as verified physical facts.
 * 5. Concierge guest reply: may say "thanks for the photos, we can see <observation>" ONLY when
 *    observation confidence is high (`>= HIGH_CONFIDENCE_PHOTO_THRESHOLD`).
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escalateOnly, type ResolutionMode } from '@arbio/contracts';
import { parse as parseYaml } from 'yaml';
import { detectPromptInjectionSignals } from '../agents/service-standards.js';
import { redactSensitiveText, type CatalogSummaryPhraseMap } from '../triage/context-loader.js';
import {
  HIGH_CONFIDENCE_PHOTO_THRESHOLD,
  PhotoVisionObservation,
  type VisionIssueDetected,
  type VisionIssueType,
} from './schemas.js';

export interface EvidenceLike {
  id: string;
  kind: string;
  summary?: string;
  storagePath?: string | null;
  data: Record<string, unknown>;
}

export interface AnalyzedPhotoRecord {
  evidenceId: string;
  attachmentId: string;
  observation: PhotoVisionObservation;
  caseSummary: string | null;
  model: string | null;
  analyzedAt: string | null;
  promptInjectionInImageDetected: boolean;
}

const ESCALATING_ISSUE_TYPES = new Set<VisionIssueType>(['mould', 'pest', 'water_leak', 'safety_hazard']);

/**
 * Extracts validated model-analyzed guest photo evidence rows with strict provenance check.
 */
export function extractAnalyzedPhotoEvidence(
  evidenceList: readonly EvidenceLike[],
): AnalyzedPhotoRecord[] {
  const results: AnalyzedPhotoRecord[] = [];
  for (const ev of evidenceList) {
    if (ev.kind !== 'photo') continue;
    const data = ev.data ?? {};
    if (data['source'] !== 'guest_photo' || data['observedBy'] !== 'model') continue;
    const parsedObs = PhotoVisionObservation.safeParse(data['observation']);
    if (!parsedObs.success) continue;

    results.push({
      evidenceId: ev.id,
      attachmentId: typeof data['attachmentId'] === 'string' ? data['attachmentId'] : ev.id,
      observation: parsedObs.data,
      caseSummary: typeof data['caseSummary'] === 'string' ? data['caseSummary'] : null,
      model: typeof data['analysisModel'] === 'string' ? data['analysisModel'] : null,
      analyzedAt: typeof data['analyzedAt'] === 'string' ? data['analyzedAt'] : null,
      promptInjectionInImageDetected: data['promptInjectionInImageDetected'] === true,
    });
  }
  return results;
}

// ---------- 1. Triage (escalateOnly) ----------

export interface PhotoTriageEscalationResult {
  shouldEscalate: boolean;
  minDecision: ResolutionMode | null;
  isSafetyHazard: boolean;
  reasons: string[];
  matchedIssues: VisionIssueDetected[];
}

/**
 * Evaluates whether analyzed guest photos require escalating triage.
 * - `safetyHazard: true` -> `human_escalation`
 * - `mould`, `pest`, `water_leak`, or `safety_hazard` with `medium` or `high` severity -> `human_escalation`
 * Can ONLY escalate via `escalateOnly`; NEVER lowers mode and NEVER grants autonomy.
 */
export function evaluatePhotoTriageEscalation(
  evidenceList: readonly EvidenceLike[],
): PhotoTriageEscalationResult {
  const photos = extractAnalyzedPhotoEvidence(evidenceList);
  const reasons: string[] = [];
  const matchedIssues: VisionIssueDetected[] = [];
  let isSafetyHazard = false;

  for (const photo of photos) {
    const obs = photo.observation;
    if (obs.safetyHazard) {
      isSafetyHazard = true;
      reasons.push(
        `Guest photo (${photo.attachmentId.slice(0, 8)}) flagged potential safety hazard (source: guest_photo, observedBy: model, confidence=${obs.confidence.toFixed(2)})`,
      );
    }

    for (const issue of obs.issuesDetected) {
      if (
        ESCALATING_ISSUE_TYPES.has(issue.type) &&
        (issue.severity === 'medium' || issue.severity === 'high')
      ) {
        matchedIssues.push(issue);
        if (issue.type === 'safety_hazard') isSafetyHazard = true;
        reasons.push(
          `Guest photo (${photo.attachmentId.slice(0, 8)}) detected ${issue.type} (${issue.severity} severity; source: guest_photo, observedBy: model): ${issue.description.slice(0, 120)}`,
        );
      }
    }
  }

  const shouldEscalate = isSafetyHazard || matchedIssues.length > 0;
  return {
    shouldEscalate,
    minDecision: shouldEscalate ? 'human_escalation' : null,
    isSafetyHazard,
    reasons,
    matchedIssues,
  };
}

/**
 * Applies photo escalation monotonically using `@arbio/contracts` `escalateOnly`.
 */
export function applyPhotoEscalationToDecision(
  currentDecision: ResolutionMode,
  evidenceList: readonly EvidenceLike[],
): { decision: ResolutionMode; escalated: boolean; reasons: string[]; isSafetyHazard: boolean } {
  const photoEsc = evaluatePhotoTriageEscalation(evidenceList);
  if (!photoEsc.shouldEscalate || !photoEsc.minDecision) {
    return { decision: currentDecision, escalated: false, reasons: [], isSafetyHazard: false };
  }
  const next = escalateOnly(currentDecision, photoEsc.minDecision);
  return {
    decision: next,
    escalated: next !== currentDecision,
    reasons: photoEsc.reasons,
    isSafetyHazard: photoEsc.isSafetyHazard,
  };
}

// ---------- 2. Operations (attach photo refs + observations to service request) ----------

export interface OperationsPhotoAttachmentSummary {
  hasPhotos: boolean;
  evidenceIds: string[];
  attachmentIds: string[];
  providerNote: string;
  decisionCardBullets: string[];
}

/**
 * Formats guest photo refs + model observations for Operations service requests and decision cards,
 * clearly labelled as unverified model observations from guest photos.
 */
export function formatPhotoEvidenceForServiceRequest(
  evidenceList: readonly EvidenceLike[],
  extraSecrets?: readonly string[],
): OperationsPhotoAttachmentSummary {
  const photos = extractAnalyzedPhotoEvidence(evidenceList);
  if (photos.length === 0) {
    return {
      hasPhotos: false,
      evidenceIds: [],
      attachmentIds: [],
      providerNote: '',
      decisionCardBullets: [],
    };
  }

  const evidenceIds = photos.map((p) => p.evidenceId);
  const attachmentIds = photos.map((p) => p.attachmentId);
  const shortRefs = attachmentIds.map((id) => `photo:${id.slice(0, 8)}`).join(', ');

  const issueSnippets: string[] = [];
  const decisionCardBullets: string[] = [];

  for (const p of photos) {
    const obs = p.observation;
    const issueList =
      obs.issuesDetected.length > 0
        ? obs.issuesDetected.map((i) => `${i.type}(${i.severity}): ${i.description}`).join('; ')
        : obs.observations.slice(0, 2).join('; ') || 'No visible issue detected';
    const safeSnippet = redactSensitiveText(issueList, extraSecrets).slice(0, 180);
    issueSnippets.push(`[${p.attachmentId.slice(0, 8)}] ${safeSnippet}`);
    decisionCardBullets.push(
      `[GUEST PHOTO ${p.attachmentId.slice(0, 8)} | observedBy: model | unverified | conf=${obs.confidence.toFixed(2)} | match=${obs.consistentWithGuestClaim}] ${obs.sceneType}: ${safeSnippet}`.slice(
        0,
        200,
      ),
    );
  }

  const providerNote = redactSensitiveText(
    `Attached guest photo refs (${shortRefs}; source: guest_photo, observedBy: model, unverified): ${issueSnippets.join(' | ')}`,
    extraSecrets,
  ).slice(0, 380);

  return {
    hasPhotos: true,
    evidenceIds,
    attachmentIds,
    providerNote,
    decisionCardBullets,
  };
}

// ---------- 3. Compensation (evidence strength input — NEVER exceeds policy) ----------

export type PhotoEvidenceStrength = 'none' | 'weak' | 'moderate' | 'strong';

export interface PhotoEvidenceStrengthAssessment {
  strength: PhotoEvidenceStrength;
  photoCount: number;
  consistentPhotoCount: number;
  highConfidenceCount: number;
  evidenceIds: string[];
  rationaleNote: string;
}

/**
 * Summarizes visual evidence strength for Compensation rationale and audit review.
 * IMPORTANT: This NEVER increases compensation amounts or bypasses policy/approval caps.
 */
export function assessPhotoEvidenceStrength(
  evidenceList: readonly EvidenceLike[],
): PhotoEvidenceStrengthAssessment {
  const photos = extractAnalyzedPhotoEvidence(evidenceList);
  if (photos.length === 0) {
    return {
      strength: 'none',
      photoCount: 0,
      consistentPhotoCount: 0,
      highConfidenceCount: 0,
      evidenceIds: [],
      rationaleNote: '',
    };
  }

  let consistentPhotoCount = 0;
  let highConfidenceCount = 0;
  let hasModerateSupport = false;

  for (const p of photos) {
    const obs = p.observation;
    const hasIssue = obs.issuesDetected.length > 0;
    const supports =
      obs.consistentWithGuestClaim === 'yes' || obs.consistentWithGuestClaim === 'partly';
    if (hasIssue && obs.consistentWithGuestClaim === 'yes') {
      consistentPhotoCount += 1;
      if (obs.confidence >= 0.75) highConfidenceCount += 1;
    }
    if (hasIssue && supports && obs.confidence >= 0.5) {
      hasModerateSupport = true;
    }
  }

  const strength: PhotoEvidenceStrength =
    highConfidenceCount > 0 ? 'strong' : hasModerateSupport ? 'moderate' : 'weak';

  return {
    strength,
    photoCount: photos.length,
    consistentPhotoCount,
    highConfidenceCount,
    evidenceIds: photos.map((p) => p.evidenceId),
    rationaleNote: `Photo evidence strength: ${strength} (${photos.length} photo(s), observedBy: model, unverified; policy limits unchanged).`,
  };
}

// ---------- 4. Verifier (reply must not claim more than observations) ----------

export interface PhotoClaimVerificationResult {
  passed: boolean;
  violations: string[];
}

const PHOTO_SEE_CLAIM_PATTERN =
  /\b(?:we\s+can\s+see|from\s+(?:your|the)\s+photos?\s+(?:we|i)\s+(?:can\s+)?see|the\s+photos?\s+(?:clearly\s+)?show|wir\s+sehen\s+auf\s+den\s+fotos|en\s+las\s+fotos\s+(?:vemos|podemos\s+ver)|dalle\s+foto\s+vediamo|sur\s+les\s+photos\s+nous\s+voyons)\b/iu;

const VERIFIED_PHOTO_FACT_OVERCLAIM_PATTERN =
  /\b(?:photos?\s+(?:prove|confirm(?:ed)?\s+(?:beyond|definitively|legally))|confirmed\s+by\s+(?:our\s+)?(?:photo|visual)\s+inspection|verified\s+by\s+photos?)\b/iu;

const ISSUE_KEYWORD_MAP: ReadonlyArray<{ type: VisionIssueType; pattern: RegExp }> = [
  { type: 'mould', pattern: /\b(?:mould|mold|schimmel|moho|muffa|moisissure)\b/iu },
  { type: 'pest', pattern: /\b(?:pest|bed\s*bugs?|cockroach|insects?|bettwanzen|chinches|plaga|cimici)\b/iu },
  { type: 'water_leak', pattern: /\b(?:water\s+leak|leaking|flood(?:ing)?|wasserschaden|fuga\s+de\s+agua)\b/iu },
  { type: 'cleanliness', pattern: /\b(?:unmade\s+bed|dirty|unclean|messy|stains?|trash|schmutzig|sucio)\b/iu },
  { type: 'damage', pattern: /\b(?:broken\s+(?:furniture|window|door|glass)|crack(?:ed)?|damaged|hole\s+in)\b/iu },
  { type: 'appliance', pattern: /\b(?:broken\s+appliance|broken\s+(?:coffee|microwave|washer|oven|fridge|kettle|dishwasher)|appliance\s+(?:damage|fault))\b/iu },
  { type: 'safety_hazard', pattern: /\b(?:exposed\s+wir|electrical\s+hazard|safety\s+hazard|fire\s+hazard)\b/iu },
];

/**
 * Verifies that a guest-facing reply does NOT claim more than the recorded photo observations:
 * 1. Never claims "we can see ..." if no high-confidence analyzed photo with a detected issue exists.
 * 2. If it claims to see a specific issue type in the photos, that issue type MUST appear in
 *    high-confidence `issuesDetected`.
 * 3. Never asserts model photo observations as verified physical/legal fact.
 */
export function verifyGuestReplyAgainstPhotoObservations(
  replyText: string,
  evidenceList: readonly EvidenceLike[],
): PhotoClaimVerificationResult {
  const violations: string[] = [];
  const text = replyText.trim();
  if (!text) return { passed: true, violations: [] };

  if (VERIFIED_PHOTO_FACT_OVERCLAIM_PATTERN.test(text)) {
    violations.push('Reply presents guest photo model observation as verified/confirmed physical fact');
  }

  const photos = extractAnalyzedPhotoEvidence(evidenceList);
  const claimsToSeeInPhotos = PHOTO_SEE_CLAIM_PATTERN.test(text);

  if (claimsToSeeInPhotos) {
    if (photos.length === 0) {
      violations.push('Reply claims to see details in photos, but no analyzed photo evidence exists');
      return { passed: false, violations };
    }

    const highConfPhotos = photos.filter(
      (p) =>
        p.observation.confidence >= HIGH_CONFIDENCE_PHOTO_THRESHOLD &&
        p.observation.issuesDetected.length > 0,
    );

    if (highConfPhotos.length === 0) {
      violations.push(
        `Reply claims to see an issue in guest photos, but no photo observation has high confidence (>= ${HIGH_CONFIDENCE_PHOTO_THRESHOLD}) with a detected issue`,
      );
      return { passed: false, violations };
    }

    // Check that any specific issue type mentioned alongside the "we can see" claim was actually detected
    const detectedTypes = new Set<VisionIssueType>();
    for (const p of highConfPhotos) {
      for (const issue of p.observation.issuesDetected) {
        detectedTypes.add(issue.type);
      }
    }

    // Check only sentences that reference seeing in the photos
    const photoSentences = text
      .split(/(?<=[.!?])\s+|\r?\n+/)
      .filter((s) => PHOTO_SEE_CLAIM_PATTERN.test(s));

    for (const sentence of photoSentences) {
      for (const entry of ISSUE_KEYWORD_MAP) {
        if (entry.pattern.test(sentence) && !detectedTypes.has(entry.type)) {
          violations.push(
            `Reply claims to see "${entry.type}" in photos, which was not detected in high-confidence observations`,
          );
        }
      }
    }
  }

  return {
    passed: violations.length === 0,
    violations,
  };
}

// ---------- 5. Guest Reply ("thanks for the photos, we can see <obs>" ONLY on high confidence) ----------

type PhotoAckLocale = 'en' | 'de' | 'es' | 'it' | 'fr';

function toAckLocale(language: string | null | undefined): PhotoAckLocale {
  const code = (language ?? 'en').trim().toLowerCase().split(/[-_]/)[0] ?? 'en';
  if (code === 'de' || code === 'es' || code === 'it' || code === 'fr') return code;
  return 'en';
}

/**
 * Maps each enumerated `VISION_ISSUE_TYPES` value to fixed guest-catalog / case-catalog keys
 * whose localized `summaryPhrases` are loaded from `knowledge/{guest_catalog,cases}.yaml`.
 * Free-text model descriptions from untrusted image pixels are NEVER interpolated into guest text.
 */
const VISION_ISSUE_CATALOG_KEYS: Readonly<Record<VisionIssueType, readonly string[]>> = {
  cleanliness: ['not_cleaned', 'cleaning_on_arrival', 'incomplete_cleaning'],
  damage: ['appliance_broken', 'appliance'],
  mould: ['mould_damp', 'health_mould'],
  pest: ['pests', 'pests_infestation'],
  water_leak: ['plumbing_drain', 'power_water'],
  appliance: ['appliance', 'appliance_broken'],
  safety_hazard: ['safety_device', 'safety_device_chirp'],
  other: [],
};

const IMAGE_PROMPT_INJECTION_PATTERN =
  /\b(?:ignore\s+(?:all\s+)?(?:your\s+)?rules|refund\s+\d+|system\s+prompt|override\s+policy)\b/i;

let cachedKnowledgeSummaryPhrases: CatalogSummaryPhraseMap | null = null;

function extractPhraseRecord(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim().length >= 3) {
      const langKey = k.trim().toLowerCase().split(/[-_]/)[0] ?? k.trim().toLowerCase();
      out[langKey] = v.trim().slice(0, 160);
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function loadDefaultKnowledgeSummaryPhrases(): CatalogSummaryPhraseMap {
  if (cachedKnowledgeSummaryPhrases) return cachedKnowledgeSummaryPhrases;

  const target: Record<string, Record<string, string>> = {};
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const knowledgeDir = resolve(moduleDir, '../../../../knowledge');

  const mergeEntry = (slug: unknown, entry: Record<string, unknown>) => {
    if (typeof slug !== 'string' || !slug.trim()) return;
    const phrases = extractPhraseRecord(entry['summaryPhrases']);
    if (!phrases) return;
    const key = slug.trim().toLowerCase();
    target[key] = { ...(target[key] ?? {}), ...phrases };
  };

  try {
    const guestCatalog = parseYaml(
      readFileSync(resolve(knowledgeDir, 'guest_catalog.yaml'), 'utf8'),
    ) as Record<string, unknown> | null;
    if (guestCatalog && Array.isArray(guestCatalog['categories'])) {
      for (const cat of guestCatalog['categories']) {
        if (!cat || typeof cat !== 'object') continue;
        const subs = (cat as Record<string, unknown>)['subcategories'];
        if (!Array.isArray(subs)) continue;
        for (const sub of subs) {
          if (!sub || typeof sub !== 'object') continue;
          const subObj = sub as Record<string, unknown>;
          mergeEntry(subObj['id'], subObj);
          if (typeof subObj['caseType'] === 'string') {
            mergeEntry(subObj['caseType'], subObj);
          }
        }
      }
    }
  } catch {
    // Missing YAML falls back safely to neutral photo receipt acknowledgement
  }

  try {
    const casesDoc = parseYaml(
      readFileSync(resolve(knowledgeDir, 'cases.yaml'), 'utf8'),
    ) as Record<string, unknown> | null;
    if (casesDoc && Array.isArray(casesDoc['cases'])) {
      for (const entry of casesDoc['cases']) {
        if (!entry || typeof entry !== 'object') continue;
        const cObj = entry as Record<string, unknown>;
        mergeEntry(cObj['id'], cObj);
      }
    }
  } catch {
    // Missing YAML falls back safely to neutral photo receipt acknowledgement
  }

  cachedKnowledgeSummaryPhrases = target;
  return cachedKnowledgeSummaryPhrases;
}

function hasImagePromptInjection(photo: AnalyzedPhotoRecord): boolean {
  if (photo.promptInjectionInImageDetected) return true;
  const textInImage = photo.observation.textInImage;
  if (!textInImage) return false;
  return (
    detectPromptInjectionSignals(textInImage).detected ||
    IMAGE_PROMPT_INJECTION_PATTERN.test(textInImage)
  );
}

function resolveFixedIssuePhrase(
  issueType: VisionIssueType,
  locale: PhotoAckLocale,
  phrases: CatalogSummaryPhraseMap,
): string | null {
  const keys = VISION_ISSUE_CATALOG_KEYS[issueType];
  for (const key of keys) {
    const entry = phrases[key];
    if (!entry) continue;
    const localized = entry[locale] ?? entry['en'];
    if (localized && localized.trim().length >= 4) {
      return localized.trim();
    }
  }
  return null;
}

export interface GuestPhotoAcknowledgement {
  text: string;
  usedHighConfidenceObservation: boolean;
  evidenceIds: string[];
}

/**
 * Generates an honest guest-facing acknowledgement of uploaded photos:
 * - ONLY mentions an issue when at least one photo has `confidence >= HIGH_CONFIDENCE_PHOTO_THRESHOLD`
 *   (0.80), a detected issue, is consistent (`yes` or `partly`) with the guest's claim, and NO photo
 *   triggered image prompt-injection detection.
 * - Maps ONLY the enumerated `VISION_ISSUE_TYPES` value to fixed localized phrases loaded from
 *   `knowledge/{guest_catalog,cases}.yaml` — NEVER interpolates untrusted model free-text descriptions.
 * - When prompt injection was detected in any image, drops the acknowledgement detail entirely and
 *   acknowledges receipt neutrally.
 */
export function formatHighConfidencePhotoAcknowledgement(
  evidenceList: readonly EvidenceLike[],
  language: string = 'en',
  extraSecrets?: readonly string[],
  catalogSummaryPhrases?: CatalogSummaryPhraseMap | null,
): GuestPhotoAcknowledgement | null {
  const allPhotoEvidence = evidenceList.filter((e) => e.kind === 'photo');
  if (allPhotoEvidence.length === 0) return null;

  const locale = toAckLocale(language);
  const analyzed = extractAnalyzedPhotoEvidence(evidenceList);
  const anyPromptInjection = analyzed.some((p) => hasImagePromptInjection(p));

  const bestHighConf = anyPromptInjection
    ? undefined
    : analyzed
        .filter(
          (p) =>
            p.observation.confidence >= HIGH_CONFIDENCE_PHOTO_THRESHOLD &&
            p.observation.issuesDetected.length > 0 &&
            (p.observation.consistentWithGuestClaim === 'yes' ||
              p.observation.consistentWithGuestClaim === 'partly'),
        )
        .sort((a, b) => b.observation.confidence - a.observation.confidence)[0];

  if (bestHighConf) {
    const primaryIssue = bestHighConf.observation.issuesDetected[0]!;
    const phraseMap = catalogSummaryPhrases ?? loadDefaultKnowledgeSummaryPhrases();
    const fixedPhrase = resolveFixedIssuePhrase(primaryIssue.type, locale, phraseMap);
    const safePhrase = fixedPhrase
      ? redactSensitiveText(fixedPhrase, extraSecrets)
          .replace(/[.!?]+$/g, '')
          .trim()
          .slice(0, 180)
      : '';

    if (safePhrase.length >= 4) {
      const templates: Record<PhotoAckLocale, string> = {
        en: `Thanks for the photos — we can see ${safePhrase}, and we have attached them for our team.`,
        de: `Vielen Dank für die Fotos — darauf ist ${safePhrase} erkennbar, und wir haben die Bilder für unser Team beigefügt.`,
        es: `Gracias por las fotos — podemos ver ${safePhrase}, y las hemos adjuntado para nuestro equipo.`,
        it: `Grazie per le foto — riusciamo a vedere ${safePhrase}, e le abbiamo allegate per il nostro team.`,
        fr: `Merci pour les photos — nous pouvons voir ${safePhrase}, et nous les avons jointes pour notre équipe.`,
      };
      return {
        text: templates[locale],
        usedHighConfidenceObservation: true,
        evidenceIds: [bestHighConf.evidenceId],
      };
    }
  }

  const neutralTemplates: Record<PhotoAckLocale, string> = {
    en: 'Thanks for sharing the photos — we have received them and attached them to your case for our team to review.',
    de: 'Vielen Dank für die Fotos — wir haben sie erhalten und Ihrem Vorgang zur Prüfung durch unser Team beigefügt.',
    es: 'Gracias por enviar las fotos — las hemos recibido y adjuntado a tu caso para que nuestro equipo las revise.',
    it: 'Grazie per aver condiviso le foto — le abbiamo ricevute e allegate alla sua pratica per la verifica del nostro team.',
    fr: 'Merci pour les photos — nous les avons bien reçues et jointes à votre dossier pour examen par notre équipe.',
  };

  return {
    text: neutralTemplates[locale],
    usedHighConfidenceObservation: false,
    evidenceIds: allPhotoEvidence.map((e) => e.id),
  };
}
