import en from '../en/setup-choices.json' with { type: 'json' };
import he from '../he/setup-choices.json' with { type: 'json' };
import es from '../es/setup-choices.json' with { type: 'json' };
import { setupChoicesWords } from '../areas/setup-choices';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `setup-choices` rows, for words read in a language the caller names (see fromJson.ts). */
export const setupChoicesRows = areaMap(setupChoicesWords, en, he, es);
export { setupChoicesWords };
