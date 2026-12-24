import en from '../en/activity.json' with { type: 'json' };
import he from '../he/activity.json' with { type: 'json' };
import es from '../es/activity.json' with { type: 'json' };
import { activityWords } from '../areas/activity';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `activity` rows, for words read in a language the caller names (see fromJson.ts). */
export const activityRows = areaMap(activityWords, en, he, es);
export { activityWords };
