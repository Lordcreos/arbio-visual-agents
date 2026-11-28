import { BrowserRouter } from 'react-router';
import { AppRouter } from './app/AppRouter';
import { AuthProvider } from './auth/AuthProvider';
import { ConfigErrorView } from './components/ConfigErrorView';
import { readWebEnvResult, type WebEnvResult } from './config/env';
import { I18nProvider } from './i18n';
import { ThemeProvider } from './theme/ThemeProvider';

export interface AppProps {
  readonly envResult?: WebEnvResult;
}

export function App({ envResult }: AppProps) {
  const resolved = envResult ?? readWebEnvResult();

  if (!resolved.ok) {
    console.error(resolved.error);
  }

  return (
    <ThemeProvider>
      <I18nProvider>
        {resolved.ok ? (
          <AuthProvider env={resolved.env}>
            <BrowserRouter>
              <AppRouter />
            </BrowserRouter>
          </AuthProvider>
        ) : (
          <ConfigErrorView missingKeys={resolved.error.missingKeys} />
        )}
      </I18nProvider>
    </ThemeProvider>
  );
}
