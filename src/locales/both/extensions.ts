import en from '../en/extensions.json' with { type: 'json' };
import he from '../he/extensions.json' with { type: 'json' };
import es from '../es/extensions.json' with { type: 'json' };
import { extensionsWords } from '../areas/extensions';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `extensions` rows, for words read in a language the caller names (see fromJson.ts). */
export const extensionsRows = areaMap(extensionsWords, en, he, es);
export { extensionsWords };
