/** C-92: column headers of the report walk surface that had no translation key yet. */
import type { ScreenStringEntry } from './screenTranslations';
import enReportsMore8 from '../../locales/en/reports-more8.json';
import heReportsMore8 from '../../locales/he/reports-more8.json';
import { reportsMore8 } from '../../locales/areas/reports-more8';
import { areaRows } from './fromJson';

export const REPORT_STRINGS_8: ScreenStringEntry[] = areaRows(reportsMore8, enReportsMore8, heReportsMore8);
