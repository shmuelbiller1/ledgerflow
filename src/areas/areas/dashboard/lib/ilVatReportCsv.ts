import { csvMoneyForCurrency } from './csvExport';
import type { IlVatReturn } from '../areas/tax/domain/tax/ilVatReturn';

/**
 * The CSV amount column names the currency the figures are actually in. The Israel VAT screen
 * passes the workspace's base currency: `israelVatReturn` returns home-currency cents, so labeling
 * a USD workspace's figures "NIS" would be false. The ILS default keeps standalone panel callers
 * and older exported files consistent.
 */
export function ilVatReportCsvHeaders(currency = 'ILS'): string[] {
  return [
    'Code',
    'Field (English)',
    'Field (Hebrew)',
    `Amount (${currency})`,
  ];
}

/** The default headers for an ILS workspace; kept as a constant for existing callers and tests. */
export const IL_VAT_REPORT_CSV_HEADERS: string[] = ilVatReportCsvHeaders('ILS');

/**
 * Bilingual Form 836 CSV rows for one return. Amounts are plain decimals from integer cents via
 * the shared `csvMoney` writer (no division by 100, which can lose a cent at large magnitudes).
 * Box 7 is a positive reclaim amount when the return is negative. Pure; nothing is filed.
 */
export function ilVatReportCsvRows(report: IlVatReturn, currency = 'ILS'): Array<Array<string | number>> {
  // The amount column is labelled with this currency, so its figures must be in that currency's
  // minor units: an ILS report is 2 digits, but the same writer is right if a book files in JPY.
  // a local writer, named apart from the two-decimal csvMoney helper it replaces
  const money = csvMoneyForCurrency(/^[A-Z]{3}$/.test(String(currency).toUpperCase()) ? String(currency).toUpperCase() : 'ILS');
  return [
    ['Header', 'VAT Registration', 'מספר עוסק מורשה', report.registration.split(':').pop() || report.registration],
    ['Header', 'Start Date', 'מתאריך', report.startDate],
    ['Header', 'End Date', 'עד תאריך', report.endDate],
    ['Header', 'Document Count', 'מספר מסמכים', report.documentCount],
    ['Box 1', 'Taxable sales (excluding VAT)', 'עסקאות חייבות במס (ללא מע״מ)', money(report.taxableSalesCents)],
    ['Box 2', 'Output VAT', 'מע״מ עסקאות', money(report.outputVatCents)],
    ['Box 3', 'Zero-rated sales', 'עסקאות בשיעור אפס', money(report.zeroRatedSalesCents)],
    ['Box 4', 'Exempt sales', 'עסקאות פטורות', money(report.exemptSalesCents)],
    ['Box 5', 'Input VAT on fixed assets (equipment)', 'מס תשומות על ציוד', money(report.fixedAssetInputVatCents)],
    ['Box 6', 'Input VAT on other purchases', 'מס תשומות אחרות', money(report.otherInputVatCents)],
    ['Box 7', report.toPayCents >= 0 ? 'VAT to pay' : 'VAT to reclaim', report.toPayCents >= 0 ? 'סכום לתשלום' : 'סכום להחזר', money(Math.abs(report.toPayCents))],
  ];
}
