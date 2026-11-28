import { Link } from 'react-router';
import { useI18n } from '../i18n';

export function NotFoundPage() {
  const { t } = useI18n();

  return (
    <main
      id="main-content"
      className="flex min-h-dvh items-center justify-center bg-surface p-6 text-text"
    >
      <section className="w-full max-w-md rounded-lg border border-border bg-surface-raised p-6 shadow-raised">
        <h1 className="font-board text-2xl font-bold tracking-wide text-text uppercase">
          {t('app.not_found_title')}
        </h1>
        <p className="mt-2 text-base text-text-muted">
          {t('app.not_found_description')}
        </p>
        <Link
          to="/"
          className="mt-4 inline-flex min-h-12 items-center rounded-md bg-accent px-5 py-2 text-base font-bold text-on-accent hover:bg-accent-hover"
        >
          {t('app.back_home')}
        </Link>
      </section>
    </main>
  );
}
