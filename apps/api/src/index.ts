import { serve } from '@hono/node-server';
import { createGeminiModelAdapter } from './agents/model-adapter.js';
import { createSentinelScheduler } from './agents/sentinel.js';
import { registerStaysTools } from './agents/stays-branch.js';
import { createApp } from './app.js';
import { registerAuditTools } from './audit/tools.js';
import { createSupabaseAuthClient } from './auth/supabase-auth.js';
import { withTokenCache } from './auth/token-cache.js';
import { registerResolutionToolHandlers } from './engine/tool-handlers.js';
import { createResolutionWorker } from './engine/worker.js';
import { registerGuestTools } from './guest/submit-intake-tool.js';
import { createPostgresTransactionRunner, createToolExecutor } from './tools/executor.js';
import { createToolRegistry } from './tools/registry.js';
import { registerSignalTools } from './triage/signal-tools.js';
import { createDatabase } from './db.js';
import { loadEnv } from './env.js';
import { createLogger } from './logger.js';

const env = loadEnv();
const logger = createLogger();
const db = createDatabase(env.DATABASE_URL);
const authClient = withTokenCache(
  createSupabaseAuthClient({
    supabaseUrl: env.SUPABASE_URL,
    supabaseAnonKey: env.SUPABASE_ANON_KEY,
  }),
);

const toolRegistry = createToolRegistry();
registerGuestTools(toolRegistry);
registerResolutionToolHandlers(toolRegistry);
registerAuditTools(toolRegistry);
registerSignalTools(toolRegistry);
registerStaysTools(toolRegistry);
const toolExecutor = createToolExecutor({
  runner: createPostgresTransactionRunner(db.sql),
  registry: toolRegistry,
  logger,
});

const modelAdapter = createGeminiModelAdapter({
  apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
  triageModel: env.TRIAGE_MODEL,
  agentModel: env.AGENT_MODEL,
});

const resolutionWorker = createResolutionWorker({
  sql: db.sql,
  toolExecutor,
  modelAdapter,
  logger,
  databaseUrl: env.DATABASE_URL,
});
resolutionWorker.start();

const triggerCaseProcessing = (organizationId: string, caseId: string) => {
  void resolutionWorker.processCase(organizationId, caseId).catch((err) => {
    logger.warn('worker.direct_trigger_deferred', {
      caseId,
      error: err instanceof Error ? err.message : String(err),
    });
  });
};

const triggerOutboxPoll = () => {
  void resolutionWorker.pollOnce().catch((err) => {
    logger.warn('worker.outbox_wakeup_deferred', {
      error: err instanceof Error ? err.message : String(err),
    });
  });
};

const sentinelScheduler = createSentinelScheduler({
  sql: db.sql,
  toolExecutor,
  logger,
  onCaseOpened: triggerCaseProcessing,
});
sentinelScheduler.start();

const app = createApp({
  webOrigin: env.WEB_ORIGIN,
  authClient,
  loadProfile: db.loadProfile,
  logger,
  trustProxy: env.TRUST_PROXY,
  guest: {
    sql: db.sql,
    toolExecutor,
    onCaseQueued: triggerCaseProcessing,
    onOutboxQueued: triggerOutboxPoll,
  },
  audit: { sql: db.sql, toolExecutor, logger },
  signals: { sql: db.sql, toolExecutor, logger, onCaseQueued: triggerCaseProcessing },
});

const server = serve({ fetch: app.fetch, port: env.API_PORT }, (info) => {
  logger.info('server.started', { port: info.port });
});

async function shutdown(signal: string): Promise<void> {
  logger.info('server.shutdown', { signal });
  sentinelScheduler.stop();
  await resolutionWorker.stop();
  server.close();
  await db.close();
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
