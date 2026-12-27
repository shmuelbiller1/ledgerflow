import en from '../en/action-words.json' with { type: 'json' };
import he from '../he/action-words.json' with { type: 'json' };
import es from '../es/action-words.json' with { type: 'json' };
import { actionWordsWords } from '../areas/action-words';
import { areaMap } from '../../lib/i18n/fromJson';

/** What people call things when they ask for an action: English has the words the search knows, the others every way it is said, with commas between. */
export const actionWordsRows = areaMap(actionWordsWords, en, he, es);
export { actionWordsWords };
