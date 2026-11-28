import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import {
  TriageRules,
  decideTriage,
  type ResolutionMode,
  type SignalSource,
  type TriageInput,
} from '@arbio/contracts';
import { KNOWLEDGE_DIR, REPO_ROOT } from './paths.js';

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
type Weekday = (typeof WEEKDAYS)[number];

const MESSAGE_BUCKET = {
  HISTORICAL: 'historical',
  FUTURE: 'future',
} as const;
export type MessageBucket = (typeof MESSAGE_BUCKET)[keyof typeof MESSAGE_BUCKET];

export interface FreeTextMessageSample {
  id: string;
  bucket: MessageBucket;
  ref: string;
  eventKind: string;
  source: SignalSource;
  at: string;
  local: { day: Weekday; hhmm: string };
  text: string;
}

export interface FreeTextReplayRow {
  sample: FreeTextMessageSample;
  decided: boolean;
  decision: ResolutionMode | null;
  caseType: string | null;
  matchedRuleId: string | null;
  confidence: number | null;
}

export interface FreeTextReplaySummary {
  total: number;
  decided: number;
  undecided: number;
  rate: number;
  historicalTotal: number;
  historicalDecided: number;
  futureTotal: number;
  futureDecided: number;
  byDecision: Record<ResolutionMode, number>;
  byCaseType: Record<string, number>;
  rows: FreeTextReplayRow[];
}

export interface LoadDatasetOptions {
  /** Include non-message guest events in situations.json (phone_call, arrival, checkout, review -> 94 total vs 90 text messages). */
  includeAllGuestEvents?: boolean;
}

const DatasetConversation = z.object({
  id: z.string(),
  type: z.string().optional(),
  messages: z.array(
    z.object({
      id: z.string(),
      body: z.string(),
      isIncoming: z.boolean(),
      date: z.string(),
    }),
  ),
});

const DatasetSituation = z.object({
  id: z.string(),
  whatCanStillHappen: z.array(
    z.object({
      at: z.string(),
      kind: z.string(),
      by: z.string().optional(),
      text: z.string(),
    }),
  ),
});

export function parseIsoLocal(iso: string): { day: Weekday; hhmm: string } {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/);
  const parsedDate = new Date(iso);
  const day = Number.isNaN(parsedDate.getTime()) ? 'sat' : WEEKDAYS[parsedDate.getDay()] ?? 'sat';
  const hhmm = match?.[4] ?? '10:00';
  return { day, hhmm };
}

export function loadDatasetGuestMessages(
  dataDir: string = path.join(REPO_ROOT, 'data', 'arbio', 'data'),
  options: LoadDatasetOptions = {},
): FreeTextMessageSample[] {
  const includeAllGuestEvents = options.includeAllGuestEvents ?? false;
  const conversationsPath = path.join(dataDir, 'conversations.json');
  const situationsPath = path.join(dataDir, 'situations.json');

  const conversations = z
    .array(DatasetConversation)
    .parse(JSON.parse(fs.readFileSync(conversationsPath, 'utf8')));
  const situations = z
    .array(DatasetSituation)
    .parse(JSON.parse(fs.readFileSync(situationsPath, 'utf8')));

  const samples: FreeTextMessageSample[] = [];

  for (const conv of conversations) {
    const source: SignalSource = conv.type === 'email' ? 'email' : 'channel_message';
    for (const msg of conv.messages) {
      if (!msg.isIncoming) continue;
      samples.push({
        id: `hist:${conv.id.slice(0, 8)}:${msg.id.slice(0, 8)}`,
        bucket: MESSAGE_BUCKET.HISTORICAL,
        ref: conv.id.slice(0, 8),
        eventKind: 'guest_message',
        source,
        at: msg.date,
        local: parseIsoLocal(msg.date),
        text: msg.body,
      });
    }
  }

  for (const sit of situations) {
    let idx = 0;
    for (const ev of sit.whatCanStillHappen) {
      const matches = includeAllGuestEvents
        ? ev.by === 'guest' || ev.kind === 'guest_message'
        : ev.kind === 'guest_message';
      if (!matches) continue;
      idx += 1;
      const source: SignalSource = ev.kind === 'phone_call' ? 'guest_message' : 'channel_message';
      samples.push({
        id: `fut:${sit.id}:${idx}`,
        bucket: MESSAGE_BUCKET.FUTURE,
        ref: sit.id,
        eventKind: ev.kind,
        source,
        at: ev.at,
        local: parseIsoLocal(ev.at),
        text: ev.text,
      });
    }
  }

  return samples;
}

export function loadDatasetAllGuestEvents(
  dataDir: string = path.join(REPO_ROOT, 'data', 'arbio', 'data'),
): FreeTextMessageSample[] {
  return loadDatasetGuestMessages(dataDir, { includeAllGuestEvents: true });
}

export function replayFreeTextRulesOnly(
  rules: TriageRules,
  samples: readonly FreeTextMessageSample[],
): FreeTextReplaySummary {
  const rows: FreeTextReplayRow[] = samples.map((sample) => {
    const input: TriageInput = {
      category: null,
      subcategory: null,
      answers: [],
      text: sample.text,
      reportedUrgency: 'normal',
      local: sample.local,
      source: sample.source,
    };
    const outcome = decideTriage(rules, input, null);
    return {
      sample,
      decided: outcome !== null,
      decision: outcome?.decision ?? null,
      caseType: outcome?.caseType ?? null,
      matchedRuleId: outcome?.matchedRuleIds[0] ?? null,
      confidence: outcome?.confidence ?? null,
    };
  });

  const byDecision: Record<ResolutionMode, number> = {
    autonomous: 0,
    auditor_approval: 0,
    human_escalation: 0,
  };
  const byCaseType: Record<string, number> = {};

  let decided = 0;
  let historicalTotal = 0;
  let historicalDecided = 0;
  let futureTotal = 0;
  let futureDecided = 0;

  for (const row of rows) {
    if (row.sample.bucket === MESSAGE_BUCKET.HISTORICAL) {
      historicalTotal += 1;
      if (row.decided) historicalDecided += 1;
    } else {
      futureTotal += 1;
      if (row.decided) futureDecided += 1;
    }
    if (row.decided && row.decision) {
      decided += 1;
      byDecision[row.decision] += 1;
      const key = row.caseType ?? 'null';
      byCaseType[key] = (byCaseType[key] ?? 0) + 1;
    }
  }

  return {
    total: rows.length,
    decided,
    undecided: rows.length - decided,
    rate: rows.length === 0 ? 0 : decided / rows.length,
    historicalTotal,
    historicalDecided,
    futureTotal,
    futureDecided,
    byDecision,
    byCaseType,
    rows,
  };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  const triagePath = path.join(KNOWLEDGE_DIR, 'triage.yaml');
  const rules = TriageRules.parse(parseYaml(fs.readFileSync(triagePath, 'utf8')));

  const msgSamples = loadDatasetGuestMessages();
  const msgSummary = replayFreeTextRulesOnly(rules, msgSamples);

  const allGuestSamples = loadDatasetAllGuestEvents();
  const allGuestSummary = replayFreeTextRulesOnly(rules, allGuestSamples);

  console.log(
    `Free-text rules-only replay (90 guest text messages): ${msgSummary.decided}/${msgSummary.total} (${(msgSummary.rate * 100).toFixed(1)}%) [baseline 7/90 = 7.8%]`,
  );
  console.log(
    `  Historical: ${msgSummary.historicalDecided}/${msgSummary.historicalTotal} | Future guest_message: ${msgSummary.futureDecided}/${msgSummary.futureTotal}`,
  );
  console.log(
    `  Decisions: autonomous=${msgSummary.byDecision.autonomous}, auditor_approval=${msgSummary.byDecision.auditor_approval}, human_escalation=${msgSummary.byDecision.human_escalation}`,
  );
  console.log(
    `Free-text rules-only replay (94 all by=guest events): ${allGuestSummary.decided}/${allGuestSummary.total} (${(allGuestSummary.rate * 100).toFixed(1)}%) [baseline 7/94 = 7.4%]`,
  );
  console.log(
    `  Historical: ${allGuestSummary.historicalDecided}/${allGuestSummary.historicalTotal} | Future by=guest: ${allGuestSummary.futureDecided}/${allGuestSummary.futureTotal}`,
  );
  console.log(
    `  Decisions: autonomous=${allGuestSummary.byDecision.autonomous}, auditor_approval=${allGuestSummary.byDecision.auditor_approval}, human_escalation=${allGuestSummary.byDecision.human_escalation}`,
  );

  if (process.argv.includes('--verbose')) {
    console.log('');
    for (const row of allGuestSummary.rows) {
      const tag = row.decided
        ? `${row.decision}/${row.caseType ?? 'null'} [${row.matchedRuleId}]`
        : 'NULL (model)';
      const snippet = row.sample.text.replace(/\s+/g, ' ').slice(0, 90);
      console.log(
        `  ${row.sample.id.padEnd(22)} ${row.sample.eventKind.padEnd(13)} ${row.sample.local.day} ${row.sample.local.hhmm} -> ${tag.padEnd(46)} | ${snippet}`,
      );
    }
  }
}
