import { GuestCatalog, type ConfirmedSummary, type IntakeAnswer, type IntakeQuestion } from '@arbio/contracts';
import type postgres from 'postgres';
import { AppError } from '../errors.js';

type Queryable = postgres.Sql | postgres.TransactionSql;

/**
 * Loads the current guest catalog (highest version of kind=guest_catalog) of the organization.
 * Fails loudly when the knowledge base is not loaded: there is no built-in fallback catalog.
 */
export async function loadGuestCatalog(sql: Queryable, organizationId: string): Promise<GuestCatalog> {
  const rows = await sql<{ body: unknown }[]>`
    select body
    from public.knowledge_documents
    where organization_id = ${organizationId}::uuid
      and kind = 'guest_catalog'
    order by version desc
    limit 1
  `;
  const row = rows[0];
  if (!row) {
    throw new AppError({
      code: 'config_missing',
      messageKey: 'errors.config_missing',
      detail: 'Guest catalog is not loaded for this organization',
    });
  }
  const parsed = GuestCatalog.safeParse(row.body);
  if (!parsed.success) {
    throw new AppError({
      code: 'config_missing',
      messageKey: 'errors.config_missing',
      detail: 'Guest catalog in the knowledge base is invalid',
    });
  }
  return parsed.data;
}

export interface SanitizedSummary {
  summary: ConfirmedSummary;
  /** Question ids removed because they do not belong to the chosen category/subcategory or are malformed. */
  droppedQuestionIds: string[];
  /** True when the subcategory was cleared because it does not belong to the category. */
  subcategoryCleared: boolean;
}

function isValidAnswer(question: IntakeQuestion, value: IntakeAnswer['value']): boolean {
  const optionIds = new Set(question.options.map((o) => o.id));
  switch (question.type) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'single':
      return typeof value === 'string' && optionIds.has(value);
    case 'multi':
      return Array.isArray(value) && value.length > 0 && value.every((v) => optionIds.has(v));
    case 'text':
    case 'charge_select':
      return typeof value === 'string' && value.trim().length > 0;
  }
}

/**
 * Server-side rule (AC21): answers that do not belong to the chosen category + subcategory are
 * discarded, whatever the client sent. Changing the category therefore clears incompatible answers.
 */
export function sanitizeSummary(summary: ConfirmedSummary, catalog: GuestCatalog): SanitizedSummary {
  const category = catalog.categories.find((c) => c.id === summary.category);
  const subcategory =
    summary.subcategory === null
      ? undefined
      : category?.subcategories.find((s) => s.id === summary.subcategory);

  const subcategoryCleared = summary.subcategory !== null && subcategory === undefined;
  const questions = new Map((subcategory?.questions ?? []).map((q) => [q.id, q]));

  const kept: IntakeAnswer[] = [];
  const dropped: string[] = [];
  const seen = new Set<string>();
  for (const answer of summary.answers) {
    const question = questions.get(answer.questionId);
    if (!question || seen.has(answer.questionId) || !isValidAnswer(question, answer.value)) {
      dropped.push(answer.questionId);
      continue;
    }
    seen.add(answer.questionId);
    kept.push(answer);
  }

  return {
    summary: {
      ...summary,
      subcategory: subcategory ? subcategory.id : null,
      answers: kept,
    },
    droppedQuestionIds: dropped,
    subcategoryCleared,
  };
}
