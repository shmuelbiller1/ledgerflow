/** EU-G1: the fifth part of the Reports strings (split to stay under the 800-line file limit). */
import type { ScreenStringEntry } from './screenTranslations';
import enReportsMore4 from '../../locales/en/reports-more4.json';
import heReportsMore4 from '../../locales/he/reports-more4.json';
import { reportsMore4 } from '../../locales/areas/reports-more4';
import { areaRows } from './fromJson';

export const FIFTH_REPORT_STRINGS: ScreenStringEntry[] = areaRows(reportsMore4, enReportsMore4, heReportsMore4);
