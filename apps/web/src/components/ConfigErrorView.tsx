import { useI18n } from '../i18n';

export interface ConfigErrorViewProps {
  readonly missingKeys: readonly string[];
}

export function ConfigErrorView({ missingKeys }: ConfigErrorViewProps) {
  const { t } = useI18n();

  return (
    <main
      id="main-content"
      className="flex min-h-dvh items-center justify-center bg-surface p-6 text-text"
    >
      <section
        role="alert"
        className="w-full max-w-lg rounded-2xl border border-border bg-surface-raised p-7 shadow-raised"
      >
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-blocked text-sm font-semibold text-on-blocked"
          >
            !
          </span>
          <h1 className="text-xl leading-snug font-semibold tracking-[-0.02em] text-text">
            {t('errors.env_missing_title')}
          </h1>
        </div>
        <p className="mt-3 text-[15px] leading-relaxed text-text-muted">
          {t('errors.env_missing_description')}
        </p>
        <p className="mt-4 rounded-xl border border-border bg-surface-sunken px-3.5 py-2.5 font-code text-xs leading-relaxed text-text">
          {t('errors.env_missing_vars', { vars: missingKeys.join(', ') })}
        </p>
        <p className="mt-3 text-sm leading-relaxed text-text-muted">
          {t('errors.env_missing_hint')}
        </p>
      </section>
    </main>
  );
}
