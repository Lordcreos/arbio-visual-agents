import { z } from 'zod';

export const REQUIRED_WEB_ENV_KEYS = [
  'VITE_SUPABASE_URL',
  'VITE_SUPABASE_ANON_KEY',
  'VITE_API_URL',
] as const;

export type RequiredWebEnvKey = (typeof REQUIRED_WEB_ENV_KEYS)[number];

const WebEnvSchema = z.object({
  VITE_SUPABASE_URL: z.string().trim().url(),
  VITE_SUPABASE_ANON_KEY: z.string().trim().min(1),
  VITE_API_URL: z.string().trim().url(),
});

export interface WebEnv {
  readonly supabaseUrl: string;
  readonly supabaseAnonKey: string;
  readonly apiBaseUrl: string;
}

export class WebConfigError extends Error {
  readonly missingKeys: readonly string[];

  constructor(missingKeys: readonly string[]) {
    super(
      `Missing or invalid web configuration: ${missingKeys.join(', ')}. Copy .env.example to .env and configure VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, and VITE_API_URL.`,
    );
    this.name = 'WebConfigError';
    this.missingKeys = missingKeys;
  }
}

export type WebEnvResult =
  | { readonly ok: true; readonly env: WebEnv }
  | { readonly ok: false; readonly error: WebConfigError };

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Validates required public browser configuration.
 * Fails loudly with WebConfigError when any VITE_* value is missing or malformed (no demo mode).
 */
export function parseWebEnv(source: Record<string, string | undefined>): WebEnv {
  const parsed = WebEnvSchema.safeParse({
    VITE_SUPABASE_URL: source.VITE_SUPABASE_URL,
    VITE_SUPABASE_ANON_KEY: source.VITE_SUPABASE_ANON_KEY,
    VITE_API_URL: source.VITE_API_URL,
  });

  if (!parsed.success) {
    const missingKeys = Array.from(
      new Set(
        parsed.error.issues
          .map((issue) => issue.path.join('.'))
          .filter((key) => key.length > 0),
      ),
    );
    throw new WebConfigError(
      missingKeys.length > 0 ? missingKeys : [...REQUIRED_WEB_ENV_KEYS],
    );
  }

  return {
    supabaseUrl: stripTrailingSlash(parsed.data.VITE_SUPABASE_URL),
    supabaseAnonKey: parsed.data.VITE_SUPABASE_ANON_KEY,
    apiBaseUrl: stripTrailingSlash(parsed.data.VITE_API_URL),
  };
}

export function readWebEnvResult(
  source: Record<string, string | undefined> = import.meta.env,
): WebEnvResult {
  try {
    return { ok: true, env: parseWebEnv(source) };
  } catch (err) {
    if (err instanceof WebConfigError) {
      return { ok: false, error: err };
    }
    throw err;
  }
}

export function getWebEnv(
  source: Record<string, string | undefined> = import.meta.env,
): WebEnv {
  return parseWebEnv(source);
}
