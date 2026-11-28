import { describe, expect, it } from 'vitest';
import { buildCatalog } from '../__tests__/fixtures';
import { buildConfirmedSummary, createIntakeReducer, INITIAL_INTAKE_STATE, type IntakeAction, type IntakeState } from './intake-model';

const catalog = buildCatalog();
const reduce = createIntakeReducer(catalog);
const run = (actions: readonly IntakeAction[], from: IntakeState = INITIAL_INTAKE_STATE) => actions.reduce(reduce, from);

describe('guided intake reducer (WP-P2)', () => {
  it('walks category → subcategory → questions → check → channel', () => {
    const state = run([
      { type: 'select_category', category: 'apartment_equipment' },
      { type: 'select_subcategory', subcategory: 'hot_water' },
      { type: 'answer', questionId: 'radiators_also_cold', value: true },
      { type: 'questions_done' },
      { type: 'summary_confirmed' },
    ]);
    expect(state.step).toBe('channel');
    expect(state.answers).toEqual({ radiators_also_cold: true });
  });

  it('changing category clears all answers and the subcategory (AC21)', () => {
    const answered = run([
      { type: 'select_category', category: 'apartment_equipment' },
      { type: 'select_subcategory', subcategory: 'hot_water' },
      { type: 'answer', questionId: 'since_when', value: 'this_morning' },
    ]);
    const changed = reduce(answered, { type: 'select_category', category: 'wifi' });
    expect(changed.category).toBe('wifi');
    expect(changed.subcategory).toBeNull();
    expect(changed.answers).toEqual({});
    expect(changed.step).toBe('subcategory');
  });

  it('changing subcategory drops answers that are incompatible with the new questions', () => {
    const answered = run([
      { type: 'select_category', category: 'apartment_equipment' },
      { type: 'select_subcategory', subcategory: 'hot_water' },
      { type: 'answer', questionId: 'since_when', value: 'this_morning' }, // option not offered by `appliance`
      { type: 'answer', questionId: 'radiators_also_cold', value: false }, // question not in `appliance`
    ]);
    expect(reduce(answered, { type: 'select_subcategory', subcategory: 'appliance' }).answers).toEqual({});
  });

  it('re-selecting the same subcategory keeps its answers', () => {
    const state = run([
      { type: 'select_category', category: 'apartment_equipment' },
      { type: 'select_subcategory', subcategory: 'appliance' },
      { type: 'answer', questionId: 'technician_access_allowed', value: true },
      { type: 'go_to', step: 'subcategory' },
      { type: 'select_subcategory', subcategory: 'appliance' },
    ]);
    expect(state.answers).toEqual({ technician_access_allowed: true });
  });

  it('removing an answer (toggle off) deletes it', () => {
    const state = run([
      { type: 'select_category', category: 'wifi' },
      { type: 'select_subcategory', subcategory: 'slow' },
      { type: 'answer', questionId: 'all_devices', value: true },
      { type: 'answer', questionId: 'all_devices', value: null },
    ]);
    expect(state.answers).toEqual({});
  });

  it('urgent shortcut skips questions, marks partial and defaults the category', () => {
    const state = reduce(INITIAL_INTAKE_STATE, { type: 'urgent' });
    expect(state).toMatchObject({ step: 'check', urgent: true, partial: true, category: 'other' });
    expect(reduce(state, { type: 'back' }).step).toBe('subcategory');
  });

  it('"not sure" jumps to the summary as a partial statement', () => {
    const state = run([{ type: 'select_category', category: 'wifi' }, { type: 'not_sure' }]);
    expect(state).toMatchObject({ step: 'check', partial: true });
  });

  it('back from check returns to the step that owns the last answers', () => {
    const state = run([
      { type: 'select_category', category: 'apartment_equipment' },
      { type: 'select_subcategory', subcategory: 'hot_water' },
      { type: 'questions_done' },
      { type: 'back' },
    ]);
    expect(state.step).toBe('questions');
  });
});

describe('buildConfirmedSummary', () => {
  it('sends only current-branch answers in catalog order, validated by the contract', () => {
    const state = run([
      { type: 'select_category', category: 'apartment_equipment' },
      { type: 'select_subcategory', subcategory: 'hot_water' },
      { type: 'answer', questionId: 'vulnerable_or_child', value: true },
      { type: 'answer', questionId: 'since_when', value: 'this_morning' },
      { type: 'set_free_text', text: '  toddler in the flat  ' },
    ]);
    expect(buildConfirmedSummary(state, catalog)).toEqual({
      category: 'apartment_equipment',
      subcategory: 'hot_water',
      answers: [
        { questionId: 'since_when', value: 'this_morning' },
        { questionId: 'vulnerable_or_child', value: true },
      ],
      freeText: 'toddler in the flat',
      attachmentRefs: [],
      partial: false,
    });
  });

  it('builds a valid partial summary for the urgent path without a catalog', () => {
    const state = reduce(INITIAL_INTAKE_STATE, { type: 'urgent' });
    expect(buildConfirmedSummary(state, null)).toMatchObject({
      category: 'other',
      subcategory: null,
      answers: [],
      freeText: null,
      partial: true,
    });
  });
});
