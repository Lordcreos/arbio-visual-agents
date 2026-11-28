import { useI18n } from '../i18n';

export function LoadingView() {
  const { t } = useI18n();

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-dvh items-center justify-center bg-surface p-6 text-text"
    >
      <div className="inline-flex items-center gap-3 rounded-full border border-border/80 bg-surface-raised px-5 py-2.5 shadow-raised">
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full bg-accent"
        />
        <p className="text-sm font-medium tracking-[-0.01em] text-text-muted">
          {t('app.loading')}
        </p>
      </div>
    </div>
  );
}
