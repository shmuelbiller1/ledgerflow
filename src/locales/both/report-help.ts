import en from '../en/report-help.json' with { type: 'json' };
import he from '../he/report-help.json' with { type: 'json' };
import es from '../es/report-help.json' with { type: 'json' };
import { reportHelpWords } from '../areas/report-help';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `report-help` rows, for words read in a language the caller names (see fromJson.ts). */
export const reportHelpRows = areaMap(reportHelpWords, en, he, es);
export { reportHelpWords };
