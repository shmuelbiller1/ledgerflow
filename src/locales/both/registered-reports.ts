import en from '../en/registered-reports.json' with { type: 'json' };
import he from '../he/registered-reports.json' with { type: 'json' };
import es from '../es/registered-reports.json' with { type: 'json' };
import { registeredReportsWords } from '../areas/registered-reports';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `registered-reports` rows, for words read in a language the caller names (see fromJson.ts). */
export const registeredReportsRows = areaMap(registeredReportsWords, en, he, es);
export { registeredReportsWords };
