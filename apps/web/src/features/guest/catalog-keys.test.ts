/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { INTAKE_CATEGORIES, UI_LOCALES } from '@arbio/contracts';
import { describe, expect, it } from 'vitest';
import { DICTIONARIES, isTranslationKey } from '../../i18n';

// Vitest runs from apps/web (pnpm --filter @arbio/web test).
const CATALOG_PATH = resolve(process.cwd(), '../../knowledge/guest_catalog.yaml');

describe('guest catalog labels (knowledge/guest_catalog.yaml)', () => {
  const yaml = readFileSync(CATALOG_PATH, 'utf8');
  const keys = [...new Set([...yaml.matchAll(/labelKey:\s*([\w.]+)/g)].map((match) => match[1] ?? ''))];

  it('finds the catalog label keys', () => {
    expect(keys.length).toBeGreaterThan(100);
  });

  it('has every labelKey in en, es and de', () => {
    expect(keys.filter((key) => !isTranslationKey(key))).toEqual([]);
    for (const locale of UI_LOCALES) {
      for (const key of keys) {
        if (!isTranslationKey(key)) continue;
        expect(DICTIONARIES[locale][key].trim().length, `${locale}.${key}`).toBeGreaterThan(0);
      }
    }
  });

  it('has a hint for each of the eight entry cards', () => {
    for (const category of INTAKE_CATEGORIES) {
      expect(isTranslationKey(`guest.intake.category_hint.${category}`)).toBe(true);
    }
  });
});
