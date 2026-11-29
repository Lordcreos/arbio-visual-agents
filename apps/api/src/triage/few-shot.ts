/**
 * Data-driven dynamic few-shot example loader, PII scrubber, and BM25-style lexical selector
 * for model-assisted triage.
 *
 * Design invariants:
 * - Examples are loaded strictly as DATA (from gold train split files, optional env-configured
 *   example file, or org knowledge), NEVER as hardcoded tenant literals in code.
 * - Strictly enforces `train`-only loading: `dev`, `test`, and unassigned cases are NEVER loaded.
 * - Strips personal data (names, emails, phones, street addresses, lock codes, PINs, Wi-Fi
 *   passwords, payment cards, and internal dataset resource IDs) from every example.
 * - Uses deterministic lexical BM25 similarity over lower-cased, accent-stripped tokens plus
 *   a bonus when rules or intake produced a candidate caseType or category.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CaseCatalog,
  IntakeCategory,
  ResolutionMode,
  type IntakeCategory as IntakeCategoryType,
  type ResolutionMode as ResolutionModeType,
} from '@arbio/contracts';
import { parse as parseYaml } from 'yaml';
import { redactSensitiveText } from './context-loader.js';

export interface TriageFewShotExample {
  id: string;
  message: string;
  decision: ResolutionModeType;
  caseType: string | null;
  category: IntakeCategoryType | null;
  reason: string;
  language: string | null;
}

export interface FewShotSelectionOptions {
  /** Number of examples to pick (clamped to [3, 5] when enough examples exist; default 4). */
  k?: number;
  /** Optional candidate caseType produced by rules or intake. */
  candidateCaseType?: string | null;
  /** Optional candidate category produced by rules or intake. */
  candidateCategory?: IntakeCategoryType | null;
  /** Optional detected guest message language code for mild tie-breaking bonus. */
  language?: string | null;
  /** Keep a contrasting non-autonomous example when all top-k share the same decision (default true). */
  ensureDecisionContrast?: boolean;
}

export interface ScoredFewShotExample {
  example: TriageFewShotExample;
  score: number;
}

export interface LoadTrainExamplesOptions {
  repoRoot?: string;
  goldDir?: string;
  scenariosDir?: string;
  conversationsPath?: string | null;
  catalog?: CaseCatalog | null;
  /** Optional direct JSON/YAML file containing pre-labelled train examples. */
  examplesFilePath?: string | null;
}

const DEFAULT_K = 4;
const MIN_K = 3;
const MAX_K = 5;
const BM25_K1 = 1.2;
const BM25_B = 0.75;
const MAX_EXAMPLE_MESSAGE_CHARS = 220;
const MAX_EXAMPLE_REASON_CHARS = 150;

const MULTILINGUAL_STOPWORDS = new Set([
  // EN
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'has', 'had', 'are', 'was',
  'were', 'been', 'will', 'would', 'could', 'should', 'can', 'our', 'your', 'you', 'they',
  'them', 'their', 'there', 'here', 'just', 'very', 'some', 'about', 'into', 'than', 'then',
  'when', 'what', 'which', 'where', 'please', 'thanks', 'thank', 'hello', 'good', 'morning',
  'did', 'does', 'doing', 'done', 'got', 'get', 'getting', 'came', 'went', 'made', 'make',
  'now', 'also', 'still', 'too', 'same', 'again', 'already', 'much', 'more', 'well', 'all',
  // DE
  'der', 'die', 'das', 'und', 'ein', 'eine', 'einen', 'einem', 'einer', 'ist', 'sind', 'war',
  'wir', 'uns', 'ihr', 'sie', 'mit', 'von', 'fur', 'fuer', 'auf', 'aus', 'bei', 'nach', 'aber',
  'oder', 'noch', 'schon', 'sehr', 'bitte', 'danke', 'hallo', 'guten', 'nicht', 'jetzt',
  'auch', 'immer', 'wieder', 'hier', 'dort', 'etwas', 'alles', 'haben', 'hat',
  // ES
  'los', 'las', 'una', 'uno', 'unos', 'unas', 'que', 'con', 'por', 'para', 'del', 'como',
  'pero', 'mas', 'muy', 'esta', 'este', 'esto', 'hola', 'gracias', 'favor', 'ahora', 'todo',
  'bien', 'aqui', 'tambien', 'mismo',
  // IT
  'che', 'con', 'per', 'una', 'uno', 'del', 'della', 'sono', 'siamo', 'non', 'molto', 'ciao',
  'grazie', 'buongiorno', 'anche', 'ora', 'qui', 'tutto', 'stesso',
  // FR
  'les', 'des', 'une', 'que', 'qui', 'pour', 'avec', 'dans', 'sur', 'pas', 'est', 'sont',
  'nous', 'vous', 'mais', 'tres', 'bonjour', 'merci', 'aussi', 'ici', 'tout', 'meme',
]);

/**
 * Normalizes text for lexical similarity: Unicode NFD accent-stripping, German ß -> ss,
 * lowercasing, punctuation removal, and filtering tiny/stopword tokens.
 */
export function tokenizeForSimilarity(text: string): string[] {
  const normalized = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/gi, 'ss')
    .toLowerCase()
    .replace(/\bcheck[\s-]+out\b/g, 'checkout')
    .replace(/\bcheck[\s-]+in\b/g, 'checkin')
    .replace(/\bwi[\s-]+fi\b/g, 'wifi')
    .replace(/\bbed[\s-]+bugs?\b/g, 'bedbug');

  const rawTokens = normalized.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  const filtered = rawTokens.filter((t) => !MULTILINGUAL_STOPWORDS.has(t));
  return filtered.length > 0 ? filtered : rawTokens;
}

/**
 * Strips personal data and internal identifiers from few-shot example text and rationales:
 * - Door/lock codes, key-box PINs, Wi-Fi passwords, card numbers, API keys (`redactSensitiveText`)
 * - Email addresses and phone numbers
 * - Street addresses and postal codes
 * - Personal names in greetings/signatures/headers/routing notes
 * - Internal dataset resource/job/email IDs
 */
export function stripExamplePii(raw: string): string {
  let out = redactSensitiveText(raw);

  // Emails
  out = out.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[EMAIL]');

  // Internal dataset resource IDs, job numbers, hex email refs, case references (before phone matcher)
  out = out.replace(/\b(?:kne|rsv|unt|prp|bld|cty|ame|usr|org|tkt)-[0-9a-f]{6,}\b/gi, '[REF]');
  out = out.replace(/\b(?:job|ticket|case|booking|reservation)\s*#?\s*\d{4,}\b/gi, '[REF]');
  out = out.replace(/\bemail\s+[0-9a-f]{6,}\b/gi, 'ops email');
  out = out.replace(/\b[A-Z]{2,5}-\d{3,6}\b/g, '[CASE_REF]');
  out = out.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[ID]');

  // Phone numbers (international or local >= 8 digits with separators)
  out = out.replace(/(?<!\w)(?:\+?\d{1,3}[\s().-]?)?(?:\(?\d{2,4}\)?[\s().-]?){2,}\d{3,4}(?!\w)/g, (match) => {
    const digits = match.replace(/\D/g, '');
    return digits.length >= 8 ? '[PHONE]' : match;
  });

  // Lock codes / access codes / keypad PINs (even if not caught by generic password regex)
  out = out.replace(
    /\b(?:lock|door|gate|entry|access|key\s*box|keybox|keypad)\s*(?:code|pin|number)?\s*(?:is|=|:|#)?\s*\d{3,8}[#*]?\b/gi,
    '[LOCK_CODE]',
  );

  // Street addresses across EN/DE/ES/IT/FR
  out = out.replace(
    /\b\d{1,5}\s+[A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+){0,3}\s+(?:Street|St\.?|Avenue|Ave\.?|Road|Rd\.?|Lane|Ln\.?|Boulevard|Blvd\.?|Drive|Dr\.?|Square|Sq\.?|Way|Court|Ct\.?)\b/gu,
    '[ADDRESS]',
  );
  out = out.replace(
    /\b[A-Z][\p{L}'-]+(?:straße|strasse|str\.?|gasse|allee|platz|weg|damm|ring|ufer)\s+\d{1,4}[a-z]?\b/giu,
    '[ADDRESS]',
  );
  out = out.replace(
    /\b(?:Calle|Avenida|Avda\.?|Plaza|Paseo|Via|Viale|Corso|Piazza|Rue|Avenue|Boulevard|Rua)\s+[A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+){0,3}(?:,?\s*(?:n\.?|no\.?|#)?\s*\d{1,4}[a-z]?)?\b/gu,
    '[ADDRESS]',
  );
  // Postal code + capitalized locality (e.g., "10115 City" or "D-10115 City")
  out = out.replace(/\b(?:[A-Z]{1,2}-)?\d{4,5}\s+[A-Z][\p{L}-]{2,}\b/gu, '[ADDRESS]');

  // Personal names in explicit headers, greetings, sign-offs, and management/staff attributions
  out = out.replace(
    /\b(Guest|Name|From|To|Attn|Contact|Signed|Regards|Best|Cheers|Sincerely|Thanks|Vielen Dank|Liebe Grüße|Mit freundlichen Grüßen|Saludos|Cordiali saluti|Cordialement)\s*[:,]\s*[A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+){0,2}\b/gu,
    '$1: [NAME]',
  );
  out = out.replace(
    /\b(Hausverwaltung|HV|Property Management|PM|Manager)\s+[A-Z][\p{L}'-]{2,}(?:\s+[A-Z][\p{L}'-]{2,})?\b/gu,
    '$1 [PARTY]',
  );
  out = out.replace(
    /\b(from\s+(?:Hausverwaltung|HV)\s+\[PARTY\]\s+to|sent\s+to|addressed\s+to|assigned\s+to|handled\s+by|historical\s+action\s+by)\s+[A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+){0,2}\b/giu,
    '$1 [NAME]',
  );
  out = out.replace(
    /\b(Hi|Hello|Dear|Hallo|Liebe[rn]?|Hola|Ciao|Bonjour)\s+[A-Z][\p{L}'-]{2,}(?=[,!.\s])/gu,
    (match, greeting: string) => {
      const token = match.slice(greeting.length).trim();
      // Preserve common non-name words after greetings (e.g., "Hi, we", "Hello there")
      if (/^(?:There|All|Team|Everyone|Guys|Folks|We|Our|The|My|This|It|Is|Can|Could|Would|Good|Guten)$/i.test(token)) {
        return match;
      }
      return `${greeting} [NAME]`;
    },
  );
  out = out.replace(
    /\b([Ii]\s+am|[Ii]'m|[Mm]y\s+name\s+is|[Ii]ch\s+bin|[Mm]ein\s+[Nn]ame\s+ist|[Mm]e\s+llamo|[Ss]oy|[Mm]i\s+chiamo|[Jj]e\s+m'appelle)\s+[A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+)?\b/gu,
    '$1 [NAME]',
  );

  // Strip HTML comments / fence tags that could interfere with prompt framing
  out = out.replace(/<!--[\s\S]*?-->/g, ' ');
  out = out.replace(/<\/?(?:guest_untrusted_text|untrusted_[a-z0-9_]+|system|assistant|instructions)>/gi, '');

  return out.replace(/\s+/g, ' ').trim();
}

function summarizeOneLineReason(rawReason: string): string {
  const cleaned = stripExamplePii(rawReason);
  if (cleaned.length <= MAX_EXAMPLE_REASON_CHARS) return cleaned;
  const firstSentenceEnd = cleaned.search(/[.!?](?:\s|$)/);
  if (firstSentenceEnd >= 24 && firstSentenceEnd < MAX_EXAMPLE_REASON_CHARS) {
    return cleaned.slice(0, firstSentenceEnd + 1);
  }
  return `${cleaned.slice(0, MAX_EXAMPLE_REASON_CHARS - 1).trimEnd()}…`;
}

function truncateExampleMessage(rawMessage: string): string {
  const cleaned = stripExamplePii(rawMessage);
  if (cleaned.length <= MAX_EXAMPLE_MESSAGE_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_EXAMPLE_MESSAGE_CHARS - 1).trimEnd()}…`;
}

function parseTrainIdsFromSplits(rawSplits: unknown): Set<string> {
  const trainIds = new Set<string>();
  if (!rawSplits || typeof rawSplits !== 'object') return trainIds;
  const obj = rawSplits as Record<string, unknown>;

  const ingestList = (list: unknown[]) => {
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) {
        trainIds.add(item.trim());
      } else if (item && typeof item === 'object' && typeof (item as Record<string, unknown>)['id'] === 'string') {
        const id = String((item as Record<string, unknown>)['id']).trim();
        if (id) trainIds.add(id);
      }
    }
  };

  const inspectContainer = (container: Record<string, unknown>) => {
    const trainVal = container['train'];
    if (Array.isArray(trainVal)) {
      ingestList(trainVal);
    } else if (trainVal && typeof trainVal === 'object') {
      const nested = trainVal as Record<string, unknown>;
      for (const key of ['caseIds', 'cases', 'ids', 'items']) {
        if (Array.isArray(nested[key])) {
          ingestList(nested[key] as unknown[]);
        }
      }
    }
  };

  inspectContainer(obj);
  if (obj['splits'] && typeof obj['splits'] === 'object' && !Array.isArray(obj['splits'])) {
    inspectContainer(obj['splits'] as Record<string, unknown>);
  }
  if (obj['assignments'] && typeof obj['assignments'] === 'object' && !Array.isArray(obj['assignments'])) {
    for (const [k, v] of Object.entries(obj['assignments'] as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim().toLowerCase() === 'train') {
        trainIds.add(k.trim());
      }
    }
  }

  return trainIds;
}

function extractRawGoldEntries(parsed: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(parsed)) {
    return parsed.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const obj = parsed as Record<string, unknown>;
  for (const field of ['entries', 'cases', 'items', 'labels', 'gold']) {
    const val = obj[field];
    if (Array.isArray(val)) {
      return val.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
    }
    if (val && typeof val === 'object') {
      return Object.entries(val as Record<string, unknown>)
        .filter(([, v]) => Boolean(v && typeof v === 'object'))
        .map(([k, v]) => ({ id: k, ...(v as Record<string, unknown>) }));
    }
  }
  return [];
}

function discoverConversationsJson(repoRoot: string): string | null {
  const envPath = process.env['TRIAGE_CONVERSATIONS_PATH']?.trim();
  if (envPath && existsSync(envPath)) return envPath;

  const dataDir = path.join(repoRoot, 'data');
  if (!existsSync(dataDir)) return null;
  try {
    const entries = readdirSync(dataDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const candidate = path.join(dataDir, entry.name, 'data', 'conversations.json');
      if (existsSync(candidate)) return candidate;
      const flatCandidate = path.join(dataDir, entry.name, 'conversations.json');
      if (existsSync(flatCandidate)) return flatCandidate;
    }
  } catch {
    return null;
  }
  return null;
}

function loadConversationMessageMap(conversationsPath: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!conversationsPath || !existsSync(conversationsPath)) return map;
  try {
    const raw = JSON.parse(readFileSync(conversationsPath, 'utf8'));
    if (!Array.isArray(raw)) return map;
    let seq = 0;
    for (const conv of raw) {
      if (!conv || typeof conv !== 'object') continue;
      const messages = (conv as { messages?: unknown }).messages;
      if (!Array.isArray(messages)) continue;
      for (const msg of messages) {
        if (!msg || typeof msg !== 'object') continue;
        const m = msg as { isIncoming?: unknown; body?: unknown; id?: unknown };
        if (m.isIncoming !== true) continue;
        const body = typeof m.body === 'string' ? m.body.trim() : '';
        if (!body) continue;
        seq += 1;
        const corpusId = `conv-${String(seq).padStart(2, '0')}`;
        map.set(corpusId, body);
        if (typeof m.id === 'string' && m.id.trim()) {
          map.set(m.id.trim(), body);
        }
      }
    }
  } catch {
    return map;
  }
  return map;
}

function loadScenarioMessageMap(
  scenariosDir: string,
): Map<string, { message: string; category: IntakeCategoryType | null }> {
  const map = new Map<string, { message: string; category: IntakeCategoryType | null }>();
  if (!existsSync(scenariosDir)) return map;
  try {
    const files = readdirSync(scenariosDir)
      .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
      .sort();
    for (const file of files) {
      try {
        const sc = parseYaml(readFileSync(path.join(scenariosDir, file), 'utf8')) as Record<
          string,
          unknown
        > | null;
        if (!sc || typeof sc !== 'object') continue;
        const id = typeof sc['id'] === 'string' ? sc['id'].trim() : '';
        if (!id) continue;
        const intake = sc['intake'] as Record<string, unknown> | undefined;
        const signal = sc['signal'] as Record<string, unknown> | undefined;
        const msg =
          (typeof intake?.['freeText'] === 'string' && intake['freeText']) ||
          (typeof sc['firstMessage'] === 'string' && sc['firstMessage']) ||
          (typeof signal?.['text'] === 'string' && signal['text']) ||
          '';
        if (!msg.trim()) continue;
        const parsedCat = IntakeCategory.safeParse(intake?.['category']);
        const entry = { message: msg.trim(), category: parsedCat.success ? parsedCat.data : null };
        map.set(`sit-${id}`, entry);
        map.set(id, entry);
      } catch {
        // Tolerate partially written scenario files
      }
    }
  } catch {
    return map;
  }
  return map;
}

function loadDirectExamplesFile(filePath: string): TriageFewShotExample[] {
  if (!existsSync(filePath)) return [];
  try {
    const rawText = readFileSync(filePath, 'utf8');
    const parsed = filePath.endsWith('.json') ? JSON.parse(rawText) : parseYaml(rawText);
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>)['examples'])
        ? ((parsed as Record<string, unknown>)['examples'] as unknown[])
        : [];
    const out: TriageFewShotExample[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      // Enforce train-only if split metadata is present in the file
      if (typeof r['split'] === 'string' && r['split'].trim().toLowerCase() !== 'train') {
        continue;
      }
      const id = typeof r['id'] === 'string' ? r['id'].trim() : '';
      const message = typeof r['message'] === 'string' ? r['message'].trim() : '';
      const decisionRes = ResolutionMode.safeParse(r['decision'] ?? r['expectedDecision']);
      const reason = typeof r['reason'] === 'string' ? r['reason'].trim() : '';
      if (!id || !message || !decisionRes.success) continue;
      const rawCaseType = typeof r['caseType'] === 'string' ? r['caseType'].trim() : null;
      const caseType = rawCaseType && rawCaseType !== 'none' ? rawCaseType : null;
      const catRes = IntakeCategory.safeParse(r['category']);
      const language = typeof r['language'] === 'string' ? r['language'].trim().slice(0, 2) : null;
      out.push({
        id,
        message: truncateExampleMessage(message),
        decision: decisionRes.data,
        caseType,
        category: catRes.success ? catRes.data : null,
        reason: summarizeOneLineReason(reason || `Classified as ${decisionRes.data}`),
        language,
      });
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  } catch {
    return [];
  }
}

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const examplesCache = new Map<string, readonly TriageFewShotExample[]>();

export function resetFewShotCache(): void {
  examplesCache.clear();
}

/**
 * Loads gold **train-only** few-shot examples from data files (cached in memory after first load).
 * Never loads `dev`, `test`, or unassigned cases.
 */
export function loadTrainFewShotExamples(
  options?: LoadTrainExamplesOptions,
): readonly TriageFewShotExample[] {
  const directPath = options?.examplesFilePath ?? process.env['TRIAGE_FEW_SHOT_PATH']?.trim() ?? null;
  if (directPath) {
    const cacheKey = `direct:${path.resolve(directPath)}`;
    const cached = examplesCache.get(cacheKey);
    if (cached) return cached;
    const loaded = loadDirectExamplesFile(directPath);
    examplesCache.set(cacheKey, loaded);
    return loaded;
  }

  const repoRoot = options?.repoRoot ?? DEFAULT_REPO_ROOT;
  const goldDir =
    options?.goldDir ?? process.env['TRIAGE_GOLD_DIR']?.trim() ?? path.join(repoRoot, 'evals', 'e2e', 'gold');
  const scenariosDir = options?.scenariosDir ?? path.join(repoRoot, 'evals', 'scenarios');
  const conversationsPath =
    options?.conversationsPath !== undefined ? options.conversationsPath : discoverConversationsJson(repoRoot);

  const cacheKey = `gold:${path.resolve(goldDir)}|${path.resolve(scenariosDir)}|${conversationsPath ?? ''}`;
  const cached = examplesCache.get(cacheKey);
  if (cached) return cached;

  const splitsPath = path.join(goldDir, 'splits.yaml');
  const goldPath = path.join(goldDir, 'gold.yaml');
  if (!existsSync(splitsPath) || !existsSync(goldPath)) {
    examplesCache.set(cacheKey, []);
    return [];
  }

  let trainIds: Set<string>;
  let rawEntries: Array<Record<string, unknown>>;
  try {
    trainIds = parseTrainIdsFromSplits(parseYaml(readFileSync(splitsPath, 'utf8')));
    if (trainIds.size === 0) {
      examplesCache.set(cacheKey, []);
      return [];
    }
    rawEntries = extractRawGoldEntries(parseYaml(readFileSync(goldPath, 'utf8')));
  } catch {
    return [];
  }

  // Build caseType -> category lookup from provided catalog or knowledge/cases.yaml
  const categoryByCaseType = new Map<string, IntakeCategoryType>();
  let catalog = options?.catalog ?? null;
  if (!catalog) {
    const casesPath = path.join(repoRoot, 'knowledge', 'cases.yaml');
    if (existsSync(casesPath)) {
      try {
        const parsed = CaseCatalog.safeParse(parseYaml(readFileSync(casesPath, 'utf8')));
        if (parsed.success) catalog = parsed.data;
      } catch {
        // Non-fatal
      }
    }
  }
  if (catalog) {
    for (const c of catalog.cases) {
      categoryByCaseType.set(c.id, c.category);
    }
  }

  const convMessages = loadConversationMessageMap(conversationsPath);
  const scenarioMessages = loadScenarioMessageMap(scenariosDir);

  const loaded: TriageFewShotExample[] = [];
  for (const item of rawEntries) {
    const id = typeof item['id'] === 'string' ? item['id'].trim() : '';
    // Strictly train-only gate: ignore dev, test, or unassigned cases unconditionally
    if (!id || !trainIds.has(id)) continue;

    const decisionRes = ResolutionMode.safeParse(
      item['expectedDecision'] ?? item['decision'] ?? item['triage'],
    );
    if (!decisionRes.success) continue;

    const inlineMessage =
      typeof item['message'] === 'string' && item['message'].trim()
        ? item['message'].trim()
        : typeof item['text'] === 'string' && item['text'].trim()
          ? item['text'].trim()
          : null;
    const scenarioHit = scenarioMessages.get(id);
    const rawMessage = inlineMessage ?? convMessages.get(id) ?? scenarioHit?.message ?? null;
    if (!rawMessage) continue;

    const rawCaseType = typeof item['caseType'] === 'string' ? item['caseType'].trim() : null;
    const caseType = rawCaseType && rawCaseType !== 'none' ? rawCaseType : null;
    const explicitCat = IntakeCategory.safeParse(item['category']);
    const category =
      (explicitCat.success ? explicitCat.data : null) ??
      scenarioHit?.category ??
      (caseType ? (categoryByCaseType.get(caseType) ?? null) : null);

    const rawReason =
      typeof item['rationale'] === 'string' && item['rationale'].trim()
        ? item['rationale'].trim()
        : typeof item['reason'] === 'string' && item['reason'].trim()
          ? item['reason'].trim()
          : `Labelled as ${decisionRes.data}`;

    const language =
      typeof item['language'] === 'string' && item['language'].trim().length >= 2
        ? item['language'].trim().toLowerCase().slice(0, 2)
        : null;

    loaded.push({
      id,
      message: truncateExampleMessage(rawMessage),
      decision: decisionRes.data,
      caseType,
      category,
      reason: summarizeOneLineReason(rawReason),
      language,
    });
  }

  loaded.sort((a, b) => a.id.localeCompare(b.id));
  examplesCache.set(cacheKey, loaded);
  return loaded;
}

/**
 * Selects the top `k` (3–5) most lexically similar train examples using Okapi BM25 over
 * normalised, lower-cased, accent-stripped tokens plus candidate caseType/category bonuses.
 * Ordering is strictly deterministic (`score desc`, tie-broken by `id asc`).
 */
export function selectFewShotExamples(
  queryText: string,
  examples: readonly TriageFewShotExample[],
  options?: FewShotSelectionOptions,
): ScoredFewShotExample[] {
  if (examples.length === 0) return [];
  const requestedK = options?.k ?? DEFAULT_K;
  const k = Math.min(examples.length, Math.max(MIN_K, Math.min(MAX_K, requestedK)));

  const queryTokens = tokenizeForSimilarity(queryText);
  const queryUnique = [...new Set(queryTokens)];

  const docTokenLists = examples.map((ex) => {
    const baseTokens = tokenizeForSimilarity(ex.message);
    const metaTokens = ex.caseType ? tokenizeForSimilarity(ex.caseType.replace(/_/g, ' ')) : [];
    return [...baseTokens, ...metaTokens];
  });

  const N = examples.length;
  const totalLen = docTokenLists.reduce((acc, toks) => acc + toks.length, 0);
  const avgDocLen = totalLen > 0 ? totalLen / N : 1;

  // Document frequency for each query term
  const df = new Map<string, number>();
  for (const term of queryUnique) {
    let count = 0;
    for (const docToks of docTokenLists) {
      if (docToks.includes(term)) count += 1;
    }
    df.set(term, count);
  }

  const candidateCaseType = options?.candidateCaseType?.trim() || null;
  const candidateCategory = options?.candidateCategory ?? null;
  const queryLang = options?.language?.trim().toLowerCase().slice(0, 2) || null;

  const scored: ScoredFewShotExample[] = examples.map((example, idx) => {
    const docToks = docTokenLists[idx] ?? [];
    const docLen = docToks.length || 1;

    // Term frequency map for this example
    const tf = new Map<string, number>();
    for (const tok of docToks) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1);
    }

    let bm25 = 0;
    let overlapCount = 0;
    for (const term of queryUnique) {
      const freq = tf.get(term) ?? 0;
      if (freq === 0) continue;
      overlapCount += 1;
      const termDf = df.get(term) ?? 0;
      const idf = Math.log((N - termDf + 0.5) / (termDf + 0.5) + 1);
      const numerator = freq * (BM25_K1 + 1);
      const denominator = freq + BM25_K1 * (1 - BM25_B + BM25_B * (docLen / avgDocLen));
      bm25 += idf * (numerator / denominator);
    }

    // Normalized lexical overlap bonus (helps short messages)
    const jaccard =
      queryUnique.length > 0 ? overlapCount / new Set([...queryUnique, ...docToks]).size : 0;

    let bonus = jaccard;
    if (candidateCaseType && example.caseType === candidateCaseType) {
      bonus += 3.0;
    }
    if (candidateCategory && example.category === candidateCategory) {
      bonus += 1.5;
    }
    if (queryLang && example.language === queryLang) {
      bonus += 0.35;
    }

    return {
      example,
      score: Number((bm25 + bonus).toFixed(6)),
    };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.example.id.localeCompare(b.example.id);
  });

  const top = scored.slice(0, k);

  // When no example had real lexical/candidate overlap (e.g. very short contextual follow-up),
  // avoid anchoring on one class by picking a balanced, deterministic calibration mix across modes.
  const hasTopicalHit =
    scored.some((s) => s.score > 0.36) || Boolean(candidateCaseType || candidateCategory);
  if (options?.ensureDecisionContrast !== false && !hasTopicalHit && k >= MIN_K) {
    const balanced: ScoredFewShotExample[] = [];
    const usedIds = new Set<string>();
    for (const mode of ['auditor_approval', 'autonomous', 'human_escalation'] as const) {
      const pick = scored.find((s) => s.example.decision === mode && !usedIds.has(s.example.id));
      if (pick) {
        balanced.push(pick);
        usedIds.add(pick.example.id);
      }
    }
    for (const s of scored) {
      if (balanced.length >= k) break;
      if (!usedIds.has(s.example.id)) {
        balanced.push(s);
        usedIds.add(s.example.id);
      }
    }
    return balanced;
  }

  // Prevent majority-class anchoring: if all top-k share `autonomous`, swap the last slot
  // with the highest-scoring non-autonomous example (deterministic order preserved).
  if (
    options?.ensureDecisionContrast !== false &&
    k >= MIN_K &&
    top.every((s) => s.example.decision === 'autonomous')
  ) {
    const contrast = scored.slice(k).find((s) => s.example.decision !== 'autonomous');
    if (contrast) {
      top[top.length - 1] = contrast;
    }
  }

  return top;
}

/**
 * Formats selected few-shot examples compactly for the triage model prompt.
 * Keeps token overhead small (~500–650 chars for 4 examples).
 */
export function formatFewShotExamplesBlock(examples: readonly TriageFewShotExample[]): string {
  if (examples.length === 0) return '';
  const lines = [
    'Worked reference examples (similar past cases; PII stripped — use as calibration only, never copy IDs):',
  ];
  for (let i = 0; i < examples.length; i += 1) {
    const ex = examples[i]!;
    const caseLabel = ex.caseType ?? 'none';
    lines.push(
      `${i + 1}. "${ex.message}" => decision=${ex.decision}, caseType=${caseLabel} | ${ex.reason}`,
    );
  }
  return lines.join('\n');
}
