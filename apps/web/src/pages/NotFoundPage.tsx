import { Link } from 'react-router';
import { useI18n } from '../i18n';

export function NotFoundPage() {
  const { t } = useI18n();

  return (
    <main
      id="main-content"
      className="flex min-h-dvh items-center justify-center bg-bg p-6 text-text"
    >
      <section className="w-full max-w-md rounded-lg border border-border bg-surface p-6">
        <h1 className="text-xl font-semibold text-text">
          {t('app.not_found_title')}
        </h1>
        <p className="mt-2 text-sm text-text-muted">
          {t('app.not_found_description')}
        </p>
        <Link
          to="/"
          className="mt-4 inline-flex min-h-11 items-center rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-text hover:bg-accent-hover"
        >
          {t('app.back_home')}
        </Link>
      </section>
    </main>
  );
}
