import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

export type ExternalDatasetId =
  | 'bitext_hospitality'
  | 'inside_airbnb_berlin'
  | 'inside_airbnb_vienna'
  | 'clinc_oos'
  | 'inside_airbnb_lyon'
  | 'inside_airbnb_valencia'
  | 'inside_airbnb_bologna'
  | 'inside_airbnb_berlin_listings'
  | 'inside_airbnb_vienna_listings';

export interface ExternalDatasetSource {
  id: ExternalDatasetId;
  displayName: string;
  url: string;
  filename: string;
  licenseId: string;
  licenseUrl: string;
  attribution: string;
  /** Pinned SHA-256 hex digest verified against the upstream release. Null if unpinned. */
  expectedSha256: string | null;
  /** Notes on privacy and redistribution terms. */
  privacyNotes: string;
}

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const EXTERNAL_DIR = THIS_DIR;
export const EXTERNAL_CACHE_DIR = path.join(THIS_DIR, 'cache');
export const EXTERNAL_MANIFEST_PATH = path.join(EXTERNAL_CACHE_DIR, 'manifest.json');

/**
 * Official, verified, commercial-compatible upstream dataset sources.
 * Never commit downloaded files under cache/ (ignored by .gitignore).
 */
export const DATASET_SOURCES: readonly ExternalDatasetSource[] = [
  {
    id: 'bitext_hospitality',
    displayName: 'Bitext Hospitality LLM Chatbot Training Dataset',
    url: 'https://huggingface.co/datasets/bitext/Bitext-hospitality-llm-chatbot-training-dataset/resolve/main/bitext-hospitality-llm-chatbot-training-dataset.csv',
    filename: 'bitext-hospitality.csv',
    licenseId: 'CDLA-Sharing-1.0',
    licenseUrl: 'https://cdla.dev/sharing-1-0/',
    attribution:
      'Bitext Innovations — Bitext Hospitality LLM Chatbot Training Dataset (https://huggingface.co/datasets/bitext/Bitext-hospitality-llm-chatbot-training-dataset), licensed under CDLA-Sharing-1.0.',
    expectedSha256: '358bea7f46456539b31b40f0e3d43bbcf3210e70d6ccff798af70771fa3b15d5',
    privacyNotes:
      'Synthetic/templated customer instructions with placeholders; no personal data. Do not redistribute modified dataset derivatives without retaining CDLA-Sharing-1.0.',
  },
  {
    id: 'inside_airbnb_berlin',
    displayName: 'Inside Airbnb — Berlin Detailed Reviews (2026-09-19)',
    url: 'https://data.insideairbnb.com/germany/be/berlin/2026-09-19/data/reviews.csv.gz',
    filename: 'inside-airbnb-berlin-reviews.csv.gz',
    licenseId: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution:
      'Source: Inside Airbnb (https://insideairbnb.com/get-the-data/), Berlin snapshot 2026-09-19, licensed under CC BY 4.0.',
    expectedSha256: 'a278856799b3b5a48d71c3ae08d25637e034acee4daea19856677d8f17c28162',
    privacyNotes:
      'Contains public review comments plus reviewer_id/reviewer_name columns. sample.ts drops reviewer_id/reviewer_name immediately and redacts emails, phones, and URLs. Keep strictly in gitignored local cache.',
  },
  {
    id: 'inside_airbnb_vienna',
    displayName: 'Inside Airbnb — Vienna Detailed Reviews (2026-09-17)',
    url: 'https://data.insideairbnb.com/austria/vienna/vienna/2026-09-17/data/reviews.csv.gz',
    filename: 'inside-airbnb-vienna-reviews.csv.gz',
    licenseId: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution:
      'Source: Inside Airbnb (https://insideairbnb.com/get-the-data/), Vienna snapshot 2026-09-17, licensed under CC BY 4.0.',
    expectedSha256: '3dff34dd18e9e9511fa8970439d6a3ce204242a281b9bb61c90e75badee3e43d',
    privacyNotes:
      'Contains public review comments plus reviewer_id/reviewer_name columns. sample.ts drops reviewer_id/reviewer_name immediately and redacts emails, phones, and URLs. Keep strictly in gitignored local cache.',
  },
  {
    id: 'clinc_oos',
    displayName: 'CLINC150 / OOS-Eval (data_full.json)',
    url: 'https://raw.githubusercontent.com/clinc/oos-eval/master/data/data_full.json',
    filename: 'clinc-oos-data-full.json',
    licenseId: 'CC-BY-3.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
    attribution:
      'Larson et al. (EMNLP 2019), CLINC OOS-Eval (https://github.com/clinc/oos-eval), licensed under CC BY 3.0.',
    expectedSha256: '36923c3705a59e08fe9c3883d8bc2dd966ef93e22cb78ac41171782a698d56e0',
    privacyNotes: 'Crowdsourced synthetic assistant queries; no personal data.',
  },
  {
    id: 'inside_airbnb_lyon',
    displayName: 'Inside Airbnb — Lyon Detailed Reviews (2026-09-17)',
    url: 'https://data.insideairbnb.com/france/auvergne-rhone-alpes/lyon/2026-09-17/data/reviews.csv.gz',
    filename: 'inside-airbnb-lyon-reviews.csv.gz',
    licenseId: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution:
      'Source: Inside Airbnb (https://insideairbnb.com/get-the-data/), Lyon snapshot 2026-09-17, licensed under CC BY 4.0.',
    expectedSha256: '10aec27a7166caf7f13593ba0abe4b93c8f112e8c763450e871d337887a3d5ba',
    privacyNotes:
      'Contains public review comments plus reviewer_id/reviewer_name columns. sample.ts drops reviewer_id/reviewer_name immediately and redacts emails, phones, and URLs. Keep strictly in gitignored local cache.',
  },
  {
    id: 'inside_airbnb_valencia',
    displayName: 'Inside Airbnb — Valencia Detailed Reviews (2026-09-20)',
    url: 'https://data.insideairbnb.com/spain/vc/valencia/2026-09-20/data/reviews.csv.gz',
    filename: 'inside-airbnb-valencia-reviews.csv.gz',
    licenseId: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution:
      'Source: Inside Airbnb (https://insideairbnb.com/get-the-data/), Valencia snapshot 2026-09-20, licensed under CC BY 4.0.',
    expectedSha256: '4edb2cb9be23a2de7d10b54a3e0a5f4dd13af71fec07a59b814b5a275b0c9bac',
    privacyNotes:
      'Contains public review comments plus reviewer_id/reviewer_name columns. sample.ts drops reviewer_id/reviewer_name immediately and redacts emails, phones, and URLs. Keep strictly in gitignored local cache.',
  },
  {
    id: 'inside_airbnb_bologna',
    displayName: 'Inside Airbnb — Bologna Detailed Reviews (2026-09-19)',
    url: 'https://data.insideairbnb.com/italy/emilia-romagna/bologna/2026-09-19/data/reviews.csv.gz',
    filename: 'inside-airbnb-bologna-reviews.csv.gz',
    licenseId: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution:
      'Source: Inside Airbnb (https://insideairbnb.com/get-the-data/), Bologna snapshot 2026-09-19, licensed under CC BY 4.0.',
    expectedSha256: '304f924008563d90642ad2ccc43bdae4cbff83d52474ffed82ec78b8208e3176',
    privacyNotes:
      'Contains public review comments plus reviewer_id/reviewer_name columns. sample.ts drops reviewer_id/reviewer_name immediately and redacts emails, phones, and URLs. Keep strictly in gitignored local cache.',
  },
  {
    id: 'inside_airbnb_berlin_listings',
    displayName: 'Inside Airbnb — Berlin Detailed Listings (2026-09-19)',
    url: 'https://data.insideairbnb.com/germany/be/berlin/2026-09-19/data/listings.csv.gz',
    filename: 'inside-airbnb-berlin-listings.csv.gz',
    licenseId: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution:
      'Source: Inside Airbnb (https://insideairbnb.com/get-the-data/), Berlin listings snapshot 2026-09-19, licensed under CC BY 4.0.',
    expectedSha256: '657ea25841a3f9a5be45dd1db011804f8b29dd7e4d8143b961f4704ee6bf7673',
    privacyNotes:
      'Contains public listing fields plus host_id/host_name/host_about. sample.ts reads only non-PII operational fields (id, amenities, accommodates, minimum_nights, room_type, property_type, neighbourhood_cleansed) and drops all host fields immediately.',
  },
  {
    id: 'inside_airbnb_vienna_listings',
    displayName: 'Inside Airbnb — Vienna Detailed Listings (2026-09-17)',
    url: 'https://data.insideairbnb.com/austria/vienna/vienna/2026-09-17/data/listings.csv.gz',
    filename: 'inside-airbnb-vienna-listings.csv.gz',
    licenseId: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution:
      'Source: Inside Airbnb (https://insideairbnb.com/get-the-data/), Vienna listings snapshot 2026-09-17, licensed under CC BY 4.0.',
    expectedSha256: 'f22fca5edc74cac6f0ca3ea4b2a6c81723a1c65fad57f0fdf32c524aa5846f10',
    privacyNotes:
      'Contains public listing fields plus host_id/host_name/host_about. sample.ts reads only non-PII operational fields (id, amenities, accommodates, minimum_nights, room_type, property_type, neighbourhood_cleansed) and drops all host fields immediately.',
  },
];

export interface CachedDatasetRecord {
  id: ExternalDatasetId;
  displayName: string;
  url: string;
  localPath: string;
  licenseId: string;
  licenseUrl: string;
  attribution: string;
  bytes: number;
  sha256: string;
  checksumPinned: boolean;
  verifiedAt: string;
}

export interface CacheManifest {
  generatedAt: string;
  datasets: Record<string, CachedDatasetRecord>;
}

export async function computeFileSha256(filePath: string): Promise<{ sha256: string; bytes: number }> {
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    hash.update(buf);
    bytes += buf.length;
  }
  return { sha256: hash.digest('hex'), bytes };
}

export function getCachedFilePath(id: ExternalDatasetId, cacheDir: string = EXTERNAL_CACHE_DIR): string {
  const src = DATASET_SOURCES.find((s) => s.id === id);
  if (!src) {
    throw new Error(`Unknown external dataset id: ${id}`);
  }
  return path.join(cacheDir, src.filename);
}

export interface FetchOptions {
  datasetIds?: ExternalDatasetId[];
  cacheDir?: string;
  force?: boolean;
  verifyOnly?: boolean;
  timeoutMs?: number;
}

function readExistingManifest(manifestPath: string): CacheManifest {
  if (!fs.existsSync(manifestPath)) {
    return { generatedAt: new Date().toISOString(), datasets: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as CacheManifest;
    if (parsed && typeof parsed === 'object' && parsed.datasets && typeof parsed.datasets === 'object') {
      return parsed;
    }
  } catch {
    // Recreate malformed manifest cleanly.
  }
  return { generatedAt: new Date().toISOString(), datasets: {} };
}

async function downloadToFile(url: string, destPath: string, timeoutMs: number): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const tmpPath = `${destPath}.tmp-${process.pid}`;

  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'arbio-evals-external-fetcher/1.0 (+https://github.com/arbio)',
      },
    });
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status} ${response.statusText} fetching ${url}`);
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const nodeStream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
    const writeStream = fs.createWriteStream(tmpPath);
    await pipeline(nodeStream, writeStream);
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      fs.unlinkSync(tmpPath);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchExternalDatasets(options: FetchOptions = {}): Promise<CachedDatasetRecord[]> {
  const cacheDir = options.cacheDir ?? EXTERNAL_CACHE_DIR;
  const manifestPath = path.join(cacheDir, 'manifest.json');
  const timeoutMs = options.timeoutMs ?? 120_000;
  const selectedIds = options.datasetIds && options.datasetIds.length > 0
    ? new Set(options.datasetIds)
    : new Set(DATASET_SOURCES.map((s) => s.id));

  fs.mkdirSync(cacheDir, { recursive: true });
  const manifest = readExistingManifest(manifestPath);
  const results: CachedDatasetRecord[] = [];

  for (const src of DATASET_SOURCES) {
    if (!selectedIds.has(src.id)) continue;

    const localPath = path.join(cacheDir, src.filename);
    const exists = fs.existsSync(localPath);

    if (options.verifyOnly) {
      if (!exists) {
        throw new Error(`Missing cached dataset ${src.id} at ${localPath}. Run fetch.ts without --verify-only first.`);
      }
    } else if (!exists || options.force) {
      console.log(`[fetch] Downloading ${src.id} (${src.licenseId}) from ${src.url} ...`);
      await downloadToFile(src.url, localPath, timeoutMs);
    } else {
      console.log(`[fetch] Cache hit for ${src.id}: ${localPath}`);
    }

    const { sha256, bytes } = await computeFileSha256(localPath);
    if (src.expectedSha256 && sha256 !== src.expectedSha256) {
      throw new Error(
        `SHA-256 mismatch for ${src.id}: expected ${src.expectedSha256}, got ${sha256}. ` +
          `Delete ${localPath} or verify whether upstream updated the snapshot.`,
      );
    }

    const record: CachedDatasetRecord = {
      id: src.id,
      displayName: src.displayName,
      url: src.url,
      localPath,
      licenseId: src.licenseId,
      licenseUrl: src.licenseUrl,
      attribution: src.attribution,
      bytes,
      sha256,
      checksumPinned: src.expectedSha256 !== null,
      verifiedAt: new Date().toISOString(),
    };

    manifest.datasets[src.id] = record;
    results.push(record);
    console.log(
      `[fetch] OK ${src.id}: ${(bytes / 1_048_576).toFixed(2)} MB | sha256=${sha256} | license=${src.licenseId}`,
    );
  }

  manifest.generatedAt = new Date().toISOString();
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return results;
}

function parseCliArgs(argv: string[]): FetchOptions {
  const options: FetchOptions = {};
  const ids: ExternalDatasetId[] = [];
  const validIds = new Set<string>(DATASET_SOURCES.map((s) => s.id));

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--force') {
      options.force = true;
    } else if (arg === '--verify-only') {
      options.verifyOnly = true;
    } else if (arg === '--dataset') {
      const next = argv[i + 1];
      if (!next || !validIds.has(next)) {
        throw new Error(`Invalid --dataset "${next ?? ''}". Valid: ${[...validIds].join(', ')}`);
      }
      ids.push(next as ExternalDatasetId);
      i += 1;
    } else if (arg === '--cache-dir') {
      const next = argv[i + 1];
      if (!next) throw new Error('Missing value for --cache-dir');
      options.cacheDir = path.resolve(next);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: tsx evals/e2e/external/fetch.ts [options]',
          '  --dataset <id>     Fetch only one dataset (repeatable). Valid:',
          `                     ${[...validIds].join(', ')}`,
          '  --force            Re-download even if cached locally',
          '  --verify-only      Verify SHA-256 of existing cached files without downloading',
          '  --cache-dir <dir>  Override cache directory (default: evals/e2e/external/cache)',
        ].join('\n'),
      );
      process.exit(0);
    }
  }

  if (ids.length > 0) {
    options.datasetIds = ids;
  }
  return options;
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2));
  fetchExternalDatasets(opts)
    .then((records) => {
      console.log(`\nFetched/verified ${records.length} dataset file(s). Manifest saved to ${EXTERNAL_MANIFEST_PATH}`);
      console.log('Attribution notices (required if outputs are shared):');
      for (const r of records) {
        console.log(`  - [${r.licenseId}] ${r.attribution}`);
      }
    })
    .catch((err) => {
      console.error('[fetch] Failed:', err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
