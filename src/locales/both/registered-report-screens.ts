import en from '../en/registered-report-screens.json' with { type: 'json' };
import he from '../he/registered-report-screens.json' with { type: 'json' };
import es from '../es/registered-report-screens.json' with { type: 'json' };
import { registeredReportScreens } from '../areas/registered-report-screens';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `registered-report-screens` rows, for words read in a language the caller names (see fromJson.ts). */
export const registeredReportScreensRows = /* @__PURE__ */ areaMap(registeredReportScreens, en, he, es);
export { registeredReportScreens };
