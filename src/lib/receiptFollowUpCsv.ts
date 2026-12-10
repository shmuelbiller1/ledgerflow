import type { ReceiptFollowUpRow } from './receiptFollowUp';
import { formatCurrency } from './moneyFormat';

const HEADERS = [
  'Receipt', 'Vendor', 'Bill', 'Received on', 'Age (days)', 'Bill amount', 'Currency', 'Bank match status',
] as const;

function csvCell(value: string): string {
  // Prevent spreadsheet formula execution from names supplied by uploaded files or imported bill records.
  const safe = /^[\t\r\n ]*[=+\-@]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

/** Export only the already-authorized metadata rows currently shown in the inbox; never include receipt URLs. */
export function buildReceiptFollowUpCsv(rows: readonly ReceiptFollowUpRow[]): string {
  const records = rows.map(row => [
    row.receiptName,
    row.vendorName,
    row.billNumber,
    row.receivedAt.slice(0, 10),
    String(row.ageDays),
    row.amountCents === null || !row.currency ? '' : formatCurrency(row.amountCents, row.currency),
    row.currency || '',
    row.bankStatus === 'unmatched' ? 'No bank line matched' : 'Bank match not checked',
  ]);
  return [HEADERS, ...records].map(record => record.map(csvCell).join(',')).join('\r\n');
}

export function receiptFollowUpCsvFilename(asOf: string): string {
  const date = /^\d{4}-\d{2}-\d{2}/.exec(asOf)?.[0] || 'export';
  return `receipt-follow-up-${date}.csv`;
}
