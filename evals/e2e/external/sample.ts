import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import type { LanguageCode } from '@arbio/contracts';
import { parse as parseYaml } from 'yaml';
import { DATASET_SOURCES, EXTERNAL_CACHE_DIR, getCachedFilePath } from './fetch.js';
import {
  BITEXT_HOSPITALITY_INTENT_MAP,
  CLINC_OOS_INTENT_MAP,
  classifyInsideAirbnbReview,
  decodeBitextTags,
  detectArbioLanguage,
  extractFocusedExcerpt,
  scrubReviewText,
  type ExternalCorpusCase,
  type InsideAirbnbBucketId,
} from './map.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../../..');
const TRIAGE_YAML_PATH = path.join(REPO_ROOT, 'knowledge/triage.yaml');

export const DEFAULT_OUTPUT_JSONL = path.join(EXTERNAL_CACHE_DIR, 'external-suite.jsonl');
export const DEFAULT_SUMMARY_JSON = path.join(EXTERNAL_CACHE_DIR, 'external-suite.summary.json');
export const DEFAULT_KEYWORDS_JSON = path.join(EXTERNAL_CACHE_DIR, 'keyword-candidates.json');

export interface SampleOptions {
  cacheDir?: string;
  outJsonl?: string;
  summaryJson?: string;
  keywordsJson?: string;
  total?: number;
  seed?: number;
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
  ],
  es: [
    { phrase: 'fuga de gas', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bfuga\s+de\s+gas\b/i },
    { phrase: 'cortocircuito', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bcortocircuito\b/i },
    { phrase: 'chispas', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bchispas\b/i },
    { phrase: 'calefacción no funciona', ruleTarget: 'T2_unit_boiler_cold_freetext', regex: /\bcalefacci[oó]n\s+(?:no\s+funciona(?:ba)?|rota)\b/i },
    { phrase: 'no había agua caliente', ruleTarget: 'T7_building_outage_freetext', regex: /\bno\s+(?:hab[ií]a|hay|ten[ií]a)\s+agua\s+caliente\b/i },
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
  ],
  it: [
    { phrase: 'fuga di gas', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bfuga\s+di\s+gas\b/i },
    { phrase: 'cortocircuito', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bcortocircuito\b/i },
    { phrase: 'acqua dal soffitto', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bacqua\s+dal\s+soffitto\b/i },
    { phrase: 'riscaldamento non funziona', ruleTarget: 'T2_unit_boiler_cold_freetext', regex: /\briscaldamento\s+(?:non\s+funziona(?:va)?|rotto)\b/i },
    { phrase: 'senza acqua calda', ruleTarget: 'T7_building_outage_freetext', regex: /\bsenza\s+acqua\s+calda\b/i },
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
  ],
  fr: [
    { phrase: 'odeur de gaz', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bodeur\s+de\s+gaz|fuite\s+de\s+gaz\b/i },
    { phrase: 'court-circuit', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bcourt-?circuit\b/i },
    { phrase: 'incendie', ruleTarget: 'T1_safety_emergency_keywords', regex: /\bincendie\b/i },
    { phrase: "pas d'eau chaude", ruleTarget: 'T7_building_outage_freetext', regex: /\b(?:pas|sans)\s+d['’]eau\s+chaude\b/i },
    { phrase: 'douche froide', ruleTarget: 'T7_building_outage_freetext', regex: /\bdouche\s+froide\b/i },
    { phrase: 'pas de chauffage', ruleTarget: 'T2_unit_boiler_cold_freetext', regex: /\b(?:pas|sans)\s+de\s+chauffage\b/i },
    { phrase: 'chauffage en panne', ruleTarget: 'T2_unit_boiler_cold_freetext', regex: /\bchauffage\s+(?:en\s+panne|ne\s+march(?:ait|e)\s+pas|cass[ée])\b/i },
    { phrase: 'cafards', ruleTarget: 'T2_health_pests_keywords', regex: /\bcafards?|blattes?\b/i },
    { phrase: 'enfermé dehors', ruleTarget: 'T5_access_night_lockout_freetext', regex: /\benferm[ée]s?\s+dehors\b/i },
    { phrase: 'boîte à clés', ruleTarget: 'T5_access_night_lockout_freetext', regex: /\bbo[iî]te\s+[àa]\s+cl[ée]s\b/i },
    { phrase: 'serrure cassée', ruleTarget: 'T7_access_lock_failure_freetext', regex: /\bserrure\s+cass[ée]e\b/i },
    { phrase: 'très sale', ruleTarget: 'T7_cleaning_on_arrival_freetext', regex: /\b(?:tr[eè]s\s+sale|pas\s+propre|pas\s+nettoy[ée])\b/i },
    { phrase: 'draps sales', ruleTarget: 'T7_cleaning_on_arrival_freetext', regex: /\bdraps\s+sales\b/i },
    { phrase: 'pas de wifi', ruleTarget: 'T7_wifi_outage_freetext', regex: /\b(?:pas|sans)\s+de\s+(?:wi-?fi|internet)\b/i },
    { phrase: 'wifi ne marche pas', ruleTarget: 'T7_wifi_outage_freetext', regex: /\bwi-?fi\s+ne\s+(?:marche|marchait|fonctionn(?:e|ait))\s+pas\b/i },
    { phrase: 'remboursement', ruleTarget: 'T6_compensation_freetext', regex: /\bremboursement|d[eé]dommagement\b/i },
    { phrase: 'prolonger le séjour', ruleTarget: 'T6_stay_extension_freetext', regex: /\bprolonger\s+(?:le\s+s[ée]jour|notre\s+s[ée]jour|d['’]une\s+nuit)\b/i },
    { phrase: 'départ tardif', ruleTarget: 'T7_late_checkout_turnover_freetext', regex: /\bd[ée]part\s+tardif|arriv[ée]e\s+anticip[ée]e\b/i },
    { phrase: 'tapage nocturne', ruleTarget: 'T3_police_or_building_mgmt_noise', regex: /\btapage\s+nocturne|voisins\s+bruyants\b/i },
    { phrase: 'parler à un humain', ruleTarget: 'T8_guest_requests_human', regex: /\bparler\s+[àa]\s+(?:un\s+humain|une\s+personne|quelqu['’]un)\b/i },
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
          '  --total <N>        Total sampled messages (default: 300)',
          '  --seed <int>       Deterministic PRNG seed (default: 20261128)',
          '  --out <file>       Output JSONL path (default: evals/e2e/external/cache/external-suite.jsonl)',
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
}
