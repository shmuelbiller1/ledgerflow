import type { BankStatementLine, ChartAccount } from '../types';
import { csvMoneyForBook, type CsvValue } from './csvExport';

/**
 * B-5: one row per bank line with where it came from, so an accountant can trace any line back to the bank
 * file. Only what is saved on the line: the source and import batch are server-written; the file and row are
 * what the browser reported at import, and the headers say so. Nothing here changes a line or an entry.
 */
export const BANK_LINE_DETAILS_HEADERS = [
  'Date', 'Description', 'Amount', 'Currency', 'Status', 'Bank account', 'Source', 'Import batch',
  'Import file (reported by the import, not verified)', 'Import row (reported by the import, not verified)',
  'Matched entry ID', 'Line ID',
] as const;

const STATUS: Record<BankStatementLine['status'], string> = { pending: 'To review', matched: 'Matched', ignored: 'Ignored' };

/** The same words as the details panel; an unknown source is written as saved, a missing one as not recorded. */
function sourceText(source: string | undefined): string {
  if (source === 'plaid') return 'Bank feed (Plaid)';
  if (source === 'statement_import') return 'Statement import';
  return source?.trim() || 'Not recorded';
}

/**
 * The lines of one bank account (`'all'` for every account; a line without an account is in every view, as on
 * the screen), oldest first, then by import batch and row so a file's lines stay in file order. A line's amount
 * is in its own currency's minor units (a Plaid line may differ from the books), the books' otherwise.
 */
export function bankLineDetailsRows(lines: readonly BankStatementLine[], options: {
  accountId: string; bookCurrency: string; accounts: readonly Pick<ChartAccount, 'id' | 'name' | 'code'>[];
}): CsvValue[][] {
  const accountName = new Map(options.accounts.map(account => [account.id, account.code ? `${account.code} - ${account.name}` : account.name]));
  return lines
    .filter(line => options.accountId === 'all' || !line.accountId || line.accountId === options.accountId)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date) || (a.importBatchId ?? '').localeCompare(b.importBatchId ?? '')
      || (a.importRow ?? Number.MAX_SAFE_INTEGER) - (b.importRow ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id))
    .map(line => {
      const currency = (line.currency || options.bookCurrency).trim().toUpperCase();
      return [
        line.date, line.description, csvMoneyForBook(currency)(line.amountCents), currency, STATUS[line.status] ?? line.status,
        line.accountId ? accountName.get(line.accountId) ?? line.accountId : '', sourceText(line.source), line.importBatchId ?? '',
        line.importFile ?? '', line.importRow ?? '', line.matchedTransactionId ?? '', line.id,
      ];
    });
}
