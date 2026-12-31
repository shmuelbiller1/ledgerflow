import type { BankStatementLine, Transaction } from '../../../types';
import type { StatementResult } from './statementImportModel';
import { existingReferenceKeysOf, referenceKeyOf } from './statementReferenceDuplicates';

type DuplicateCandidate = Pick<StatementResult, 'reference' | 'date' | 'amountCents' | 'description'>;

/**
 * Classifies each staged bank line against the saved books and against earlier lines in the same file.
 * A saved reference or a repeated reference inside the file keeps the sign: money in does not match money out.
 */
export function createBankImportDuplicateMatcher(
  existingTransactions: Transaction[],
  existingBankLines: BankStatementLine[],
  bankAccountId?: string,
): (tx: DuplicateCandidate, occurrenceIndex: number) => { isDuplicate: boolean; referenceWarning: boolean } {
  // Older entries without a bank reference keep the plain date/amount/text match. A reference is matched strictly.
  const keyOf = (date: string, cents: number, description: string) => `${date}-${Math.abs(cents)}-${description.toLowerCase().trim()}`;
  const inBooks = new Map<string, number>();
  existingTransactions.filter(et => !et.reference).forEach(et => {
    const key = keyOf(et.date, et.totalAmountCents, et.description);
    inBooks.set(key, (inBooks.get(key) ?? 0) + 1);
  });

  // AI #3 item 4: a bank line is a likely duplicate when its reference, date and amount match a line
  // already imported into the selected account (with the same sign). A repeat inside this file only warns.
  const { existingReferenceKeys, existingTransactionAbsKeys } = existingReferenceKeysOf(
    existingTransactions, existingBankLines, bankAccountId,
  );
  const seenReferenceKeys = new Set<string>();

  return (tx, occIndex) => {
    const referenceKey = referenceKeyOf(tx.reference, tx.date, tx.amountCents);
    const repeatedInFile = Boolean(referenceKey && seenReferenceKeys.has(referenceKey));
    if (referenceKey) seenReferenceKeys.add(referenceKey);
    const referenceDuplicate = Boolean(referenceKey && (existingReferenceKeys.has(referenceKey) || existingTransactionAbsKeys.has(referenceKey)));
    const isDuplicate = referenceDuplicate || occIndex < (inBooks.get(keyOf(tx.date, tx.amountCents, tx.description)) ?? 0);
    const referenceWarning = repeatedInFile && !isDuplicate;
    return { isDuplicate, referenceWarning };
  };
}
