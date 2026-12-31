import en from '../en/entity-facts.json' with { type: 'json' };
import he from '../he/entity-facts.json' with { type: 'json' };
import es from '../es/entity-facts.json' with { type: 'json' };
import { entityFactsWords } from '../areas/entity-facts';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `entity-facts` rows, for words read in a language the caller names (see fromJson.ts). */
export const entityFactsRows = areaMap(entityFactsWords, en, he, es);
export { entityFactsWords };
