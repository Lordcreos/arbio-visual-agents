import { Hono } from 'hono';
import { AGENT_IDS } from '@arbio/contracts';

/** HTTP app factory. Routes are added by the track/backend WPs (see docs/BUILD_PLAN.md). */
export function createApp() {
  const app = new Hono();
  app.get('/health', (c) => c.json({ ok: true, agents: AGENT_IDS }));
  return app;
}
