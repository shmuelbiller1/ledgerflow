/** EU-G1: the third part of the Reports strings (split to stay under the 800-line file limit). */
import type { ScreenStringEntry } from './screenTranslations';
import enReportsMore2 from '../../locales/en/reports-more2.json';
import heReportsMore2 from '../../locales/he/reports-more2.json';
import { reportsMore2 } from '../../locales/areas/reports-more2';
import { areaRows } from './fromJson';

export const EVEN_MORE_REPORT_STRINGS: ScreenStringEntry[] = areaRows(reportsMore2, enReportsMore2, heReportsMore2);
