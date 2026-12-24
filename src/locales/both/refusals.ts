import en from '../en/refusals.json' with { type: 'json' };
import he from '../he/refusals.json' with { type: 'json' };
import es from '../es/refusals.json' with { type: 'json' };
import { refusals } from '../areas/refusals';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `refusals` rows, for words read in a language the caller names (see fromJson.ts). */
export const refusalsRows = areaMap(refusals, en, he, es);
export { refusals as refusalsWords };
