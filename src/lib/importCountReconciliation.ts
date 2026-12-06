/**
 * E-48: explain one spreadsheet import by row counts, not by inferred ledger amounts.
 * A row-count match is not accounting reconciliation or proof of durable balances.
 * Values here come from the source preview and the authenticated import response.
 */
export interface ImportCountInput {
  sourceRows: number;
  preparedRows: number;
  created: number;
  skipped: number;
  /** J-3: rows that updated a customer or vendor already there (0 when left out) */
  updated?: number;
}

export interface ImportCountResult {
  sourceRows: number;
  preparedRows: number;
  excludedBeforeSubmit: number;
  created: number;
  skipped: number;
  updated: number;
  accountedFor: number;
  unexplained: number;
  status: 'counts-explained' | 'review-required' | 'unavailable';
}

export function reconcileImportCounts(input: ImportCountInput): ImportCountResult {
  const { sourceRows, preparedRows, created, skipped, updated = 0 } = input;
  const valid = [sourceRows, preparedRows, created, skipped, updated].every(
    value => Number.isSafeInteger(value) && value >= 0,
  ) && preparedRows <= sourceRows && preparedRows > 0 &&
    Number.isSafeInteger(created + skipped + updated);
  const accountedFor = valid ? created + skipped + updated : 0;
  const unexplained = valid ? preparedRows - accountedFor : 0;
  return {
    sourceRows,
    preparedRows,
    excludedBeforeSubmit: valid ? sourceRows - preparedRows : 0,
    created,
    skipped,
    updated,
    accountedFor,
    unexplained,
    status: !valid ? 'unavailable' : unexplained === 0 && sourceRows === preparedRows
      ? 'counts-explained' : 'review-required',
  };
}
