import fs from "node:fs";
import path from "node:path";
import { toCanonicalJson } from "./canonical-json.js";
import { EXPECTED_COMMIT_PREFIX, verifyPinnedCommit } from "./git-check.js";
import { loadSource } from "./load.js";
import { normalizeSource, type NormalizationOutput } from "./normalize.js";

export interface ImportOptions {
  sourceDir: string;
  outDir: string;
  expectedCommitPrefix?: string;
  writeFiles?: boolean;
}

export interface ImportResult extends NormalizationOutput {
  fixturesPath: string;
  qualityPath: string;
  fixturesJson: string;
  qualityJson: string;
}

/**
 * Full deterministic import pipeline:
 * 1. Verify pinned git commit when `<sourceDir>/.git` exists
 * 2. Load and Zod-validate every source JSON file
 * 3. Normalize entities into `@arbio/contracts` `ArbioFixtures`, resolve inheritance,
 *    redact lock codes, omit `access_codes`, and audit quality
 * 4. Emit canonical byte-identical `fixtures.json` and `quality.json`
 */
export function runImport(options: ImportOptions): ImportResult {
  const sourceDir = path.resolve(options.sourceDir);
  const outDir = path.resolve(options.outDir);
  const expectedPrefix = options.expectedCommitPrefix ?? EXPECTED_COMMIT_PREFIX;
  const writeFiles = options.writeFiles ?? true;

  const sourceCommit = verifyPinnedCommit(sourceDir, expectedPrefix);
  const raw = loadSource(sourceDir);
  const { fixtures, quality } = normalizeSource(raw, sourceCommit);

  const fixturesJson = toCanonicalJson(fixtures);
  const qualityJson = toCanonicalJson(quality);
  const fixturesPath = path.join(outDir, "fixtures.json");
  const qualityPath = path.join(outDir, "quality.json");

  if (writeFiles) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(fixturesPath, fixturesJson, "utf8");
    fs.writeFileSync(qualityPath, qualityJson, "utf8");
  }

  return {
    fixtures,
    quality,
    fixturesPath,
    qualityPath,
    fixturesJson,
    qualityJson,
  };
}

export { toCanonicalJson, canonicalize } from "./canonical-json.js";
export {
  ARBIO_SOURCE_REPO,
  EXPECTED_COMMIT_PREFIX,
  NO_GIT_COMMIT_MARKER,
  verifyPinnedCommit,
} from "./git-check.js";
export { loadSource, SOURCE_FILES, sourceFilePath, type RawSource } from "./load.js";
export {
  normalizeSource,
  toMoneyMinor,
  type NormalizationOutput,
} from "./normalize.js";
export {
  buildInheritance,
  deriveParentPmsId,
  type InheritanceResult,
  type ResolvedUnitAuditMeta,
} from "./inheritance.js";
export {
  analyzeQuality,
  assembleQualityReport,
  QUALITY_GENERATOR,
  type QualityFindings,
} from "./quality.js";
export {
  collectCodes,
  createRedactor,
  redactDeep,
  codesInText,
  NON_PROSE_KEYS,
  type CollectedCodes,
  type Redactor,
} from "./redact.js";
export * from "./schemas.js";
export * from "./types.js";
