/**
 * #1319 line 92: the rule outcome viewer's evidence trail. Each condition that held, each fact still to be verified,
 * the rule that replaced another, and what is left for a person, in words instead of codes.
 */
import type { ScreenStringEntry } from './screenTranslations';
import enReportsMore9 from '../../locales/en/reports-more9.json';
import heReportsMore9 from '../../locales/he/reports-more9.json';
import { reportsMore9 } from '../../locales/areas/reports-more9';
import { areaRows } from './fromJson';

export const REPORT_STRINGS_9: ScreenStringEntry[] = areaRows(reportsMore9, enReportsMore9, heReportsMore9);
