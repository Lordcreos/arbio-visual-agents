import { z } from 'zod';

/**
 * Server configuration. Fails loudly on missing values (no demo mode).
 * Values live in the root `.env` (never committed); see `.env.example`.
 */
const EnvSchema = z.object({
  API_PORT: z.coerce.number().int().positive().default(8787),
  WEB_ORIGIN: z.string().url(),
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  /** Direct Postgres URL (server only) for transactional tool execution. */
  DATABASE_URL: z.string().min(1),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().min(1),
  AGENT_MODEL: z.string().min(1),
  TRIAGE_MODEL: z.string().min(1),
  /** Only honor X-Forwarded-For when explicitly deployed behind a trusted reverse proxy. */
  TRUST_PROXY: z
    .enum(['true', 'false', '1', '0'])
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
});
export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const missing = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(
      `Missing or invalid server configuration: ${missing}. Copy .env.example to .env and fill it in.`,
    );
  }
  return parsed.data;
}
