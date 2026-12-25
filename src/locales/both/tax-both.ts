import en from '../en/tax-both.json' with { type: 'json' };
import he from '../he/tax-both.json' with { type: 'json' };
import es from '../es/tax-both.json' with { type: 'json' };
import { taxBoth } from '../areas/tax-both';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `tax-both` rows, for words read in a language the caller names (see fromJson.ts). */
export const taxBothRows = areaMap(taxBoth, en, he, es);
export { taxBoth };
