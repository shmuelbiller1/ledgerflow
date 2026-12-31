import type { ChartAccount } from '../../../types';
import type { DocumentData, DocumentReference, Firestore, Transaction as DbTransaction } from '../../../server/db/firestore';
import { isUndepositedFundsAccount, resolveAccountRole } from '../../../lib/accountUtils';
import { isExpenseAccount } from '../../../lib/txFilters';
import { PaymentApplyError } from '../../../server/services/paymentService';

/**
 * CE-06: a payment the bank took back (a returned check, a failed transfer). The payment did arrive and its deposit did
 * happen, so neither is undone: on the day of the return the money leaves the bank account it went into, and what the
 * payment had paid is due again. What the bank charges for it is an entry of its own, as it is a line of its own on the statement.
 */
export interface ReturnedByBank { feeCents?: number; feeAccountId?: string; /** the waiting bank line that shows the return */ bankLineId?: string }

type Line = Record<string, unknown> & { accountId?: unknown; amountCents?: unknown; dimensions?: unknown };
export interface ReturnPlan {
  bank: { id: string; name?: string };
  /** the first day it can have come back: the day it was in the bank */
  from: string;
  fee: { cents: number; account: { id: string; name?: string } } | null;
  /** the waiting line that shows it, and whether this much money, in the books' currency, is what it says */
  bankLine: { ref: DocumentReference; shows: (homeCents: number) => boolean } | null;
  /** the payment's line as it stands on the return: the money leaves the bank, not the drawer it waited in before its deposit */
  atBank: (line: Line) => Line;
}

/** Read before any write: which bank the money is in, and what the bank charged. Refuses a payment that never reached a bank. */
export async function planReturn(db: Firestore, tx: DbTransaction, input: { workspaceId: string; payment: DocumentData; returned: ReturnedByBank; home: string }): Promise<ReturnPlan> {
  const { workspaceId, payment, returned } = input;
  const account = async (id: string) => {
    const found = id ? (await tx.get(db.collection('chartAccounts').doc(id))).data() as ChartAccount | undefined : undefined;
    return found?.workspaceId === workspaceId ? { ...found, id } : undefined;
  };
  const holdingId = String(payment.depositAccountId || payment.cashAccountId || '');
  let bankId = holdingId, from = String(payment.date || payment.paymentDate || '').slice(0, 10);
  if (payment.depositTransactionId) {
    const deposit = (await tx.get(db.collection('transactions').doc(String(payment.depositTransactionId)))).data();
    // the deposit's money line comes first; lines taken off or added follow
    const into = ((deposit?.lines || []) as Line[]).find(l => Number(l.amountCents) > 0 && l.accountId !== holdingId);
    if (!deposit || deposit.workspaceId !== workspaceId || !into) throw new PaymentApplyError(409, 'The bank deposit of this payment was not found');
    bankId = String(into.accountId);
    from = String(deposit.date || '').slice(0, 10);
  }
  const bank = await account(bankId);
  if (isUndepositedFundsAccount(bank)) throw new PaymentApplyError(409, 'This payment was not taken to the bank yet, so the bank cannot have returned it. Undo the payment instead');
  if (!bank || !['cash', 'liability'].includes(resolveAccountRole(bank))) throw new PaymentApplyError(409, 'The bank account this payment went through was not found');

  const cents = returned.feeCents || 0;
  let fee: ReturnPlan['fee'] = null;
  if (cents > 0) {
    const cost = await account(String(returned.feeAccountId || ''));
    if (!cost || !isExpenseAccount(cost)) throw new PaymentApplyError(400, 'Choose an expense account for the bank’s charge');
    fee = { cents, account: { id: cost.id, name: cost.name } };
  }
  let bankLine: ReturnPlan['bankLine'] = null;
  if (returned.bankLineId) {
    const ref = db.collection('bankLines').doc(returned.bankLineId);
    const line = (await tx.get(ref)).data();
    if (!line || line.workspaceId !== workspaceId) throw new PaymentApplyError(404, 'Bank line not found');
    if (line.status !== 'pending') throw new PaymentApplyError(409, `This bank line is already ${line.status}`);
    if (line.accountId && line.accountId !== bankId) throw new PaymentApplyError(409, 'This bank line is on another bank account than the payment');
    const code = (value: unknown) => String(value || '').trim().toUpperCase();
    const says = code(line.currency) || code((bank as { currency?: string }).currency) || input.home;
    // a line in the payment's own currency shows the payment turned round; one in the books' currency shows what the books say
    const turned = (Number(payment.amountCents) || 0) * (payment.direction === 'made' ? 1 : -1);
    const own = says !== input.home && says === code(payment.currency);
    bankLine = { ref, shows: homeCents => Number(line.amountCents) === (own ? turned : homeCents) && (own || says === input.home) };
  }
  return {
    bank: { id: bankId, name: bank.name }, from, fee, bankLine,
    atBank: line => (bankId !== holdingId && line.accountId === holdingId ? { ...line, accountId: bankId, accountName: bank.name } : line),
  };
}

/** The labels every bank line of the return has in common: a charge of a branch's payment belongs to that branch. */
export function sharedLabels(lines: readonly Line[], bankId: string): Record<string, string> | undefined {
  const sets = lines.filter(l => l.accountId === bankId).map(l => Object.entries((l.dimensions as Record<string, string> | undefined) || {}));
  if (!sets.length) return undefined;
  const same = sets[0].filter(([key, value]) => sets.every(set => set.some(([k, v]) => k === key && v === value)));
  return same.length ? Object.fromEntries(same) : undefined;
}
