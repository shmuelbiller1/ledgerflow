import en from '../en/remedies.json' with { type: 'json' };
import he from '../he/remedies.json' with { type: 'json' };
import es from '../es/remedies.json' with { type: 'json' };
import { remediesWords } from '../areas/remedies';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `remedies` rows, for words read in a language the caller names (see fromJson.ts). */
export const remediesRows = /* @__PURE__ */ areaMap(remediesWords, en, he, es);
export { remediesWords };
