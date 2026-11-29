import { z } from 'zod';

const optionalBooleanFlag = () =>
  z
    .preprocess(
      (v) => (v === '' || v === undefined ? undefined : v),
      z.enum(['true', 'false', '1', '0']).optional(),
    )
    .transform((v) => v === 'true' || v === '1');

const optionalPositiveInt = (defaultValue: number) =>
  z
    .preprocess(
      (v) => (v === '' || v === undefined ? undefined : v),
      z.coerce.number().int().positive().optional(),
    )
    .transform((v) => v ?? defaultValue);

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
  /** Multimodal vision model for guest photo evidence analysis. */
  VISION_MODEL: z.string().min(1).default('gemini-3.8-flash'),
  /** Voice provider adapter selector (fails loudly if credentials for selected provider are missing). */
  VOICE_PROVIDER: z.enum(['gradium']).default('gradium'),
  GRADIUM_API_KEY: z.string().min(1).optional(),
  GRADIUM_API_URL: z.string().url().optional(),
  /** Hard maximum voice call duration in ms (default 15 minutes). */
  VOICE_MAX_CALL_DURATION_MS: optionalPositiveInt(15 * 60 * 1000),
  /** Maximum concurrent voice WebSocket calls per user (default 2). */
  VOICE_MAX_CONCURRENT_CALLS_PER_USER: optionalPositiveInt(2),
  /** Maximum concurrent voice WebSocket calls globally (default 100). */
  VOICE_MAX_CONCURRENT_CALLS_GLOBAL: optionalPositiveInt(100),
  /** Optional external API origin for constructing WebSocket URLs behind a reverse proxy. */
  API_PUBLIC_URL: z.string().url().optional(),
  /**
   * TRUST_PROXY=true is only valid behind a reverse proxy that overwrites X-Forwarded-For
   * (never enable when untrusted clients can supply arbitrary X-Forwarded-For headers).
   */
  TRUST_PROXY: z
    .enum(['true', 'false', '1', '0'])
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
  /**
   * Local evals only: opt in to the elevated 5,000 req/min loopback rate-limit tier.
   * Unset/empty by default so all source addresses (including 127.0.0.1 / ::1 behind a
   * same-host proxy) share the standard 300 req/min limit.
   */
  ALLOW_LOOPBACK_RATE_LIMIT_TIER: optionalBooleanFlag(),
}).superRefine((val, ctx) => {
  if (val.VOICE_PROVIDER === 'gradium' && !val.GRADIUM_API_KEY) {
    ctx.addIssue({
      code: 'custom',
      path: ['GRADIUM_API_KEY'],
      message: 'GRADIUM_API_KEY is required when VOICE_PROVIDER=gradium',
    });
  }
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
