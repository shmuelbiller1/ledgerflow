import en from '../en/helpers.json' with { type: 'json' };
import he from '../he/helpers.json' with { type: 'json' };
import es from '../es/helpers.json' with { type: 'json' };
import { helpersWords } from '../areas/helpers';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `helpers` rows, for words read in a language the caller names (see fromJson.ts). */
export const helpersRows = areaMap(helpersWords, en, he, es);
export { helpersWords };
