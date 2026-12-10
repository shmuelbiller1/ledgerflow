import type { ReceiptFollowUpRow } from './receiptFollowUp';
import { formatCurrency } from './moneyFormat';
import { toCsv, type CsvValue } from './csvExport';

export const RECEIPT_FOLLOW_UP_CSV_HEADERS = [
  'Receipt', 'Vendor', 'Bill', 'Received on', 'Age (days)', 'Bill amount', 'Currency', 'Bank match status',
] as const;

/** Export only authorized metadata rows; never include receipt URLs or file bytes. */
export function receiptFollowUpCsvRows(rows: readonly ReceiptFollowUpRow[]): CsvValue[][] {
  return rows.map(row => [
    row.receiptName,
    row.vendorName,
    row.billNumber,
    row.receivedAt.slice(0, 10),
    String(row.ageDays),
    row.amountCents === null || !row.currency ? '' : formatCurrency(row.amountCents, row.currency),
    row.currency || '',
    row.bankStatus === 'unmatched' ? 'No bank line matched' : 'Bank match not checked',
  ]);
}

/** String form for focused export-contract tests; browser downloads use the shared downloadCsv helper. */
export function buildReceiptFollowUpCsv(rows: readonly ReceiptFollowUpRow[]): string {
  return toCsv([...RECEIPT_FOLLOW_UP_CSV_HEADERS], receiptFollowUpCsvRows(rows));
}

export function receiptFollowUpCsvFilename(asOf: string): string {
  const date = /^\d{4}-\d{2}-\d{2}/.exec(asOf)?.[0] || 'export';
  return `receipt-follow-up-${date}.csv`;
}
