import en from '../locales/en/states.json' with { type: 'json' };
import { BASE_LANGUAGE } from '../locales/config';
import { statesWords } from '../locales/areas/states';
import { chosenLanguage } from '../locales/table';

/**
 * The word a person reads for a code the books keep: a status (`partially_paid`), a role, an account type, a way of
 * paying. English shows the code itself with spaces, as it always did; a code without a row is shown the same way.
 */
export function stateWord(code: string | null | undefined): string {
  if (!code) return '';
  const id = code.toLowerCase();
  return chosenLanguage() !== BASE_LANGUAGE && Object.hasOwn(en, id) ? statesWords.t(id as keyof typeof en) : code.replaceAll('_', ' ');
}
