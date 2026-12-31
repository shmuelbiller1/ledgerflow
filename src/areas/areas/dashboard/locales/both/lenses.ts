import en from '../en/lenses.json' with { type: 'json' };
import he from '../he/lenses.json' with { type: 'json' };
import es from '../es/lenses.json' with { type: 'json' };
import { lensesWords } from '../areas/lenses';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `lenses` rows, for words read in a language the caller names (see fromJson.ts). */
export const lensesRows = areaMap(lensesWords, en, he, es);
export { lensesWords };
