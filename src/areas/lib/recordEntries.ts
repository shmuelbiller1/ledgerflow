import type { Transaction } from '../types';

/*
 * How each kind of entry (`metadata.type`) is undone. A new kind belongs in one of the three lists below; the test
 * `entry-kinds.test.ts` fails for one that is in none.
 *   DOCUMENT_POSTING_TYPES  through its invoice, bill, payment or credit
 *   RECORD_ENTRIES          a record outside the ledger follows it: through that record, or `journal.reverse` corrects both
 *   REVERSED_AS_IT_IS       `journal.reverse` is enough, and why
 * To choose, ask: if only this entry were reversed, would something else (a status, a quantity, a schedule, a person's
 * balance) still say it had happened? Then it is not REVERSED_AS_IT_IS.
 */

/** The `metadata.type` values the invoice, bill, payment and credit postings write for the document itself. */
export const DOCUMENT_POSTING_TYPES = new Set([
  'invoice-accrual', 'invoice-payment', 'invoice-deposit', 'invoice-reversal',
  'invoice-bad-debt-writeoff', 'invoice-bad-debt-recovery',
  'bill-accrual', 'bill-payment', 'bill-reversal',
  'payment-posting', 'payment-application', 'payment-reversal', 'standalone-payment',
  'credit-note-issuance', 'credit-note-reversal',
  'vendor-credit-issuance', 'vendor-credit-reversal',
]);

export const REVERSED_AS_IT_IS: Record<string, string> = {
  'invoice-cogs-auto': 'the reversal puts the stock back (cogsStockService)',
  'credit-return-auto': 'the reversal takes the returned stock out again (cogsStockService)',
  'consignment-cogs-auto': 'the reversal puts the consigned units back (cogsStockService)',
  'delivery-cogs-auto': 'deliveries are read from the entries that stand; the reversal puts the stock back',
  'delivery-return-auto': 'as a delivery',
  'depreciation-run': 'the asset register reads the runs that stand',
  'payroll-import': 'the import is read from the entry; a corrected file can be imported after it',
  'bank-line-split': 'an ordinary entry; its bank line is unmatched on its own',
  'returned-payment-charge': 'what the bank charged for a returned payment stands on its own: the return is another entry',
  'opening-balance': 'an ordinary entry',
  'tax-adjustment': 'an ordinary entry',
  // refused with their own explanation by revaluationEntryLock
  'stock-revaluation': 'refused: revalue back', 'repost-cogs-adjust': 'refused: goes with the entry it corrects',
  'landed-cost': 'refused: has its own undo', 'landed-cost-undo': 'refused: land the cost again',
};

const AWAY_FROM = 'changing or reversing the entry here would leave the record and the books apart. In a closed month, ask the owner to reopen it first.';
const SPREAD = `This entry belongs to a bill or invoice spread over months. Undo the spread on that document instead: ${AWAY_FROM}`;
const STOCK_CHANGE = `This entry goes with a change of the quantities in stock. Adjust the stock back (Inventory) instead: ${AWAY_FROM}`;
const STOCK_IMPORT = `This entry goes with stock that was imported. Undo the import, or adjust the stock, instead: ${AWAY_FROM}`;
const USED_CREDIT = 'This entry belongs to a credit used on an invoice or bill: changing or reversing it here would leave the credit used while the books said something else.';
/**
 * Entries that a record outside the ledger follows (a deposit's payments, a used credit, a pay run, an asset), and what
 * to do instead of changing one. `reverse`: `journal.reverse` puts that record right as well; the others have an undo of
 * their own.
 */
export const RECORD_ENTRIES: Record<string, { instead: string; reverse?: true }> = {
  'bank-deposit': { reverse: true, instead: 'This entry is a bank deposit. Reverse it and make the deposit again instead of editing it.' },
  'credit-refund': { reverse: true, instead: 'This entry pays back a credit. Reverse it, which opens the credit again, and pay it back again instead of editing it.' },
  'credit-application-fx': { instead: USED_CREDIT },
  'credit-application-transfer': { instead: USED_CREDIT },
  'fx-revaluation': { instead: `This entry is a month-end currency revaluation. Undo that revaluation (month-end close) instead: ${AWAY_FROM}` },
  'fx-revaluation-reversal': { instead: `This entry reverses a month-end currency revaluation. Undo that revaluation (month-end close) instead: ${AWAY_FROM}` },
  'pay-run': { instead: `This entry is a pay run. Undo the pay run (Payroll) instead: ${AWAY_FROM}` },
  'asset-transfer': { instead: `This entry moves a fixed asset. Undo the move on the asset instead: ${AWAY_FROM}` },
  'asset-in-service': { instead: `This entry places a fixed asset in service. Undo that on the asset instead: ${AWAY_FROM}` },
  'asset-disposal': { instead: `This entry is the sale or disposal of a fixed asset. Undo the disposal on the asset instead: ${AWAY_FROM}` },
  'asset-partial-disposal': { instead: `This entry is the sale or disposal of a fixed asset. Undo the disposal on the asset instead: ${AWAY_FROM}` },
  'prepaid-spread': { instead: SPREAD },
  'prepaid-recognition': { instead: SPREAD },
  'deferred-revenue': { instead: SPREAD },
  'revenue-recognition': { instead: SPREAD },
  'stock-purchase': { instead: STOCK_CHANGE },
  'stock-opening': { instead: STOCK_CHANGE },
  'stock-adjustment': { instead: STOCK_CHANGE },
  'stock-count': { instead: STOCK_CHANGE },
  'opening-stock-import': { instead: STOCK_IMPORT },
  'opening-stock-import-undo': { instead: STOCK_IMPORT },
  'stock-transfer': { instead: `This entry goes with a stock move. Move the stock back instead: ${AWAY_FROM}` },
};
export const recordEntry = (tx: Pick<Transaction, 'metadata'> | null | undefined) => {
  const type = String((tx?.metadata as { type?: unknown } | undefined)?.type ?? '');
  return Object.hasOwn(RECORD_ENTRIES, type) ? RECORD_ENTRIES[type] : undefined;
};
