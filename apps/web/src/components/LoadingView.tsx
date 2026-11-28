import { useI18n } from '../i18n';

export function LoadingView() {
  const { t } = useI18n();

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-dvh items-center justify-center bg-surface p-6 text-text"
    >
      <p className="text-sm font-medium text-text-muted">{t('app.loading')}</p>
    </div>
  );
}
