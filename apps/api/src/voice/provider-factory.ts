/**
 * VoiceProvider factory selected by `VOICE_PROVIDER` env (fail-loud, no demo fallback).
 */
import { createGradiumVoiceProvider } from './gradium-provider.js';
import type { VoiceProvider } from './types.js';

export interface VoiceProviderEnvConfig {
  VOICE_PROVIDER?: string | undefined;
  GRADIUM_API_KEY?: string | undefined;
  GRADIUM_API_URL?: string | undefined;
}

/**
 * Creates the configured VoiceProvider and fails loudly if the selected provider
 * is unknown or missing its credentials (PRD §19, gradium-voice.spec.md).
 */
export function createVoiceProviderFromEnv(env: VoiceProviderEnvConfig): VoiceProvider {
  const selected = (env.VOICE_PROVIDER ?? 'gradium').trim().toLowerCase();

  if (selected === 'gradium') {
    const apiKey = env.GRADIUM_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        'Missing GRADIUM_API_KEY for VOICE_PROVIDER=gradium. Set GRADIUM_API_KEY in root .env (no fake/demo fallback).',
      );
    }
    return createGradiumVoiceProvider({
      apiKey,
      ...(env.GRADIUM_API_URL ? { wsBaseUrl: env.GRADIUM_API_URL } : {}),
    });
  }

  throw new Error(
    `Unsupported VOICE_PROVIDER="${selected}". Supported providers: gradium.`,
  );
}
