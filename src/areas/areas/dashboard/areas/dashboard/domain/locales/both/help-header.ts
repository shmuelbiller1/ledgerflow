import en from '../en/help-header.json' with { type: 'json' };
import he from '../he/help-header.json' with { type: 'json' };
import es from '../es/help-header.json' with { type: 'json' };
import { helpHeaderWords } from '../areas/help-header';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `help-header` rows, for words read in a language the caller names (see fromJson.ts). */
export const helpHeaderRows = /* @__PURE__ */ areaMap(helpHeaderWords, en, he, es);
export { helpHeaderWords };
