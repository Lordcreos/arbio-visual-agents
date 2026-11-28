import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, formatMoney, formatTime } from './format';

const SAMPLE_ISO = '2026-11-28T09:05:00Z';

describe('Intl date, time, and money formatters', () => {
  it('formats 24h times consistently across locales with Intl.DateTimeFormat', () => {
    expect(formatTime(SAMPLE_ISO, 'en', { timeZone: 'Europe/Berlin' })).toBe('10:05');
    expect(formatTime(SAMPLE_ISO, 'es', { timeZone: 'Europe/Berlin' })).toBe('10:05');
    expect(formatTime(SAMPLE_ISO, 'de', { timeZone: 'Europe/Berlin' })).toBe('10:05');
  });

  it('formats short dates and datetimes per UI locale via Intl', () => {
    const enDate = formatDate(SAMPLE_ISO, 'en', { timeZone: 'UTC' });
    const esDate = formatDate(SAMPLE_ISO, 'es', { timeZone: 'UTC' });
    const deDate = formatDate(SAMPLE_ISO, 'de', { timeZone: 'UTC' });

    expect(enDate).toContain('28');
    expect(esDate).toContain('28');
    expect(deDate).toContain('28');

    const enDateTime = formatDateTime(SAMPLE_ISO, 'en', { timeZone: 'Europe/Berlin' });
    expect(enDateTime).toContain('10:05');
  });

  it('formats minor-unit Money via Intl.NumberFormat', () => {
    const enEur = formatMoney({ amountMinor: 21700, currency: 'EUR' }, 'en');
    const deEur = formatMoney({ amountMinor: 21700, currency: 'EUR' }, 'de');

    expect(enEur).toContain('217');
    expect(deEur).toContain('217');
  });

  it('throws loudly on invalid date input', () => {
    expect(() => formatTime('not-a-date', 'en')).toThrow(RangeError);
  });
});
