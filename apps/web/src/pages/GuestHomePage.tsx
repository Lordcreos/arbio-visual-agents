import { useI18n } from '../i18n';

export function GuestHomePage() {
  const { t } = useI18n();

  return (
    <section className="rounded-lg border border-border bg-surface-raised p-6 shadow-raised">
      <h1 className="font-board text-2xl font-bold tracking-wide text-text uppercase">
        {t('guest.home.title')}
      </h1>
      <p className="mt-2 text-base text-text-muted">{t('guest.home.placeholder')}</p>
    </section>
  );
}
