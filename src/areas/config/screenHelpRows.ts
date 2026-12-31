// `with { type: 'json' }`: the browser bundle does not need it (Vite reads JSON), but Playwright loads
// a spec's whole import graph as Node ESM (`playwright test --list`), and Node refuses a JSON module
// without the attribute — which took browser shard 1 down before a single test ran.
import en from '../locales/en/screen-help.json' with { type: 'json' };
import he from '../locales/he/screen-help.json' with { type: 'json' };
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
