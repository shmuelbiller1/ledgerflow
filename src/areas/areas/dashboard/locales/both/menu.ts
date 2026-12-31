import en from '../en/menu.json' with { type: 'json' };
import he from '../he/menu.json' with { type: 'json' };
import es from '../es/menu.json' with { type: 'json' };
import { menuWords } from '../areas/menu';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `menu` rows, for words read in a language the caller names (see fromJson.ts). */
export const menuRows = areaMap(menuWords, en, he, es);
export { menuWords };
