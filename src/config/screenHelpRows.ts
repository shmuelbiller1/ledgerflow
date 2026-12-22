import en from '../locales/en/screen-help.json';
import he from '../locales/he/screen-help.json';
import { screenHelp } from '../locales/areas/screen-help';
import { areaRows } from '../lib/i18n/fromJson';

/**
 * I18N-2: `SCREEN_HELP` (English) and `SCREEN_HELP_HE` (Hebrew) were two hand-kept maps of the same 234
 * sentences, one column each, in `src/config/screenHelp.ts` and `screenHelpHe.ts`. Both read this table
 * now, in each file's own shape: `{ group: { screen: text } }`, in the order the rows were written.
 */
const ROWS = areaRows(screenHelp, en, he);

export function groupedScreenHelp(column: 'en' | 'he'): Record<string, Record<string, string>> {
  const grouped: Record<string, Record<string, string>> = {};
  for (const row of ROWS) {
    const split = row.key.indexOf('.');
    const group = row.key.slice(0, split);
    const id = row.key.slice(split + 1);
    (grouped[group] ??= {})[id] = row[column];
  }
  return grouped;
}
