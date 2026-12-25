import en from '../en/help-articles.json' with { type: 'json' };
import he from '../he/help-articles.json' with { type: 'json' };
import es from '../es/help-articles.json' with { type: 'json' };
import { helpArticlesWords } from '../areas/help-articles';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `help-articles` rows, for words read in a language the caller names (see fromJson.ts). */
export const helpArticlesRows = areaMap(helpArticlesWords, en, he, es);
export { helpArticlesWords };
