import { screenTextPart } from '../screenTextPart';
import enScreenTransactionsDrillDown from '../../../locales/en/screen-transactions-drill-down.json';
import heScreenTransactionsDrillDown from '../../../locales/he/screen-transactions-drill-down.json';
import { screenTransactionsDrillDown } from '../../../locales/areas/screen-transactions-drill-down';
import { areaRows } from '../fromJson';

/** G-6 round 2: the "where this number comes from" drill-down opened from report and dashboard figures (shared). */
export const DRILL_DOWN_TEXT = screenTextPart('transactions', areaRows(screenTransactionsDrillDown, enScreenTransactionsDrillDown, heScreenTransactionsDrillDown));
