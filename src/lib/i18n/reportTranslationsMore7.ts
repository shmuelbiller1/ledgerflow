/** EU-G1: part 7 of the Reports strings — T-10 EC Sales List and T-11 Intrastat. */
import type { ScreenStringEntry } from './screenTranslations';
import enReportsMore7 from '../../locales/en/reports-more7.json';
import heReportsMore7 from '../../locales/he/reports-more7.json';
import { reportsMore7 } from '../../locales/areas/reports-more7';
import { areaRows } from './fromJson';

export const REPORT_STRINGS_7: ScreenStringEntry[] = areaRows(reportsMore7, enReportsMore7, heReportsMore7);
