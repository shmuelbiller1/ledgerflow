import en from '../en/tax-words.json' with { type: 'json' };
import he from '../he/tax-words.json' with { type: 'json' };
import es from '../es/tax-words.json' with { type: 'json' };
import { taxWords } from '../areas/tax-words';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `tax-words` rows, for words read in a language the caller names (see fromJson.ts). */
export const taxWordsRows = areaMap(taxWords, en, he, es);
export { taxWords };
