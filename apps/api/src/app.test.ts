import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadEnv } from './env.js';

describe('api skeleton', () => {
  it('serves /health with the four agents', async () => {
    const res = await createApp().request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, agents: ['concierge', 'operations', 'compensation', 'verifier'] });
  });

  it('fails loudly when configuration is missing', () => {
    expect(() => loadEnv({})).toThrow(/Missing or invalid server configuration/);
  });
});
