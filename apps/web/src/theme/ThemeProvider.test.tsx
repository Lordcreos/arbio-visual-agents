import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { THEME_PREFERENCES, ThemeProvider, useTheme } from './ThemeProvider';

function ThemeProbe() {
  const { theme, setTheme } = useTheme();
  return (
    <div>
      <span data-testid="current-theme">{theme}</span>
      <button type="button" onClick={() => setTheme(THEME_PREFERENCES.LIGHT)}>
        Light
      </button>
      <button type="button" onClick={() => setTheme(THEME_PREFERENCES.DARK)}>
        Dark
      </button>
      <button type="button" onClick={() => setTheme(THEME_PREFERENCES.SYSTEM)}>
        System
      </button>
    </div>
  );
}

describe('ThemeProvider data-theme & prefers-color-scheme fallback', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  it('removes data-theme in system mode so prefers-color-scheme controls tokens, and sets explicit data-theme for light/dark', async () => {
    const user = userEvent.setup();

    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );

    expect(screen.getByTestId('current-theme')).toHaveTextContent('system');
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Dark' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    await user.click(screen.getByRole('button', { name: 'Light' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    await user.click(screen.getByRole('button', { name: 'System' }));
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });
});
