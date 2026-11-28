import { describe, expect, it } from 'vitest';
import { WebConfigError, parseWebEnv, readWebEnvResult } from './env';

describe('web env validation', () => {
  it('parses valid VITE_* variables and normalizes trailing slashes', () => {
    const env = parseWebEnv({
      VITE_SUPABASE_URL: 'http://127.0.0.1:54321/',
      VITE_SUPABASE_ANON_KEY: 'public-anon-key',
      VITE_API_URL: 'http://localhost:8787///',
    });

    expect(env).toEqual({
      supabaseUrl: 'http://127.0.0.1:54321',
      supabaseAnonKey: 'public-anon-key',
      apiBaseUrl: 'http://localhost:8787',
    });
  });

  it('fails loudly with WebConfigError when any required variable is missing', () => {
    expect(() =>
      parseWebEnv({
        VITE_SUPABASE_URL: '',
        VITE_SUPABASE_ANON_KEY: undefined,
        VITE_API_URL: 'http://localhost:8787',
      }),
    ).toThrow(WebConfigError);

    const result = readWebEnvResult({
      VITE_SUPABASE_URL: 'not-a-url',
      VITE_SUPABASE_ANON_KEY: '',
      VITE_API_URL: undefined,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.missingKeys).toEqual([
        'VITE_SUPABASE_URL',
        'VITE_SUPABASE_ANON_KEY',
        'VITE_API_URL',
      ]);
    }
  });
});
