import { inOneSaving } from '../db/oneSaving';
import { FieldValue } from '../db/firestore';
import { ledgerCreate } from './ledgerDoor';
import type { DocumentData, Firestore, Transaction as DbTransaction } from '../db/firestore';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { isUndepositedFundsAccount, resolveAccountRole } from '../../lib/accountUtils';
import { getDateInTimezoneISO } from '../../lib/calendarDate';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { lockMessage, postingLock, workspaceRole, worldValuesOfEntry } from '../../lib/periodLock';
import { writeServerAuditLog } from './auditLogService';
import type { LabelShare } from '../../services/ledgerPost/creditLabels';
import { addedUp, heldByLabels, linesOf } from '../../services/ledgerPost/ownLabels';
import type { ChartAccount, Transaction } from '../../types';
import { isPostable } from '../../lib/txFilters';

const DEPOSIT_WRITER_ROLES = ['owner', 'accountant', 'bookkeeper'];

/**
 * "Make deposit" (K-20): customer payments received into the Undeposited Funds account are taken
 * to the bank together. One ledger entry (DR bank, CR Undeposited Funds, the total) so it matches
 * the single deposit line on the bank statement; each payment is marked with that entry.
 * All in one database transaction.
 */

/** The books' currency, or a refusal: these amounts are kept in it, so there is no dollar default. */
function bookCurrency(workspace: { currency?: unknown } | undefined): string {
  const code = bookCurrencyFrom(workspace);
  if (!code) throw new DepositError(409, BOOK_CURRENCY_MISSING);
  return code;
}

export class DepositError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'DepositError';
  }
}

export interface CreateDepositInput {
  workspaceId: string;
  uid: string;
  bankAccountId: string;
  date?: string;
  paymentIds: string[];
  memo?: string;
}

/**
 * The entries still standing. An entry reversed from the journal by an admin is marked on itself, and its
 * reversal does not name the payment, so counting it would deposit money that is no longer there.
 */
function notReversed(entries: Transaction[]): Transaction[] {
  const reversedBy = (e: Transaction) => (e.metadata as { reversesTxId?: string } | undefined)?.reversesTxId;
  const reversed = new Set(entries.map(reversedBy).filter(Boolean));
  const own = new Set(entries.map(e => e.id));
  return entries.filter(e => !(e as { reversalEventId?: string }).reversalEventId && !reversed.has(e.id) && !own.has(String(reversedBy(e))));
}

function paymentInBookCurrency(p: DocumentData, baseCurrency: string): number {
  if (typeof p.baseAmountCents === 'number' && Number.isSafeInteger(p.baseAmountCents) && p.baseAmountCents > 0) return p.baseAmountCents;
  const currency = String(p.currency || baseCurrency).toUpperCase();
  if (currency === baseCurrency) return Number(p.amountCents) || 0;
  const rate = [p.paymentExchangeRate, p.exchangeRate].find(r => typeof r === 'number' && Number.isFinite(r) && r > 0) ?? 1;
  return convertMinorUnits(Number(p.amountCents) || 0, rate, currency, baseCurrency);
}

export async function createDeposit(db: Firestore, input: CreateDepositInput, outerTx?: DbTransaction) {
  const paymentIds = Array.from(new Set(input.paymentIds));
  if (paymentIds.length === 0) throw new DepositError(400, 'Choose the payments to deposit');
  if (input.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new DepositError(400, 'Date must be YYYY-MM-DD');

  return inOneSaving(db, outerTx, async (t) => {
    const [workspaceSnap, bankSnap, ...paymentSnaps] = await t.getAll(
      db.collection('workspaces').doc(input.workspaceId),
      db.collection('chartAccounts').doc(input.bankAccountId),
      ...paymentIds.map(id => db.collection('payments').doc(id)),
    );
    const workspace = workspaceSnap.data();
    if (!workspace) throw new DepositError(404, 'Workspace not found');
    if (!DEPOSIT_WRITER_ROLES.includes(workspaceRole(workspace, input.uid))) {
      throw new DepositError(403, 'Only owners, accountants, and bookkeepers can record bank deposits');
    }
    const baseCurrency = bookCurrency(workspace);
    const depositDate = input.date || getDateInTimezoneISO(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : undefined);
    const bank = bankSnap.data() as ChartAccount | undefined;
    if (!bank || bank.workspaceId !== input.workspaceId || resolveAccountRole(bank) !== 'cash' || isUndepositedFundsAccount(bank)) {
      throw new DepositError(400, 'Choose the bank account the money went into');
    }

    const payments: (DocumentData & { id: string })[] = paymentSnaps.map(s => ({ ...(s.data() || {}), id: s.id }));
    for (const p of payments) {
      if (p.workspaceId !== input.workspaceId) throw new DepositError(404, `Payment ${p.id} not found`);
      if (p.status === 'void' || p.status === 'draft') throw new DepositError(409, `Payment ${p.number || p.id} is ${p.status}`);
      if (p.direction === 'made') throw new DepositError(400, `Payment ${p.number || p.id} is a payment to a vendor`);
      if (p.depositTransactionId) throw new DepositError(409, `Payment ${p.number || p.id} was already deposited`);
    }
    const holdingIds = new Set(payments.map(p => p.depositAccountId || p.cashAccountId));
    if (holdingIds.size !== 1) throw new DepositError(400, 'All the payments must be waiting in the same Undeposited Funds account');
    const holdingId = String([...holdingIds][0]);
    const holding = (await t.get(db.collection('chartAccounts').doc(holdingId))).data() as ChartAccount | undefined;
    if (!holding || holding.workspaceId !== input.workspaceId || !isUndepositedFundsAccount(holding)) {
      throw new DepositError(400, 'These payments are not waiting in an Undeposited Funds account');
    }

    for (const p of payments) {
      const since = String(p.date || p.paymentDate || '').slice(0, 10);
      if (depositDate < since) throw new DepositError(409, `Payment ${p.number || p.id} came in on ${since}: choose that day or a later one`);
    }

    // The deposit moves exactly what each payment put into the holding account: its own entry knows that,
    // whatever rate it used. A foreign receipt taken at the day's rate is not worth its invoice's rate.
    // one query for every 30 payments
    const entriesOf = new Map<string, Transaction[]>();
    for (let from = 0; from < paymentIds.length; from += 30) {
      const found = await t.get(db.collection('transactions').where('workspaceId', '==', input.workspaceId).where('metadata.paymentId', 'in', paymentIds.slice(from, from + 30)));
      for (const entry of found.docs.map(doc => ({ ...doc.data(), id: doc.id }) as Transaction)) {
        const paymentId = String((entry as { metadata?: { paymentId?: string } }).metadata?.paymentId);
        entriesOf.set(paymentId, [...(entriesOf.get(paymentId) || []), entry]);
      }
    }
    const waiting: LabelShare[] = [];
    for (const p of payments) {
      const entries = entriesOf.get(p.id);
      // no entry to read at all (an imported payment): convert it from its own currency (A8-016)
      if (!entries) { waiting.push({ cents: paymentInBookCurrency(p, baseCurrency) }); continue; }
      // only live entries hold money; a payment whose every entry was voided or reversed holds none
      const held = heldByLabels(notReversed(entries.filter(isPostable)), holdingId, baseCurrency);
      if (held.reduce((sum, h) => sum + h.cents, 0) <= 0) throw new DepositError(409, `Payment ${p.number || p.id} has nothing waiting in this account: its entry was reversed`);
      waiting.push(...held);
    }
    // the money goes to the bank under the labels (branch, project…) it was waiting under
    const deposited = addedUp(waiting);
    const totalCents = deposited.reduce((sum, h) => sum + h.cents, 0);
    if (!Number.isSafeInteger(totalCents) || totalCents <= 0) throw new DepositError(400, 'Nothing to deposit');
    // the deposit does not say whose money it is; the entries of its payments and what they paid do
    const paid = new Map(payments.flatMap(p => (Array.isArray(p.allocations) ? p.allocations : []) as Array<{ documentId?: string; documentType?: string }>).filter(a => a.documentId).map(a => [a.documentId!, a.documentType]));
    const paidDocuments = paid.size ? (await t.getAll(...[...paid].map(([id, type]) => db.collection(type === 'bill' ? 'bills' : 'invoices').doc(id)))).map(d => d.data()).filter(d => d?.workspaceId === input.workspaceId) : [];
    const lock = postingLock(depositDate, workspace, input.uid, [...payments, ...[...entriesOf.values()].flat(), ...paidDocuments].flatMap(source => worldValuesOfEntry(source as never, workspace)));
    if (lock) throw new DepositError(409, lockMessage(depositDate, lock));
    const description = `Deposit of ${payments.length} payment${payments.length === 1 ? '' : 's'}${input.memo ? `: ${input.memo}` : ''}`;
    const ledgerTx = await TransactionValidator.validateAndPrepare({
      id: db.collection('transactions').doc().id,
      workspaceId: input.workspaceId,
      uid: input.uid,
      date: depositDate,
      description,
      totalAmountCents: totalCents,
      currency: baseCurrency,
      exchangeRate: 1,
      status: 'completed',
      type: 'actual',
      metadata: { type: 'bank-deposit', paymentIds },
      lines: [
        ...linesOf({ accountId: input.bankAccountId, accountName: bank.name, description }, deposited),
        ...linesOf({ accountId: holdingId, accountName: holding.name, description }, deposited, -1),
      ],
    }, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t);

    ledgerCreate(t, db.collection('transactions').doc(ledgerTx.id), { ...ledgerTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    for (const p of payments) {
      t.update(db.collection('payments').doc(p.id), { depositTransactionId: ledgerTx.id, depositedAt: depositDate, updatedAt: new Date().toISOString() });
    }
    await writeServerAuditLog({
      workspaceId: input.workspaceId,
      uid: input.uid,
      action: 'BANK_DEPOSIT_CREATED',
      entityType: 'transaction',
      entityId: ledgerTx.id,
      details: { description, totalCents, paymentIds, bankAccountId: input.bankAccountId, date: depositDate },
    }, { db, tx: t });
    return { transactionId: ledgerTx.id, totalCents, count: payments.length, currency: baseCurrency };
  });
}
