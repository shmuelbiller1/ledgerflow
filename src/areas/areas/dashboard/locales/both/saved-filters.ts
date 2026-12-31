import en from '../en/saved-filters.json' with { type: 'json' };
import he from '../he/saved-filters.json' with { type: 'json' };
import es from '../es/saved-filters.json' with { type: 'json' };
import { savedFiltersWords } from '../areas/saved-filters';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `saved-filters` rows, for words read in a language the caller names (see fromJson.ts). */
export const savedFiltersRows = areaMap(savedFiltersWords, en, he, es);
export { savedFiltersWords };
