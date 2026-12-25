import en from '../en/flo-quality-shared.json' with { type: 'json' };
import he from '../he/flo-quality-shared.json' with { type: 'json' };
import es from '../es/flo-quality-shared.json' with { type: 'json' };
import { floQualityShared } from '../areas/flo-quality-shared';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `flo-quality-shared` rows, for words read in a language the caller names (see fromJson.ts). */
export const floQualitySharedRows = areaMap(floQualityShared, en, he, es);
export { floQualityShared };
