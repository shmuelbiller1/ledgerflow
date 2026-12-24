import en from '../en/system-glossary.json' with { type: 'json' };
import he from '../he/system-glossary.json' with { type: 'json' };
import es from '../es/system-glossary.json' with { type: 'json' };
import { systemGlossaryWords } from '../areas/system-glossary';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `system-glossary` rows, for words read in a language the caller names (see fromJson.ts). */
export const systemGlossaryRows = /* @__PURE__ */ areaMap(systemGlossaryWords, en, he, es);
export { systemGlossaryWords };
