import en from '../en/app-words.json' with { type: 'json' };
import he from '../he/app-words.json' with { type: 'json' };
import es from '../es/app-words.json' with { type: 'json' };
import { appWords } from '../areas/app-words';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `app-words` rows, for words read in a language the caller names (see fromJson.ts). */
export const appWordsRows = areaMap(appWords, en, he, es);
export { appWords };
