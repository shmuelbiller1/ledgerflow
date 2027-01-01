import en from '../locales/en/states.json' with { type: 'json' };
import { statesWords } from '../locales/areas/states';

/**
 * The word a person reads for a code the books keep: a status (`partially_paid`), a role, an account type, a way of
 * paying. Every language, English included, reads the translated row; a code without a row is shown with spaces.
 */
export function stateWord(code: string | null | undefined): string {
  if (!code) return '';
  const id = code.toLowerCase();
  return Object.hasOwn(en, id) ? statesWords.t(id as keyof typeof en) : code.replaceAll('_', ' ');
}
