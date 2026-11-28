import { UI_LOCALES, UiLocale } from '@arbio/contracts';
import { useI18n } from '../i18n';
import {
  THEME_PREFERENCES,
  useTheme,
  type ThemePreference,
} from '../theme/ThemeProvider';

const THEME_OPTION_KEYS: Readonly<Record<ThemePreference, 'app.theme_system' | 'app.theme_light' | 'app.theme_dark'>> = {
  system: 'app.theme_system',
  light: 'app.theme_light',
  dark: 'app.theme_dark',
};

const LOCALE_OPTION_KEYS = {
  en: 'locales.en',
  es: 'locales.es',
  de: 'locales.de',
} as const;

export function ShellPreferences() {
  const { locale, setLocale, t } = useI18n();
  const { theme, setTheme } = useTheme();

  const handleLocaleChange = (nextValue: string) => {
    const parsed = UiLocale.safeParse(nextValue);
    if (parsed.success) {
      setLocale(parsed.data);
    }
  };

  const handleThemeChange = (nextValue: string) => {
    if (
      nextValue === THEME_PREFERENCES.SYSTEM ||
      nextValue === THEME_PREFERENCES.LIGHT ||
      nextValue === THEME_PREFERENCES.DARK
    ) {
      setTheme(nextValue);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="inline-flex items-center gap-1.5 text-xs text-text-muted">
        <span className="sr-only">{t('app.language_label')}</span>
        <select
          aria-label={t('app.language_label')}
          value={locale}
          onChange={(e) => handleLocaleChange(e.target.value)}
          className="min-h-11 rounded-md border border-border-strong bg-surface-raised px-3 py-2 text-base text-text"
        >
          {UI_LOCALES.map((code) => (
            <option key={code} value={code}>
              {t(LOCALE_OPTION_KEYS[code])}
            </option>
          ))}
        </select>
      </label>

      <label className="inline-flex items-center gap-1.5 text-xs text-text-muted">
        <span className="sr-only">{t('app.theme_label')}</span>
        <select
          aria-label={t('app.theme_label')}
          value={theme}
          onChange={(e) => handleThemeChange(e.target.value)}
          className="min-h-11 rounded-md border border-border-strong bg-surface-raised px-3 py-2 text-base text-text"
        >
          {Object.values(THEME_PREFERENCES).map((option) => (
            <option key={option} value={option}>
              {t(THEME_OPTION_KEYS[option])}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
