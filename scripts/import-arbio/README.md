# Arbio Data Pack Importer (`@arbio/import-arbio`)

Deterministic, strictly typed workspace package (`scripts/import-arbio`) that validates the official Arbio track data pack (`arbio-bbh-2026`, pinned to commit `a7b2133`) and emits contract-validated `ArbioFixtures` (`@arbio/contracts`) plus a non-destructive data-quality report for the Supabase backend seed.

> **Partner data policy:** Raw data in `data/arbio/` and generated outputs in `scripts/import-arbio/out/` are **never committed** to the repository (`data/arbio/` is gitignored at the repo root, and `out/` is gitignored inside `scripts/import-arbio/.gitignore`).

## Prerequisites

- **Node.js 24** (`nvm use` from the repo root using `.nvmrc`)
- Workspace dependencies installed with `pnpm install` (and `@arbio/contracts` built)
- The official Arbio data pack at `<repo-root>/data/arbio` on commit `a7b2133` (or passed via `--source <dir>`)

## Usage

From the repository root:

```bash
nvm use
pnpm --filter @arbio/import-arbio run import
pnpm --filter @arbio/import-arbio build
pnpm --filter @arbio/import-arbio typecheck
pnpm --filter @arbio/import-arbio test
```

Or directly inside `scripts/import-arbio/`:

```bash
# Default paths (../../data/arbio -> ./out)
npx tsx src/cli.ts

# Override source and/or output directory
npx tsx src/cli.ts --source /path/to/arbio-bbh-2026 --out ./out
```

## Pinned Commit Verification

When `<source-dir>/.git` exists, the importer runs `git -C <source-dir> rev-parse HEAD` and fails loudly unless the resolved hash starts with `a7b2133`. If `.git` is absent (for example in an extracted archive), `source.commit` is recorded as `"unverified-no-git"`.

## Outputs (`scripts/import-arbio/out/`, gitignored)

### 1. `out/fixtures.json` (`ArbioFixtures` from `@arbio/contracts`)

Canonical, key-sorted, byte-deterministic JSON validated at runtime via `ArbioFixtures.parse()`:

- `source`: `{ repo, commit, snapshotAt, organisationId }`.
- `properties`: flat `PropertyNode[]` for `city`, `property`, and `building` layers with `externalRef` (source `resourceId`), `pmsId`, derived `parentPmsId`, inherited `city` / `country` / `fullAddress`, and redacted `operationalNotes`.
- `units`: `Unit[]` with `externalRef`, `pmsId`, derived `parentPmsId`, `listingRef`, `technical`, internal `wifi` (only disclosed to verified guests via backend tool), redacted `operationalNotes`, and resolved inherited `checkInSteps` combined across `property -> building -> unit` in order.
- `reservations`: `ImportedReservation[]` with `externalRef`, `unitExternalRef`, `totalPrice` and `totalPaid` converted to integer minor units (`Money.amountMinor` cents), guest composition, and notes.
- `people`: `StaffMember[]` (teams, employees, technicians, cleaners, owners, tools, systems) with `externalRef`, `parentExternalRef`, `languages`, `city`, `availability`, `contacts`, and `active`.
- `jobs`: `ServiceJob[]` (`cleaning_and_repairs`) with `externalRef`, `unitExternalRef`, `reservationExternalRef`, schedule, `assignees`, and redacted `notes`.
- **No `access_codes` / `smartLocks`** are exported in `fixtures.json`.

### 2. `out/quality.json`

Non-destructive data-quality audit across all 11 source files (never silently "fixes" source data):

- `counts`: exact counts across all source and emitted entities.
- `danglingReferences`: missing foreign keys, parent path mismatches, or unregistered person names (e.g. external contractor not in `people.json`).
- `duplicatedFactsWithConflicts`: cross-source contradictions (backup keybox code mismatch, rotating monthly door code superseded in unread email, outdated Wi-Fi/router knowledge, advertised amenities marked `out_of_order`, double bookings, complaint threshold/count mismatches, stale operational notes vs emails, guest contact mismatches, critically low smart lock battery).
- `knowledgeAudit`: heuristic audit flagging outdated, contradictory, time-bound, hardware-EOL, or internal-but-`aiEligible` knowledge entries.
- `redaction`: counts of distinct codes removed, `access_codes` omitted, step `defaultCode`s stripped, and prose replacements performed.

## Security & Redaction Guarantee

Lock PINs, building keypad codes, keybox codes, and KeyPoint pickup codes are **never exported in clear** anywhere in `fixtures.json` or `quality.json`:

- `smart_locks.accessCodes` are completely omitted from `fixtures.json`.
- `checkInSteps[].lock.defaultCode` is stripped; `CheckInStep.instructions` never contains raw codes.
- Every collected code (from `smart_locks.json`, `checkInSteps`, and contextual code mentions in prose) is replaced with `"[REDACTED_CODE]"` across all prose fields while preserving structured IDs, emails, phones, and zip codes.
