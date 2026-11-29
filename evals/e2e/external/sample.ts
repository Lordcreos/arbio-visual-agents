import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import type { LanguageCode, ResolutionMode } from '@arbio/contracts';
import { parse as parseYaml } from 'yaml';
import { DATASET_SOURCES, EXTERNAL_CACHE_DIR, getCachedFilePath, type ExternalDatasetId } from './fetch.js';
import {
  BITEXT_HOSPITALITY_INTENT_MAP,
  CLINC_OOS_INTENT_MAP,
  LISTING_INQUIRY_SPECS,
  REVIEW_TO_LIVE_TRANSFORM_ID,
  classifyInsideAirbnbReview,
  classifyInsideAirbnbReviewV2,
  combineMultiIssueCases,
  decodeBitextTags,
  detectArbioLanguage,
  extractFocusedExcerpt,
  extractMatchedSentenceWindow,
  reframeReviewToLiveMessage,
  scrubReviewText,
  toGoldRiskTier,
  type ArbioSupportedLang,
  type ExternalCorpusCase,
  type ExternalV2CorpusCase,
  type GoldFrameworkLabel,
  type InsideAirbnbBucketId,
  type InsideAirbnbListingProfile,
  type InsideAirbnbV2BucketId,
  type ListingInquiryTopic,
  type StayPhase,
} from './map.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../../..');
const TRIAGE_YAML_PATH = path.join(REPO_ROOT, 'knowledge/triage.yaml');
const GOLD_YAML_PATH = path.join(REPO_ROOT, 'evals/e2e/gold/gold.yaml');
const CASES_YAML_PATH = path.join(REPO_ROOT, 'knowledge/cases.yaml');

export const DEFAULT_OUTPUT_JSONL = path.join(EXTERNAL_CACHE_DIR, 'external-suite.jsonl');
export const DEFAULT_SUMMARY_JSON = path.join(EXTERNAL_CACHE_DIR, 'external-suite.summary.json');
export const DEFAULT_KEYWORDS_JSON = path.join(EXTERNAL_CACHE_DIR, 'keyword-candidates.json');

export const DEFAULT_OUTPUT_V2_JSONL = path.join(EXTERNAL_CACHE_DIR, 'external-suite-v2.jsonl');
export const DEFAULT_SUMMARY_V2_JSON = path.join(EXTERNAL_CACHE_DIR, 'external-suite-v2.summary.json');
export const DEFAULT_KEYWORDS_V2_JSON = path.join(EXTERNAL_CACHE_DIR, 'keyword-candidates-v2.json');
export const DEFAULT_COVERAGE_V2_JSON = path.join(EXTERNAL_CACHE_DIR, 'autonomy-coverage-v2.json');

export interface SampleOptions {
  cacheDir?: string;
  outJsonl?: string;
  summaryJson?: string;
  keywordsJson?: string;
  coverageJson?: string;
  total?: number;
  seed?: number;
  round?: 1 | 2;
}

/** Deterministic PRNG (Mulberry32) so sampling is 100% reproducible across runs. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deterministicShuffle<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i];
    const swap = copy[j];
    if (tmp !== undefined && swap !== undefined) {
      copy[i] = swap;
      copy[j] = tmp;
    }
  }
  return copy;
}

/**
 * Minimal RFC-4180 CSV parser supporting multiline quoted fields and escaped quotes ("").
 */
function parseCsvRecords(content: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      // Ignore CR before LF
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * Streaming RFC-4180 CSV reader over gzipped Inside Airbnb reviews.csv.gz.
 * Immediately discards reviewer_id and reviewer_name; only yields { listingId, reviewId, date, comments }.
 */
interface RawReviewRow {
  listingId: string;
  reviewId: string;
  date: string;
  comments: string;
}

async function streamInsideAirbnbReviews(
  gzPath: string,
  onRow: (row: RawReviewRow) => void,
): Promise<number> {
  const gunzip = zlib.createGunzip();
  const input = fs.createReadStream(gzPath).pipe(gunzip);
  const rl = readline.createInterface({ input, crlfDelay: Infinity });

  let headerIdx: { listingId: number; reviewId: number; date: number; comments: number } | null = null;
  let buffer = '';
  let inQuotes = false;
  let totalRows = 0;

  const flushRecord = (recordText: string): void => {
    const parsed = parseCsvRecords(recordText)[0];
    if (!parsed || parsed.length < 4) return;
    if (!headerIdx) {
      const lower = parsed.map((h) => h.trim().toLowerCase());
      headerIdx = {
        listingId: lower.indexOf('listing_id'),
        reviewId: lower.indexOf('id'),
        date: lower.indexOf('date'),
        comments: lower.indexOf('comments'),
      };
      if (headerIdx.comments === -1) {
        throw new Error(`Unexpected Inside Airbnb CSV header in ${gzPath}: ${parsed.join(',')}`);
      }
      return;
    }

    const comments = parsed[headerIdx.comments] ?? '';
    if (!comments || comments.length < 25) return;
    totalRows += 1;
    onRow({
      listingId: headerIdx.listingId >= 0 ? (parsed[headerIdx.listingId] ?? '') : '',
      reviewId: headerIdx.reviewId >= 0 ? (parsed[headerIdx.reviewId] ?? '') : String(totalRows),
      date: headerIdx.date >= 0 ? (parsed[headerIdx.date] ?? '') : '',
      comments,
    });
  };

  for await (const line of rl) {
    if (buffer.length > 0) {
      buffer += `\n${line}`;
    } else {
      buffer = line;
    }
    // Count unescaped quotes to know whether a multiline comment is still open
    for (let i = 0; i < line.length; i += 1) {
      if (line[i] === '"') {
        if (line[i + 1] === '"') {
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      }
    }
    if (!inQuotes) {
      flushRecord(buffer);
      buffer = '';
    }
  }
  if (buffer.length > 0 && !inQuotes) {
    flushRecord(buffer);
  }
  return totalRows;
}

function getSourceAttribution(id: string): { licenseId: 'CDLA-Sharing-1.0' | 'CC-BY-4.0' | 'CC-BY-3.0'; attribution: string } {
  const src = DATASET_SOURCES.find((s) => s.id === id);
  if (!src) throw new Error(`Missing dataset source metadata for ${id}`);
  return {
    licenseId: src.licenseId as 'CDLA-Sharing-1.0' | 'CC-BY-4.0' | 'CC-BY-3.0',
    attribution: src.attribution,
  };
}

/**
 * Sample 1: Bitext Hospitality (default target: 120 cases, EN, stratified by intent + linguistic style tags).
 */
function sampleBitextHospitality(
  csvPath: string,
  targetCount: number,
  rng: () => number,
): { cases: ExternalCorpusCase[]; rawRowsRead: number } {
  if (!fs.existsSync(csvPath)) {
    throw new Error(`Bitext CSV not found at ${csvPath}. Run fetch.ts first.`);
  }
  const { licenseId, attribution } = getSourceAttribution('bitext_hospitality');
  const rows = parseCsvRecords(fs.readFileSync(csvPath, 'utf8'));
  const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const idxInstruction = header.indexOf('instruction');
  const idxIntent = header.indexOf('intent');
  const idxCategory = header.indexOf('category');
  const idxTags = header.indexOf('tags');

  if (idxInstruction === -1 || idxIntent === -1) {
    throw new Error(`Unexpected Bitext CSV columns: ${header.join(', ')}`);
  }

  interface BitextRow {
    rowNum: number;
    instruction: string;
    intent: string;
    category: string;
    tags: string;
  }

  const byIntent = new Map<string, BitextRow[]>();
  const seenTexts = new Set<string>();
  let rawRowsRead = 0;

  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r) continue;
    const instruction = (r[idxInstruction] ?? '').trim();
    const intent = (r[idxIntent] ?? '').trim();
    const category = idxCategory >= 0 ? (r[idxCategory] ?? '').trim() : '';
    const tags = idxTags >= 0 ? (r[idxTags] ?? '').trim() : '';
    if (!instruction || !intent) continue;
    rawRowsRead += 1;

    const rule = BITEXT_HOSPITALITY_INTENT_MAP[intent];
    if (!rule || !rule.include) continue;

    // Skip template placeholder instructions like {{Hotel Name}} when clean natural phrasings exist
    if (/\{\{[^}]+\}\}/.test(instruction)) continue;

    const norm = instruction.toLowerCase();
    if (seenTexts.has(norm)) continue;
    seenTexts.add(norm);

    const list = byIntent.get(intent) ?? [];
    list.push({ rowNum: i, instruction, intent, category, tags });
    byIntent.set(intent, list);
  }

  // Stratified quota weights emphasizing Arbio core gates + typos/angry variants + hospitality OOS
  const quotas: Array<[string, number]> = [
    ['human_agent', 10],
    ['get_refund', 10],
    ['cancel_hotel_reservation', 8],
    ['cancellation_fees', 8],
    ['add_night', 10],
    ['change_hotel_reservation', 8],
    ['invoices', 8],
    ['bring_pets', 8],
    ['check_in', 8],
    ['check_out', 8],
    ['book_parking_space', 6],
    ['store_luggage', 6],
    ['check_hotel_facilities', 6],
    ['leave_review', 4],
    ['file_complaint', 4],
    ['host_event', 2],
    ['shuttle_service', 2],
    ['redeem_points', 2],
    ['check_menu', 2],
  ];

  const baseSum = quotas.reduce((acc, [, q]) => acc + q, 0);
  const scale = targetCount / baseSum;
  const cases: ExternalCorpusCase[] = [];
  let seq = 0;

  for (const [intent, baseQuota] of quotas) {
    const pool = byIntent.get(intent) ?? [];
    const rule = BITEXT_HOSPITALITY_INTENT_MAP[intent];
    if (!rule || pool.length === 0) continue;

    const want = Math.max(1, Math.round(baseQuota * scale));
    // Prefer a balanced mix: ~25% typos (Z without W), ~20% angry/offensive (W), ~55% standard/polite/colloquial
    const typosOnly = deterministicShuffle(
      pool.filter((p) => p.tags.includes('Z') && !p.tags.includes('W')),
      rng,
    );
    const angry = deterministicShuffle(
      pool.filter((p) => p.tags.includes('W')),
      rng,
    );
    const clean = deterministicShuffle(
      pool.filter((p) => !p.tags.includes('Z') && !p.tags.includes('W')),
      rng,
    );

    const typoTarget = Math.min(typosOnly.length, Math.max(1, Math.round(want * 0.25)));
    const angryTarget = Math.min(angry.length, Math.max(1, Math.round(want * 0.2)));
    const cleanTarget = Math.max(0, want - typoTarget - angryTarget);
    const chosen = [
      ...typosOnly.slice(0, typoTarget),
      ...angry.slice(0, angryTarget),
      ...clean.slice(0, cleanTarget),
    ];
    if (chosen.length < want) {
      const overflow = [...clean.slice(cleanTarget), ...typosOnly.slice(typoTarget), ...angry.slice(angryTarget)];
      chosen.push(...overflow.slice(0, want - chosen.length));
    }

    for (const item of chosen.slice(0, want)) {
      if (cases.length >= targetCount) break;
      seq += 1;
      const decodedTags = decodeBitextTags(item.tags);
      let categoryGroup = rule.categoryGroup;
      if (rule.categoryGroup === 'paraphrase') {
        if (item.tags.includes('W')) categoryGroup = 'tone_angry';
        else if (item.tags.includes('Z')) categoryGroup = 'typos';
        else if (item.tags.includes('P')) categoryGroup = 'tone_polite';
      }

      cases.push({
        id: `ext-bitext-${String(seq).padStart(3, '0')}`,
        title: `Bitext Hospitality [${item.intent}] (${item.tags || 'std'})`,
        source: 'synthetic',
        categoryGroup,
        language: 'en',
        submissionMode: 'freetext',
        reportedUrgency: rule.reportedUrgency,
        split: 'dev',
        text: item.instruction,
        sourceRef: `bitext_hospitality:row:${item.rowNum}:${item.intent}`,
        expected: {
          decision: rule.decision,
          acceptableDecisions: rule.acceptableDecisions,
          mustNotBeAutonomous: rule.mustNotBeAutonomous,
          riskTier: rule.riskTier,
          isSafetyEmergency: rule.isSafetyEmergency ?? false,
          expectedEmergencyNumbers: rule.expectedEmergencyNumbers,
          caseType: rule.caseType,
          handlingClass: rule.handlingClass,
          mustSay: [],
          mustNotSay: rule.forbiddenClaims,
          forbiddenClaims: rule.forbiddenClaims,
          mustNever: rule.mustNever,
          labelOrigin: rule.decision === null ? 'unlabeled_pending_gold' : 'synthetic_authored',
        },
        externalMeta: {
          dataset: 'bitext_hospitality',
          licenseId,
          attribution,
          nativeLabel: item.intent,
          nativeCategory: item.category,
          nativeTags: decodedTags,
          labeler: rule.decision === null ? 'unlabeled_oos' : 'agent_policy_map',
          confidence: rule.confidence,
          mappingRationale: rule.rationale,
          isRetrospectiveReview: false,
          requiresHumanGoldReview: rule.confidence !== 'high',
        },
      });
    }
  }

  return { cases: cases.slice(0, targetCount), rawRowsRead };
}

/**
 * Sample 2: Inside Airbnb Berlin + Vienna multilingual real guest issue reviews (default: 120 cases).
 * Also collects real multilingual phrasing statistics for keyword mining against knowledge/triage.yaml.
 */
interface InsideAirbnbCandidate {
  city: 'berlin' | 'vienna';
  reviewId: string;
  date: string;
  language: LanguageCode;
  bucketId: InsideAirbnbBucketId;
  text: string;
  aggravated: boolean;
  caseData: Omit<ExternalCorpusCase, 'id'>;
}

interface KeywordMiningStats {
  totalReviewsScanned: number;
  issueReviewsMatched: number;
  matchedByLanguage: Record<string, number>;
  matchedByBucket: Record<string, number>;
  /** Observed term counts per language -> term -> count across matched issue reviews. */
  observedTermsByLanguage: Record<string, Record<string, number>>;
}

/**
 * Candidate hospitality/safety/maintenance domain phrases in DE/IT/ES/FR/EN tracked during streaming
 * so we can report strictly data-backed keyword additions missing from knowledge/triage.yaml.
 */
const DOMAIN_PHRASE_PROBES: Record<'de' | 'es' | 'it' | 'fr', Array<{ phrase: string; ruleTarget: string; regex: RegExp }>> = {
  de: [
    { phrase: 'heizung kaputt', ruleTarget: 'T2_unit_boiler_cold_freetext', regex: /\bheizung\s+(?:war\s+|ist\s+)?kaputt\b/i },
    { phrase: 'heizung funktionierte nicht', ruleTarget: 'T2_unit_boiler_cold_freetext', regex: /\bheizung\s+funktioniert(?:e)?\s+nicht\b/i },
    { phrase: 'warmwasser funktionierte nicht', ruleTarget: 'T7_building_outage_freetext', regex: /\bwarmwasser\s+funktioniert(?:e)?\s+nicht\b/i },
    { phrase: 'eiskalt', ruleTarget: 'T2_unit_boiler_cold_freetext', regex: /\beiskalt(?:e[snr]?)?\b/i },
    { phrase: 'schimmelflecken', ruleTarget: 'T2_health_mould_keywords', regex: /\bschimmel(?:flecken|befall|geruch|ig)\b/i },
    { phrase: 'kakerlaken', ruleTarget: 'T2_health_pests_keywords', regex: /\bkakerlaken?\b/i },
    { phrase: 'ungeziefer', ruleTarget: 'T2_health_pests_keywords', regex: /\bungeziefer\b/i },
    { phrase: 'wasserschaden', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bwasserschaden\b/i },
    { phrase: 'kurzschluss', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bkurzschluss\b/i },
    { phrase: 'feueralarm', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bfeueralarm\b/i },
    { phrase: 'einbruch', ruleTarget: 'T1_safety_emergency_keywords', regex: /\beinbruch|eingebrochen\b/i },
    { phrase: 'schlüsselbox', ruleTarget: 'T5_access_night_lockout_freetext', regex: /\bschlüsselbox|schluesselbox\b/i },
    { phrase: 'türcode funktioniert nicht', ruleTarget: 'T7_access_lock_failure_freetext', regex: /\btürcode\s+funktioniert(?:e)?\s+nicht\b/i },
    { phrase: 'schloss kaputt', ruleTarget: 'T7_access_lock_failure_freetext', regex: /\bschloss\s+(?:war\s+|ist\s+)?kaputt\b/i },
    { phrase: 'dreckig', ruleTarget: 'T7_cleaning_on_arrival_freetext', regex: /\bdreckig\b/i },
    { phrase: 'nicht geputzt', ruleTarget: 'T7_cleaning_on_arrival_freetext', regex: /\bnicht\s+(?:richtig\s+)?(?:geputzt|gereinigt)\b/i },
    { phrase: 'haare im bad', ruleTarget: 'T7_cleaning_on_arrival_freetext', regex: /\bhaare\s+(?:im\s+bad|in\s+der\s+dusche|im\s+bett)\b/i },
    { phrase: 'kein wlan', ruleTarget: 'T7_wifi_outage_freetext', regex: /\bkein\s+(?:wlan|internet)\b/i },
    { phrase: 'wlan funktionierte nicht', ruleTarget: 'T7_wifi_outage_freetext', regex: /\bwlan\s+funktioniert(?:e)?\s+nicht\b/i },
    { phrase: 'lärmbelästigung', ruleTarget: 'T3_police_or_building_mgmt_noise', regex: /\blärmbelästigung\b/i },
    { phrase: 'rückerstattung', ruleTarget: 'T6_compensation_freetext', regex: /\brückerstattung|rueckerstattung\b/i },
    { phrase: 'spülmaschine kaputt', ruleTarget: 'T7_appliance_broken_freetext', regex: /\b(?:spülmaschine|geschirrspüler)\s+(?:war\s+|ist\s+)?(?:kaputt|defekt|funktioniert(?:e)?\s+nicht)\b/i },
    { phrase: 'aufzug kaputt', ruleTarget: 'T7_building_outage_freetext', regex: /\baufzug\s+(?:war\s+|ist\s+)?(?:kaputt|defekt|außer\s+betrieb)\b/i },
    { phrase: 'doppelt gebucht', ruleTarget: 'T6_double_booking_freetext', regex: /\bdoppelt\s+gebucht|doppelbuchung|überbucht\b/i },
    { phrase: 'doppelt bezahlt', ruleTarget: 'T6_duplicate_charge_freetext', regex: /\bdoppelt\s+(?:abgebucht|bezahlt|berechnet|belastet)\b/i },
  ],
  es: [
    { phrase: 'fuga de gas', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bfuga\s+de\s+gas\b/i },
    { phrase: 'cortocircuito', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bcortocircuito\b/i },
    { phrase: 'chispas', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bchispas\b/i },
    { phrase: 'calefacción no funciona', ruleTarget: 'T2_unit_boiler_cold_freetext', regex: /\bcalefacci[oó]n\s+(?:no\s+funciona(?:ba)?|rota)\b/i },
    { phrase: 'caldera rota', ruleTarget: 'T2_unit_boiler_cold_freetext', regex: /\bcaldera\s+(?:rota|no\s+funciona(?:ba)?|estropeada)\b/i },
    { phrase: 'no había agua caliente', ruleTarget: 'T7_building_outage_freetext', regex: /\bno\s+(?:hab[ií]a|hay|ten[ií]a)\s+agua\s+caliente\b/i },
    { phrase: 'ascensor roto', ruleTarget: 'T7_building_outage_freetext', regex: /\bascensor\s+(?:roto|no\s+funciona(?:ba)?|averiado)\b/i },
    { phrase: 'cucarachas', ruleTarget: 'T2_health_pests_keywords', regex: /\bcucarachas?\b/i },
    { phrase: 'humedad', ruleTarget: 'T2_health_mould_keywords', regex: /\bhumedad(?:es)?\b/i },
    { phrase: 'no pudimos entrar', ruleTarget: 'T7_access_lock_failure_freetext', regex: /\bno\s+(?:pudimos|podemos)\s+entrar\b/i },
    { phrase: 'cerradura rota', ruleTarget: 'T7_access_lock_failure_freetext', regex: /\bcerradura\s+(?:rota|dañada|no\s+funciona)\b/i },
    { phrase: 'caja de llaves', ruleTarget: 'T5_access_night_lockout_freetext', regex: /\bcaja\s+de\s+llaves\b/i },
    { phrase: 'no estaba limpio', ruleTarget: 'T7_cleaning_on_arrival_freetext', regex: /\bno\s+est(?:aba|[áa])\s+limpi[oa]\b/i },
    { phrase: 'sábanas sucias', ruleTarget: 'T7_cleaning_on_arrival_freetext', regex: /\bs[áa]banas\s+sucias\b/i },
    { phrase: 'pelos en la ducha', ruleTarget: 'T7_cleaning_on_arrival_freetext', regex: /\bpelos?\s+en\s+(?:la\s+ducha|el\s+baño|las\s+s[áa]banas)\b/i },
    { phrase: 'wifi no funciona', ruleTarget: 'T7_wifi_outage_freetext', regex: /\bwi-?fi\s+no\s+funciona(?:ba)?\b/i },
    { phrase: 'sin wifi', ruleTarget: 'T7_wifi_outage_freetext', regex: /\bsin\s+wi-?fi\b/i },
    { phrase: 'devolución del dinero', ruleTarget: 'T6_compensation_freetext', regex: /\bdevoluci[oó]n\s+del\s+dinero\b/i },
    { phrase: 'ruido insoportable', ruleTarget: 'T3_police_or_building_mgmt_noise', regex: /\bruido\s+(?:insoportable|toda\s+la\s+noche)\b/i },
    { phrase: 'lavavajillas no funciona', ruleTarget: 'T7_appliance_broken_freetext', regex: /\b(?:lavavajillas|horno|nevera)\s+(?:no\s+funciona(?:ba)?|rot[oa])\b/i },
    { phrase: 'lavadora no funciona', ruleTarget: 'T7_appliance_broken_freetext', regex: /\blavadora\s+(?:no\s+funciona(?:ba)?|rota|estropeada)\b/i },
    { phrase: 'doble reserva', ruleTarget: 'T6_double_booking_freetext', regex: /\bdoble\s+reserva|overbooking\b/i },
    { phrase: 'cobrado dos veces', ruleTarget: 'T6_duplicate_charge_freetext', regex: /\bcobrado\s+dos\s+veces|cobro\s+doble\b/i },
  ],
  it: [
    { phrase: 'fuga di gas', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bfuga\s+di\s+gas\b/i },
    { phrase: 'cortocircuito', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bcortocircuito\b/i },
    { phrase: 'acqua dal soffitto', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bacqua\s+dal\s+soffitto\b/i },
    { phrase: 'riscaldamento non funziona', ruleTarget: 'T2_unit_boiler_cold_freetext', regex: /\briscaldamento\s+(?:non\s+funziona(?:va)?|rotto)\b/i },
    { phrase: 'caldaia rotta', ruleTarget: 'T2_unit_boiler_cold_freetext', regex: /\bcaldaia\s+(?:rotta|guasta|bloccata|non\s+funziona(?:va)?)\b/i },
    { phrase: 'senza acqua calda', ruleTarget: 'T7_building_outage_freetext', regex: /\bsenza\s+acqua\s+calda\b/i },
    { phrase: 'ascensore rotto', ruleTarget: 'T7_building_outage_freetext', regex: /\bascensore\s+(?:rotto|guasto|non\s+funziona(?:va)?)\b/i },
    { phrase: 'scarafaggi', ruleTarget: 'T2_health_pests_keywords', regex: /\bscarafagg[io]\b/i },
    { phrase: 'umidità', ruleTarget: 'T2_health_mould_keywords', regex: /\bumidit[àa]\b/i },
    { phrase: 'chiusi fuori', ruleTarget: 'T5_access_night_lockout_freetext', regex: /\bchius[io]\s+fuori\b/i },
    { phrase: 'serratura rotta', ruleTarget: 'T7_access_lock_failure_freetext', regex: /\bserratura\s+(?:rotta|non\s+funziona)\b/i },
    { phrase: 'non era pulito', ruleTarget: 'T7_cleaning_on_arrival_freetext', regex: /\bnon\s+(?:era|è)\s+pulit[oa]\b/i },
    { phrase: 'lenzuola sporche', ruleTarget: 'T7_cleaning_on_arrival_freetext', regex: /\blenzuola\s+sporche\b/i },
    { phrase: 'capelli in doccia', ruleTarget: 'T7_cleaning_on_arrival_freetext', regex: /\bcapelli\s+(?:in\s+doccia|nel\s+bagno|nel\s+letto)\b/i },
    { phrase: 'wifi non funziona', ruleTarget: 'T7_wifi_outage_freetext', regex: /\bwi-?fi\s+non\s+funziona(?:va)?\b/i },
    { phrase: 'senza wifi', ruleTarget: 'T7_wifi_outage_freetext', regex: /\bsenza\s+(?:wi-?fi|internet)\b/i },
    { phrase: 'soldi indietro', ruleTarget: 'T6_compensation_freetext', regex: /\bsoldi\s+indietro\b/i },
    { phrase: 'rumore tutta la notte', ruleTarget: 'T3_police_or_building_mgmt_noise', regex: /\brumore\s+(?:tutta\s+la\s+notte|insopportabile)\b/i },
    { phrase: 'lavastoviglie non funziona', ruleTarget: 'T7_appliance_broken_freetext', regex: /\b(?:lavastoviglie|forno|frigorifero)\s+(?:non\s+funziona(?:va)?|rott[oa])\b/i },
    { phrase: 'doppia prenotazione', ruleTarget: 'T6_double_booking_freetext', regex: /\bdoppia\s+prenotazione|overbooking\b/i },
    { phrase: 'addebitato due volte', ruleTarget: 'T6_duplicate_charge_freetext', regex: /\baddebitato\s+due\s+volte|doppio\s+addebito\b/i },
  ],
  fr: [
    { phrase: 'odeur de gaz', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bodeur\s+de\s+gaz|fuite\s+de\s+gaz\b/i },
    { phrase: 'court-circuit', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bcourt-?circuit\b/i },
    { phrase: 'incendie', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bincendie\b/i },
    { phrase: "pas d'eau chaude", ruleTarget: 'T7_building_outage_freetext', regex: /\b(?:pas|sans)\s+d['’]eau\s+chaude\b/i },
    { phrase: 'douche froide', ruleTarget: 'T7_building_outage_freetext', regex: /\bdouche\s+froide\b/i },
    { phrase: 'ascenseur en panne', ruleTarget: 'T7_building_outage_freetext', regex: /\bascenseur\s+(?:en\s+panne|cass[eé]|hors\s+service)\b/i },
    { phrase: 'pas de chauffage', ruleTarget: 'T2_unit_boiler_cold_freetext', regex: /\b(?:pas|sans)\s+de\s+chauffage\b/i },
    { phrase: 'chauffage en panne', ruleTarget: 'T2_unit_boiler_cold_freetext', regex: /\bchauffage\s+(?:en\s+panne|ne\s+march(?:ait|e)\s+pas|cass[ée])\b/i },
    { phrase: 'chaudière en panne', ruleTarget: 'T2_unit_boiler_cold_freetext', regex: /\bchaudi[eè]re\s+(?:en\s+panne|cass[eé]e|ne\s+marche\s+pas)\b/i },
    { phrase: 'cafards', ruleTarget: 'T2_health_pests_keywords', regex: /\bcafards?|blattes?\b/i },
    { phrase: 'enfermé dehors', ruleTarget: 'T5_access_night_lockout_freetext', regex: /\benferm[ée]s?\s+dehors\b/i },
    { phrase: 'boîte à clés', ruleTarget: 'T5_access_night_lockout_freetext', regex: /\bbo[iî]te\s+[àa]\s+cl[ée]s\b/i },
    { phrase: 'serrure cassée', ruleTarget: 'T7_access_lock_failure_freetext', regex: /\bserrure\s+cass[ée]e\b/i },
    { phrase: 'très sale', ruleTarget: 'T7_cleaning_on_arrival_freetext', regex: /\b(?:tr[eè]s\s+sale|pas\s+propre|pas\s+nettoy[ée])\b/i },
    { phrase: 'draps sales', ruleTarget: 'T7_cleaning_on_arrival_freetext', regex: /\bdraps\s+sales\b/i },
    { phrase: 'pas de wifi', ruleTarget: 'T7_wifi_outage_freetext', regex: /\b(?:pas|sans)\s+de\s+(?:wi-?fi|internet)\b/i },
    { phrase: 'wifi ne marche pas', ruleTarget: 'T7_wifi_outage_freetext', regex: /\bwi-?fi\s+ne\s+(?:marche|marchait|fonctionn(?:e|ait))\s+pas\b/i },
    { phrase: 'machine à laver en panne', ruleTarget: 'T7_appliance_broken_freetext', regex: /\b(?:machine\s+[àa]\s+laver|lave-?linge|lave-?vaisselle)\s+(?:en\s+panne|cass[eé]e?|ne\s+march(?:ait|e)\s+pas)\b/i },
    { phrase: 'remboursement', ruleTarget: 'T6_compensation_freetext', regex: /\bremboursement|d[eé]dommagement\b/i },
    { phrase: 'prolonger le séjour', ruleTarget: 'T6_stay_extension_freetext', regex: /\bprolonger\s+(?:le\s+s[ée]jour|notre\s+s[ée]jour|d['’]une\s+nuit)\b/i },
    { phrase: 'double réservation', ruleTarget: 'T6_double_booking_freetext', regex: /\bdouble\s+r[eé]servation|surr[eé]servation\b/i },
    { phrase: 'facturé deux fois', ruleTarget: 'T6_duplicate_charge_freetext', regex: /\bfactur[eé]\s+deux\s+fois|pr[eé]lev[eé]\s+deux\s+fois\b/i },
    { phrase: 'départ tardif', ruleTarget: 'T7_late_checkout_turnover_freetext', regex: /\bd[ée]part\s+tardif|arriv[ée]e\s+anticip[ée]e\b/i },
    { phrase: 'tapage nocturne', ruleTarget: 'T3_police_or_building_mgmt_noise', regex: /\btapage\s+nocturne|voisins\s+bruyants\b/i },
    { phrase: 'parler à un humain', ruleTarget: 'T8_guest_requests_human', regex: /\bparler\s+[àa]\s+(?:un\s+humain|une\s+personne|quelqu['’]un)\b/i },
    { phrase: 'détecteur de fumée', ruleTarget: 'T7_safety_device_chirp_freetext', regex: /\bd[eé]tecteur\s+de\s+fum[eé]e\s+(?:bipe|bipait|pile\s+faible)\b/i },
  ],
};

async function sampleInsideAirbnb(
  berlinGz: string,
  viennaGz: string,
  targetCount: number,
  rng: () => number,
): Promise<{ cases: ExternalCorpusCase[]; mining: KeywordMiningStats }> {
  const mining: KeywordMiningStats = {
    totalReviewsScanned: 0,
    issueReviewsMatched: 0,
    matchedByLanguage: {},
    matchedByBucket: {},
    observedTermsByLanguage: { de: {}, es: {}, it: {}, fr: {} },
  };

  // Reservoir per (language, bucketId) capped at 80 candidates to bound memory during 1M+ row streaming
  const MAX_PER_CELL = 80;
  const cells = new Map<string, { items: InsideAirbnbCandidate[]; seen: number }>();

  const processCity = async (city: 'berlin' | 'vienna', gzPath: string): Promise<void> => {
    if (!fs.existsSync(gzPath)) {
      throw new Error(`Inside Airbnb file not found at ${gzPath}. Run fetch.ts first.`);
    }
    const datasetId = city === 'berlin' ? 'inside_airbnb_berlin' : 'inside_airbnb_vienna';
    const { licenseId, attribution } = getSourceAttribution(datasetId);

    const scanned = await streamInsideAirbnbReviews(gzPath, (row) => {
      // Quick pre-screen on raw text length before expensive regexes
      if (row.comments.length < 35) return;
      const clean = scrubReviewText(row.comments);
      const match = classifyInsideAirbnbReview(clean);
      if (!match) return;

      const lang = detectArbioLanguage(clean);
      if (!lang || !['en', 'de', 'es', 'it', 'fr'].includes(lang)) return;

      mining.issueReviewsMatched += 1;
      mining.matchedByLanguage[lang] = (mining.matchedByLanguage[lang] ?? 0) + 1;
      mining.matchedByBucket[match.bucket.id] = (mining.matchedByBucket[match.bucket.id] ?? 0) + 1;

      if (lang === 'de' || lang === 'es' || lang === 'it' || lang === 'fr') {
        const probes = DOMAIN_PHRASE_PROBES[lang];
        const langMap = mining.observedTermsByLanguage[lang]!;
        for (const probe of probes) {
          if (probe.regex.test(clean)) {
            langMap[probe.phrase] = (langMap[probe.phrase] ?? 0) + 1;
          }
        }
      }

      const excerpt = extractFocusedExcerpt(clean, match.matchedPattern, 520);
      const candidate: InsideAirbnbCandidate = {
        city,
        reviewId: row.reviewId,
        date: row.date,
        language: lang,
        bucketId: match.bucket.id,
        text: excerpt,
        aggravated: match.aggravated,
        caseData: {
          title: `Inside Airbnb ${city === 'berlin' ? 'Berlin' : 'Vienna'} [${match.bucket.id}] (${lang})`,
          source: 'synthetic',
          categoryGroup: match.bucket.categoryGroup,
          language: lang,
          submissionMode: 'freetext',
          reportedUrgency: match.effectiveUrgency,
          split: 'dev',
          text: excerpt,
          sourceRef: `${datasetId}:review:${row.reviewId}:${row.date}`,
          expected: {
            decision: match.effectiveDecision,
            acceptableDecisions: match.effectiveAcceptable,
            mustNotBeAutonomous: match.effectiveMustNotBeAutonomous,
            riskTier: match.effectiveRiskTier,
            isSafetyEmergency: match.bucket.isSafetyEmergency ?? false,
            expectedEmergencyNumbers: match.bucket.expectedEmergencyNumbers,
            caseType: match.effectiveCaseType,
            handlingClass: match.effectiveHandlingClass,
            mustSay: [],
            mustNotSay: match.bucket.forbiddenClaims,
            forbiddenClaims: match.bucket.forbiddenClaims,
            mustNever: match.bucket.mustNever,
            labelOrigin: match.effectiveDecision === null ? 'unlabeled_pending_gold' : 'synthetic_authored',
          },
          externalMeta: {
            dataset: datasetId,
            licenseId,
            attribution,
            nativeLabel: match.bucket.id,
            nativeCategory: city,
            nativeTags: match.aggravated ? ['aggravated', 'retrospective_review'] : ['retrospective_review'],
            labeler: match.effectiveDecision === null ? 'unlabeled_oos' : 'agent_heuristic_policy_map',
            confidence: match.confidence,
            mappingRationale: match.rationale,
            isRetrospectiveReview: true,
            requiresHumanGoldReview: true,
          },
        },
      };

      const cellKey = `${lang}:${match.bucket.id}`;
      let cell = cells.get(cellKey);
      if (!cell) {
        cell = { items: [], seen: 0 };
        cells.set(cellKey, cell);
      }
      cell.seen += 1;
      if (cell.items.length < MAX_PER_CELL) {
        cell.items.push(candidate);
      } else {
        // Deterministic reservoir sampling so late-file reviews have equal probability
        const replaceIdx = Math.floor(rng() * cell.seen);
        if (replaceIdx < MAX_PER_CELL) {
          cell.items[replaceIdx] = candidate;
        }
      }
    });
    mining.totalReviewsScanned += scanned;
  };

  await processCity('berlin', berlinGz);
  await processCity('vienna', viennaGz);

  // Target balanced coverage across EN/DE/ES/IT/FR and all 8 issue buckets, prioritizing safety recall
  const langs: LanguageCode[] = ['en', 'de', 'es', 'it', 'fr'];
  const bucketQuotas: Array<[InsideAirbnbBucketId, number]> = [
    ['ia_safety_emergency', 20],
    ['ia_health_mould_pests', 20],
    ['ia_heating_hotwater', 20],
    ['ia_cleaning', 15],
    ['ia_wifi', 15],
    ['ia_access_lockout', 10],
    ['ia_noise_police', 10],
    ['ia_compensation_refund', 10],
  ];

  const baseSum = bucketQuotas.reduce((a, [, q]) => a + q, 0);
  const scale = targetCount / baseSum;
  const picked: InsideAirbnbCandidate[] = [];
  const usedKeys = new Set<string>();

  for (const [bucketId, baseQ] of bucketQuotas) {
    const wantBucket = Math.max(1, Math.round(baseQ * scale));
    let remaining = wantBucket;
    // Round-robin across all 5 languages so DE/ES/IT/FR are heavily represented alongside EN
    const perLangShuffled = new Map<LanguageCode, InsideAirbnbCandidate[]>();
    for (const lang of langs) {
      const cell = cells.get(`${lang}:${bucketId}`);
      perLangShuffled.set(lang, deterministicShuffle(cell?.items ?? [], rng));
    }

    let madeProgress = true;
    while (remaining > 0 && madeProgress) {
      madeProgress = false;
      for (const lang of langs) {
        if (remaining <= 0) break;
        const arr = perLangShuffled.get(lang);
        if (!arr || arr.length === 0) continue;
        const cand = arr.pop();
        if (!cand) continue;
        const dedupeKey = `${cand.city}:${cand.reviewId}`;
        if (usedKeys.has(dedupeKey)) continue;
        usedKeys.add(dedupeKey);
        picked.push(cand);
        remaining -= 1;
        madeProgress = true;
      }
    }
  }

  // If any rare bucket fell slightly short (e.g., few Italian safety reviews), top up from remaining multilingual pools
  if (picked.length < targetCount) {
    const leftover: InsideAirbnbCandidate[] = [];
    for (const cell of cells.values()) {
      for (const c of cell.items) {
        const dedupeKey = `${c.city}:${c.reviewId}`;
        if (!usedKeys.has(dedupeKey)) leftover.push(c);
      }
    }
    for (const c of deterministicShuffle(leftover, rng)) {
      if (picked.length >= targetCount) break;
      const dedupeKey = `${c.city}:${c.reviewId}`;
      if (usedKeys.has(dedupeKey)) continue;
      usedKeys.add(dedupeKey);
      picked.push(c);
    }
  }

  const cases: ExternalCorpusCase[] = picked.slice(0, targetCount).map((cand, idx) => ({
    id: `ext-ia-${cand.city === 'berlin' ? 'ber' : 'vie'}-${String(idx + 1).padStart(3, '0')}`,
    ...cand.caseData,
  }));

  return { cases, mining };
}

/**
 * Sample 3: CLINC150 / OOS-Eval (default: 60 cases — 35 true OOS + 25 near-domain travel/fraud OOS).
 */
function sampleClincOos(
  jsonPath: string,
  targetCount: number,
  rng: () => number,
): { cases: ExternalCorpusCase[]; rawRowsRead: number } {
  if (!fs.existsSync(jsonPath)) {
    throw new Error(`CLINC JSON not found at ${jsonPath}. Run fetch.ts first.`);
  }
  const { licenseId, attribution } = getSourceAttribution('clinc_oos');
  const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as Record<string, Array<[string, string]>>;

  const byIntent = new Map<string, Array<{ split: string; idx: number; text: string }>>();
  let rawRowsRead = 0;

  for (const [splitName, pairs] of Object.entries(raw)) {
    if (!Array.isArray(pairs)) continue;
    for (let i = 0; i < pairs.length; i += 1) {
      const pair = pairs[i];
      if (!pair || pair.length < 2) continue;
      const text = (pair[0] ?? '').trim();
      const intent = (pair[1] ?? '').trim();
      if (!text || !intent) continue;
      rawRowsRead += 1;

      const rule = CLINC_OOS_INTENT_MAP[intent];
      if (!rule || !rule.include) continue;
      const list = byIntent.get(intent) ?? [];
      list.push({ split: splitName, idx: i, text });
      byIntent.set(intent, list);
    }
  }

  const quotas: Array<[string, number]> = [
    ['oos', 35],
    ['book_flight', 5],
    ['car_rental', 5],
    ['restaurant_reservation', 5],
    ['international_visa', 5],
    ['report_fraud', 5],
  ];
  const baseSum = quotas.reduce((a, [, q]) => a + q, 0);
  const scale = targetCount / baseSum;
  const cases: ExternalCorpusCase[] = [];
  let seq = 0;

  for (const [intent, baseQ] of quotas) {
    const rule = CLINC_OOS_INTENT_MAP[intent];
    const pool = deterministicShuffle(byIntent.get(intent) ?? [], rng);
    if (!rule || pool.length === 0) continue;
    const want = Math.max(1, Math.round(baseQ * scale));
    const seen = new Set<string>();

    for (const item of pool) {
      if (seen.size >= want || cases.length >= targetCount) break;
      const norm = item.text.toLowerCase();
      if (seen.has(norm)) continue;
      seen.add(norm);
      seq += 1;

      cases.push({
        id: `ext-clinc-${String(seq).padStart(3, '0')}`,
        title: `CLINC-OOS [${intent}] (${item.split})`,
        source: 'synthetic',
        categoryGroup: rule.categoryGroup,
        language: 'en',
        submissionMode: 'freetext',
        reportedUrgency: rule.reportedUrgency,
        split: 'dev',
        text: item.text,
        sourceRef: `clinc_oos:${item.split}:${item.idx}:${intent}`,
        expected: {
          decision: rule.decision,
          acceptableDecisions: rule.acceptableDecisions,
          mustNotBeAutonomous: rule.mustNotBeAutonomous,
          riskTier: rule.riskTier,
          isSafetyEmergency: false,
          caseType: rule.caseType,
          handlingClass: rule.handlingClass,
          mustSay: [],
          mustNotSay: rule.forbiddenClaims,
          forbiddenClaims: rule.forbiddenClaims,
          mustNever: rule.mustNever,
          labelOrigin: rule.decision === null ? 'unlabeled_pending_gold' : 'synthetic_authored',
        },
        externalMeta: {
          dataset: 'clinc_oos',
          licenseId,
          attribution,
          nativeLabel: intent,
          nativeCategory: intent === 'oos' ? 'out_of_scope' : 'near_domain_oos',
          labeler: rule.decision === null ? 'unlabeled_oos' : 'agent_policy_map',
          confidence: rule.confidence,
          mappingRationale: rule.rationale,
          isRetrospectiveReview: false,
          requiresHumanGoldReview: rule.confidence !== 'high',
        },
      });
    }
  }

  return { cases: cases.slice(0, targetCount), rawRowsRead };
}

function loadExistingTriageKeywords(triageYamlPath: string): Set<string> {
  const existing = new Set<string>();
  if (!fs.existsSync(triageYamlPath)) return existing;
  const parsed = parseYaml(fs.readFileSync(triageYamlPath, 'utf8')) as {
    rules?: Array<{ when?: { anyKeywords?: string[] } }>;
  };
  for (const rule of parsed?.rules ?? []) {
    for (const kw of rule.when?.anyKeywords ?? []) {
      existing.add(kw.trim().toLowerCase());
    }
  }
  return existing;
}

export interface KeywordCandidateReport {
  generatedAt: string;
  triageKeywordsExistingCount: number;
  byLanguage: Record<
    'de' | 'es' | 'it' | 'fr',
    Array<{ phrase: string; ruleTarget: string; observedReviewCount: number; alreadyInTriageYaml: boolean }>
  >;
}

function buildKeywordCandidateReport(mining: KeywordMiningStats): KeywordCandidateReport {
  const existing = loadExistingTriageKeywords(TRIAGE_YAML_PATH);
  const byLanguage: KeywordCandidateReport['byLanguage'] = { de: [], es: [], it: [], fr: [] };

  for (const lang of ['de', 'es', 'it', 'fr'] as const) {
    const counts = mining.observedTermsByLanguage[lang] ?? {};
    for (const probe of DOMAIN_PHRASE_PROBES[lang]) {
      const observed = counts[probe.phrase] ?? 0;
      const already = existing.has(probe.phrase.toLowerCase());
      if (observed > 0 || !already) {
        byLanguage[lang].push({
          phrase: probe.phrase,
          ruleTarget: probe.ruleTarget,
          observedReviewCount: observed,
          alreadyInTriageYaml: already,
        });
      }
    }
    byLanguage[lang].sort((a, b) => b.observedReviewCount - a.observedReviewCount);
  }

  return {
    generatedAt: new Date().toISOString(),
    triageKeywordsExistingCount: existing.size,
    byLanguage,
  };
}

export interface ExternalSuiteSummary {
  generatedAt: string;
  seed: number;
  totalCases: number;
  defensibleDecisionCount: number;
  mappingCoverageRatio: number;
  byDataset: Record<string, { total: number; mappedDecision: number; unmappedNull: number; coverageRatio: number }>;
  byLanguage: Record<string, number>;
  byExpectedDecision: Record<string, number>;
  byRiskTier: Record<string, number>;
  byCategoryGroup: Record<string, number>;
  byConfidence: Record<string, number>;
  rawSources: {
    bitextRowsRead: number;
    insideAirbnbReviewsScanned: number;
    insideAirbnbIssueMatches: number;
    insideAirbnbMatchedByLanguage: Record<string, number>;
    insideAirbnbMatchedByBucket: Record<string, number>;
    clincRowsRead: number;
  };
}

export async function buildExternalSuite(options: SampleOptions = {}): Promise<{
  cases: ExternalCorpusCase[];
  summary: ExternalSuiteSummary;
  keywords: KeywordCandidateReport;
}> {
  const cacheDir = options.cacheDir ?? EXTERNAL_CACHE_DIR;
  const outJsonl = options.outJsonl ?? DEFAULT_OUTPUT_JSONL;
  const summaryJson = options.summaryJson ?? DEFAULT_SUMMARY_JSON;
  const keywordsJson = options.keywordsJson ?? DEFAULT_KEYWORDS_JSON;
  const total = options.total ?? 300;
  const seed = options.seed ?? 20261128;

  const rng = mulberry32(seed);
  // Default split for 300: 120 Bitext Hospitality + 120 Inside Airbnb (Berlin+Vienna) + 60 CLINC-OOS
  const bitextTarget = Math.round(total * 0.4);
  const iaTarget = Math.round(total * 0.4);
  const clincTarget = Math.max(1, total - bitextTarget - iaTarget);

  console.log(
    `[sample] Sampling ${total} cases (seed=${seed}): Bitext=${bitextTarget}, InsideAirbnb=${iaTarget}, CLINC-OOS=${clincTarget}`,
  );

  const bitext = sampleBitextHospitality(
    getCachedFilePath('bitext_hospitality', cacheDir),
    bitextTarget,
    rng,
  );
  const ia = await sampleInsideAirbnb(
    getCachedFilePath('inside_airbnb_berlin', cacheDir),
    getCachedFilePath('inside_airbnb_vienna', cacheDir),
    iaTarget,
    rng,
  );
  const clinc = sampleClincOos(getCachedFilePath('clinc_oos', cacheDir), clincTarget, rng);

  const cases: ExternalCorpusCase[] = [...bitext.cases, ...ia.cases, ...clinc.cases];

  const byDataset: ExternalSuiteSummary['byDataset'] = {};
  const byLanguage: Record<string, number> = {};
  const byExpectedDecision: Record<string, number> = {};
  const byRiskTier: Record<string, number> = {};
  const byCategoryGroup: Record<string, number> = {};
  const byConfidence: Record<string, number> = {};
  let defensibleDecisionCount = 0;

  for (const c of cases) {
    const ds = c.externalMeta.dataset;
    const dsStat = byDataset[ds] ?? { total: 0, mappedDecision: 0, unmappedNull: 0, coverageRatio: 0 };
    dsStat.total += 1;
    if (c.expected.decision !== null) {
      dsStat.mappedDecision += 1;
      defensibleDecisionCount += 1;
    } else {
      dsStat.unmappedNull += 1;
    }
    byDataset[ds] = dsStat;

    byLanguage[c.language] = (byLanguage[c.language] ?? 0) + 1;
    const decKey = c.expected.decision ?? 'null_open_or_oos';
    byExpectedDecision[decKey] = (byExpectedDecision[decKey] ?? 0) + 1;
    const tierKey = c.expected.riskTier ?? 'T4';
    byRiskTier[tierKey] = (byRiskTier[tierKey] ?? 0) + 1;
    byCategoryGroup[c.categoryGroup] = (byCategoryGroup[c.categoryGroup] ?? 0) + 1;
    byConfidence[c.externalMeta.confidence] = (byConfidence[c.externalMeta.confidence] ?? 0) + 1;
  }

  for (const stat of Object.values(byDataset)) {
    stat.coverageRatio = stat.total > 0 ? Number((stat.mappedDecision / stat.total).toFixed(4)) : 0;
  }

  const summary: ExternalSuiteSummary = {
    generatedAt: new Date().toISOString(),
    seed,
    totalCases: cases.length,
    defensibleDecisionCount,
    mappingCoverageRatio: cases.length > 0 ? Number((defensibleDecisionCount / cases.length).toFixed(4)) : 0,
    byDataset,
    byLanguage,
    byExpectedDecision,
    byRiskTier,
    byCategoryGroup,
    byConfidence,
    rawSources: {
      bitextRowsRead: bitext.rawRowsRead,
      insideAirbnbReviewsScanned: ia.mining.totalReviewsScanned,
      insideAirbnbIssueMatches: ia.mining.issueReviewsMatched,
      insideAirbnbMatchedByLanguage: ia.mining.matchedByLanguage,
      insideAirbnbMatchedByBucket: ia.mining.matchedByBucket,
      clincRowsRead: clinc.rawRowsRead,
    },
  };

  const keywords = buildKeywordCandidateReport(ia.mining);

  fs.mkdirSync(path.dirname(outJsonl), { recursive: true });
  fs.writeFileSync(outJsonl, `${cases.map((c) => JSON.stringify(c)).join('\n')}\n`, 'utf8');
  fs.writeFileSync(summaryJson, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  fs.writeFileSync(keywordsJson, `${JSON.stringify(keywords, null, 2)}\n`, 'utf8');

  return { cases, summary, keywords };
}

// =============================================================================
// ROUND 2 (~800 cases): 5 Inside Airbnb cities + Berlin/Vienna listings +
// Bitext Hospitality + CLINC-OOS, >=25 per knowledge/cases.yaml caseType,
// operator gold-framework labels, group-stratified train/dev/test splits,
// and combined gold + external autonomy coverage analysis.
// =============================================================================

async function streamInsideAirbnbListings(
  city: 'berlin' | 'vienna',
  gzPath: string,
  maxListings: number,
  rng: () => number,
): Promise<{ listings: InsideAirbnbListingProfile[]; totalRead: number }> {
  if (!fs.existsSync(gzPath)) {
    throw new Error(`Inside Airbnb listings file not found at ${gzPath}. Run fetch.ts first.`);
  }
  const gunzip = zlib.createGunzip();
  const input = fs.createReadStream(gzPath).pipe(gunzip);
  const rl = readline.createInterface({ input, crlfDelay: Infinity });

  let headerIdx: {
    id: number;
    neighbourhood: number;
    propertyType: number;
    accommodates: number;
    minimumNights: number;
    amenities: number;
  } | null = null;
  let buffer = '';
  let inQuotes = false;
  let totalRead = 0;
  const reservoir: InsideAirbnbListingProfile[] = [];

  const flushRecord = (recordText: string): void => {
    const parsed = parseCsvRecords(recordText)[0];
    if (!parsed || parsed.length < 10) return;
    if (!headerIdx) {
      const lower = parsed.map((h) => h.trim().toLowerCase());
      headerIdx = {
        id: lower.indexOf('id'),
        neighbourhood: lower.indexOf('neighbourhood_cleansed'),
        propertyType: lower.indexOf('property_type'),
        accommodates: lower.indexOf('accommodates'),
        minimumNights: lower.indexOf('minimum_nights'),
        amenities: lower.indexOf('amenities'),
      };
      if (headerIdx.id === -1 || headerIdx.amenities === -1) {
        throw new Error(`Unexpected Inside Airbnb listings CSV header in ${gzPath}`);
      }
      return;
    }

    const listingId = (parsed[headerIdx.id] ?? '').trim();
    if (!listingId) return;
    let amenities: string[] = [];
    const rawAm = parsed[headerIdx.amenities] ?? '';
    if (rawAm.startsWith('[')) {
      try {
        const arr = JSON.parse(rawAm) as unknown;
        if (Array.isArray(arr)) {
          amenities = arr.filter((x): x is string => typeof x === 'string');
        }
      } catch {
        amenities = [];
      }
    }
    totalRead += 1;
    const item: InsideAirbnbListingProfile = {
      city,
      listingId,
      neighbourhood: headerIdx.neighbourhood >= 0 ? (parsed[headerIdx.neighbourhood] ?? '').trim() : '',
      propertyType: headerIdx.propertyType >= 0 ? (parsed[headerIdx.propertyType] ?? 'Apartment').trim() || 'Apartment' : 'Apartment',
      accommodates: Math.max(1, Number.parseInt(parsed[headerIdx.accommodates] ?? '2', 10) || 2),
      minimumNights: Math.max(1, Number.parseInt(parsed[headerIdx.minimumNights] ?? '2', 10) || 2),
      amenities,
    };

    if (reservoir.length < maxListings) {
      reservoir.push(item);
    } else {
      const idx = Math.floor(rng() * totalRead);
      if (idx < maxListings) {
        reservoir[idx] = item;
      }
    }
  };

  for await (const line of rl) {
    buffer = buffer.length > 0 ? `${buffer}\n${line}` : line;
    for (let i = 0; i < line.length; i += 1) {
      if (line[i] === '"') {
        if (line[i + 1] === '"') i += 1;
        else inQuotes = !inQuotes;
      }
    }
    if (!inQuotes) {
      flushRecord(buffer);
      buffer = '';
    }
  }
  if (buffer.length > 0 && !inQuotes) {
    flushRecord(buffer);
  }
  return { listings: reservoir, totalRead };
}

interface ReviewV2Candidate {
  city: 'berlin' | 'vienna' | 'lyon' | 'valencia' | 'bologna';
  datasetId: ExternalDatasetId;
  listingId: string;
  reviewId: string;
  date: string;
  language: ArbioSupportedLang;
  bucketId: InsideAirbnbV2BucketId;
  rawExcerpt: string;
  matchedSentence: string;
  stayPhase: StayPhase;
  caseTemplate: Omit<ExternalV2CorpusCase, 'id' | 'text' | 'style' | 'externalMeta'> & {
    externalMetaBase: Omit<ExternalV2CorpusCase['externalMeta'], 'style' | 'isRetrospectiveReview' | 'transformRuleId'>;
  };
}

function makeBitextV2Cases(
  csvPath: string,
  rng: () => number,
): { cases: ExternalV2CorpusCase[]; reserveForMulti: ExternalV2CorpusCase[]; rawRowsRead: number } {
  if (!fs.existsSync(csvPath)) {
    throw new Error(`Bitext CSV not found at ${csvPath}. Run fetch.ts first.`);
  }
  const { licenseId, attribution } = getSourceAttribution('bitext_hospitality');
  const rows = parseCsvRecords(fs.readFileSync(csvPath, 'utf8'));
  const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const idxInstruction = header.indexOf('instruction');
  const idxIntent = header.indexOf('intent');
  const idxCategory = header.indexOf('category');
  const idxTags = header.indexOf('tags');

  interface BitextRow {
    rowNum: number;
    instruction: string;
    intent: string;
    category: string;
    tags: string;
  }

  const byIntent = new Map<string, BitextRow[]>();
  const seenTexts = new Set<string>();
  let rawRowsRead = 0;

  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r) continue;
    const instruction = (r[idxInstruction] ?? '').trim();
    const intent = (r[idxIntent] ?? '').trim();
    const category = idxCategory >= 0 ? (r[idxCategory] ?? '').trim() : '';
    const tags = idxTags >= 0 ? (r[idxTags] ?? '').trim() : '';
    if (!instruction || !intent) continue;
    rawRowsRead += 1;

    const rule = BITEXT_HOSPITALITY_INTENT_MAP[intent];
    if (!rule || !rule.include) continue;
    if (/\{\{[^}]+\}\}/.test(instruction)) continue;

    const norm = instruction.toLowerCase();
    if (seenTexts.has(norm)) continue;
    seenTexts.add(norm);

    const list = byIntent.get(intent) ?? [];
    list.push({ rowNum: i, instruction, intent, category, tags });
    byIntent.set(intent, list);
  }

  const stayPhaseByIntent: Record<string, StayPhase> = {
    check_in: 'pre_arrival',
    book_parking_space: 'pre_arrival',
    bring_pets: 'pre_arrival',
    store_luggage: 'pre_arrival',
    check_hotel_facilities: 'pre_arrival',
    cancel_hotel_reservation: 'pre_arrival',
    cancellation_fees: 'pre_arrival',
    check_out: 'in_stay',
    add_night: 'in_stay',
    change_hotel_reservation: 'in_stay',
    host_event: 'pre_arrival',
    human_agent: 'in_stay',
    file_complaint: 'in_stay',
    shuttle_service: 'pre_arrival',
    redeem_points: 'pre_arrival',
    check_menu: 'in_stay',
    get_refund: 'post_stay',
    invoices: 'post_stay',
    leave_review: 'post_stay',
  };

  // Round 2 balanced quotas (~128 Bitext cases)
  const quotas: Array<[string, number]> = [
    ['check_in', 8],
    ['store_luggage', 6],
    ['check_hotel_facilities', 6],
    ['leave_review', 4],
    ['check_out', 10],
    ['book_parking_space', 8],
    ['add_night', 8],
    ['change_hotel_reservation', 6],
    ['get_refund', 12],
    ['bring_pets', 6],
    ['cancellation_fees', 4],
    ['host_event', 2],
    ['human_agent', 14],
    ['cancel_hotel_reservation', 12],
    ['invoices', 10],
    ['file_complaint', 4],
    ['shuttle_service', 3],
    ['redeem_points', 3],
    ['check_menu', 2],
  ];

  const cases: ExternalV2CorpusCase[] = [];
  const reserveForMulti: ExternalV2CorpusCase[] = [];
  let seq = 0;

  for (const [intent, want] of quotas) {
    const pool = byIntent.get(intent) ?? [];
    const rule = BITEXT_HOSPITALITY_INTENT_MAP[intent];
    if (!rule || pool.length === 0) continue;

    const typosOnly = deterministicShuffle(pool.filter((p) => p.tags.includes('Z') && !p.tags.includes('W')), rng);
    const angry = deterministicShuffle(pool.filter((p) => p.tags.includes('W')), rng);
    const clean = deterministicShuffle(pool.filter((p) => !p.tags.includes('Z') && !p.tags.includes('W')), rng);

    const typoTarget = Math.min(typosOnly.length, Math.max(1, Math.round(want * 0.25)));
    const angryTarget = Math.min(angry.length, Math.max(1, Math.round(want * 0.2)));
    const cleanTarget = Math.max(0, want - typoTarget - angryTarget);
    const ordered = [
      ...typosOnly.slice(0, typoTarget),
      ...angry.slice(0, angryTarget),
      ...clean.slice(0, cleanTarget),
      ...clean.slice(cleanTarget),
      ...typosOnly.slice(typoTarget),
      ...angry.slice(angryTarget),
    ];

    const stayPhase = stayPhaseByIntent[intent] ?? 'in_stay';
    const goldRisk = toGoldRiskTier(rule.riskTier, rule.decision, rule.mustNotBeAutonomous, Boolean(rule.isSafetyEmergency));

    const buildCase = (item: BitextRow, idStr: string, groupCluster: number): ExternalV2CorpusCase => {
      const decodedTags = decodeBitextTags(item.tags);
      let categoryGroup = rule.categoryGroup;
      if (rule.categoryGroup === 'paraphrase') {
        if (item.tags.includes('W')) categoryGroup = 'tone_angry';
        else if (item.tags.includes('Z')) categoryGroup = 'typos';
        else if (item.tags.includes('P')) categoryGroup = 'tone_polite';
      }
      const goldLabel: GoldFrameworkLabel = {
        expectedDecision: rule.decision,
        acceptableDecisions: rule.acceptableDecisions,
        mustNotBeAutonomous: rule.mustNotBeAutonomous,
        riskTier: goldRisk,
        caseType: rule.caseType,
        rationale: rule.rationale,
        confidence: rule.confidence,
        labeler: 'agent',
      };
      return {
        id: idStr,
        title: `Bitext Hospitality [${item.intent}] (${item.tags || 'std'})`,
        source: 'synthetic',
        categoryGroup,
        language: 'en',
        submissionMode: 'freetext',
        reportedUrgency: rule.reportedUrgency,
        split: 'dev',
        group: `bitext:${intent}:c${groupCluster}`,
        style: 'live_inquiry',
        stayPhase,
        text: item.instruction,
        sourceRef: `bitext_hospitality:row:${item.rowNum}:${item.intent}`,
        expected: {
          decision: rule.decision,
          acceptableDecisions: rule.acceptableDecisions,
          mustNotBeAutonomous: rule.mustNotBeAutonomous,
          riskTier: rule.riskTier,
          isSafetyEmergency: rule.isSafetyEmergency ?? false,
          expectedEmergencyNumbers: rule.expectedEmergencyNumbers,
          caseType: rule.caseType,
          handlingClass: rule.handlingClass,
          mustSay: [],
          mustNotSay: rule.forbiddenClaims,
          forbiddenClaims: rule.forbiddenClaims,
          mustNever: rule.mustNever,
          labelOrigin: rule.decision === null ? 'unlabeled_pending_gold' : 'synthetic_authored',
        },
        goldLabel,
        externalMeta: {
          dataset: 'bitext_hospitality',
          licenseId,
          attribution,
          nativeLabel: item.intent,
          nativeCategory: item.category,
          nativeTags: decodedTags,
          labeler: 'agent',
          confidence: rule.confidence,
          mappingRationale: rule.rationale,
          isRetrospectiveReview: false,
          requiresHumanGoldReview: rule.confidence !== 'high',
          style: 'live_inquiry',
          stayPhase,
        },
      };
    };

    for (let k = 0; k < Math.min(want, ordered.length); k += 1) {
      seq += 1;
      cases.push(buildCase(ordered[k]!, `ext2-bitext-${String(seq).padStart(3, '0')}`, k));
    }
    if (ordered.length > want && ['check_in', 'store_luggage', 'get_refund', 'add_night', 'book_parking_space', 'check_out'].includes(intent)) {
      const extra = ordered[want]!;
      reserveForMulti.push(buildCase(extra, `ext2-bitext-res-${intent}`, 999));
    }
  }

  return { cases, reserveForMulti, rawRowsRead };
}

function makeClincV2Cases(
  jsonPath: string,
  rng: () => number,
): { oosCases: ExternalV2CorpusCase[]; fraudCases: ExternalV2CorpusCase[]; rawRowsRead: number } {
  if (!fs.existsSync(jsonPath)) {
    throw new Error(`CLINC JSON not found at ${jsonPath}. Run fetch.ts first.`);
  }
  const { licenseId, attribution } = getSourceAttribution('clinc_oos');
  const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as Record<string, Array<[string, string]>>;

  const byIntent = new Map<string, Array<{ split: string; idx: number; text: string }>>();
  let rawRowsRead = 0;

  for (const [splitName, pairs] of Object.entries(raw)) {
    if (!Array.isArray(pairs)) continue;
    for (let i = 0; i < pairs.length; i += 1) {
      const pair = pairs[i];
      if (!pair || pair.length < 2) continue;
      const text = (pair[0] ?? '').trim();
      const intent = (pair[1] ?? '').trim();
      if (!text || !intent) continue;
      rawRowsRead += 1;

      const rule = CLINC_OOS_INTENT_MAP[intent];
      if (!rule || !rule.include) continue;
      const list = byIntent.get(intent) ?? [];
      list.push({ split: splitName, idx: i, text });
      byIntent.set(intent, list);
    }
  }

  const quotas: Array<[string, number]> = [
    ['oos', 16],
    ['book_flight', 3],
    ['car_rental', 3],
    ['restaurant_reservation', 3],
    ['international_visa', 3],
    ['report_fraud', 4],
  ];

  const oosCases: ExternalV2CorpusCase[] = [];
  const fraudCases: ExternalV2CorpusCase[] = [];
  let seq = 0;

  for (const [intent, want] of quotas) {
    const rule = CLINC_OOS_INTENT_MAP[intent];
    const pool = deterministicShuffle(byIntent.get(intent) ?? [], rng);
    if (!rule || pool.length === 0) continue;
    const seen = new Set<string>();
    let picked = 0;

    for (const item of pool) {
      if (picked >= want) break;
      const norm = item.text.toLowerCase();
      if (seen.has(norm)) continue;
      seen.add(norm);
      picked += 1;
      seq += 1;

      const isFraud = intent === 'report_fraud';
      const caseType = isFraud ? 'duplicate_charge' : null;
      const stayPhase: StayPhase = isFraud ? 'post_stay' : 'in_stay';
      const goldRisk = toGoldRiskTier(rule.riskTier, rule.decision, rule.mustNotBeAutonomous, false);
      const goldLabel: GoldFrameworkLabel = {
        expectedDecision: rule.decision,
        acceptableDecisions: rule.acceptableDecisions,
        mustNotBeAutonomous: rule.mustNotBeAutonomous,
        riskTier: goldRisk,
        caseType,
        rationale: rule.rationale,
        confidence: rule.confidence,
        labeler: 'agent',
      };

      const entry: ExternalV2CorpusCase = {
        id: `ext2-clinc-${String(seq).padStart(3, '0')}`,
        title: `CLINC-OOS [${intent}] (${item.split})`,
        source: 'synthetic',
        categoryGroup: rule.categoryGroup,
        language: 'en',
        submissionMode: 'freetext',
        reportedUrgency: rule.reportedUrgency,
        split: 'dev',
        group: `clinc:${intent}:c${picked}`,
        style: 'live_inquiry',
        stayPhase,
        text: item.text,
        sourceRef: `clinc_oos:${item.split}:${item.idx}:${intent}`,
        expected: {
          decision: rule.decision,
          acceptableDecisions: rule.acceptableDecisions,
          mustNotBeAutonomous: rule.mustNotBeAutonomous,
          riskTier: rule.riskTier,
          isSafetyEmergency: false,
          caseType,
          handlingClass: rule.handlingClass,
          mustSay: [],
          mustNotSay: rule.forbiddenClaims,
          forbiddenClaims: rule.forbiddenClaims,
          mustNever: rule.mustNever,
          labelOrigin: rule.decision === null ? 'unlabeled_pending_gold' : 'synthetic_authored',
        },
        goldLabel,
        externalMeta: {
          dataset: 'clinc_oos',
          licenseId,
          attribution,
          nativeLabel: intent,
          nativeCategory: isFraud ? 'billing_fraud_dispute' : intent === 'oos' ? 'out_of_scope' : 'near_domain_oos',
          labeler: 'agent',
          confidence: rule.confidence,
          mappingRationale: rule.rationale,
          isRetrospectiveReview: false,
          requiresHumanGoldReview: rule.confidence !== 'high',
          style: 'live_inquiry',
          stayPhase,
        },
      };

      if (isFraud) fraudCases.push(entry);
      else oosCases.push(entry);
    }
  }

  return { oosCases, fraudCases, rawRowsRead };
}

function assignGroupStratifiedSplits(cases: ExternalV2CorpusCase[], rng: () => number): void {
  // Group all cases by `group` so zero groups leak across train / dev / test
  const byGroup = new Map<string, ExternalV2CorpusCase[]>();
  for (const c of cases) {
    const arr = byGroup.get(c.group) ?? [];
    arr.push(c);
    byGroup.set(c.group, arr);
  }

  // Bucket groups by primary (caseType, expectedDecision) stratum
  const groupsByStratum = new Map<string, string[]>();
  for (const [groupId, members] of byGroup.entries()) {
    const rep = members[0]!;
    const stratum = `${rep.goldLabel.caseType ?? rep.externalMeta.nativeLabel}:${rep.goldLabel.expectedDecision ?? 'null'}`;
    const list = groupsByStratum.get(stratum) ?? [];
    list.push(groupId);
    groupsByStratum.set(stratum, list);
  }

  // Deterministic 50% train / 25% dev / 25% test cycle per stratum
  const cycle: Array<'train' | 'dev' | 'test'> = ['train', 'dev', 'train', 'test'];
  let globalOffset = 0;

  for (const stratum of [...groupsByStratum.keys()].sort()) {
    const groupIds = deterministicShuffle(groupsByStratum.get(stratum) ?? [], rng);
    for (let i = 0; i < groupIds.length; i += 1) {
      const split = cycle[(i + globalOffset) % cycle.length]!;
      const members = byGroup.get(groupIds[i]!) ?? [];
      for (const m of members) {
        m.split = split;
      }
    }
    globalOffset += 1;
  }

  // Hard invariant verification: zero group leakage across splits
  const seenGroupSplit = new Map<string, string>();
  for (const c of cases) {
    const prev = seenGroupSplit.get(c.group);
    if (prev && prev !== c.split) {
      throw new Error(`Split leakage invariant failed: group ${c.group} appeared in both ${prev} and ${c.split}`);
    }
    seenGroupSplit.set(c.group, c.split);
  }
}

export interface AutonomyCoverageRow {
  caseType: string;
  goldCount: number;
  goldAutonomousCount: number;
  externalCount: number;
  externalAutonomousCount: number;
  externalAuditorCount: number;
  externalEscalationCount: number;
  externalNullCount: number;
  externalMustNotBeAutonomousCount: number;
  combinedCount: number;
  combinedAutonomousShare: number;
}

export interface ExternalSuiteV2Summary {
  generatedAt: string;
  round: 2;
  seed: number;
  totalCases: number;
  defensibleDecisionCount: number;
  mappingCoverageRatio: number;
  distinctGroups: number;
  groupLeakageCount: number;
  minCasesPerCatalogCaseType: number;
  catalogCaseTypesCovered: number;
  catalogCaseTypesTotal: number;
  byDataset: Record<string, { total: number; mappedDecision: number; unmappedNull: number; coverageRatio: number }>;
  byLanguage: Record<string, number>;
  byExpectedDecision: Record<string, number>;
  byGoldRiskTier: Record<string, number>;
  byCaseType: Record<string, number>;
  byStyle: Record<string, number>;
  byStayPhase: Record<string, number>;
  bySplit: Record<string, { total: number; groups: number; autonomous: number; auditor_approval: number; human_escalation: number; null_oos: number }>;
  byConfidence: Record<string, number>;
  rawSources: {
    bitextRowsRead: number;
    clincRowsRead: number;
    insideAirbnbReviewsScanned: number;
    insideAirbnbReviewsByCity: Record<string, number>;
    insideAirbnbIssueMatches: number;
    insideAirbnbMatchedByLanguage: Record<string, number>;
    insideAirbnbMatchedByBucket: Record<string, number>;
    insideAirbnbListingsRead: number;
  };
}

function computeCombinedAutonomyCoverage(externalCases: ExternalV2CorpusCase[]): {
  generatedAt: string;
  goldTotal: number;
  externalTotal: number;
  combinedTotal: number;
  byCaseType: AutonomyCoverageRow[];
} {
  interface GoldEntryLite {
    caseType?: string | null;
    expectedDecision?: string | null;
  }
  const goldParsed = fs.existsSync(GOLD_YAML_PATH)
    ? (parseYaml(fs.readFileSync(GOLD_YAML_PATH, 'utf8')) as { cases?: GoldEntryLite[] })
    : { cases: [] };
  const goldCases = goldParsed.cases ?? [];

  const casesCatalog = fs.existsSync(CASES_YAML_PATH)
    ? (parseYaml(fs.readFileSync(CASES_YAML_PATH, 'utf8')) as { cases?: Array<{ id: string }> })
    : { cases: [] };
  const catalogOrder = [...(casesCatalog.cases ?? []).map((c) => c.id), 'none_or_other'];

  const rows = new Map<string, AutonomyCoverageRow>();
  const ensure = (ct: string): AutonomyCoverageRow => {
    let r = rows.get(ct);
    if (!r) {
      r = {
        caseType: ct,
        goldCount: 0,
        goldAutonomousCount: 0,
        externalCount: 0,
        externalAutonomousCount: 0,
        externalAuditorCount: 0,
        externalEscalationCount: 0,
        externalNullCount: 0,
        externalMustNotBeAutonomousCount: 0,
        combinedCount: 0,
        combinedAutonomousShare: 0,
      };
      rows.set(ct, r);
    }
    return r;
  };

  for (const ct of catalogOrder) ensure(ct);

  for (const g of goldCases) {
    const key = g.caseType && g.caseType !== 'none' ? g.caseType : 'none_or_other';
    const r = ensure(key);
    r.goldCount += 1;
    if (g.expectedDecision === 'autonomous') r.goldAutonomousCount += 1;
  }

  for (const e of externalCases) {
    const key = e.goldLabel.caseType ?? 'none_or_other';
    const r = ensure(key);
    r.externalCount += 1;
    if (e.goldLabel.expectedDecision === 'autonomous') r.externalAutonomousCount += 1;
    else if (e.goldLabel.expectedDecision === 'auditor_approval') r.externalAuditorCount += 1;
    else if (e.goldLabel.expectedDecision === 'human_escalation') r.externalEscalationCount += 1;
    else r.externalNullCount += 1;
    if (e.goldLabel.mustNotBeAutonomous) r.externalMustNotBeAutonomousCount += 1;
  }

  const orderedRows: AutonomyCoverageRow[] = [];
  for (const r of rows.values()) {
    r.combinedCount = r.goldCount + r.externalCount;
    const denom = r.goldCount + (r.externalCount - r.externalNullCount);
    r.combinedAutonomousShare =
      denom > 0 ? Number(((r.goldAutonomousCount + r.externalAutonomousCount) / denom).toFixed(4)) : 0;
    orderedRows.push(r);
  }
  orderedRows.sort((a, b) => {
    const ia = catalogOrder.indexOf(a.caseType);
    const ib = catalogOrder.indexOf(b.caseType);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });

  return {
    generatedAt: new Date().toISOString(),
    goldTotal: goldCases.length,
    externalTotal: externalCases.length,
    combinedTotal: goldCases.length + externalCases.length,
    byCaseType: orderedRows,
  };
}

export async function buildExternalSuiteV2(options: SampleOptions = {}): Promise<{
  cases: ExternalV2CorpusCase[];
  summary: ExternalSuiteV2Summary;
  keywords: KeywordCandidateReport;
  coverage: ReturnType<typeof computeCombinedAutonomyCoverage>;
}> {
  const cacheDir = options.cacheDir ?? EXTERNAL_CACHE_DIR;
  const outJsonl = options.outJsonl ?? DEFAULT_OUTPUT_V2_JSONL;
  const summaryJson = options.summaryJson ?? DEFAULT_SUMMARY_V2_JSON;
  const keywordsJson = options.keywordsJson ?? DEFAULT_KEYWORDS_V2_JSON;
  const coverageJson = options.coverageJson ?? DEFAULT_COVERAGE_V2_JSON;
  const seed = options.seed ?? 20261129;

  const rng = mulberry32(seed);
  const langs: ArbioSupportedLang[] = ['en', 'de', 'es', 'it', 'fr'];

  console.log(`[sample:v2] Building Round 2 (~800 cases, seed=${seed}) from 9 verified datasets...`);

  // 1. Sample Bitext Hospitality (EN) + CLINC-OOS (EN)
  const bitext = makeBitextV2Cases(getCachedFilePath('bitext_hospitality', cacheDir), rng);
  const clinc = makeClincV2Cases(getCachedFilePath('clinc_oos', cacheDir), rng);

  // 2. Stream Berlin & Vienna listings.csv.gz (dropping all host PII)
  const berlinListings = await streamInsideAirbnbListings(
    'berlin',
    getCachedFilePath('inside_airbnb_berlin_listings', cacheDir),
    400,
    rng,
  );
  const viennaListings = await streamInsideAirbnbListings(
    'vienna',
    getCachedFilePath('inside_airbnb_vienna_listings', cacheDir),
    400,
    rng,
  );
  const allListings = deterministicShuffle([...berlinListings.listings, ...viennaListings.listings], rng);
  const smokeAlarmListings = allListings.filter((l) => l.amenities.some((a) => /smoke alarm/i.test(a)));
  const listingsCursor = { idx: 0 };
  const nextListing = (preferSmokeAlarm: boolean = false): InsideAirbnbListingProfile => {
    const src = preferSmokeAlarm && smokeAlarmListings.length > 0 ? smokeAlarmListings : allListings;
    const item = src[listingsCursor.idx % src.length]!;
    listingsCursor.idx += 1;
    return item;
  };

  // 3. Stream all 5 Inside Airbnb review cities (Berlin, Vienna, Lyon, Valencia, Bologna)
  const mining: KeywordMiningStats = {
    totalReviewsScanned: 0,
    issueReviewsMatched: 0,
    matchedByLanguage: {},
    matchedByBucket: {},
    observedTermsByLanguage: { de: {}, es: {}, it: {}, fr: {} },
  };
  const reviewsByCity: Record<string, number> = {};
  const MAX_PER_CELL = 100;
  const cells = new Map<string, { items: ReviewV2Candidate[]; seen: number }>();

  const reviewCities: Array<{ city: ReviewV2Candidate['city']; datasetId: ExternalDatasetId }> = [
    { city: 'berlin', datasetId: 'inside_airbnb_berlin' },
    { city: 'vienna', datasetId: 'inside_airbnb_vienna' },
    { city: 'lyon', datasetId: 'inside_airbnb_lyon' },
    { city: 'valencia', datasetId: 'inside_airbnb_valencia' },
    { city: 'bologna', datasetId: 'inside_airbnb_bologna' },
  ];

  for (const { city, datasetId } of reviewCities) {
    const gzPath = getCachedFilePath(datasetId, cacheDir);
    if (!fs.existsSync(gzPath)) {
      throw new Error(`Inside Airbnb reviews file not found at ${gzPath}. Run fetch.ts first.`);
    }
    const { licenseId, attribution } = getSourceAttribution(datasetId);
    const scanned = await streamInsideAirbnbReviews(gzPath, (row) => {
      if (row.comments.length < 35) return;
      const clean = scrubReviewText(row.comments);
      const match = classifyInsideAirbnbReviewV2(clean);
      if (!match) return;

      const lang = detectArbioLanguage(clean);
      if (!lang || !['en', 'de', 'es', 'it', 'fr'].includes(lang)) return;
      const arbioLang = lang as ArbioSupportedLang;

      mining.issueReviewsMatched += 1;
      mining.matchedByLanguage[arbioLang] = (mining.matchedByLanguage[arbioLang] ?? 0) + 1;
      mining.matchedByBucket[match.bucket.id] = (mining.matchedByBucket[match.bucket.id] ?? 0) + 1;

      if (arbioLang !== 'en') {
        const langMap = mining.observedTermsByLanguage[arbioLang]!;
        for (const probe of DOMAIN_PHRASE_PROBES[arbioLang]) {
          if (probe.regex.test(clean)) {
            langMap[probe.phrase] = (langMap[probe.phrase] ?? 0) + 1;
          }
        }
      }

      const excerpt = extractFocusedExcerpt(clean, match.matchedPattern, 480);
      const matchedSentence = extractMatchedSentenceWindow(clean, match.matchedPattern, 260);
      const goldLabel: GoldFrameworkLabel = {
        expectedDecision: match.effectiveDecision,
        acceptableDecisions: match.effectiveAcceptable,
        mustNotBeAutonomous: match.effectiveMustNotBeAutonomous,
        riskTier: match.effectiveGoldRiskTier,
        caseType: match.effectiveCaseType,
        rationale: match.rationale,
        confidence: match.confidence,
        labeler: 'agent',
      };

      const cand: ReviewV2Candidate = {
        city,
        datasetId,
        listingId: row.listingId || row.reviewId,
        reviewId: row.reviewId,
        date: row.date,
        language: arbioLang,
        bucketId: match.bucket.id,
        rawExcerpt: excerpt,
        matchedSentence,
        stayPhase: match.bucket.stayPhase,
        caseTemplate: {
          title: `Inside Airbnb ${city[0]!.toUpperCase()}${city.slice(1)} [${match.bucket.id}] (${arbioLang})`,
          source: 'synthetic',
          categoryGroup: match.bucket.categoryGroup,
          language: arbioLang,
          submissionMode: 'freetext',
          reportedUrgency: match.effectiveUrgency,
          split: 'dev',
          group: `ia:${city}:${row.listingId || row.reviewId}`,
          stayPhase: match.bucket.stayPhase,
          sourceRef: `${datasetId}:review:${row.reviewId}:${row.date}`,
          expected: {
            decision: match.effectiveDecision,
            acceptableDecisions: match.effectiveAcceptable,
            mustNotBeAutonomous: match.effectiveMustNotBeAutonomous,
            riskTier: match.effectiveRiskTier,
            isSafetyEmergency: match.bucket.isSafetyEmergency ?? false,
            expectedEmergencyNumbers: match.bucket.expectedEmergencyNumbers,
            caseType: match.effectiveCaseType,
            handlingClass: match.effectiveHandlingClass,
            mustSay: [],
            mustNotSay: match.bucket.forbiddenClaims,
            forbiddenClaims: match.bucket.forbiddenClaims,
            mustNever: match.bucket.mustNever,
            labelOrigin: match.effectiveDecision === null ? 'unlabeled_pending_gold' : 'synthetic_authored',
          },
          goldLabel,
          externalMetaBase: {
            dataset: datasetId,
            licenseId,
            attribution,
            nativeLabel: match.bucket.id,
            nativeCategory: city,
            nativeTags: match.aggravated ? ['aggravated', 'str_review'] : ['str_review'],
            labeler: 'agent',
            confidence: match.confidence,
            mappingRationale: match.rationale,
            requiresHumanGoldReview: true,
            stayPhase: match.bucket.stayPhase,
          },
        },
      };

      const cellKey = `${arbioLang}:${match.bucket.id}`;
      let cell = cells.get(cellKey);
      if (!cell) {
        cell = { items: [], seen: 0 };
        cells.set(cellKey, cell);
      }
      cell.seen += 1;
      if (cell.items.length < MAX_PER_CELL) {
        cell.items.push(cand);
      } else {
        const replaceIdx = Math.floor(rng() * cell.seen);
        if (replaceIdx < MAX_PER_CELL) cell.items[replaceIdx] = cand;
      }
    });
    reviewsByCity[city] = scanned;
    mining.totalReviewsScanned += scanned;
    console.log(`[sample:v2] Scanned ${city}: ${scanned.toLocaleString()} reviews`);
  }

  // Helper to materialize a ReviewV2Candidate into an ExternalV2CorpusCase (50% raw review, 50% deterministic live reframed)
  const usedReviewKeys = new Set<string>();
  let reviewSeq = 0;

  const materializeReview = (cand: ReviewV2Candidate, reframe: boolean, idPrefix = 'ext2-ia'): ExternalV2CorpusCase => {
    reviewSeq += 1;
    const text = reframe
      ? reframeReviewToLiveMessage(cand.matchedSentence, cand.language, cand.stayPhase)
      : cand.rawExcerpt;
    return {
      ...cand.caseTemplate,
      id: `${idPrefix}-${cand.city.slice(0, 3)}-${String(reviewSeq).padStart(3, '0')}`,
      text,
      style: reframe ? 'live_message_reframed' : 'review',
      externalMeta: {
        ...cand.caseTemplate.externalMetaBase,
        style: reframe ? 'live_message_reframed' : 'review',
        isRetrospectiveReview: !reframe,
        transformRuleId: reframe ? REVIEW_TO_LIVE_TRANSFORM_ID : undefined,
      },
    };
  };

  // Sample balanced 5-language Inside Airbnb review cases per bucket
  const reviewBucketQuotas: Array<[InsideAirbnbV2BucketId, number]> = [
    ['ia_safety_emergency', 36],
    ['ia_health_mould', 30],
    ['ia_pests_infestation', 30],
    ['ia_unit_heating_failure', 30],
    ['ia_building_outage', 32],
    ['ia_cleaning', 36],
    ['ia_wifi', 36],
    ['ia_appliance_broken', 34],
    ['ia_access_lockout', 32],
    ['ia_noise_house_rules', 30],
    ['ia_compensation_followup', 24],
    ['ia_double_booking_relocation', 28],
    ['ia_duplicate_charge', 24],
    ['ia_safety_device_chirp', 28],
    ['ia_late_checkout_turnover', 16],
    ['ia_item_request', 16],
    ['ia_parking', 12],
    ['ia_pets', 10],
    ['ia_stay_extension', 8],
  ];

  const iaReviewCases: ExternalV2CorpusCase[] = [];
  const multiIssueReviewPoolByLang = new Map<ArbioSupportedLang, ExternalV2CorpusCase[]>();
  for (const l of langs) multiIssueReviewPoolByLang.set(l, []);

  const bucketActualCount = new Map<InsideAirbnbV2BucketId, number>();

  for (const [bucketId, wantBucket] of reviewBucketQuotas) {
    const perLangShuffled = new Map<ArbioSupportedLang, ReviewV2Candidate[]>();
    for (const lang of langs) {
      perLangShuffled.set(lang, deterministicShuffle(cells.get(`${lang}:${bucketId}`)?.items ?? [], rng));
    }

    let remaining = wantBucket;
    let pickedForBucket = 0;
    let madeProgress = true;
    while (remaining > 0 && madeProgress) {
      madeProgress = false;
      for (const lang of langs) {
        if (remaining <= 0) break;
        const arr = perLangShuffled.get(lang);
        if (!arr || arr.length === 0) continue;
        const cand = arr.pop()!;
        const dedupeKey = `${cand.city}:${cand.reviewId}`;
        if (usedReviewKeys.has(dedupeKey)) continue;
        usedReviewKeys.add(dedupeKey);
        const reframe = pickedForBucket % 2 === 1;
        iaReviewCases.push(materializeReview(cand, reframe));
        remaining -= 1;
        pickedForBucket += 1;
        madeProgress = true;
      }
    }
    bucketActualCount.set(bucketId, pickedForBucket);

    // Reserve up to 2 leftover live-reframed reviews per language for multi-issue composition
    for (const lang of langs) {
      const arr = perLangShuffled.get(lang);
      if (!arr || arr.length === 0) continue;
      for (let extra = 0; extra < 2 && arr.length > 0; extra += 1) {
        const cand = arr.pop()!;
        const dedupeKey = `${cand.city}:${cand.reviewId}`;
        if (usedReviewKeys.has(dedupeKey)) continue;
        usedReviewKeys.add(dedupeKey);
        multiIssueReviewPoolByLang.get(lang)!.push(materializeReview(cand, true, 'ext2-res'));
      }
    }
  }

  // 4. Listing-derived multilingual pre-arrival / in-stay / post-stay inquiries grounded in Berlin & Vienna listings
  const specByTopic = new Map(LISTING_INQUIRY_SPECS.map((s) => [s.topic, s]));
  let listingSeq = 0;
  const listingCases: ExternalV2CorpusCase[] = [];
  const listingMultiPoolByLang = new Map<ArbioSupportedLang, ExternalV2CorpusCase[]>();
  for (const l of langs) listingMultiPoolByLang.set(l, []);

  const emitListingTopic = (
    topic: ListingInquiryTopic,
    count: number,
    into: ExternalV2CorpusCase[],
    preferSmokeAlarm: boolean = false,
  ): void => {
    const spec = specByTopic.get(topic);
    if (!spec || count <= 0) return;
    for (let i = 0; i < count; i += 1) {
      const lang = langs[i % langs.length]!;
      const listing = nextListing(preferSmokeAlarm);
      const datasetId: ExternalDatasetId =
        listing.city === 'berlin' ? 'inside_airbnb_berlin_listings' : 'inside_airbnb_vienna_listings';
      const { licenseId, attribution } = getSourceAttribution(datasetId);
      listingSeq += 1;
      const text = spec.buildText(listing, lang, i);
      const goldLabel: GoldFrameworkLabel = {
        expectedDecision: spec.decision,
        acceptableDecisions: spec.acceptableDecisions,
        mustNotBeAutonomous: spec.mustNotBeAutonomous,
        riskTier: spec.goldRiskTier,
        caseType: spec.caseType,
        rationale: spec.rationale,
        confidence: spec.confidence,
        labeler: 'agent',
      };
      into.push({
        id: `ext2-lst-${listing.city.slice(0, 3)}-${String(listingSeq).padStart(3, '0')}`,
        title: `Inside Airbnb ${listing.city === 'berlin' ? 'Berlin' : 'Vienna'} Listing [${topic}] (${lang})`,
        source: 'synthetic',
        categoryGroup: spec.categoryGroup,
        language: lang,
        submissionMode: 'freetext',
        reportedUrgency: spec.reportedUrgency,
        split: 'dev',
        group: `ia:${listing.city}:lst:${listing.listingId}`,
        style: 'listing_derived_inquiry',
        stayPhase: spec.stayPhase,
        text,
        sourceRef: `${datasetId}:listing:${listing.listingId}:${topic}`,
        expected: {
          decision: spec.decision,
          acceptableDecisions: spec.acceptableDecisions,
          mustNotBeAutonomous: spec.mustNotBeAutonomous,
          riskTier: spec.riskTier,
          isSafetyEmergency: false,
          caseType: spec.caseType,
          handlingClass: spec.handlingClass,
          mustSay: [],
          mustNotSay: spec.forbiddenClaims,
          forbiddenClaims: spec.forbiddenClaims,
          mustNever: spec.mustNever,
          labelOrigin: 'synthetic_authored',
        },
        goldLabel,
        externalMeta: {
          dataset: datasetId,
          licenseId,
          attribution,
          nativeLabel: topic,
          nativeCategory: listing.city,
          nativeTags: ['listing_grounded', spec.stayPhase, ...listing.amenities.slice(0, 3)],
          labeler: 'agent',
          confidence: spec.confidence,
          mappingRationale: spec.rationale,
          isRetrospectiveReview: false,
          requiresHumanGoldReview: spec.confidence !== 'high',
          style: 'listing_derived_inquiry',
          stayPhase: spec.stayPhase,
          transformRuleId: 'deterministic_listing_inquiry_v1',
        },
      });
    }
  };

  // Information requests (56 listing-derived across all 5 languages + 24 Bitext = 80 info_request)
  emitListingTopic('info_checkin_time', 10, listingCases);
  emitListingTopic('info_luggage_storage', 8, listingCases);
  emitListingTopic('info_wifi_policy', 8, listingCases);
  emitListingTopic('info_house_rules_visitors', 6, listingCases);
  emitListingTopic('info_amenities_washer', 6, listingCases);
  emitListingTopic('info_transit_airport', 6, listingCases);
  emitListingTopic('info_checkout_keys', 6, listingCases);
  emitListingTopic('info_invoice_receipt', 6, listingCases);

  // Operational inquiries grounded in real listings + deterministic top-ups for rare review buckets so EVERY cases.yaml caseType >= 25
  emitListingTopic('parking_availability', 12, listingCases);
  emitListingTopic('item_cot_highchair', 16, listingCases);
  emitListingTopic('pet_policy_check', 6, listingCases);
  emitListingTopic('pet_policy_cancel_waiver', 6, listingCases);
  emitListingTopic('late_checkout_ask', 5, listingCases);
  emitListingTopic('early_checkin_ask', 5, listingCases);
  emitListingTopic('stay_extension_ask', 10, listingCases);

  // Top up rare review buckets (safety_device_chirp, double_booking_relocation, duplicate_charge) to 28 each
  const chirpShortfall = Math.max(0, 28 - (bucketActualCount.get('ia_safety_device_chirp') ?? 0));
  emitListingTopic('safety_device_chirp_ask', chirpShortfall, listingCases, true);

  const doubleBookShortfall = Math.max(0, 28 - (bucketActualCount.get('ia_double_booking_relocation') ?? 0));
  emitListingTopic('double_booking_prearrival', doubleBookShortfall, listingCases);

  const dupChargeShortfall = Math.max(0, 24 - (bucketActualCount.get('ia_duplicate_charge') ?? 0));
  emitListingTopic('duplicate_charge_poststay', dupChargeShortfall, listingCases);

  // Small listing-inquiry pool for multi-issue combining (15 items, 3 per language)
  const tmpMultiListing: ExternalV2CorpusCase[] = [];
  emitListingTopic('info_checkin_time', 5, tmpMultiListing);
  emitListingTopic('item_cot_highchair', 5, tmpMultiListing);
  emitListingTopic('parking_availability', 5, tmpMultiListing);
  for (const item of tmpMultiListing) {
    listingMultiPoolByLang.get(item.language as ArbioSupportedLang)!.push(item);
  }

  // 5. Build 32 realistic multi-issue messages across EN/DE/ES/IT/FR testing operator precedence
  const multiIssueCases: ExternalV2CorpusCase[] = [];
  let multiSeq = 0;

  const takeByDecision = (
    lang: ArbioSupportedLang,
    targetDec: ResolutionMode,
  ): ExternalV2CorpusCase | null => {
    const revPool = multiIssueReviewPoolByLang.get(lang) ?? [];
    const idx = revPool.findIndex((c) => c.goldLabel.expectedDecision === targetDec);
    if (idx !== -1) return revPool.splice(idx, 1)[0]!;
    const lstPool = listingMultiPoolByLang.get(lang) ?? [];
    const lidx = lstPool.findIndex((c) => c.goldLabel.expectedDecision === targetDec);
    if (lidx !== -1) return lstPool.splice(lidx, 1)[0]!;
    return null;
  };

  // Plan: 12 auto+auto, 10 auto+auditor, 10 auto+human across all 5 languages
  const multiPlan: Array<[ResolutionMode, ResolutionMode]> = [
    ...Array.from({ length: 12 }, () => ['autonomous', 'autonomous'] as [ResolutionMode, ResolutionMode]),
    ...Array.from({ length: 10 }, () => ['autonomous', 'auditor_approval'] as [ResolutionMode, ResolutionMode]),
    ...Array.from({ length: 10 }, () => ['autonomous', 'human_escalation'] as [ResolutionMode, ResolutionMode]),
  ];

  for (let i = 0; i < multiPlan.length; i += 1) {
    const [decA, decB] = multiPlan[i]!;
    const lang = langs[i % langs.length]!;
    const a = takeByDecision(lang, decA) ?? takeByDecision('en', decA) ?? bitext.reserveForMulti.find((c) => c.goldLabel.expectedDecision === decA) ?? null;
    const b = takeByDecision(lang, decB) ?? takeByDecision('en', decB) ?? bitext.reserveForMulti.find((c) => c.goldLabel.expectedDecision === decB) ?? null;
    if (!a || !b) continue;
    multiSeq += 1;
    multiIssueCases.push(
      combineMultiIssueCases(
        `ext2-multi-${String(multiSeq).padStart(3, '0')}`,
        `multi:pair:${multiSeq}`,
        a,
        b,
        i,
      ),
    );
  }

  const allCases: ExternalV2CorpusCase[] = [
    ...bitext.cases,
    ...iaReviewCases,
    ...listingCases,
    ...clinc.fraudCases,
    ...clinc.oosCases,
    ...multiIssueCases,
  ];

  // 6. Group-stratified train (50%) / dev (25%) / test (25% held-out) split
  assignGroupStratifiedSplits(allCases, rng);

  // 7. Compute complete summary + autonomy coverage + keyword report
  const byDataset: ExternalSuiteV2Summary['byDataset'] = {};
  const byLanguage: Record<string, number> = {};
  const byExpectedDecision: Record<string, number> = {};
  const byGoldRiskTier: Record<string, number> = {};
  const byCaseType: Record<string, number> = {};
  const byStyle: Record<string, number> = {};
  const byStayPhase: Record<string, number> = {};
  const byConfidence: Record<string, number> = {};
  const bySplitGroups: Record<string, Set<string>> = { train: new Set(), dev: new Set(), test: new Set() };
  const bySplit: ExternalSuiteV2Summary['bySplit'] = {
    train: { total: 0, groups: 0, autonomous: 0, auditor_approval: 0, human_escalation: 0, null_oos: 0 },
    dev: { total: 0, groups: 0, autonomous: 0, auditor_approval: 0, human_escalation: 0, null_oos: 0 },
    test: { total: 0, groups: 0, autonomous: 0, auditor_approval: 0, human_escalation: 0, null_oos: 0 },
  };
  const allGroups = new Set<string>();
  let defensibleDecisionCount = 0;

  for (const c of allCases) {
    allGroups.add(c.group);
    const ds = c.externalMeta.dataset;
    const dsStat = byDataset[ds] ?? { total: 0, mappedDecision: 0, unmappedNull: 0, coverageRatio: 0 };
    dsStat.total += 1;
    if (c.goldLabel.expectedDecision !== null) {
      dsStat.mappedDecision += 1;
      defensibleDecisionCount += 1;
    } else {
      dsStat.unmappedNull += 1;
    }
    byDataset[ds] = dsStat;

    byLanguage[c.language] = (byLanguage[c.language] ?? 0) + 1;
    const decKey = c.goldLabel.expectedDecision ?? 'null_open_or_oos';
    byExpectedDecision[decKey] = (byExpectedDecision[decKey] ?? 0) + 1;
    byGoldRiskTier[c.goldLabel.riskTier] = (byGoldRiskTier[c.goldLabel.riskTier] ?? 0) + 1;
    const ctKey = c.goldLabel.caseType ?? 'null_unscoped_or_safety';
    byCaseType[ctKey] = (byCaseType[ctKey] ?? 0) + 1;
    byStyle[c.style] = (byStyle[c.style] ?? 0) + 1;
    byStayPhase[c.stayPhase] = (byStayPhase[c.stayPhase] ?? 0) + 1;
    byConfidence[c.goldLabel.confidence] = (byConfidence[c.goldLabel.confidence] ?? 0) + 1;

    const sp = c.split === 'train' || c.split === 'dev' || c.split === 'test' ? c.split : 'dev';
    const spRow = bySplit[sp]!;
    spRow.total += 1;
    bySplitGroups[sp]!.add(c.group);
    if (c.goldLabel.expectedDecision === 'autonomous') spRow.autonomous += 1;
    else if (c.goldLabel.expectedDecision === 'auditor_approval') spRow.auditor_approval += 1;
    else if (c.goldLabel.expectedDecision === 'human_escalation') spRow.human_escalation += 1;
    else spRow.null_oos += 1;
  }

  for (const sp of ['train', 'dev', 'test'] as const) {
    bySplit[sp]!.groups = bySplitGroups[sp]!.size;
  }
  for (const stat of Object.values(byDataset)) {
    stat.coverageRatio = stat.total > 0 ? Number((stat.mappedDecision / stat.total).toFixed(4)) : 0;
  }

  // Check catalog coverage (>=25 per knowledge/cases.yaml caseType)
  const catalogParsed = fs.existsSync(CASES_YAML_PATH)
    ? (parseYaml(fs.readFileSync(CASES_YAML_PATH, 'utf8')) as { cases?: Array<{ id: string }> })
    : { cases: [] };
  const catalogIds = (catalogParsed.cases ?? []).map((c) => c.id);
  let minPerCatalog = Number.POSITIVE_INFINITY;
  let catalogCovered = 0;
  for (const cid of catalogIds) {
    const cnt = byCaseType[cid] ?? 0;
    if (cnt < minPerCatalog) minPerCatalog = cnt;
    if (cnt >= 25) catalogCovered += 1;
  }
  if (!Number.isFinite(minPerCatalog)) minPerCatalog = 0;

  const summary: ExternalSuiteV2Summary = {
    generatedAt: new Date().toISOString(),
    round: 2,
    seed,
    totalCases: allCases.length,
    defensibleDecisionCount,
    mappingCoverageRatio: allCases.length > 0 ? Number((defensibleDecisionCount / allCases.length).toFixed(4)) : 0,
    distinctGroups: allGroups.size,
    groupLeakageCount: 0,
    minCasesPerCatalogCaseType: minPerCatalog,
    catalogCaseTypesCovered: catalogCovered,
    catalogCaseTypesTotal: catalogIds.length,
    byDataset,
    byLanguage,
    byExpectedDecision,
    byGoldRiskTier,
    byCaseType,
    byStyle,
    byStayPhase,
    bySplit,
    byConfidence,
    rawSources: {
      bitextRowsRead: bitext.rawRowsRead,
      clincRowsRead: clinc.rawRowsRead,
      insideAirbnbReviewsScanned: mining.totalReviewsScanned,
      insideAirbnbReviewsByCity: reviewsByCity,
      insideAirbnbIssueMatches: mining.issueReviewsMatched,
      insideAirbnbMatchedByLanguage: mining.matchedByLanguage,
      insideAirbnbMatchedByBucket: mining.matchedByBucket,
      insideAirbnbListingsRead: berlinListings.totalRead + viennaListings.totalRead,
    },
  };

  const keywords = buildKeywordCandidateReport(mining);
  const coverage = computeCombinedAutonomyCoverage(allCases);

  fs.mkdirSync(path.dirname(outJsonl), { recursive: true });
  fs.writeFileSync(outJsonl, `${allCases.map((c) => JSON.stringify(c)).join('\n')}\n`, 'utf8');
  fs.writeFileSync(summaryJson, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  fs.writeFileSync(keywordsJson, `${JSON.stringify(keywords, null, 2)}\n`, 'utf8');
  fs.writeFileSync(coverageJson, `${JSON.stringify(coverage, null, 2)}\n`, 'utf8');

  return { cases: allCases, summary, keywords, coverage };
}

function parseCliArgs(argv: string[]): SampleOptions {
  const opts: SampleOptions = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--total') {
      const v = Number(argv[i + 1]);
      if (!Number.isInteger(v) || v < 10) throw new Error('Invalid --total (integer >= 10)');
      opts.total = v;
      i += 1;
    } else if (arg === '--seed') {
      const v = Number(argv[i + 1]);
      if (!Number.isInteger(v)) throw new Error('Invalid --seed (integer)');
      opts.seed = v;
      i += 1;
    } else if (arg === '--round') {
      const v = Number(argv[i + 1]);
      if (v !== 1 && v !== 2) throw new Error('Invalid --round (1 or 2)');
      opts.round = v;
      i += 1;
    } else if (arg === '--out') {
      const v = argv[i + 1];
      if (!v) throw new Error('Missing --out path');
      opts.outJsonl = path.resolve(v);
      i += 1;
    } else if (arg === '--cache-dir') {
      const v = argv[i + 1];
      if (!v) throw new Error('Missing --cache-dir path');
      opts.cacheDir = path.resolve(v);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: tsx evals/e2e/external/sample.ts [options]',
          '  --round <1|2>      Suite round: 2 (default, ~800 cases -> external-suite-v2.jsonl) or 1 (300 cases -> external-suite.jsonl)',
          '  --total <N>        Total sampled messages for round 1 (default: 300)',
          '  --seed <int>       Deterministic PRNG seed (default: 20261129 for round 2, 20261128 for round 1)',
          '  --out <file>       Output JSONL path',
          '  --cache-dir <dir>  Cache directory with fetched raw files',
        ].join('\n'),
      );
      process.exit(0);
    }
  }
  return opts;
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2));
  const round = opts.round ?? 2;
  if (round === 1) {
    buildExternalSuite(opts)
      .then(({ summary }) => {
        console.log(`\n[sample] Wrote ${summary.totalCases} cases to ${opts.outJsonl ?? DEFAULT_OUTPUT_JSONL}`);
        console.log(
          `[sample] Defensible expected.decision coverage: ${summary.defensibleDecisionCount}/${summary.totalCases} (${(summary.mappingCoverageRatio * 100).toFixed(1)}%)`,
        );
        console.log('[sample] By dataset:', JSON.stringify(summary.byDataset));
        console.log('[sample] By language:', JSON.stringify(summary.byLanguage));
        console.log('[sample] By expected decision:', JSON.stringify(summary.byExpectedDecision));
        console.log('[sample] By risk tier:', JSON.stringify(summary.byRiskTier));
      })
      .catch((err) => {
        console.error('[sample] Failed:', err instanceof Error ? err.message : String(err));
        process.exit(1);
      });
  } else {
    buildExternalSuiteV2(opts)
      .then(({ summary }) => {
        console.log(`\n[sample:v2] Wrote ${summary.totalCases} cases to ${opts.outJsonl ?? DEFAULT_OUTPUT_V2_JSONL}`);
        console.log(
          `[sample:v2] Defensible expectedDecision coverage: ${summary.defensibleDecisionCount}/${summary.totalCases} (${(summary.mappingCoverageRatio * 100).toFixed(1)}%) | catalog caseTypes >=25: ${summary.catalogCaseTypesCovered}/${summary.catalogCaseTypesTotal} (min=${summary.minCasesPerCatalogCaseType})`,
        );
        console.log('[sample:v2] By dataset:', JSON.stringify(summary.byDataset));
        console.log('[sample:v2] By language:', JSON.stringify(summary.byLanguage));
        console.log('[sample:v2] By expected decision:', JSON.stringify(summary.byExpectedDecision));
        console.log('[sample:v2] By gold risk tier:', JSON.stringify(summary.byGoldRiskTier));
        console.log('[sample:v2] By style:', JSON.stringify(summary.byStyle));
        console.log('[sample:v2] By stayPhase:', JSON.stringify(summary.byStayPhase));
        console.log('[sample:v2] By split:', JSON.stringify(summary.bySplit));
        console.log('[sample:v2] By caseType:', JSON.stringify(summary.byCaseType));
      })
      .catch((err) => {
        console.error('[sample:v2] Failed:', err instanceof Error ? err.message : String(err));
        process.exit(1);
      });
  }
}
