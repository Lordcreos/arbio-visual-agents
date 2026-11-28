import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { createSupabaseAuthClient } from './auth/supabase-auth.js';
import { createDatabase } from './db.js';
import { loadEnv } from './env.js';
import { createLogger } from './logger.js';

const env = loadEnv();
const logger = createLogger();
const db = createDatabase(env.DATABASE_URL);
const authClient = createSupabaseAuthClient({
  supabaseUrl: env.SUPABASE_URL,
  supabaseAnonKey: env.SUPABASE_ANON_KEY,
});

const app = createApp({
  webOrigin: env.WEB_ORIGIN,
  authClient,
  loadProfile: db.loadProfile,
  logger,
  trustProxy: env.TRUST_PROXY,
});

const server = serve({ fetch: app.fetch, port: env.API_PORT }, (info) => {
  logger.info('server.started', { port: info.port });
});

async function shutdown(signal: string): Promise<void> {
  logger.info('server.shutdown', { signal });
  server.close();
  await db.close();
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
