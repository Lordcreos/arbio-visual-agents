import {
  AGENT_IDS,
  AGENT_STATUSES,
  AGENTS,
  API_ERROR_CODES,
  GUEST_NOTIFICATION_KINDS,
  PUBLIC_CASE_STATUSES,
  UI_LOCALES,
} from '@arbio/contracts';
import { describe, expect, it } from 'vitest';
import {
  DICTIONARIES,
  isTranslationKey,
  translate,
  translateDynamic,
  type TranslationKey,
} from './index';

function extractPlaceholders(value: string): string[] {
  const matches = value.match(/\{\{\w+\}\}/g) ?? [];
  return [...matches].sort();
}

describe('i18n dictionaries (en/es/de parity)', () => {
  const enKeys = Object.keys(DICTIONARIES.en).sort();

  it('includes dictionaries for every UI_LOCALES entry (en, es, de)', () => {
    expect(Object.keys(DICTIONARIES).sort()).toEqual([...UI_LOCALES].sort());
  });

  it('has identical key sets across en, es, and de', () => {
    for (const locale of UI_LOCALES) {
      const keys = Object.keys(DICTIONARIES[locale]).sort();
      expect(keys, `key mismatch for locale "${locale}"`).toEqual(enKeys);
    }
  });

  it('has non-empty translations and matching interpolation placeholders across all locales', () => {
    for (const key of enKeys as TranslationKey[]) {
      const expectedPlaceholders = extractPlaceholders(DICTIONARIES.en[key]);
      for (const locale of UI_LOCALES) {
        const value = DICTIONARIES[locale][key];
        expect(value.trim().length, `empty value for ${locale}.${key}`).toBeGreaterThan(0);
        expect(
          extractPlaceholders(value),
          `placeholder mismatch for ${locale}.${key}`,
        ).toEqual(expectedPlaceholders);
      }
    }
  });

  it('covers all contract AGENTS.* nameKey and roleKey entries in every locale', () => {
    for (const agentId of AGENT_IDS) {
      const agent = AGENTS[agentId];
      expect(isTranslationKey(agent.nameKey), `missing ${agent.nameKey}`).toBe(true);
      expect(isTranslationKey(agent.roleKey), `missing ${agent.roleKey}`).toBe(true);
      for (const locale of UI_LOCALES) {
        expect(translateDynamic(locale, agent.nameKey)).not.toBe(
          DICTIONARIES[locale]['errors.unknown'],
        );
        expect(translateDynamic(locale, agent.roleKey)).not.toBe(
          DICTIONARIES[locale]['errors.unknown'],
        );
      }
    }
  });

  it('covers all contract AGENT_STATUSES keys in every locale', () => {
    for (const status of AGENT_STATUSES) {
      const key = `agents.status.${status}`;
      expect(isTranslationKey(key), `missing ${key}`).toBe(true);
    }
  });

  it('covers all contract PUBLIC_CASE_STATUSES (guest.status.*) keys in every locale', () => {
    for (const status of PUBLIC_CASE_STATUSES) {
      const key = `guest.status.${status}`;
      expect(isTranslationKey(key), `missing ${key}`).toBe(true);
    }
  });

  it('covers all contract GUEST_NOTIFICATION_KINDS (guest.notification.*) keys in every locale', () => {
    for (const kind of GUEST_NOTIFICATION_KINDS) {
      const key = `guest.notification.${kind}`;
      expect(isTranslationKey(key), `missing ${key}`).toBe(true);
    }
  });

  it('covers all contract API_ERROR_CODES (errors.*) keys in every locale', () => {
    for (const code of API_ERROR_CODES) {
      const key = `errors.${code}`;
      expect(isTranslationKey(key), `missing ${key}`).toBe(true);
    }
  });

  it('interpolates parameters and falls back cleanly for unknown dynamic keys', () => {
    expect(translate('en', 'guest.case.title', { id: 'ARB-1042' })).toBe('Case ARB-1042');
    expect(translate('es', 'guest.case.title', { id: 'ARB-1042' })).toBe('Caso ARB-1042');
    expect(translate('de', 'guest.case.title', { id: 'ARB-1042' })).toBe('Fall ARB-1042');
    expect(translateDynamic('en', 'nonexistent.key')).toBe(DICTIONARIES.en['errors.unknown']);
  });
});
