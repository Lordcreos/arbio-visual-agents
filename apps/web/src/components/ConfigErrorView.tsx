import { useI18n } from '../i18n';

export interface ConfigErrorViewProps {
  readonly missingKeys: readonly string[];
}

export function ConfigErrorView({ missingKeys }: ConfigErrorViewProps) {
  const { t } = useI18n();

  return (
    <main
      id="main-content"
      className="flex min-h-dvh items-center justify-center bg-bg p-6 text-text"
    >
      <section
        role="alert"
        className="w-full max-w-lg rounded-lg border border-status-error bg-surface p-6"
      >
        <h1 className="text-lg font-semibold text-status-error">
          {t('errors.env_missing_title')}
        </h1>
        <p className="mt-2 text-sm text-text">
          {t('errors.env_missing_description')}
        </p>
        <p className="mt-3 rounded-md bg-status-error-bg px-3 py-2 font-mono text-xs text-status-error">
          {t('errors.env_missing_vars', { vars: missingKeys.join(', ') })}
        </p>
        <p className="mt-3 text-sm text-text-muted">
          {t('errors.env_missing_hint')}
        </p>
      </section>
    </main>
  );
}
