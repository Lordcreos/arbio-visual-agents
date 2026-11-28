import path from "node:path";
import { fileURLToPath } from "node:url";
import { runImport } from "./index.js";

const PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const DEFAULT_SOURCE_DIR = path.resolve(PACKAGE_ROOT, "..", "..", "data", "arbio");
const DEFAULT_OUT_DIR = path.join(PACKAGE_ROOT, "out");

interface CliArgs {
  sourceDir: string;
  outDir: string;
  help: boolean;
}

function parseArgs(argv: readonly string[]): CliArgs {
  let sourceDir = DEFAULT_SOURCE_DIR;
  let outDir = DEFAULT_OUT_DIR;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--source") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("Missing value for --source <dir>.");
      }
      sourceDir = path.resolve(next);
      i += 1;
    } else if (arg?.startsWith("--source=")) {
      const value = arg.slice("--source=".length);
      if (!value) {
        throw new Error("Missing value for --source=<dir>.");
      }
      sourceDir = path.resolve(value);
    } else if (arg === "--out") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("Missing value for --out <dir>.");
      }
      outDir = path.resolve(next);
      i += 1;
    } else if (arg?.startsWith("--out=")) {
      const value = arg.slice("--out=".length);
      if (!value) {
        throw new Error("Missing value for --out=<dir>.");
      }
      outDir = path.resolve(value);
    } else {
      throw new Error(`Unknown argument: "${arg ?? ""}". Use --help for usage.`);
    }
  }

  return { sourceDir, outDir, help };
}

function printHelp(): void {
  process.stdout.write(
    [
      "Usage: npx tsx src/cli.ts [--source <dir>] [--out <dir>]",
      "",
      "Options:",
      `  --source <dir>  Path to the Arbio data pack root (default: ${DEFAULT_SOURCE_DIR})`,
      `  --out <dir>     Output directory for fixtures.json and quality.json (default: ${DEFAULT_OUT_DIR})`,
      "  -h, --help      Show this help message",
      "",
    ].join("\n"),
  );
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const result = runImport({
    sourceDir: args.sourceDir,
    outDir: args.outDir,
    writeFiles: true,
  });

  const {
    counts,
    danglingReferences,
    duplicatedFactsWithConflicts,
    knowledgeAudit,
    redaction,
  } = result.quality;

  process.stdout.write(
    [
      `Imported Arbio data pack (commit: ${result.fixtures.source.commit})`,
      `  fixtures: ${result.fixturesPath} (validated with @arbio/contracts ArbioFixtures)`,
      `  quality:  ${result.qualityPath}`,
      `  emitted:  ${result.fixtures.properties.length} property nodes (${counts.cities} cities, ${counts.properties} properties, ${counts.buildings} buildings), ${counts.units} units, ${counts.reservations} reservations, ${counts.people} people, ${counts.jobs} jobs`,
      `  audited:  ${counts.guests} unique guests, ${counts.conversations} conversations (${counts.messages} messages), ${counts.emails} emails, ${counts.smartLockDevices} locks, ${counts.knowledgeEntries} knowledge, ${counts.situations} situations (${counts.situationEvents} events)`,
      `  redacted: ${redaction.distinctCodes} distinct codes (${redaction.accessCodesOmitted} access_codes omitted, ${redaction.stepDefaultCodesRedacted} step default codes stripped, ${redaction.replacements} prose replacements)`,
      `  quality:  ${danglingReferences.length} dangling refs, ${duplicatedFactsWithConflicts.length} conflicts, ${knowledgeAudit.length} audited knowledge entries`,
      "",
    ].join("\n"),
  );
}

try {
  main();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`import-arbio failed: ${message}\n`);
  process.exit(1);
}
