import en from '../en/certificate-letter.json' with { type: 'json' };
import he from '../he/certificate-letter.json' with { type: 'json' };
import es from '../es/certificate-letter.json' with { type: 'json' };
import { certificateLetter } from '../areas/certificate-letter';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `certificate-letter` rows, for words read in a language the caller names (see fromJson.ts). */
export const certificateLetterRows = /* @__PURE__ */ areaMap(certificateLetter, en, he, es);
export { certificateLetter };
