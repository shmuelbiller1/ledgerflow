import { LABEL_CHOICES } from '../../lib/businessPresets';
import { setupText } from '../../lib/i18n/setupTranslations';
import type { UiLanguage } from '../../lib/i18n/uiLanguage';
import { BASE_LANGUAGE } from '../../locales/config';
import type { DimensionDefinition } from '../../types';

/** One label the person wants, with the names they typed for it. */
export interface ChosenLabel { label: DimensionDefinition; names: string }

/** The names typed for a label, each once: "North, South" is two. */
export function namesOf(text: string): string[] {
  const seen = new Set<string>();
  return text.split(/[,;\n]/).map(name => name.trim()).filter(name => {
    const key = name.toLowerCase();
    if (!name || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The general labels in the reader's language, named as the ticked kinds name them (Warehouse for a wholesaler). */
export function labelChoices(suggested: readonly DimensionDefinition[], language: UiLanguage): DimensionDefinition[] {
  return LABEL_CHOICES.map(choice => {
    const from = suggested.find(d => d.id === choice.id);
    // the name on the screen is the name that is saved, so it is written in the language the person reads
    const name = language === BASE_LANGUAGE ? from?.name || choice.name : setupText(`setup.label.${choice.id}`, language);
    return { ...choice, name };
  });
}
