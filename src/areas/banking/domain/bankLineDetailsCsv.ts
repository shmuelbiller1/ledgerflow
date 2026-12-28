import type { BankStatementLine, ChartAccount } from '../../../types';
import { csvMoneyForBook, type CsvValue } from '../../../lib/csvExport';
import { importWords } from '../../../locales/areas/import-words';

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

const STATUS: Record<BankStatementLine['status'], string> = { get pending() { return importWords.t('bankLineDetailsCsv.review'); }, get matched() { return importWords.t('bankLineDetailsCsv.matched'); }, get ignored() { return importWords.t('bankLineDetailsCsv.ignored'); } };

/** The same words as the details panel; an unknown source is written as saved, a missing one as not recorded. */
function sourceText(source: string | undefined): string {
  if (source === 'plaid') return importWords.t('bankLineDetailsCsv.bankFeedPlaid');
  if (source === 'statement_import') return importWords.t('bankLineDetailsCsv.statementImport');
  return source?.trim() || importWords.t('bankLineDetailsCsv.notRecorded');
}

/** Only the open books' lines: a list still holding another workspace's rows never leaks them into the file. */
export function bankLinesOfWorkspace(lines: readonly BankStatementLine[], workspaceId: string): BankStatementLine[] {
  return lines.filter(line => line.workspaceId === workspaceId);
}

/**
 * The lines of one workspace and bank account (`'all'` for every account; a line without an account is in every
 * view, as on the screen), sorted by date first; within one date by import batch, then by row (a line without a
 * row last), then by line id, so a file's lines on the same day stay in file order. A line's amount is in its own
 * currency's minor units (a Plaid line may differ from the books), the books' otherwise. Account names are read
 * only from the same workspace's chart.
 */
export function bankLineDetailsRows(lines: readonly BankStatementLine[], options: {
  workspaceId: string; accountId: string; bookCurrency: string;
  accounts: readonly Pick<ChartAccount, 'id' | 'name' | 'code' | 'workspaceId'>[];
}): CsvValue[][] {
  const accountName = new Map(options.accounts.filter(account => account.workspaceId === options.workspaceId)
    .map(account => [account.id, account.code ? `${account.code} - ${account.name}` : account.name]));
  return bankLinesOfWorkspace(lines, options.workspaceId)
    .filter(line => options.accountId === 'all' || !line.accountId || line.accountId === options.accountId)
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
