import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { WebEnv } from '../config/env';

/**
 * Creates a browser Supabase client using ONLY public anon credentials
 * (VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY). Never embeds service_role keys.
 */
export function createSupabaseBrowserClient(env: WebEnv): SupabaseClient {
  return createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  });
}
