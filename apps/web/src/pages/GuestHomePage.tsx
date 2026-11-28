import { useI18n } from '../i18n';

export function GuestHomePage() {
  const { t } = useI18n();

  return (
    <section className="rounded-lg border border-border bg-surface p-6">
      <h1 className="text-xl font-semibold text-text">{t('guest.home.title')}</h1>
      <p className="mt-2 text-sm text-text-muted">{t('guest.home.placeholder')}</p>
    </section>
  );
}
