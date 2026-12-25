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
import { lineLabels, type LabelShare } from '../../services/ledgerPost/creditLabels';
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

    const waiting = await waitingPayments(db, t, { workspaceId: input.workspaceId, baseCurrency, date: depositDate, snaps: paymentSnaps });
    const holding = (await t.get(db.collection('chartAccounts').doc(waiting.holdingId))).data() as ChartAccount | undefined;
    if (!holding || holding.workspaceId !== input.workspaceId || !isUndepositedFundsAccount(holding)) {
      throw new DepositError(400, 'These payments are not waiting in an Undeposited Funds account');
    }
    const plan = await planDeposit(db, t, {
      workspaceId: input.workspaceId, workspace, uid: input.uid, baseCurrency, date: depositDate, memo: input.memo,
      bank: { id: input.bankAccountId, name: bank.name }, holding: { id: waiting.holdingId, name: holding.name },
      paymentIds, held: waiting.held, sources: waiting.sources,
    });
    plan.save();
    await writeServerAuditLog({
      workspaceId: input.workspaceId,
      uid: input.uid,
      action: 'BANK_DEPOSIT_CREATED',
      entityType: 'transaction',
      entityId: plan.transactionId,
      details: { description: plan.description, totalCents: plan.totalCents, paymentIds, bankAccountId: input.bankAccountId, date: depositDate },
    }, { db, tx: t });
    return { transactionId: plan.transactionId, totalCents: plan.totalCents, count: paymentIds.length, currency: baseCurrency };
  });
}

/** The payments chosen for a deposit: that they wait in one holding account, and what each one put there under which labels. */
export async function waitingPayments(db: Firestore, t: DbTransaction, input: {
  workspaceId: string; baseCurrency: string; date: string; snaps: ReadonlyArray<{ id: string; data(): DocumentData | undefined }>;
}): Promise<{ holdingId: string; held: LabelShare[]; sources: unknown[] }> {
  const { workspaceId, baseCurrency } = input;
  const payments: (DocumentData & { id: string })[] = input.snaps.map(s => ({ ...(s.data() || {}), id: s.id }));
  for (const p of payments) {
    if (p.workspaceId !== workspaceId) throw new DepositError(404, `Payment ${p.id} not found`);
    if (p.status === 'void' || p.status === 'draft') throw new DepositError(409, `Payment ${p.number || p.id} is ${p.status}`);
    if (p.direction === 'made') throw new DepositError(400, `Payment ${p.number || p.id} is a payment to a vendor`);
    if (p.depositTransactionId) throw new DepositError(409, `Payment ${p.number || p.id} was already deposited`);
    const received = String(p.paymentDate || p.date || '').slice(0, 10);
    if (received > input.date) throw new DepositError(409, `Payment ${p.number || p.id} was received on ${received}, after this deposit`);
  }
  const holdingIds = new Set(payments.map(p => p.depositAccountId || p.cashAccountId));
  if (holdingIds.size !== 1) throw new DepositError(400, 'All the payments must be waiting in the same Undeposited Funds account');
  const holdingId = String([...holdingIds][0]);

  // The deposit moves exactly what each payment put into the holding account: its own entry knows that,
  // whatever rate it used. A foreign receipt taken at the day's rate is not worth its invoice's rate.
  // one query for every 30 payments
  const paymentIds = payments.map(p => p.id);
  const entriesOf = new Map<string, Transaction[]>();
  for (let from = 0; from < paymentIds.length; from += 30) {
    const found = await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.paymentId', 'in', paymentIds.slice(from, from + 30)));
    for (const entry of found.docs.map(doc => ({ ...doc.data(), id: doc.id }) as Transaction)) {
      const paymentId = String((entry as { metadata?: { paymentId?: string } }).metadata?.paymentId);
      entriesOf.set(paymentId, [...(entriesOf.get(paymentId) || []), entry]);
    }
  }
  const held: LabelShare[] = [];
  for (const p of payments) {
    const entries = entriesOf.get(p.id);
    // no entry to read at all (an imported payment): convert it from its own currency (A8-016)
    if (!entries) { held.push({ cents: paymentInBookCurrency(p, baseCurrency) }); continue; }
    // only live entries hold money; a payment whose every entry was voided or reversed holds none
    const own = heldByLabels(notReversed(entries.filter(isPostable)), holdingId, baseCurrency);
    if (own.reduce((sum, h) => sum + h.cents, 0) <= 0) throw new DepositError(409, `Payment ${p.number || p.id} has nothing waiting in this account: its entry was reversed`);
    held.push(...own);
  }
  // the deposit does not say whose money it is; the entries of its payments and what they paid do
  const paid = new Map(payments.flatMap(p => (Array.isArray(p.allocations) ? p.allocations : []) as Array<{ documentId?: string; documentType?: string }>).filter(a => a.documentId).map(a => [a.documentId!, a.documentType]));
  const paidDocuments = paid.size ? (await t.getAll(...[...paid].map(([id, type]) => db.collection(type === 'bill' ? 'bills' : 'invoices').doc(id)))).map(d => d.data()).filter(d => d?.workspaceId === workspaceId) : [];
  return { holdingId, held, sources: [...payments, ...[...entriesOf.values()].flat(), ...paidDocuments] };
}

/** A line of a deposit that is no payment: more than nothing adds to it (a sale without an invoice), less is taken off (a fee, a refund). */
export interface DepositOtherLine { accountId: string; amountCents: number; description?: string; dimensions?: Record<string, string> }

export interface PlanDepositInput {
  workspaceId: string; workspace: DocumentData; uid: string; baseCurrency: string; date: string; memo?: string;
  bank: { id: string; name?: string }; holding: { id: string; name?: string };
  paymentIds: string[];
  /** what the payments hold on the holding account */
  held: LabelShare[];
  /** records that say whose money it is: a closed company's deposit is refused */
  sources: unknown[];
  otherLines?: DepositOtherLine[];
  /** the bank line it is made from */
  bankLineId?: string;
  accountsMap?: Map<string, DocumentData>;
}

/** The deposit's one entry, checked, with nothing written yet; `save` writes it and marks its payments. */
export async function planDeposit(db: Firestore, t: DbTransaction, input: PlanDepositInput) {
  const { workspaceId, workspace, uid, baseCurrency, date, bank, holding, paymentIds } = input;
  const otherLines = input.otherLines ?? [];
  // the money goes to the bank under the labels (branch, project…) it was waiting under
  const deposited = addedUp(input.held);
  // what is taken off or added goes under its own labels
  const banked = addedUp([...deposited, ...otherLines.map(l => ({ cents: l.amountCents, dimensions: lineLabels(l) }))]);
  const totalCents = banked.reduce((sum, h) => sum + h.cents, 0);
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) throw new DepositError(400, 'Nothing to deposit');
  const lock = postingLock(date, workspace, uid, input.sources.flatMap(source => worldValuesOfEntry(source as never, workspace)));
  if (lock) throw new DepositError(409, lockMessage(date, lock));
  const description = `Deposit of ${paymentIds.length} payment${paymentIds.length === 1 ? '' : 's'}${input.memo ? `: ${input.memo}` : ''}`;
  const entry = await TransactionValidator.validateAndPrepare({
    id: db.collection('transactions').doc().id,
    workspaceId,
    uid,
    date,
    description,
    totalAmountCents: totalCents,
    currency: baseCurrency,
    exchangeRate: 1,
    status: 'completed',
    type: 'actual',
    metadata: { type: 'bank-deposit', paymentIds, ...(input.bankLineId ? { bankLineId: input.bankLineId } : {}) },
    lines: [
      ...linesOf({ accountId: bank.id, accountName: bank.name, description }, banked),
      ...linesOf({ accountId: holding.id, accountName: holding.name, description }, deposited, -1),
      ...otherLines.map(l => ({ accountId: l.accountId, amountCents: -l.amountCents, description: l.description || description, ...(lineLabels(l) ? { dimensions: lineLabels(l) } : {}) })),
    ],
  }, { workspaceId, user: { uid }, wsData: workspace, ...(input.accountsMap ? { accountsMap: input.accountsMap } : {}) }, undefined, t);
  const save = () => {
    ledgerCreate(t, db.collection('transactions').doc(entry.id), { ...entry, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    for (const id of paymentIds) t.update(db.collection('payments').doc(id), { depositTransactionId: entry.id, depositedAt: date, updatedAt: new Date().toISOString() });
  };
  return { transactionId: entry.id, entry, totalCents, description, save };
}
