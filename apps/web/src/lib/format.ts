import type { Money, UiLocale } from '@arbio/contracts';

const INTL_LOCALE_TAG: Readonly<Record<UiLocale, string>> = {
  en: 'en-GB',
  es: 'es-ES',
  de: 'de-DE',
};

export interface DateFormatOptions {
  readonly timeZone?: string;
}

function toDate(value: Date | string | number): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Invalid date value: ${String(value)}`);
  }
  return date;
}

export function resolveIntlLocale(locale: UiLocale): string {
  return INTL_LOCALE_TAG[locale];
}

/** Formats wall-clock time (e.g. "10:03") via Intl.DateTimeFormat. */
export function formatTime(
  value: Date | string | number,
  locale: UiLocale,
  options?: DateFormatOptions,
): string {
  return new Intl.DateTimeFormat(resolveIntlLocale(locale), {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: options?.timeZone,
  }).format(toDate(value));
}

/** Formats a short calendar date (e.g. "28 Nov") via Intl.DateTimeFormat. */
export function formatDate(
  value: Date | string | number,
  locale: UiLocale,
  options?: DateFormatOptions,
): string {
  return new Intl.DateTimeFormat(resolveIntlLocale(locale), {
    day: 'numeric',
    month: 'short',
    timeZone: options?.timeZone,
  }).format(toDate(value));
}

/** Formats a compact date + 24h time via Intl.DateTimeFormat. */
export function formatDateTime(
  value: Date | string | number,
  locale: UiLocale,
  options?: DateFormatOptions,
): string {
  return new Intl.DateTimeFormat(resolveIntlLocale(locale), {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: options?.timeZone,
  }).format(toDate(value));
}

/** Formats Money (integer minor units) via Intl.NumberFormat. */
export function formatMoney(money: Money, locale: UiLocale): string {
  return new Intl.NumberFormat(resolveIntlLocale(locale), {
    style: 'currency',
    currency: money.currency,
  }).format(money.amountMinor / 100);
}
