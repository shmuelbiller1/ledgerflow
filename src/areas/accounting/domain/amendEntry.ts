import { formatMoney } from '../../../lib/moneyFormat';
import { isPostable, lineAmount } from '../../../lib/txFilters';
import { DOCUMENT_POSTING_TYPES, recordEntry } from '../../../lib/recordEntries';
import type { ChartAccount, Transaction } from '../../../types';

/** A corrected copy of an entry, as the comparison screen and the server show it. */
export type AmendLineComparison = {
  accountId: string;
  accountName: string;
  amountCents: number;
};

export type AmendAccountEffect = {
  accountId: string;
  accountName: string;
  oldCents: number;
  newCents: number;
  /** Signed change in the account: positive is a debit (more asset/expense), negative a credit. */
  netCents: number;
};

export type AmendDifference = {
  oldDate: string;
  newDate: string;
  oldDescription: string;
  newDescription: string;
  oldPayee: string;
  newPayee: string;
  oldTotalCents: number;
  newTotalCents: number;
  oldLines: AmendLineComparison[];
  newLines: AmendLineComparison[];
  netByAccount: AmendAccountEffect[];
};

export function isAmendmentEntry(tx: Partial<Transaction> | null | undefined): boolean {
  const meta = (tx?.metadata || {}) as Record<string, unknown>;
  return meta.isAmendment === true || meta.isCorrection === true
    || typeof meta.correctsTxId === 'string' || typeof meta.amendsTxId === 'string'
    || typeof meta.amendmentOf === 'string';
}

export function isReversalEntry(tx: Partial<Transaction> | null | undefined): boolean {
  const meta = (tx?.metadata || {}) as Record<string, unknown>;
  return tx?.type === 'reversal' || meta.isReversal === true || typeof meta.reversesTxId === 'string';
}

export function isPaymentEntry(tx: Partial<Transaction> | null | undefined): boolean {
  const meta = (tx?.metadata || {}) as Record<string, unknown>;
  const kind = String(meta.type || '');
  return (tx as { type?: string } | null | undefined)?.type === 'payment' || meta.paymentId !== undefined || meta.documentType === 'payment'
    || meta.sourceType === 'payment' || /(^|-)payment($|-)|payment-/.test(kind);
}

export function isBankEntry(tx: Partial<Transaction> | null | undefined): boolean {
  const meta = (tx?.metadata || {}) as Record<string, unknown>;
  const kind = String(meta.type || '');
  return tx?.type === 'bank_import' || meta.bankLineId !== undefined || meta.bankTransactionId !== undefined
    || kind === 'bank-deposit' || kind === 'bank-line-split' || kind === 'returned-payment-charge'
    || meta.source === 'bank';
}

function documentPath(tx: Partial<Transaction>): string | null {
  const meta = (tx.metadata || {}) as Record<string, unknown>;
  if (meta.invoiceId !== undefined) return 'Sales → Invoices';
  if (meta.billId !== undefined) return 'Purchases → Bills';
  if (meta.creditNoteId !== undefined) return 'Sales → Credit notes';
  if (meta.vendorCreditId !== undefined) return 'Purchases → Vendor credits';
  if (meta.estimateId !== undefined) return 'Sales → Estimates';
  if (meta.expenseId !== undefined) return 'Purchases → Expenses';
  if (meta.purchaseOrderId !== undefined) return 'Purchases → Purchase orders';
  const type = String(meta.type || '');
  if (DOCUMENT_POSTING_TYPES.has(type)) {
    if (type.includes('payment')) return 'Payments';
    if (type.startsWith('bill')) return 'Purchases → Bills';
    if (type.startsWith('credit') || type.startsWith('vendor-credit')) return 'Credits';
    return 'Sales → Invoices';
  }
  return null;
}

/** Why this entry cannot be amended itself, with the path to use instead. Null for a hand journal entry. */
export function entryTypeAmendmentRefusal(tx: Partial<Transaction>): string | null {
  const id = String(tx.id || 'entry');
  if (isAmendmentEntry(tx)) {
    return `Entry ${id} is itself an amendment. Amending an amendment is not allowed; amend the latest corrected entry or post a new journal entry instead.`;
  }
  if (isReversalEntry(tx)) {
    return `Entry ${id} is itself a reversal. A reversal cannot be amended; amend the original entry it reverses or post a new journal entry instead.`;
  }
  if (isPaymentEntry(tx)) {
    return `Entry ${id} belongs to a payment. Payments keep their own path: open Payments, void or correct the payment there (payment.void or payment.receive), and do not amend its ledger entry.`;
  }
  if (isBankEntry(tx)) {
    return `Entry ${id} is a bank item. Bank items keep their own path: change, match or unmatch it from Bank → To review or Bank reconciliation, and do not amend its ledger entry.`;
  }
  const path = documentPath(tx);
  if (path) {
    return `Entry ${id} was posted by a document. Change or void it from ${path} instead of amending its ledger entry.`;
  }
  const record = recordEntry(tx);
  if (record) {
    return `Entry ${id} belongs to a record that keeps its own path. ${record.instead} Post a new journal entry instead of amending this one.`;
  }
  if (!isPostable(tx as Transaction)) {
    return `Entry ${id} is not a posted entry and cannot be amended. Edit it while it is a draft, or post it first.`;
  }
  return null;
}

export function accountNameOf(accounts: readonly Pick<ChartAccount, 'id' | 'name'>[] | undefined, accountId: string): string {
  return accounts?.find(account => account.id === accountId)?.name || accountId;
}

function signedLines(tx: Partial<Transaction>, accounts?: readonly Pick<ChartAccount, 'id' | 'name'>[], currency?: string): AmendLineComparison[] {
  return (tx.lines || []).map(line => ({
    accountId: String(line.accountId || ''),
    accountName: line.accountName || accountNameOf(accounts, String(line.accountId || '')),
    amountCents: lineAmount(line, tx as Transaction, currency),
  }));
}

export function amendDifference(
  original: Partial<Transaction>,
  corrected: Partial<Transaction>,
  accounts?: readonly Pick<ChartAccount, 'id' | 'name'>[],
  currency = 'USD',
): AmendDifference {
  const oldLines = signedLines(original, accounts, currency);
  const newLines = signedLines(corrected, accounts, currency);
  const oldTotalCents = oldLines.reduce((sum, line) => sum + Math.max(0, line.amountCents), 0);
  const newTotalCents = newLines.reduce((sum, line) => sum + Math.max(0, line.amountCents), 0);
  const ids = new Set([...oldLines.map(l => l.accountId), ...newLines.map(l => l.accountId)]);
  const netByAccount: AmendAccountEffect[] = [...ids].map(accountId => {
    const oldCents = oldLines.filter(l => l.accountId === accountId).reduce((sum, l) => sum + l.amountCents, 0);
    const newCents = newLines.filter(l => l.accountId === accountId).reduce((sum, l) => sum + l.amountCents, 0);
    return {
      accountId,
      accountName: accountNameOf(accounts, accountId),
      oldCents,
      newCents,
      netCents: newCents - oldCents,
    };
  }).filter(effect => effect.oldCents !== effect.newCents || effect.netCents !== 0);
  return {
    oldDate: String(original.date || '').slice(0, 10),
    newDate: String(corrected.date || original.date || '').slice(0, 10),
    oldDescription: String(original.description || ''),
    newDescription: String(corrected.description || original.description || ''),
    oldPayee: String(original.payee || ''),
    newPayee: String(corrected.payee || ''),
    oldTotalCents,
    newTotalCents,
    oldLines,
    newLines,
    netByAccount,
  };
}

function amountWords(cents: number, currency: string): string {
  const sign = cents > 0 ? '+' : cents < 0 ? '−' : '';
  return `${sign}${formatMoney(Math.abs(cents), currency)}`;
}

export function amendDifferenceLines(diff: AmendDifference, currency = 'USD'): string[] {
  const lines = [
    `Date: ${diff.oldDate} → ${diff.newDate}`,
    `Description: ${diff.oldDescription || '(none)'} → ${diff.newDescription || '(none)'}`,
    ...(diff.oldPayee !== diff.newPayee ? [`Vendor / payee: ${diff.oldPayee || '(none)'} → ${diff.newPayee || '(none)'}`] : []),
    `Old total: ${formatMoney(diff.oldTotalCents, currency)}`,
    `New total: ${formatMoney(diff.newTotalCents, currency)}`,
    'Old lines:',
    ...diff.oldLines.map(l => `  ${l.accountName}: ${l.amountCents >= 0 ? 'Dr' : 'Cr'} ${formatMoney(Math.abs(l.amountCents), currency)}`),
    'New lines:',
    ...diff.newLines.map(l => `  ${l.accountName}: ${l.amountCents >= 0 ? 'Dr' : 'Cr'} ${formatMoney(Math.abs(l.amountCents), currency)}`),
    'Net effect by account:',
    ...(diff.netByAccount.length > 0
      ? diff.netByAccount.map(a => `  ${a.accountName}: ${amountWords(a.netCents, currency)} ${a.netCents >= 0 ? '(debit)' : '(credit)'}`)
      : ['  No account balances change.']),
  ];
  return lines;
}
