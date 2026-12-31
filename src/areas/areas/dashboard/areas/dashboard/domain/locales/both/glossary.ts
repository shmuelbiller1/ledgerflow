import en from '../en/glossary.json' with { type: 'json' };
import he from '../he/glossary.json' with { type: 'json' };
import es from '../es/glossary.json' with { type: 'json' };
import { glossaryWords } from '../areas/glossary';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `glossary` rows, for words read in a language the caller names (see fromJson.ts). */
export const glossaryRows = areaMap(glossaryWords, en, he, es);
export { glossaryWords };
