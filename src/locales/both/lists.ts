import en from '../en/lists.json' with { type: 'json' };
import he from '../he/lists.json' with { type: 'json' };
import es from '../es/lists.json' with { type: 'json' };
import { listsWords } from '../areas/lists';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `lists` rows, for words read in a language the caller names (see fromJson.ts). */
export const listsRows = areaMap(listsWords, en, he, es);
export { listsWords };
