import type { ColumnMapping } from '../../../lib/importColumnMaps';

/** Column mapping guessed from a CSV header row, and whether the guess is complete enough to skip manual mapping. */
export interface DetectedBankCsvColumns {
  mapping: ColumnMapping;
  confident: boolean;
}

/** A mapping is complete when date, description and one amount shape (single amount or debit and credit) are set on different columns. */
export function isCompleteBankMapping(mapping: Pick<ColumnMapping, 'date' | 'description' | 'amount' | 'debit' | 'credit'>): boolean {
  if (mapping.date < 0 || mapping.description < 0 || mapping.date === mapping.description) return false;
  const amountShape = mapping.amount >= 0
    ? mapping.amount !== mapping.date && mapping.amount !== mapping.description
    : mapping.debit >= 0 && mapping.credit >= 0
      && mapping.debit !== mapping.credit
      && mapping.debit !== mapping.date && mapping.debit !== mapping.description
      && mapping.credit !== mapping.date && mapping.credit !== mapping.description;
  return amountShape;
}

/** Read likely Date, Description, Amount (or Debit/Credit) columns from the header row. Never marks overlapping columns as confident. */
export function detectBankCsvColumns(firstRow: readonly string[]): DetectedBankCsvColumns {
  const header = firstRow.map(h => h.toLowerCase());
  const find = (test: (h: string) => boolean) => header.findIndex(test);
  const dateIdx = find(h => h.includes('date') || h.includes('time') || h.includes('posted'));
  const descIdx = find(h => h.includes('desc') || h.includes('narrat') || h.includes('payee') || h.includes('title') || h.includes('name') || h.includes('merchant'));
  const amtIdx = find(h => h.includes('amount') || h.includes('total') || h.includes('net') || h.includes('sum'));
  const debitIdx = find(h => h.includes('debit') || h.includes('withdraw') || h.includes('out'));
  const creditIdx = find(h => h.includes('credit') || h.includes('deposit') || h.includes('in'));
  const payeeIdx = find(h => h.includes('payee') || h.includes('vendor') || h.includes('party'));
  const memoIdx = find(h => h.includes('memo') || h.includes('note') || h.includes('comment'));
  const refIdx = find(h => h.includes('reference') || h === 'ref' || h === 'reference number' || h.includes('check number'));

  const mapping: ColumnMapping = {
    date: dateIdx !== -1 ? dateIdx : 0,
    description: descIdx !== -1 ? descIdx : (firstRow.length > 1 ? 1 : 0),
    amount: amtIdx,
    debit: debitIdx,
    credit: creditIdx,
    payee: payeeIdx,
    memo: memoIdx,
    reference: refIdx,
    skipRows: 1,
  };
  // Only real header matches are confident; a positional fallback stays open for a person to check.
  const headersMatched = dateIdx !== -1 && descIdx !== -1;
  return { mapping, confident: headersMatched && isCompleteBankMapping(mapping) };
}
