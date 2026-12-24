import en from '../en/first-month.json' with { type: 'json' };
import he from '../he/first-month.json' with { type: 'json' };
import es from '../es/first-month.json' with { type: 'json' };
import { firstMonthWords } from '../areas/first-month';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `first-month` rows, for words read in a language the caller names (see fromJson.ts). */
export const firstMonthRows = areaMap(firstMonthWords, en, he, es);
export { firstMonthWords };
