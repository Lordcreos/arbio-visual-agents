import { describe, expect, it } from 'vitest';
import type { ConfirmedSummary, GuestCatalog } from '@arbio/contracts';
import { sanitizeSummary } from './catalog.js';

const catalog: GuestCatalog = {
  version: 1,
  categories: [
    {
      id: 'apartment_equipment',
      labelKey: 'c.ae',
      subcategories: [
        {
          id: 'hot_water',
          labelKey: 's.hw',
          caseType: null,
          questions: [
            { id: 'radiators_also_cold', labelKey: 'q.r', type: 'boolean', options: [] },
            {
              id: 'since_when',
              labelKey: 'q.s',
              type: 'single',
              options: [
                { id: 'today', labelKey: 'o.t' },
                { id: 'longer', labelKey: 'o.l' },
              ],
            },
          ],
        },
      ],
    },
    { id: 'wifi', labelKey: 'c.w', subcategories: [] },
  ],
};

const base: ConfirmedSummary = {
  category: 'apartment_equipment',
  subcategory: 'hot_water',
  answers: [],
  freeText: null,
  attachmentRefs: [],
  partial: false,
};

describe('sanitizeSummary (AC21)', () => {
  it('keeps valid answers of the chosen subcategory', () => {
    const r = sanitizeSummary(
      {
        ...base,
        answers: [
          { questionId: 'radiators_also_cold', value: false },
          { questionId: 'since_when', value: 'today' },
        ],
      },
      catalog,
    );
    expect(r.summary.answers).toHaveLength(2);
    expect(r.droppedQuestionIds).toEqual([]);
  });

  it('drops unknown questions, wrong value types, unknown options and duplicates', () => {
    const r = sanitizeSummary(
      {
        ...base,
        answers: [
          { questionId: 'radiators_also_cold', value: 'yes' },
          { questionId: 'since_when', value: 'yesterday' },
          { questionId: 'not_in_catalog', value: true },
          { questionId: 'since_when', value: 'today' },
          { questionId: 'since_when', value: 'longer' },
        ],
      },
      catalog,
    );
    expect(r.summary.answers).toEqual([{ questionId: 'since_when', value: 'today' }]);
    expect(r.droppedQuestionIds).toEqual(['radiators_also_cold', 'since_when', 'not_in_catalog', 'since_when']);
  });

  it('clears subcategory and all answers when the category changes', () => {
    const r = sanitizeSummary(
      { ...base, category: 'wifi', answers: [{ questionId: 'radiators_also_cold', value: true }] },
      catalog,
    );
    expect(r.subcategoryCleared).toBe(true);
    expect(r.summary.subcategory).toBeNull();
    expect(r.summary.answers).toEqual([]);
  });
});
