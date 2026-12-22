/** EU-G1: the second half of the Reports strings (split to stay under the 800-line file limit). */
import type { ScreenStringEntry } from './screenTranslations';
import { EVEN_MORE_REPORT_STRINGS } from './reportTranslationsMore2';
import { LAST_REPORT_STRINGS } from './reportTranslationsMore3';
import { FIFTH_REPORT_STRINGS } from './reportTranslationsMore4';
import { REPORT_STRINGS_5 } from './reportTranslationsMore5';
import { REPORT_STRINGS_6 } from './reportTranslationsMore6';
import { REPORT_STRINGS_7 } from './reportTranslationsMore7';
import { REPORT_STRINGS_8 } from './reportTranslationsMore8';
import { REPORT_STRINGS_9 } from './reportTranslationsMore9';
import enReportsMore from '../../locales/en/reports-more.json';
import heReportsMore from '../../locales/he/reports-more.json';
import { reportsMore } from '../../locales/areas/reports-more';
import enReportsR11 from '../../locales/en/reports-r11.json';
import heReportsR11 from '../../locales/he/reports-r11.json';
import { reportsR11 } from '../../locales/areas/reports-r11';
import { areaRows } from './fromJson';


/** R-11 (#926 tail): the empty, capped and next-step sentences the report family gained. */
export const R11_REPORT_STRINGS: ScreenStringEntry[] = areaRows(reportsR11, enReportsR11, heReportsR11);

export const MORE_REPORT_STRINGS: ScreenStringEntry[] = [
  ...areaRows(reportsMore, enReportsMore, heReportsMore),
  ...EVEN_MORE_REPORT_STRINGS,
  ...LAST_REPORT_STRINGS,
  ...FIFTH_REPORT_STRINGS,
  ...REPORT_STRINGS_5,
  ...REPORT_STRINGS_6,
  ...REPORT_STRINGS_7,
  ...REPORT_STRINGS_8,
  ...REPORT_STRINGS_9,
  ...R11_REPORT_STRINGS,
];
