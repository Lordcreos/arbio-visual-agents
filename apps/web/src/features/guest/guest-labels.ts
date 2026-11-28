import type { IntakeCategory } from '@arbio/contracts';
import { isTranslationKey, type I18nContextValue } from '../../i18n';

type Translator = Pick<I18nContextValue, 'tDynamic'>;

/**
 * Translates a catalog / contract-provided key. Returns null when the dictionary has no entry so the
 * UI can show the honest empty value instead of a generic error string.
 */
export function labelFor(i18n: Translator, key: string | null | undefined): string | null {
  if (!key || !isTranslationKey(key)) return null;
  return i18n.tDynamic(key);
}

/** Catalog label keys follow knowledge/guest_catalog.yaml conventions. */
export function categoryLabel(i18n: Translator, category: IntakeCategory): string | null {
  return labelFor(i18n, `intake.category.${category}`);
}

export function subcategoryLabel(
  i18n: Translator,
  category: IntakeCategory,
  subcategory: string | null,
): string | null {
  if (!subcategory) return null;
  return labelFor(i18n, `intake.subcategory.${category}.${subcategory}`);
}
