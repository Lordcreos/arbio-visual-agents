import { Link, useParams } from 'react-router';
import { useI18n } from '../i18n';

export function AuditCasePage() {
  const { id = '' } = useParams();
  const { t } = useI18n();

  return (
    <section className="rounded-lg border border-border bg-surface p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-text">
          {t('audit.case.title', { id })}
        </h1>
        <Link
          to="/audit"
          className="inline-flex min-h-11 items-center rounded-md border border-border bg-surface px-4 py-2 text-sm font-medium text-text hover:bg-surface-subtle"
        >
          {t('audit.case.back_to_board')}
        </Link>
      </div>
      <p className="mt-2 text-sm text-text-muted">{t('audit.case.placeholder')}</p>
    </section>
  );
}
