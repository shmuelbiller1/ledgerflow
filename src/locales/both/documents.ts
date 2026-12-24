import en from '../en/documents.json' with { type: 'json' };
import he from '../he/documents.json' with { type: 'json' };
import es from '../es/documents.json' with { type: 'json' };
import { documentsWords } from '../areas/documents';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `documents` rows, for words read in a language the caller names (see fromJson.ts). */
export const documentsRows = areaMap(documentsWords, en, he, es);
export { documentsWords };
