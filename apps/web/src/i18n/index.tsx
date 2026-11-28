import { createContext, use, useEffect, useState, type ReactNode } from 'react';
import { UI_LOCALES, UiLocale, type UiLocale as UiLocaleType } from '@arbio/contracts';
import { de } from './locales/de';
import { en, type TranslationDictionary, type TranslationKey } from './locales/en';
import { es } from './locales/es';

export type { TranslationDictionary, TranslationKey };
export { UI_LOCALES };

export type TranslationParams = Record<string, string | number>;

export const DICTIONARIES: Readonly<Record<UiLocaleType, TranslationDictionary>> = {
  en,
  es,
  de,
};

export const DEFAULT_LOCALE: UiLocaleType = 'en';

const LOCALE_STORAGE_KEY = 'arbio.ui_locale';

export function isTranslationKey(key: string): key is TranslationKey {
  return Object.prototype.hasOwnProperty.call(en, key);
}

export function resolveUiLocale(value: string | null | undefined): UiLocaleType {
  if (!value) return DEFAULT_LOCALE;
  const normalized = value.trim().toLowerCase().slice(0, 2);
  const parsed = UiLocale.safeParse(normalized);
  return parsed.success ? parsed.data : DEFAULT_LOCALE;
}

export function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (match, token: string) => {
    if (Object.prototype.hasOwnProperty.call(params, token)) {
      const value = params[token];
      return value !== undefined ? String(value) : match;
    }
    return match;
  });
}

export function translate(
  locale: UiLocaleType,
  key: TranslationKey,
  params?: TranslationParams,
): string {
  const dictionary = DICTIONARIES[locale] ?? DICTIONARIES[DEFAULT_LOCALE];
  return interpolate(dictionary[key], params);
}

/**
 * Translates a server-provided or contract-provided key (e.g. ApiError.error.messageKey or
 * AGENTS[id].nameKey). Falls back to errors.unknown if the key does not exist in dictionaries.
 */
export function translateDynamic(
  locale: UiLocaleType,
  key: string,
  params?: TranslationParams,
  fallbackKey: TranslationKey = 'errors.unknown',
): string {
  if (isTranslationKey(key)) {
    return translate(locale, key, params);
  }
  return translate(locale, fallbackKey, params);
}

function readStoredLocale(): UiLocaleType | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = UiLocale.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function writeStoredLocale(locale: UiLocaleType): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

export interface I18nContextValue {
  readonly locale: UiLocaleType;
  readonly setLocale: (next: UiLocaleType) => void;
  readonly t: (key: TranslationKey, params?: TranslationParams) => string;
  readonly tDynamic: (
    key: string,
    params?: TranslationParams,
    fallbackKey?: TranslationKey,
  ) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  readonly initialLocale?: UiLocaleType;
  readonly children: ReactNode;
}

export function I18nProvider({ initialLocale, children }: I18nProviderProps) {
  const [locale, setLocaleState] = useState<UiLocaleType>(
    () => initialLocale ?? readStoredLocale() ?? DEFAULT_LOCALE,
  );

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = (next: UiLocaleType) => {
    setLocaleState(next);
    writeStoredLocale(next);
  };

  const value: I18nContextValue = {
    locale,
    setLocale,
    t: (key, params) => translate(locale, key, params),
    tDynamic: (key, params, fallbackKey) => translateDynamic(locale, key, params, fallbackKey),
  };

  return <I18nContext value={value}>{children}</I18nContext>;
}

export function useI18n(): I18nContextValue {
  const ctx = use(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used inside I18nProvider');
  }
  return ctx;
}
