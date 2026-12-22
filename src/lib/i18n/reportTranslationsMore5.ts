/** EU-G1: part 5 of the Reports strings (split to stay under the 800-line file limit). */
import type { ScreenStringEntry } from './screenTranslations';
import enReportsMore5 from '../../locales/en/reports-more5.json';
import heReportsMore5 from '../../locales/he/reports-more5.json';
import { reportsMore5 } from '../../locales/areas/reports-more5';
import { areaRows } from './fromJson';

export const REPORT_STRINGS_5: ScreenStringEntry[] = areaRows(reportsMore5, enReportsMore5, heReportsMore5);
