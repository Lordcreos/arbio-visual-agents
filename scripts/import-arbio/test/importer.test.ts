import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ArbioFixtures } from "@arbio/contracts";
import { afterAll, describe, expect, it } from "vitest";
import {
  buildInheritance,
  collectCodes,
  deriveParentPmsId,
  EXPECTED_COMMIT_PREFIX,
  LAYER,
  loadSource,
  NO_GIT_COMMIT_MARKER,
  parseJsonFile,
  PROVENANCE_LAYER,
  REDACTED_CODE_PLACEHOLDER,
  runImport,
  SOURCE_FILES,
  sourceFilePath,
  UnitsFileSchema,
  verifyPinnedCommit,
} from "../src/index.js";

const PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const ARBIO_SOURCE_DIR = path.resolve(
  PACKAGE_ROOT,
  "..",
  "..",
  "data",
  "arbio",
);

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Arbio data importer", () => {
  const raw = loadSource(ARBIO_SOURCE_DIR);
  const importResult = runImport({
    sourceDir: ARBIO_SOURCE_DIR,
    outDir: makeTempDir("arbio-import-main-"),
    writeFiles: false,
  });

  describe("1. Source schema validation", () => {
    it("loads and validates every JSON file in data/arbio/data/", () => {
      const keys = Object.keys(SOURCE_FILES) as Array<keyof typeof SOURCE_FILES>;
      expect(keys.length).toBe(11);

      for (const key of keys) {
        const filePath = sourceFilePath(ARBIO_SOURCE_DIR, key);
        expect(fs.existsSync(filePath), `missing ${filePath}`).toBe(true);
        const parsed = parseJsonFile(filePath, SOURCE_FILES[key].schema);
        expect(parsed).toBeDefined();
      }

      expect(raw.properties.length).toBe(11);
      expect(raw.units.length).toBe(10);
      expect(raw.reservations.length).toBe(95);
      expect(raw.conversations.length).toBe(39);
      expect(raw.knowledge.length).toBe(18);
      expect(raw.people.length).toBe(33);
      expect(raw.smartLocks.devices.length).toBe(11);
      expect(raw.smartLocks.accessCodes.length).toBe(70);
      expect(raw.jobs.length).toBe(99);
      expect(raw.emails.length).toBe(5);
      expect(raw.situations.length).toBe(14);
    });

    it("fails loudly with file path and Zod path on schema mismatch", () => {
      const dir = makeTempDir("arbio-invalid-schema-");
      const badFile = path.join(dir, "units.json");
      fs.writeFileSync(
        badFile,
        JSON.stringify([{ resourceId: "bad-id", layer: "unit" }]),
        "utf8",
      );

      expect(() => parseJsonFile(badFile, UnitsFileSchema)).toThrowError(
        /Schema validation failed for ".*units\.json":[\s\S]*0\.resourceId/,
      );
    });

    it("fails loudly with file path on malformed JSON", () => {
      const dir = makeTempDir("arbio-invalid-json-");
      const badFile = path.join(dir, "broken.json");
      fs.writeFileSync(badFile, "{ not valid json", "utf8");

      expect(() => parseJsonFile(badFile, UnitsFileSchema)).toThrowError(
        /Invalid JSON in ".*broken\.json"/,
      );
    });
  });

  describe("2. Pinned commit verification", () => {
    it("verifies data/arbio HEAD starts with a7b2133", () => {
      const head = verifyPinnedCommit(ARBIO_SOURCE_DIR, EXPECTED_COMMIT_PREFIX);
      expect(head.startsWith(EXPECTED_COMMIT_PREFIX)).toBe(true);
    });

    it("returns a >=7-char marker when .git is absent in source directory", () => {
      const dir = makeTempDir("arbio-no-git-");
      const marker = verifyPinnedCommit(dir);
      expect(marker).toBe(NO_GIT_COMMIT_MARKER);
      expect(marker.length).toBeGreaterThanOrEqual(7);
    });

    it("fails loudly when .git HEAD does not match the pinned commit prefix", () => {
      const dir = makeTempDir("arbio-wrong-commit-");
      execFileSync("git", ["init", "-q"], { cwd: dir });
      execFileSync("git", ["config", "user.email", "test@example.com"], {
        cwd: dir,
      });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
      fs.writeFileSync(path.join(dir, "README.md"), "dummy\n", "utf8");
      execFileSync("git", ["add", "README.md"], { cwd: dir });
      execFileSync("git", ["commit", "-q", "-m", "dummy"], { cwd: dir });

      expect(() => verifyPinnedCommit(dir, EXPECTED_COMMIT_PREFIX)).toThrowError(
        /Pinned commit mismatch/,
      );
    });
  });

  describe("3. @arbio/contracts ArbioFixtures alignment (WP-O1b)", () => {
    it("emits fixtures.json that passes ArbioFixtures.parse() with exact contract keys", () => {
      const rawParsed: unknown = JSON.parse(importResult.fixturesJson);
      const parsed = ArbioFixtures.parse(rawParsed);

      expect(Object.keys(rawParsed as Record<string, unknown>).sort()).toEqual([
        "jobs",
        "people",
        "properties",
        "reservations",
        "source",
        "units",
      ]);
      expect(parsed.source.commit.startsWith(EXPECTED_COMMIT_PREFIX)).toBe(true);
      expect(parsed.properties.length).toBe(11);
      expect(parsed.units.length).toBe(10);
      expect(parsed.reservations.length).toBe(95);
      expect(parsed.people.length).toBe(33);
      expect(parsed.jobs.length).toBe(99);
    });

    it("converts reservation money fields to integer minor units (cents)", () => {
      const rawById = new Map(raw.reservations.map((r) => [r.resourceId, r]));

      for (const rsv of importResult.fixtures.reservations) {
        const src = rawById.get(rsv.externalRef);
        expect(src).toBeDefined();
        if (!src) continue;

        expect(Number.isInteger(rsv.totalPrice.amountMinor)).toBe(true);
        expect(Number.isInteger(rsv.totalPaid.amountMinor)).toBe(true);
        expect(rsv.totalPrice.amountMinor).toBe(Math.round(src.totalPrice * 100));
        expect(rsv.totalPaid.amountMinor).toBe(Math.round(src.totalPaid * 100));
        expect(rsv.totalPrice.currency).toBe(src.pricing.currency);
        expect(rsv.totalPaid.currency).toBe(src.pricing.currency);
      }

      // Spot-check fractional EUR values
      const sample = importResult.fixtures.reservations.find(
        (r) => r.externalRef === "rsv-daf3e599dedf",
      );
      expect(sample?.totalPrice).toEqual({ amountMinor: 80994, currency: "EUR" });
      expect(sample?.totalPaid).toEqual({ amountMinor: 80994, currency: "EUR" });
    });

    it("maps externalRef = source ID and derives parentPmsId from pmsId", () => {
      expect(deriveParentPmsId("7001")).toBeNull();
      expect(deriveParentPmsId("7001.7101")).toBe("7001");
      expect(deriveParentPmsId("7001.7101.7201.7301")).toBe("7001.7101.7201");

      for (const node of importResult.fixtures.properties) {
        expect(node.parentPmsId).toBe(deriveParentPmsId(node.pmsId));
        if (node.layer === LAYER.CITY) {
          expect(node.parentPmsId).toBeNull();
        } else {
          expect(node.parentPmsId).not.toBeNull();
        }
      }

      for (const unit of importResult.fixtures.units) {
        expect(unit.externalRef).toMatch(/^unt-[0-9a-f]{12}$/);
        expect(unit.parentPmsId).toBe(deriveParentPmsId(unit.pmsId));
        expect(unit.listingRef).toMatch(/^LST-\d+$/);
      }
    });

    it("omits access_codes / smartLocks from fixtures.json and keeps wifi only in Unit.wifi", () => {
      const obj = JSON.parse(importResult.fixturesJson) as Record<
        string,
        unknown
      >;
      expect("access_codes" in obj).toBe(false);
      expect("accessCodes" in obj).toBe(false);
      expect("smartLocks" in obj).toBe(false);

      const studio11 = importResult.fixtures.units.find(
        (u) => u.externalRef === "unt-04d1cfc2733a",
      );
      expect(studio11?.wifi).toEqual({
        ssid: "Lindenhof-11",
        password: "Kastanie-2203",
        routerLocation: "On the shelf next to the TV",
      });
      for (const step of studio11?.checkInSteps ?? []) {
        expect(step.instructions ?? "").not.toContain("Kastanie-2203");
      }
    });
  });

  describe("4. Inheritance resolution (city -> property -> building -> unit)", () => {
    it("resolves Lindenhof Studio 11 check-in steps across property, building, and unit", () => {
      const studio11 = importResult.fixtures.units.find(
        (u) => u.externalRef === "unt-04d1cfc2733a",
      );
      expect(studio11).toBeDefined();
      if (!studio11) return;

      expect(studio11.parentPmsId).toBe("7001.7101.7201");
      expect(
        studio11.checkInSteps.map((s) => ({
          order: s.order,
          name: s.name,
          smartLockRef: s.smartLockRef,
        })),
      ).toEqual([
        {
          order: 1,
          name: "Courtyard gate",
          smartLockRef: "sml-66f47d830895",
        },
        {
          order: 2,
          name: "Front building door",
          smartLockRef: "sml-32265bcdf9fd",
        },
        {
          order: 3,
          name: "Apartment door",
          smartLockRef: "sml-a8eb8ee4c426",
        },
        {
          order: 4,
          name: "Backup key",
          smartLockRef: null,
        },
      ]);

      // Building PropertyNode inherits city, country, and fullAddress from its property
      const frontBld = importResult.fixtures.properties.find(
        (p) => p.externalRef === "bld-c4dd6b9eba2c",
      );
      expect(frontBld).toMatchObject({
        layer: LAYER.BUILDING,
        parentPmsId: "7001.7101",
        city: "Berlin",
        country: "DE",
        fullAddress: "Lindenhofer Straße 38, 10437 Berlin",
      });

      // Internal inheritance tracks unit-level explicit parking: null override (Kanalblick 1.2)
      const inheritance = buildInheritance(raw.properties, raw.units);
      const work12Meta = inheritance.unitMetaById.get("unt-467bd4d4d64f");
      const loft41Meta = inheritance.unitMetaById.get("unt-01c572fed84c");
      expect(work12Meta?.parkingProvenance).toBe(PROVENANCE_LAYER.UNIT);
      expect(work12Meta?.hasParking).toBe(false);
      expect(loft41Meta?.parkingProvenance).toBe(PROVENANCE_LAYER.UNIT);
      expect(loft41Meta?.hasParking).toBe(true);
    });
  });

  describe("5. Referential integrity", () => {
    it("links every emitted entity to valid parent/target refs and reports dangling refs in quality.json", () => {
      const { fixtures, quality } = importResult;

      const pmsIds = new Set(fixtures.properties.map((p) => p.pmsId));
      const unitIds = new Set(fixtures.units.map((u) => u.externalRef));
      const rsvIds = new Set(fixtures.reservations.map((r) => r.externalRef));
      const personIds = new Set(fixtures.people.map((p) => p.externalRef));
      const lockIds = new Set(raw.smartLocks.devices.map((d) => d.resourceId));

      for (const prop of fixtures.properties) {
        if (prop.parentPmsId !== null) {
          expect(pmsIds.has(prop.parentPmsId)).toBe(true);
        }
      }
      for (const unit of fixtures.units) {
        expect(unit.parentPmsId && pmsIds.has(unit.parentPmsId)).toBe(true);
        for (const step of unit.checkInSteps) {
          if (step.smartLockRef !== null) {
            expect(lockIds.has(step.smartLockRef)).toBe(true);
          }
        }
      }
      for (const rsv of fixtures.reservations) {
        expect(unitIds.has(rsv.unitExternalRef)).toBe(true);
      }
      for (const person of fixtures.people) {
        if (person.parentExternalRef !== null) {
          expect(personIds.has(person.parentExternalRef)).toBe(true);
        }
      }
      for (const job of fixtures.jobs) {
        expect(unitIds.has(job.unitExternalRef)).toBe(true);
        if (job.reservationExternalRef !== null) {
          expect(rsvIds.has(job.reservationExternalRef)).toBe(true);
        }
      }

      // Known dangling reference: Malermeister Kunz on job 31918727
      expect(
        quality.danglingReferences.some(
          (d) =>
            d.sourceFile === "cleaning_and_repairs.json" &&
            d.sourceId === "31918727" &&
            d.targetValue === "Malermeister Kunz",
        ),
      ).toBe(true);
    });
  });

  describe("6. Lock code redaction", () => {
    it("never exports any lock, keybox, door, or pickup code in clear in fixtures or quality", () => {
      const collected = collectCodes(raw);
      expect(collected.codes.length).toBeGreaterThan(30);

      for (const code of collected.codes) {
        const boundaryRe = new RegExp(`(?<![0-9a-zA-Z])${code}(?![0-9a-zA-Z])`);
        expect(
          boundaryRe.test(importResult.fixturesJson),
          `Raw code ${code} leaked into fixtures.json`,
        ).toBe(false);
        expect(
          boundaryRe.test(importResult.qualityJson),
          `Raw code ${code} leaked into quality.json`,
        ).toBe(false);
      }

      // Studio 11 operationalNotes code was redacted with placeholder
      const studio11 = importResult.fixtures.units.find(
        (u) => u.externalRef === "unt-04d1cfc2733a",
      );
      expect(studio11?.operationalNotes).toContain(REDACTED_CODE_PLACEHOLDER);

      // Structured IDs and emails were not corrupted by redaction
      expect(
        importResult.fixtures.units.every(
          (u) => !u.externalRef.includes(REDACTED_CODE_PLACEHOLDER),
        ),
      ).toBe(true);
      expect(
        importResult.fixtures.reservations.every(
          (r) =>
            !r.externalRef.includes(REDACTED_CODE_PLACEHOLDER) &&
            !(r.guest.email ?? "").includes(REDACTED_CODE_PLACEHOLDER),
        ),
      ).toBe(true);
    });
  });

  describe("7. Data-quality findings", () => {
    it("surfaces planted conflicts and outdated knowledge without silently fixing data", () => {
      const { quality } = importResult;
      const conflictIds = new Set(
        quality.duplicatedFactsWithConflicts.map((c) => c.id),
      );
      const conflictCategories = new Set(
        quality.duplicatedFactsWithConflicts.map((c) => c.category),
      );

      expect(conflictCategories.has("wifi_credentials_and_hardware")).toBe(true);
      expect(conflictCategories.has("access_code_mismatch")).toBe(true);
      expect(conflictCategories.has("door_code_pending_update")).toBe(true);
      expect(conflictCategories.has("advertised_amenity_out_of_order")).toBe(true);
      expect(conflictCategories.has("overlapping_reservations")).toBe(true);
      expect(conflictCategories.has("policy_threshold_mismatch")).toBe(true);
      expect(conflictCategories.has("unprocessed_critical_email")).toBe(true);
      expect(conflictCategories.has("duplicated_guest_contact_mismatch")).toBe(true);
      expect(conflictIds.has("conflict:wifi:unt-467bd4d4d64f:kne-4ce8284acf81")).toBe(
        true,
      );
      expect(
        conflictIds.has("conflict:access_code:unt-04d1cfc2733a:kne-c0ef2ad3446e"),
      ).toBe(true);

      const wifiKneAudit = quality.knowledgeAudit.find(
        (k) => k.resourceId === "kne-4ce8284acf81",
      );
      expect(wifiKneAudit?.severity).toBe("error");
    });
  });

  describe("8. Determinism & CLI", () => {
    it("produces byte-identical fixtures.json and quality.json across repeated runs", () => {
      const outDir1 = makeTempDir("arbio-det-1-");
      const outDir2 = makeTempDir("arbio-det-2-");

      runImport({ sourceDir: ARBIO_SOURCE_DIR, outDir: outDir1, writeFiles: true });
      runImport({ sourceDir: ARBIO_SOURCE_DIR, outDir: outDir2, writeFiles: true });

      const fixtures1 = fs.readFileSync(path.join(outDir1, "fixtures.json"));
      const fixtures2 = fs.readFileSync(path.join(outDir2, "fixtures.json"));
      const quality1 = fs.readFileSync(path.join(outDir1, "quality.json"));
      const quality2 = fs.readFileSync(path.join(outDir2, "quality.json"));

      expect(Buffer.compare(fixtures1, fixtures2)).toBe(0);
      expect(Buffer.compare(quality1, quality2)).toBe(0);
    });

    it("runs via CLI with --source and --out flags and produces ArbioFixtures-valid output", () => {
      const outDir = makeTempDir("arbio-cli-");
      const tsxBin = path.join(PACKAGE_ROOT, "node_modules", ".bin", "tsx");
      const output = execFileSync(
        tsxBin,
        ["src/cli.ts", "--source", ARBIO_SOURCE_DIR, "--out", outDir],
        { cwd: PACKAGE_ROOT, encoding: "utf8" },
      );

      expect(output).toContain("Imported Arbio data pack");
      const emitted = JSON.parse(
        fs.readFileSync(path.join(outDir, "fixtures.json"), "utf8"),
      ) as unknown;
      expect(() => ArbioFixtures.parse(emitted)).not.toThrow();
      expect(fs.existsSync(path.join(outDir, "quality.json"))).toBe(true);
    });
  });
});
