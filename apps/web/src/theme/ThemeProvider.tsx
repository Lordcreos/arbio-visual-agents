import { createContext, use, useEffect, useState, type ReactNode } from 'react';

export const THEME_PREFERENCES = {
  LIGHT: 'light',
  DARK: 'dark',
  SYSTEM: 'system',
} as const;

export type ThemePreference = (typeof THEME_PREFERENCES)[keyof typeof THEME_PREFERENCES];

const THEME_STORAGE_KEY = 'arbio.theme';

function isThemePreference(value: string | null): value is ThemePreference {
  return (
    value === THEME_PREFERENCES.LIGHT ||
    value === THEME_PREFERENCES.DARK ||
    value === THEME_PREFERENCES.SYSTEM
  );
}

function readStoredTheme(): ThemePreference {
  if (typeof window === 'undefined') return THEME_PREFERENCES.SYSTEM;
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(raw) ? raw : THEME_PREFERENCES.SYSTEM;
  } catch {
    return THEME_PREFERENCES.SYSTEM;
  }
}

function writeStoredTheme(theme: ThemePreference): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

export interface ThemeContextValue {
  readonly theme: ThemePreference;
  readonly setTheme: (next: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export interface ThemeProviderProps {
  readonly initialTheme?: ThemePreference;
  readonly children: ReactNode;
}

export function ThemeProvider({ initialTheme, children }: ThemeProviderProps) {
  const [theme, setThemeState] = useState<ThemePreference>(
    () => initialTheme ?? readStoredTheme(),
  );

  useEffect(() => {
    const root = document.documentElement;
    if (theme === THEME_PREFERENCES.SYSTEM) {
      root.removeAttribute('data-theme');
    } else {
      root.setAttribute('data-theme', theme);
    }
  }, [theme]);

  const setTheme = (next: ThemePreference) => {
    setThemeState(next);
    writeStoredTheme(next);
  };

  return <ThemeContext value={{ theme, setTheme }}>{children}</ThemeContext>;
}

export function useTheme(): ThemeContextValue {
  const ctx = use(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used inside ThemeProvider');
  }
  return ctx;
}
