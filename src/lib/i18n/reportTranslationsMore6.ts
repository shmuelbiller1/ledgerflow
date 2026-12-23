/** EU-G1: part 6 of the Reports strings (split to stay under the 800-line file limit). */
import type { ScreenStringEntry } from './screenTranslations';
import enReportsMore6 from '../../locales/en/reports-more6.json';
import heReportsMore6 from '../../locales/he/reports-more6.json';
import { reportsMore6 } from '../../locales/areas/reports-more6';
import { areaRows } from './fromJson';

export const REPORT_STRINGS_6: ScreenStringEntry[] = areaRows(reportsMore6, enReportsMore6, heReportsMore6);
