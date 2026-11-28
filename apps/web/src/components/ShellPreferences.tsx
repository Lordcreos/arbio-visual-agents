import { UI_LOCALES, type UiLocale } from '@arbio/contracts';
import { useI18n } from '../i18n';
import { cn } from '../lib/cn';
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

const LOCALE_OPTION_KEYS: Readonly<Record<UiLocale, 'locales.en' | 'locales.es' | 'locales.de'>> = {
  en: 'locales.en',
  es: 'locales.es',
  de: 'locales.de',
};

/** Display order (EN · DE · ES), backed by contract UI_LOCALES. */
const PREFERRED_LOCALE_ORDER: readonly UiLocale[] = ['en', 'de', 'es'];
const ORDERED_LOCALES: readonly UiLocale[] = [
  ...PREFERRED_LOCALE_ORDER.filter((code) => UI_LOCALES.includes(code)),
  ...UI_LOCALES.filter((code) => !PREFERRED_LOCALE_ORDER.includes(code)),
];

const ORDERED_THEMES: readonly ThemePreference[] = [
  THEME_PREFERENCES.LIGHT,
  THEME_PREFERENCES.DARK,
  THEME_PREFERENCES.SYSTEM,
];

function ThemeIcon({ option }: { readonly option: ThemePreference }) {
  if (option === THEME_PREFERENCES.LIGHT) {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="size-4">
        <circle cx="8" cy="8" r="3" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (option === THEME_PREFERENCES.DARK) {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="size-4">
        <path
          d="M12.9 10.2A5.3 5.3 0 0 1 5.8 3.1a5.5 5.5 0 1 0 7.1 7.1Z"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="size-4">
      <rect x="2" y="2.5" width="12" height="8.5" rx="1.75" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5.5 13.5h5M8 11v2.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function ShellPreferences() {
  const { locale, setLocale, t } = useI18n();
  const { theme, setTheme } = useTheme();

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div
        role="group"
        aria-label={t('app.language_label')}
        className="inline-flex items-center rounded-full border border-border/75 bg-segmented-track p-0.5"
      >
        {ORDERED_LOCALES.map((code) => {
          const active = locale === code;
          const fullLabel = t(LOCALE_OPTION_KEYS[code]);
          return (
            <button
              key={code}
              type="button"
              aria-pressed={active}
              aria-label={fullLabel}
              title={fullLabel}
              onClick={() => setLocale(code)}
              className={cn(
                'inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-full px-2.5 text-xs font-semibold tracking-[0.02em] select-none sm:min-h-9 sm:min-w-9',
                'transition-[background-color,color,box-shadow,transform] duration-150 ease-standard',
                'active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
                active
                  ? 'bg-segmented-active text-text shadow-xs ring-1 ring-border/70'
                  : 'text-text-muted hover:text-text',
              )}
            >
              {code.toUpperCase()}
            </button>
          );
        })}
      </div>

      <div
        role="group"
        aria-label={t('app.theme_label')}
        className="inline-flex items-center rounded-full border border-border/75 bg-segmented-track p-0.5"
      >
        {ORDERED_THEMES.map((option) => {
          const active = theme === option;
          const label = t(THEME_OPTION_KEYS[option]);
          return (
            <button
              key={option}
              type="button"
              aria-pressed={active}
              aria-label={label}
              title={label}
              onClick={() => setTheme(option)}
              className={cn(
                'inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-full select-none sm:min-h-9 sm:min-w-9',
                'transition-[background-color,color,box-shadow,transform] duration-150 ease-standard',
                'active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
                active
                  ? 'bg-segmented-active text-text shadow-xs ring-1 ring-border/70'
                  : 'text-text-muted hover:text-text',
              )}
            >
              <ThemeIcon option={option} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
