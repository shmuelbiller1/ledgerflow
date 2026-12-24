import en from '../en/support-copy.json' with { type: 'json' };
import he from '../he/support-copy.json' with { type: 'json' };
import es from '../es/support-copy.json' with { type: 'json' };
import { supportCopyWords } from '../areas/support-copy';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `support-copy` rows, for words read in a language the caller names (see fromJson.ts). */
export const supportCopyRows = areaMap(supportCopyWords, en, he, es);
export { supportCopyWords };
