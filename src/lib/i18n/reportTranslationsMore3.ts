/** EU-G1: the fourth part of the Reports strings (split to stay under the 800-line file limit). */
import type { ScreenStringEntry } from './screenTranslations';
import enReportsMore3 from '../../locales/en/reports-more3.json';
import heReportsMore3 from '../../locales/he/reports-more3.json';
import { reportsMore3 } from '../../locales/areas/reports-more3';
import { areaRows } from './fromJson';

export const LAST_REPORT_STRINGS: ScreenStringEntry[] = areaRows(reportsMore3, enReportsMore3, heReportsMore3);
