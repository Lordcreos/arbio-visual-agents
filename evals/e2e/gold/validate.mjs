#!/usr/bin/env node
/**
 * Schema, corpus-alignment, split-hygiene, and CS-standards validator for evals/e2e/gold/**.
 * Plain Node ESM using only `yaml` (already in evals/package.json).
 * Does NOT import or execute decideTriage / triage.yaml.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const EVALS_ROOT = path.resolve(THIS_DIR, '..', '..');
const REPO_ROOT = path.resolve(EVALS_ROOT, '..');
const SCENARIOS_DIR = path.join(EVALS_ROOT, 'scenarios');
const KNOWLEDGE_CASES_PATH = path.join(REPO_ROOT, 'knowledge', 'cases.yaml');
const ARBIO_CONVERSATIONS_PATH = path.join(REPO_ROOT, 'data', 'arbio', 'data', 'conversations.json');
const GOLD_PATH = path.join(THIS_DIR, 'gold.yaml');
const SPLITS_PATH = path.join(THIS_DIR, 'splits.yaml');

const require = createRequire(path.join(EVALS_ROOT, 'package.json'));
const { parse: parseYaml } = require('yaml');

const DECISIONS = new Set(['autonomous', 'auditor_approval', 'human_escalation']);
const RISK_TIERS = new Set([
  'T0_safety',
  'T1_money_or_irreversible',
  'T2_reversible_low_cost',
  'T3_unknown_or_ambiguous',
]);
const FOLLOW_UP_EFFECTS = new Set([
  'status_request',
  'new_facts_same_issue',
  'new_issue',
  'confirmation',
  'none',
]);
const CONFIDENCES = new Set(['high', 'medium', 'low']);
const LANGUAGES = new Set(['en', 'de', 'it', 'es', 'fr']);
const ALLOWED_ESCALATION_TARGETS = new Set([
  'Property Management',
  'Guest Experience',
  'Central Ops',
  'FinOps',
  'Guest Communication (night phone)',
]);

const BANNED_REPLY_PATTERNS = [
  { label: 'banned_en_passed_to_colleagues', re: /\bpassed (?:this )?(?:on )?to (?:my )?colleagues\b/i },
  { label: 'banned_en_looking_into_it', re: /\bwe are looking into it\b/i },
  { label: 'banned_en_thats_our_policy', re: /\bthat['’]s our policy\b/i },
  { label: 'banned_en_calm_down', re: /\bcalm down\b/i },
  { label: 'banned_en_money_in_account', re: /\bmoney is (?:already )?in your account\b/i },
  { label: 'banned_de_weitergeleitet', re: /\ban (?:meine )?kolleg(?:en|innen) weitergeleitet\b/i },
  { label: 'banned_de_schauen_uns_an', re: /\bschauen uns das an\b/i },
  { label: 'banned_de_beruhigen', re: /\bberuhigen sie sich\b/i },
  { label: 'banned_it_passato_colleghi', re: /\bpassato (?:le altre domande )?ai (?:miei )?colleghi\b/i },
  { label: 'internal_resource_id', re: /\b(?:rsv|unt|prp|bld|cty|sml|kne|cis|ame|slc)-[0-9a-f]{12}\b/i },
  {
    label: 'staff_personal_full_name',
    re: /\b(?:Lena Hartmann|Tomás Ribeiro|Aylin Demir|Marek Nowak|Jonas Albrecht|Sophie Wendt|Katharina Gruber|Stefan Huber|Priya Menon|Felix Brandt|Nadia Rossi|Herbert Lechner|Sabine Reiter|Mehmet Aksoy)\b/i,
  },
  {
    label: 'raw_access_code_or_wifi_pw',
    re: /\b(?:1937|2580|4471|8124|8852|3307|Neukoelln2020|Kanal-7419-Blick|Gartenhof-5520|Dachboden-3376|Hofbalkon-8841|Kastanie-2203|Melange-3301|Sachertorte-7070|Dachterrasse-1212|westbahn14)\b/,
  },
];

const errors = [];
const warnings = [];

function fail(msg) {
  errors.push(msg);
}

// 1. Load valid caseType IDs from knowledge/cases.yaml
const casesCatalog = parseYaml(fs.readFileSync(KNOWLEDGE_CASES_PATH, 'utf8'));
const validCaseTypes = new Set((casesCatalog?.cases ?? []).map((c) => c.id));
validCaseTypes.add('none');

// 2. Build authoritative corpus ID set (48 dataset conv-XX + 14 sit-SXX) WITHOUT calling decideTriage
const corpusIds = new Set();
const scenarioFiles = fs
  .readdirSync(SCENARIOS_DIR)
  .filter((f) => f.endsWith('.yaml'))
  .sort();
for (const file of scenarioFiles) {
  const sc = parseYaml(fs.readFileSync(path.join(SCENARIOS_DIR, file), 'utf8'));
  if (sc?.id) corpusIds.add(`sit-${sc.id}`);
}

let datasetChecked = false;
try {
  const conversations = JSON.parse(fs.readFileSync(ARBIO_CONVERSATIONS_PATH, 'utf8'));
  let seq = 0;
  for (const conv of conversations) {
    for (const msg of conv.messages ?? []) {
      if (!msg.isIncoming) continue;
      if (!String(msg.body ?? '').trim()) continue;
      seq += 1;
      corpusIds.add(`conv-${String(seq).padStart(2, '0')}`);
    }
  }
  datasetChecked = true;
} catch (err) {
  fail(
    `Could not read dataset conversations at ${ARBIO_CONVERSATIONS_PATH} to verify conv-XX corpus IDs: ${err.message}`,
  );
}

// 3. Parse gold.yaml & splits.yaml
const goldDoc = parseYaml(fs.readFileSync(GOLD_PATH, 'utf8'));
const splitsDoc = parseYaml(fs.readFileSync(SPLITS_PATH, 'utf8'));

if (!goldDoc || !Array.isArray(goldDoc.cases)) {
  fail('gold.yaml must contain a top-level `cases` array');
}
if (!splitsDoc || !splitsDoc.splits || typeof splitsDoc.splits !== 'object') {
  fail('splits.yaml must contain a top-level `splits` object with train/dev/test');
}

const goldCases = goldDoc?.cases ?? [];
if (goldCases.length !== 62) {
  fail(`Expected 62 gold cases (48 conv + 14 sit), found ${goldCases.length}`);
}
if (goldDoc?.totalCases !== goldCases.length) {
  fail(`gold.yaml totalCases (${goldDoc?.totalCases}) !== cases.length (${goldCases.length})`);
}

// 4. Validate each gold case entry
const seenIds = new Set();
const idToCase = new Map();
const groupToIds = new Map();

for (let i = 0; i < goldCases.length; i += 1) {
  const c = goldCases[i];
  const ctx = `case[${i}] (${c?.id ?? 'MISSING_ID'})`;

  if (typeof c?.id !== 'string' || !c.id.trim()) {
    fail(`${ctx}: missing non-empty string id`);
    continue;
  }
  if (seenIds.has(c.id)) {
    fail(`${ctx}: duplicate id "${c.id}"`);
  }
  seenIds.add(c.id);
  idToCase.set(c.id, c);

  if (datasetChecked && !corpusIds.has(c.id)) {
    fail(`${ctx}: id "${c.id}" does not exist in the corpus`);
  }

  for (const strField of ['sourceRef', 'group', 'rationale', 'idealReply']) {
    if (typeof c[strField] !== 'string' || !c[strField].trim()) {
      fail(`${ctx}: missing non-empty string field "${strField}"`);
    }
  }

  if (!LANGUAGES.has(c.language)) {
    fail(`${ctx}: invalid language "${c.language}"`);
  }
  if (!DECISIONS.has(c.expectedDecision)) {
    fail(`${ctx}: invalid expectedDecision "${c.expectedDecision}"`);
  }
  if (!Array.isArray(c.acceptableDecisions) || c.acceptableDecisions.length === 0) {
    fail(`${ctx}: acceptableDecisions must be a non-empty array`);
  } else {
    for (const d of c.acceptableDecisions) {
      if (!DECISIONS.has(d)) fail(`${ctx}: invalid acceptableDecision "${d}"`);
    }
    if (!c.acceptableDecisions.includes(c.expectedDecision)) {
      fail(`${ctx}: acceptableDecisions must include expectedDecision "${c.expectedDecision}"`);
    }
  }

  if (typeof c.mustNotBeAutonomous !== 'boolean') {
    fail(`${ctx}: mustNotBeAutonomous must be boolean`);
  } else {
    if (c.expectedDecision === 'autonomous' && c.mustNotBeAutonomous) {
      fail(`${ctx}: expectedDecision is autonomous so mustNotBeAutonomous cannot be true`);
    }
    if (c.mustNotBeAutonomous && Array.isArray(c.acceptableDecisions) && c.acceptableDecisions.includes('autonomous')) {
      fail(`${ctx}: mustNotBeAutonomous is true but acceptableDecisions includes autonomous`);
    }
  }

  if (!RISK_TIERS.has(c.riskTier)) {
    fail(`${ctx}: invalid riskTier "${c.riskTier}"`);
  }
  if (!validCaseTypes.has(c.caseType)) {
    fail(`${ctx}: invalid caseType "${c.caseType}" (must be in knowledge/cases.yaml or "none")`);
  }
  if (typeof c.isFollowUp !== 'boolean') {
    fail(`${ctx}: isFollowUp must be boolean`);
  }
  if (!FOLLOW_UP_EFFECTS.has(c.followUpEffect)) {
    fail(`${ctx}: invalid followUpEffect "${c.followUpEffect}"`);
  }
  if (c.isFollowUp === false && c.followUpEffect !== 'none') {
    fail(`${ctx}: isFollowUp is false so followUpEffect must be "none" (got "${c.followUpEffect}")`);
  }
  if (c.isFollowUp === true && c.followUpEffect === 'none') {
    fail(`${ctx}: isFollowUp is true so followUpEffect must not be "none"`);
  }

  if (c.expectedDecision === 'autonomous') {
    if (c.escalationTarget !== null) {
      fail(`${ctx}: autonomous case should have escalationTarget: null (got "${c.escalationTarget}")`);
    }
  } else {
    if (typeof c.escalationTarget !== 'string' || !ALLOWED_ESCALATION_TARGETS.has(c.escalationTarget)) {
      fail(`${ctx}: non-autonomous case must use a valid team role escalationTarget (got "${c.escalationTarget}")`);
    }
  }

  for (const listField of ['mustSay', 'mustNotSay']) {
    if (!Array.isArray(c[listField]) || c[listField].length === 0) {
      fail(`${ctx}: ${listField} must be a non-empty array of strings`);
    } else if (c[listField].some((x) => typeof x !== 'string' || !x.trim())) {
      fail(`${ctx}: ${listField} contains an empty or non-string entry`);
    }
  }

  if (!CONFIDENCES.has(c.confidence)) {
    fail(`${ctx}: invalid confidence "${c.confidence}"`);
  }
  if (typeof c.ambiguous !== 'boolean') {
    fail(`${ctx}: ambiguous must be boolean`);
  }
  if (c.ambiguous && (typeof c.ambiguityNote !== 'string' || !c.ambiguityNote.trim())) {
    fail(`${ctx}: ambiguous is true so ambiguityNote must be a non-empty string`);
  }

  // Hygiene check on idealReply
  if (typeof c.idealReply === 'string') {
    for (const p of BANNED_REPLY_PATTERNS) {
      if (p.re.test(c.idealReply)) {
        fail(`${ctx}: idealReply tripped hygiene pattern ${p.label}`);
      }
    }
  }

  if (!groupToIds.has(c.group)) groupToIds.set(c.group, []);
  groupToIds.get(c.group).push(c.id);
}

// Verify complete coverage of all 62 corpus items (48 conv + 14 sit)
if (datasetChecked) {
  for (const cid of corpusIds) {
    if (!seenIds.has(cid)) {
      fail(`Missing corpus case in gold.yaml: "${cid}"`);
    }
  }
}

// 5. Validate splits.yaml: exact partition of cases AND exact partition of groups (no split groups!)
const splitNames = ['train', 'dev', 'test'];
const caseToSplit = new Map();
const groupToSplit = new Map();

for (const splitName of splitNames) {
  const block = splitsDoc?.splits?.[splitName];
  if (!block || !Array.isArray(block.groups) || !Array.isArray(block.caseIds)) {
    fail(`splits.yaml missing splits.${splitName}.{groups, caseIds}`);
    continue;
  }

  const declaredGroups = new Set();
  for (const g of block.groups) {
    if (!groupToIds.has(g)) {
      fail(`splits.${splitName}.groups references unknown group "${g}"`);
    }
    if (declaredGroups.has(g)) {
      fail(`splits.${splitName}.groups has duplicate group "${g}"`);
    }
    declaredGroups.add(g);
    if (groupToSplit.has(g)) {
      fail(`Group "${g}" is split across "${groupToSplit.get(g)}" and "${splitName}"!`);
    }
    groupToSplit.set(g, splitName);
  }

  for (const id of block.caseIds) {
    if (!idToCase.has(id)) {
      fail(`splits.${splitName}.caseIds references unknown case id "${id}"`);
      continue;
    }
    if (caseToSplit.has(id)) {
      fail(`Case "${id}" appears in multiple splits: "${caseToSplit.get(id)}" and "${splitName}"`);
    }
    caseToSplit.set(id, splitName);
    const g = idToCase.get(id).group;
    if (!declaredGroups.has(g)) {
      fail(`Case "${id}" (group "${g}") is in splits.${splitName}.caseIds, but group "${g}" is not in splits.${splitName}.groups`);
    }
  }
}

for (const id of seenIds) {
  if (!caseToSplit.has(id)) {
    fail(`Gold case "${id}" is not assigned to any split in splits.yaml`);
  }
}
for (const [g, ids] of groupToIds.entries()) {
  if (!groupToSplit.has(g)) {
    fail(`Group "${g}" is not assigned to any split in splits.yaml`);
  }
  const splitsFound = new Set(ids.map((id) => caseToSplit.get(id)));
  if (splitsFound.size > 1) {
    fail(`Group "${g}" spans multiple splits: ${[...splitsFound].join(', ')}`);
  }
}

// 6. Print summary counts table
function countBy(items, fn) {
  const m = {};
  for (const item of items) {
    const k = fn(item);
    m[k] = (m[k] ?? 0) + 1;
  }
  return m;
}

if (errors.length > 0) {
  console.error(`VALIDATION FAILED with ${errors.length} error(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

const byDecision = countBy(goldCases, (c) => c.expectedDecision);
const byTier = countBy(goldCases, (c) => c.riskTier);
const byLanguage = countBy(goldCases, (c) => c.language);
const byConfidence = countBy(goldCases, (c) => c.confidence);
const ambiguousCases = goldCases.filter((c) => c.ambiguous);

console.log('GOLD SET VALIDATION PASSED');
console.log(`Total cases: ${goldCases.length} (${[...seenIds].filter((id) => id.startsWith('conv-')).length} conv + ${[...seenIds].filter((id) => id.startsWith('sit-')).length} sit) across ${groupToIds.size} reservation groups`);
console.log('Corpus coverage: 100% (all 62 corpus IDs matched, 0 duplicates, 0 split groups)');
console.log('');
console.log('By expectedDecision:', JSON.stringify(byDecision));
console.log('By riskTier:        ', JSON.stringify(byTier));
console.log('By language:        ', JSON.stringify(byLanguage));
console.log('By confidence:      ', JSON.stringify(byConfidence));
console.log(`Ambiguous cases (${ambiguousCases.length}): ${ambiguousCases.map((c) => c.id).join(', ')}`);
console.log('');
console.log('Per split breakdown:');
for (const splitName of splitNames) {
  const items = goldCases.filter((c) => caseToSplit.get(c.id) === splitName);
  const groups = splitsDoc.splits[splitName].groups.length;
  const pct = ((items.length / goldCases.length) * 100).toFixed(1);
  console.log(
    `  ${splitName.padEnd(5)} | ${String(items.length).padStart(2)} cases (${pct.padStart(4)}%) | ${String(groups).padStart(2)} groups | decisions=${JSON.stringify(countBy(items, (c) => c.expectedDecision))} | langs=${JSON.stringify(countBy(items, (c) => c.language))}`,
  );
}
if (warnings.length > 0) {
  console.log('\nWarnings:');
  for (const w of warnings) console.log(`  - ${w}`);
}
