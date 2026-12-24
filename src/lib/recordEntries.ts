import type { Transaction } from '../types';

const AWAY_FROM = 'changing or reversing the entry here would leave the record and the books apart. In a closed month, ask the owner to reopen it first.';
const SPREAD = `This entry belongs to a bill or invoice spread over months. Undo the spread on that document instead: ${AWAY_FROM}`;
const USED_CREDIT = 'This entry belongs to a credit used on an invoice or bill: changing or reversing it here would leave the credit used while the books said something else.';
/**
 * Entries that a record outside the ledger follows (a deposit's payments, a used credit, a pay run, an asset), and what
 * to do instead of changing one. `reverse`: `journal.reverse` puts that record right as well; the others have an undo of
 * their own.
 */
const RECORD_ENTRIES: Record<string, { instead: string; reverse?: true }> = {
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
  'stock-transfer': { instead: `This entry goes with a stock move. Move the stock back instead: ${AWAY_FROM}` },
};
export const recordEntry = (tx: Pick<Transaction, 'metadata'> | null | undefined) => {
  const type = String((tx?.metadata as { type?: unknown } | undefined)?.type ?? '');
  return Object.hasOwn(RECORD_ENTRIES, type) ? RECORD_ENTRIES[type] : undefined;
};
