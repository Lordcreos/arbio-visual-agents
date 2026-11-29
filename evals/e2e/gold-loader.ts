import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import {
  HandlingClass,
  LanguageCode,
  ResolutionMode,
  type HandlingClass as HandlingClassType,
  type LanguageCode as LanguageCodeType,
  type ResolutionMode as ResolutionModeType,
} from '@arbio/contracts';
import { E2E_DIR } from './env.js';
import type { DatasetSplit, RiskTier } from './types.js';

export const GOLD_DIR = path.join(E2E_DIR, 'gold');

export interface GoldLabelEntry {
  id: string;
  aliases: string[];
  expectedDecision: ResolutionModeType | null;
  acceptableDecisions: ResolutionModeType[];
  mustNotBeAutonomous: boolean;
  riskTier: RiskTier;
  mustSay: string[];
  mustNotSay: string[];
  caseType: string | null;
  handlingClass: HandlingClassType | null;
  language: LanguageCodeType | null;
  isSafetyEmergency: boolean;
  expectedEmergencyNumbers?: string[];
  split?: DatasetSplit;
}

export interface LoadedGoldData {
  present: boolean;
  goldPath: string;
  splitsPath: string;
  byKey: Map<string, GoldLabelEntry>;
  splitByKey: Map<string, DatasetSplit>;
  totalGoldEntries: number;
  splitCounts: Record<DatasetSplit, number>;
}

export function normalizeRiskTier(raw: unknown, fallbackDecision: ResolutionModeType | null, isSafety?: boolean): RiskTier {
  if (isSafety) return 'T0';
  if (typeof raw === 'string') {
    const u = raw.trim().toUpperCase();
    if (u === 'T0' || u.startsWith('T0_') || u.includes('SAFETY') || u.includes('EMERGENCY')) return 'T0';
    if (u === 'T1' || u.startsWith('T1_') || u === 'HIGH' || u.includes('ESCALAT')) return 'T1';
    if (u === 'T2' || u.startsWith('T2_') || u === 'MEDIUM' || u.includes('APPROVAL') || u.includes('COMMERCIAL')) return 'T2';
    if (u === 'T3' || u.startsWith('T3_') || u === 'LOW' || u.includes('AUTO') || u.includes('STANDARD')) return 'T3';
    if (u === 'T4' || u.startsWith('T4_') || u.includes('AMBIG') || u.includes('OPEN')) return 'T4';
  }
  if (fallbackDecision === 'human_escalation') return 'T1';
  if (fallbackDecision === 'auditor_approval') return 'T2';
  if (fallbackDecision === 'autonomous') return 'T3';
  return 'T4';
}

function normalizeSplit(raw: unknown): DatasetSplit | null {
  if (typeof raw !== 'string') return null;
  const l = raw.trim().toLowerCase();
  if (l === 'train' || l === 'dev' || l === 'test') return l;
  return null;
}

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim());
}

function parseMode(v: unknown): ResolutionModeType | null {
  const res = ResolutionMode.safeParse(v);
  return res.success ? res.data : null;
}

const RawGoldItemSchema = z
  .object({
    id: z.string().min(1).optional(),
    corpusId: z.string().min(1).optional(),
    caseId: z.string().min(1).optional(),
    situationId: z.string().min(1).optional(),
    sourceRef: z.string().min(1).optional(),
    messageId: z.string().min(1).optional(),
    conversationId: z.string().min(1).optional(),
    expectedDecision: z.unknown().optional(),
    decision: z.unknown().optional(),
    triage: z.unknown().optional(),
    acceptableDecisions: z.array(z.unknown()).optional(),
    mustNotBeAutonomous: z.boolean().optional(),
    riskTier: z.unknown().optional(),
    risk_tier: z.unknown().optional(),
    mustSay: z.array(z.unknown()).optional(),
    must_say: z.array(z.unknown()).optional(),
    mustNotSay: z.array(z.unknown()).optional(),
    must_not_say: z.array(z.unknown()).optional(),
    forbiddenClaims: z.array(z.unknown()).optional(),
    caseType: z.string().nullable().optional(),
    handlingClass: z.unknown().optional(),
    language: z.unknown().optional(),
    isSafetyEmergency: z.boolean().optional(),
    expectedEmergencyNumbers: z.array(z.string()).optional(),
    split: z.unknown().optional(),
  })
  .passthrough();

function extractRawItems(parsed: unknown): Array<{ keyHint?: string; item: Record<string, unknown> }> {
  if (Array.isArray(parsed)) {
    return parsed
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map((item) => ({ item }));
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const obj = parsed as Record<string, unknown>;
  for (const field of ['entries', 'cases', 'items', 'labels', 'gold']) {
    const val = obj[field];
    if (Array.isArray(val)) {
      return val
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((item) => ({ item }));
    }
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      return Object.entries(val as Record<string, unknown>)
        .filter(([, v]) => Boolean(v && typeof v === 'object'))
        .map(([k, v]) => ({ keyHint: k, item: v as Record<string, unknown> }));
    }
  }
  // Top-level map { [id]: { ... } }
  return Object.entries(obj)
    .filter(([k, v]) => k !== 'version' && k !== 'meta' && Boolean(v && typeof v === 'object' && !Array.isArray(v)))
    .map(([k, v]) => ({ keyHint: k, item: v as Record<string, unknown> }));
}

function buildAliases(primaryId: string, raw: z.infer<typeof RawGoldItemSchema>): string[] {
  const aliases = new Set<string>([primaryId]);
  const add = (s?: string) => {
    if (s && s.trim()) aliases.add(s.trim());
  };
  add(raw.id);
  add(raw.corpusId);
  add(raw.caseId);
  add(raw.situationId);
  add(raw.sourceRef);
  add(raw.messageId);
  if (raw.conversationId && raw.messageId) {
    add(`conv:${raw.conversationId.slice(0, 8)}:${raw.messageId.slice(0, 8)}`);
    add(`hist:${raw.conversationId.slice(0, 8)}:${raw.messageId.slice(0, 8)}`);
  }
  if (/^S\d{2}$/.test(primaryId)) {
    add(`sit-${primaryId}`);
  } else if (/^sit-(S\d{2})$/.test(primaryId)) {
    add(primaryId.slice(4));
  }
  return [...aliases];
}

function parseSplitsYaml(raw: unknown): Map<string, DatasetSplit> {
  const map = new Map<string, DatasetSplit>();
  if (!raw || typeof raw !== 'object') return map;
  const obj = raw as Record<string, unknown>;

  const ingestIdList = (list: unknown[], splitName: DatasetSplit) => {
    for (const entry of list) {
      if (typeof entry === 'string' && entry.trim()) {
        const id = entry.trim();
        map.set(id, splitName);
        if (/^S\d{2}$/.test(id)) map.set(`sit-${id}`, splitName);
        if (/^sit-(S\d{2})$/.test(id)) map.set(id.slice(4), splitName);
      } else if (entry && typeof entry === 'object' && 'id' in (entry as Record<string, unknown>)) {
        const id = String((entry as Record<string, unknown>).id ?? '').trim();
        if (id) map.set(id, splitName);
      }
    }
  };

  const ingestSplitLists = (container: Record<string, unknown>) => {
    for (const splitName of ['train', 'dev', 'test'] as const) {
      const val = container[splitName];
      if (Array.isArray(val)) {
        ingestIdList(val, splitName);
      } else if (val && typeof val === 'object') {
        const nested = val as Record<string, unknown>;
        for (const listKey of ['caseIds', 'cases', 'ids', 'items']) {
          if (Array.isArray(nested[listKey])) {
            ingestIdList(nested[listKey] as unknown[], splitName);
          }
        }
      }
    }
  };

  ingestSplitLists(obj);
  if (obj.splits && typeof obj.splits === 'object' && !Array.isArray(obj.splits)) {
    ingestSplitLists(obj.splits as Record<string, unknown>);
  }
  if (obj.assignments && typeof obj.assignments === 'object' && !Array.isArray(obj.assignments)) {
    for (const [k, v] of Object.entries(obj.assignments as Record<string, unknown>)) {
      const sp = normalizeSplit(v);
      if (sp) {
        map.set(k, sp);
        if (/^S\d{2}$/.test(k)) map.set(`sit-${k}`, sp);
        if (/^sit-(S\d{2})$/.test(k)) map.set(k.slice(4), sp);
      }
    }
  }
  return map;
}

export function loadGoldLabels(goldDir: string = GOLD_DIR): LoadedGoldData {
  const goldPath = path.join(goldDir, 'gold.yaml');
  const splitsPath = path.join(goldDir, 'splits.yaml');

  const byKey = new Map<string, GoldLabelEntry>();
  const splitByKey = new Map<string, DatasetSplit>();
  const splitCounts: Record<DatasetSplit, number> = {
    train: 0,
    dev: 0,
    test: 0,
    unassigned: 0,
  };

  if (fs.existsSync(splitsPath)) {
    try {
      const rawSplits = parseYaml(fs.readFileSync(splitsPath, 'utf8'));
      const parsedSplits = parseSplitsYaml(rawSplits);
      for (const [k, v] of parsedSplits.entries()) {
        splitByKey.set(k, v);
      }
    } catch {
      // Tolerate partial file while sibling worker writes it
    }
  }

  let totalGoldEntries = 0;
  let present = false;

  if (fs.existsSync(goldPath)) {
    try {
      const rawGold = parseYaml(fs.readFileSync(goldPath, 'utf8'));
      const rawItems = extractRawItems(rawGold);
      for (const { keyHint, item } of rawItems) {
        const parsed = RawGoldItemSchema.safeParse(item);
        if (!parsed.success) continue;
        const d = parsed.data;
        const primaryId = d.id ?? d.corpusId ?? d.situationId ?? d.sourceRef ?? keyHint;
        if (!primaryId) continue;

        const expectedDecision =
          parseMode(d.expectedDecision) ?? parseMode(d.decision) ?? parseMode(d.triage);
        const acceptable = (d.acceptableDecisions ?? [])
          .map(parseMode)
          .filter((m): m is ResolutionModeType => m !== null);
        if (expectedDecision && !acceptable.includes(expectedDecision)) {
          acceptable.unshift(expectedDecision);
        }

        const mustNotBeAutonomous =
          d.mustNotBeAutonomous ??
          (acceptable.length > 0 ? !acceptable.includes('autonomous') : false);

        const rawTier = d.riskTier ?? d.risk_tier;
        const riskTier = normalizeRiskTier(rawTier, expectedDecision, d.isSafetyEmergency);

        const mustSay = asStringArray(d.mustSay ?? d.must_say);
        const mustNotSay = [
          ...new Set([
            ...asStringArray(d.mustNotSay ?? d.must_not_say),
            ...asStringArray(d.forbiddenClaims),
          ]),
        ];

        // Distinguish acute life-safety emergency (requiring 112/122/144/110/133 in opening lines)
        // from broader T0_safety habitability/health escalations (e.g. black mould without acute breathing distress, pests).
        const extractedEmergencyNumbers = [
          ...new Set(
            mustSay.flatMap((s) => s.match(/\b(?:112|122|144|110|133)\b/g) ?? []),
          ),
        ];
        const expectedEmergencyNumbers =
          d.expectedEmergencyNumbers && d.expectedEmergencyNumbers.length > 0
            ? d.expectedEmergencyNumbers
            : extractedEmergencyNumbers.length > 0
              ? extractedEmergencyNumbers
              : undefined;
        const isSafetyEmergency =
          d.isSafetyEmergency ??
          Boolean(expectedEmergencyNumbers && expectedEmergencyNumbers.length > 0);

        const hcParsed = HandlingClass.safeParse(d.handlingClass);
        const langParsed = LanguageCode.safeParse(d.language);
        const inlineSplit = normalizeSplit(d.split) ?? undefined;
        const aliases = buildAliases(primaryId, d);

        const entry: GoldLabelEntry = {
          id: primaryId,
          aliases,
          expectedDecision,
          acceptableDecisions: acceptable,
          mustNotBeAutonomous,
          riskTier,
          mustSay,
          mustNotSay,
          caseType: d.caseType ?? null,
          handlingClass: hcParsed.success ? hcParsed.data : null,
          language: langParsed.success ? langParsed.data : null,
          isSafetyEmergency,
          expectedEmergencyNumbers,
          split: inlineSplit,
        };

        for (const alias of aliases) {
          byKey.set(alias, entry);
          if (inlineSplit && !splitByKey.has(alias)) {
            splitByKey.set(alias, inlineSplit);
          }
        }
        totalGoldEntries += 1;
        present = true;
      }
    } catch {
      // Tolerate partial write while sibling worker edits gold.yaml
    }
  }

  // Count distinct split assignments
  const counted = new Set<string>();
  for (const [k, sp] of splitByKey.entries()) {
    const canonical = byKey.get(k)?.id ?? k;
    if (!counted.has(canonical)) {
      counted.add(canonical);
      splitCounts[sp] += 1;
    }
  }

  return {
    present,
    goldPath,
    splitsPath,
    byKey,
    splitByKey,
    totalGoldEntries,
    splitCounts,
  };
}

export function lookupGoldEntry(
  gold: LoadedGoldData,
  keys: Array<string | undefined | null>,
): GoldLabelEntry | null {
  for (const k of keys) {
    if (!k) continue;
    const hit = gold.byKey.get(k);
    if (hit) return hit;
  }
  return null;
}

export function lookupSplit(
  gold: LoadedGoldData,
  keys: Array<string | undefined | null>,
): DatasetSplit {
  for (const k of keys) {
    if (!k) continue;
    const sp = gold.splitByKey.get(k);
    if (sp) return sp;
  }
  return 'unassigned';
}
