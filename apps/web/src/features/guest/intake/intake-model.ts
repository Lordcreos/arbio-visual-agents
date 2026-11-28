import {
  ConfirmedSummary,
  type GuestCatalog,
  type IntakeCategory,
  type IntakeQuestion,
} from '@arbio/contracts';
import type { z } from 'zod';

/**
 * Guided intake state machine (WP-P2, PRD §23, AC21/AC22).
 * Pure: no I/O. Persisted drafts and submission live in use-intake-submission.ts.
 */

export type IntakeAnswerValue = string | readonly string[] | boolean;

export const INTAKE_STEPS = ['category', 'subcategory', 'questions', 'check', 'channel'] as const;
export type IntakeStep = (typeof INTAKE_STEPS)[number];

export interface IntakeState {
  readonly step: IntakeStep;
  readonly category: IntakeCategory | null;
  readonly subcategory: string | null;
  /** Keyed by questionId. Only answers valid for the current subcategory survive a change. */
  readonly answers: Readonly<Record<string, IntakeAnswerValue>>;
  readonly freeText: string;
  /** Guest chose "not sure / prefer to explain" or the urgent shortcut. */
  readonly partial: boolean;
  /** Guest's own urgency claim (not a verified priority). */
  readonly urgent: boolean;
}

export const INITIAL_INTAKE_STATE: IntakeState = {
  step: 'category',
  category: null,
  subcategory: null,
  answers: {},
  freeText: '',
  partial: false,
  urgent: false,
};

export type IntakeAction =
  | { readonly type: 'select_category'; readonly category: IntakeCategory }
  | { readonly type: 'select_subcategory'; readonly subcategory: string }
  | { readonly type: 'answer'; readonly questionId: string; readonly value: IntakeAnswerValue | null }
  | { readonly type: 'not_sure' }
  | { readonly type: 'urgent' }
  | { readonly type: 'set_free_text'; readonly text: string }
  | { readonly type: 'go_to'; readonly step: IntakeStep }
  | { readonly type: 'back' }
  | { readonly type: 'questions_done' }
  | { readonly type: 'summary_confirmed' }
  | { readonly type: 'restore'; readonly state: IntakeState };

type CatalogCategory = GuestCatalog['categories'][number];
type CatalogSubcategory = CatalogCategory['subcategories'][number];

export function findCategory(catalog: GuestCatalog | null, id: IntakeCategory | null): CatalogCategory | null {
  if (!catalog || !id) return null;
  return catalog.categories.find((category) => category.id === id) ?? null;
}

export function findSubcategory(
  catalog: GuestCatalog | null,
  categoryId: IntakeCategory | null,
  subcategoryId: string | null,
): CatalogSubcategory | null {
  if (!subcategoryId) return null;
  return findCategory(catalog, categoryId)?.subcategories.find((sub) => sub.id === subcategoryId) ?? null;
}

/** An answer is compatible with a question when its shape and option ids still fit. */
export function isAnswerCompatible(question: IntakeQuestion, value: IntakeAnswerValue): boolean {
  const optionIds = new Set(question.options.map((option) => option.id));
  switch (question.type) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'single':
      return typeof value === 'string' && optionIds.has(value);
    case 'multi':
      return Array.isArray(value) && value.length > 0 && value.every((id) => optionIds.has(id));
    case 'text':
    case 'charge_select':
      return typeof value === 'string' && value.trim().length > 0;
  }
}

/** Keeps only answers whose question exists in `questions` and whose value is still valid. */
export function pruneAnswers(
  answers: Readonly<Record<string, IntakeAnswerValue>>,
  questions: readonly IntakeQuestion[],
): Record<string, IntakeAnswerValue> {
  const next: Record<string, IntakeAnswerValue> = {};
  for (const question of questions) {
    const value = answers[question.id];
    if (value !== undefined && isAnswerCompatible(question, value)) {
      next[question.id] = value;
    }
  }
  return next;
}

export function createIntakeReducer(catalog: GuestCatalog | null) {
  return function intakeReducer(state: IntakeState, action: IntakeAction): IntakeState {
    switch (action.type) {
      case 'select_category': {
        if (state.category === action.category && state.subcategory) {
          return { ...state, step: 'subcategory' };
        }
        const category = findCategory(catalog, action.category);
        // Answers belong to a subcategory: a new category clears all of them (AC21).
        const hasSubcategories = (category?.subcategories.length ?? 0) > 0;
        return {
          ...state,
          category: action.category,
          subcategory: null,
          answers: {},
          partial: !hasSubcategories,
          step: hasSubcategories ? 'subcategory' : 'check',
        };
      }
      case 'select_subcategory': {
        const subcategory = findSubcategory(catalog, state.category, action.subcategory);
        if (!subcategory) return state;
        const answers =
          state.subcategory === action.subcategory
            ? state.answers
            : pruneAnswers(state.answers, subcategory.questions);
        return {
          ...state,
          subcategory: action.subcategory,
          answers,
          partial: false,
          step: subcategory.questions.length > 0 ? 'questions' : 'check',
        };
      }
      case 'answer': {
        const answers = { ...state.answers };
        if (action.value === null) {
          delete answers[action.questionId];
        } else {
          answers[action.questionId] = action.value;
        }
        return { ...state, answers };
      }
      case 'not_sure':
        return { ...state, partial: true, step: 'check' };
      case 'urgent':
        return {
          ...state,
          urgent: true,
          partial: true,
          category: state.category ?? 'other',
          step: 'check',
        };
      case 'set_free_text':
        return { ...state, freeText: action.text };
      case 'go_to':
        return { ...state, step: action.step };
      case 'back':
        return { ...state, step: previousStep(state, catalog) };
      case 'questions_done':
        return { ...state, step: 'check' };
      case 'summary_confirmed':
        return { ...state, step: 'channel' };
      case 'restore':
        return action.state;
    }
  };
}

function previousStep(state: IntakeState, catalog: GuestCatalog | null): IntakeStep {
  switch (state.step) {
    case 'category':
    case 'subcategory':
      return 'category';
    case 'questions':
      return 'subcategory';
    case 'check': {
      const sub = findSubcategory(catalog, state.category, state.subcategory);
      if (sub) return sub.questions.length > 0 ? 'questions' : 'subcategory';
      const category = findCategory(catalog, state.category);
      return category && category.subcategories.length > 0 ? 'subcategory' : 'category';
    }
    case 'channel':
      return 'check';
  }
}

export type ConfirmedSummaryValue = z.infer<typeof ConfirmedSummary>;

/**
 * Builds the guest statement the API receives. Answer order follows the catalog; only answers for
 * the current subcategory are sent. Validated against the contract schema.
 */
export function buildConfirmedSummary(state: IntakeState, catalog: GuestCatalog | null): ConfirmedSummaryValue {
  const subcategory = findSubcategory(catalog, state.category, state.subcategory);
  const answers: ConfirmedSummaryValue['answers'] = [];
  for (const question of subcategory?.questions ?? []) {
    const value = state.answers[question.id];
    if (value === undefined || !isAnswerCompatible(question, value)) continue;
    answers.push({
      questionId: question.id,
      value: typeof value === 'string' ? value.trim() : typeof value === 'boolean' ? value : [...value],
    });
  }
  const freeText = state.freeText.trim();
  return ConfirmedSummary.parse({
    category: state.category ?? 'other',
    subcategory: subcategory ? subcategory.id : null,
    answers,
    freeText: freeText.length > 0 ? freeText : null,
    attachmentRefs: [],
    partial: state.partial,
  });
}

export function stepIndex(step: IntakeStep): number {
  return INTAKE_STEPS.indexOf(step);
}
