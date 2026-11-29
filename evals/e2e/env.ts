import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

export const E2E_DIR = THIS_DIR;
export const E2E_OUT_DIR = path.join(E2E_DIR, 'out');
export const EVALS_ROOT = path.resolve(E2E_DIR, '..');
export const REPO_ROOT = path.resolve(EVALS_ROOT, '..');
export const KNOWLEDGE_DIR = path.join(REPO_ROOT, 'knowledge');
export const SCENARIOS_DIR = path.join(EVALS_ROOT, 'scenarios');
export const ARBIO_DATA_DIR = path.join(REPO_ROOT, 'data', 'arbio', 'data');

export interface E2eEnvConfig {
  apiUrl: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  mailpitUrl: string;
  guestEmail: string;
  auditorEmail: string;
  secondGuestEmail: string | null;
  guestPoolPattern: string;
  guestPoolCount: number;
  tenant2GuestEmail: string | null;
  tenant2AuditorEmail: string | null;
  googleApiKey: string | null;
  judgeModel: string;
}

function parseDotEnv(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, 'utf8');
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export function loadE2eEnv(overrides?: Partial<E2eEnvConfig>): E2eEnvConfig {
  const dotEnv = parseDotEnv(path.join(REPO_ROOT, '.env'));
  const get = (key: string): string | undefined => process.env[key] ?? dotEnv[key];

  const apiUrl = (
    overrides?.apiUrl ??
    get('E2E_API_URL') ??
    get('VITE_API_URL') ??
    `http://localhost:${get('API_PORT') ?? '8787'}`
  ).replace(/\/+$/, '');

  const supabaseUrl = (
    overrides?.supabaseUrl ??
    get('SUPABASE_URL') ??
    get('VITE_SUPABASE_URL') ??
    ''
  ).replace(/\/+$/, '');

  const supabaseAnonKey =
    overrides?.supabaseAnonKey ?? get('SUPABASE_ANON_KEY') ?? get('VITE_SUPABASE_ANON_KEY') ?? '';

  const mailpitUrl = (
    overrides?.mailpitUrl ??
    get('MAILPIT_URL') ??
    'http://127.0.0.1:56324'
  ).replace(/\/+$/, '');

  if (!supabaseUrl) {
    throw new Error(
      'Missing SUPABASE_URL in root .env or environment. Real Supabase auth is required (no demo mode).',
    );
  }
  if (!supabaseAnonKey) {
    throw new Error(
      'Missing SUPABASE_ANON_KEY in root .env or environment. Real Supabase auth is required (no demo mode).',
    );
  }

  return {
    apiUrl,
    supabaseUrl,
    supabaseAnonKey,
    mailpitUrl,
    guestEmail: overrides?.guestEmail ?? get('E2E_GUEST_EMAIL') ?? 'guest.dev@example.com',
    auditorEmail: overrides?.auditorEmail ?? get('E2E_AUDITOR_EMAIL') ?? 'auditor.dev@example.com',
    secondGuestEmail: overrides?.secondGuestEmail ?? get('E2E_SECOND_GUEST_EMAIL') ?? null,
    guestPoolPattern:
      overrides?.guestPoolPattern ?? get('E2E_GUEST_POOL_PATTERN') ?? 'guest.e2e{nn}@example.com',
    guestPoolCount:
      overrides?.guestPoolCount ??
      Number.parseInt(get('E2E_GUEST_POOL_COUNT') ?? '60', 10),
    tenant2GuestEmail: overrides?.tenant2GuestEmail ?? get('E2E_TENANT2_GUEST_EMAIL') ?? null,
    tenant2AuditorEmail: overrides?.tenant2AuditorEmail ?? get('E2E_TENANT2_AUDITOR_EMAIL') ?? null,
    googleApiKey: overrides?.googleApiKey ?? get('GOOGLE_GENERATIVE_AI_API_KEY') ?? null,
    judgeModel: overrides?.judgeModel ?? get('E2E_JUDGE_MODEL') ?? 'gemini-3.1-pro-preview',
  };
}
