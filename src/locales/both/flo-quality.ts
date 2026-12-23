import en from '../en/flo-quality.json' with { type: 'json' };
import he from '../he/flo-quality.json' with { type: 'json' };
import { floQuality } from '../areas/flo-quality';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `flo-quality` rows, for words read in a language the caller names (see fromJson.ts). */
export const floQualityRows = areaMap(floQuality, en, he);
export { floQuality as floQualityWords };
