import en from '../en/books-tools.json' with { type: 'json' };
import he from '../he/books-tools.json' with { type: 'json' };
import es from '../es/books-tools.json' with { type: 'json' };
import { booksToolsWords } from '../areas/books-tools';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `books-tools` rows, for the tools that read them in a language the caller names. */
export const booksToolsRows = areaMap(booksToolsWords, en, he, es);
export { booksToolsWords };
