import { ChevronDown, Globe, Moon, Sun } from 'lucide-react';
import { UI_LOCALES, type UiLocale } from '@arbio/contracts';
import { useI18n } from '../i18n';
import { cn } from '../lib/cn';
import { THEME_PREFERENCES, useTheme } from '../theme/ThemeProvider';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

const LOCALE_OPTION_KEYS: Readonly<Record<UiLocale, 'locales.en' | 'locales.es' | 'locales.de'>> = {
  en: 'locales.en',
  es: 'locales.es',
  de: 'locales.de',
};

const PREFERRED_LOCALE_ORDER: readonly UiLocale[] = ['en', 'de', 'es'];
const ORDERED_LOCALES: readonly UiLocale[] = [
  ...PREFERRED_LOCALE_ORDER.filter((code) => UI_LOCALES.includes(code)),
  ...UI_LOCALES.filter((code) => !PREFERRED_LOCALE_ORDER.includes(code)),
];

function resolveDarkActive(theme: string): boolean {
  if (theme === THEME_PREFERENCES.DARK) return true;
  if (theme === THEME_PREFERENCES.LIGHT) return false;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  return false;
}

/**
 * Refined shadcn/Radix utility controls:
 * - Compact Globe dropdown for language selection (EN / DE / ES)
 * - Single tactile Light/Dark toggle button (zero clunky 3-icon sun/moon/computer clutter)
 */
export function ShellPreferences({ compact = false }: { readonly compact?: boolean }) {
  const { locale, setLocale, t } = useI18n();
  const { theme, setTheme } = useTheme();
  const isDark = resolveDarkActive(theme);

  const toggleTheme = () => {
    setTheme(isDark ? THEME_PREFERENCES.LIGHT : THEME_PREFERENCES.DARK);
  };

  return (
    <div className={cn('flex items-center gap-1.5', compact && 'w-full justify-between')}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={t('app.language_label')}
            className={cn(
              'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-xl border border-border/80 bg-surface-raised px-2.5 text-xs font-semibold text-text-muted shadow-2xs',
              'transition-[background-color,color,border-color,transform] duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken/70 hover:text-text active:scale-[0.98]',
              'motion-reduce:transition-none motion-reduce:active:scale-100 sm:min-h-9',
            )}
          >
            <Globe className="size-3.5 shrink-0 text-text-subtle" aria-hidden="true" />
            <span className="font-code tracking-[0.02em]">{locale.toUpperCase()}</span>
            <ChevronDown className="size-3 shrink-0 text-text-subtle" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-40">
          <DropdownMenuLabel>{t('app.language_label')}</DropdownMenuLabel>
          {ORDERED_LOCALES.map((code) => (
            <DropdownMenuItem
              key={code}
              active={locale === code}
              onSelect={() => setLocale(code)}
            >
              <span className="font-code text-[11px] font-semibold text-text-subtle">{code.toUpperCase()}</span>
              <span>{t(LOCALE_OPTION_KEYS[code])}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <button
        type="button"
        onClick={toggleTheme}
        aria-label={t(isDark ? 'app.theme_light' : 'app.theme_dark')}
        title={t(isDark ? 'app.theme_light' : 'app.theme_dark')}
        className={cn(
          'inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-border/80 bg-surface-raised text-text-muted shadow-2xs',
          'transition-[background-color,color,border-color,transform] duration-150 ease-standard hover:border-border-strong hover:bg-surface-sunken/70 hover:text-text active:scale-[0.96]',
          'motion-reduce:transition-none motion-reduce:active:scale-100 sm:size-9',
        )}
      >
        {isDark ? (
          <Sun className="size-4" aria-hidden="true" />
        ) : (
          <Moon className="size-4" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}
