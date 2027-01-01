import type { BankStatementLine, Transaction } from '../../../types';

/** Strict bank-reference key: reference, day and amount. Empty when any part is missing. */
export function referenceKeyOf(reference: unknown, date: unknown, cents: unknown): string {
  const ref = typeof reference === 'string' ? reference.trim().toLowerCase() : '';
  const amount = Math.round(Number(cents));
  if (!ref || !Number.isFinite(amount) || !date) return '';
  return JSON.stringify([ref, String(date).slice(0, 10), amount]);
}

/**
 * Reference keys already present in the saved bank lines and transactions, limited to the selected
 * bank account when one is chosen. Older records without a reference keep the plain text match.
 */
export function existingReferenceKeysOf(
  existingTransactions: Transaction[],
  existingBankLines: BankStatementLine[],
  bankAccountId?: string,
): { existingReferenceKeys: Set<string>; existingTransactionAbsKeys: Set<string> } {
  const existingReferenceKeys = new Set<string>();
  for (const line of existingBankLines) {
    if (bankAccountId && line.accountId && line.accountId !== bankAccountId) continue;
    const key = referenceKeyOf(line.reference, line.date, line.amountCents);
    if (key) existingReferenceKeys.add(key);
  }
  // A payment the import created for a bank line is the same movement as that line, not a second record.
  // The bank line itself already marks a repeated statement, so do not match the line against its own payment.
  const createdForLine = new Set(existingBankLines.map(line => line.matchedTransactionId).filter((id): id is string => Boolean(id)));
  const existingTransactionAbsKeys = new Set<string>();
  const knownBankAccounts = new Set(existingBankLines.map(line => line.accountId).filter((id): id is string => Boolean(id)));
  for (const et of existingTransactions) {
    if (!et.reference) continue;
    if (createdForLine.has(et.id) || et.entryOrigin?.from?.kind === 'bankLine') continue;
    if (bankAccountId && et.lines?.length && !et.lines.some(line => line.accountId === bankAccountId)) continue;
    // A saved entry has an unsigned total; the sign is the movement on the bank account itself, so money in
    // never matches the payment that went out.
    const bankLine = (bankAccountId ? et.lines?.find(line => line.accountId === bankAccountId) : undefined)
      ?? et.lines?.find(line => knownBankAccounts.has(line.accountId));
    const cents = bankLine ? Number(bankLine.amountCents) : Number(et.totalAmountCents);
    const key = referenceKeyOf(et.reference, et.date, cents);
    if (key) existingTransactionAbsKeys.add(key);
  }
  return { existingReferenceKeys, existingTransactionAbsKeys };
}
