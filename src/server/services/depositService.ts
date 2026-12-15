import { FieldValue } from '../db/firestore';
import { ledgerCreate } from './ledgerDoor';
import type { DocumentData, Firestore, Transaction as DbTransaction } from '../db/firestore';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { isUndepositedFundsAccount, resolveAccountRole } from '../../lib/accountUtils';
import { getDateInTimezoneISO } from '../../lib/calendarDate';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { workspaceRole } from '../../lib/periodLock';
import { writeServerAuditLog } from './auditLogService';
import type { ChartAccount } from '../../types';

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

export async function createDeposit(db: Firestore, input: CreateDepositInput, outerTx?: DbTransaction) {
  const paymentIds = Array.from(new Set(input.paymentIds));
  if (paymentIds.length === 0) throw new DepositError(400, 'Choose the payments to deposit');
  if (input.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new DepositError(400, 'Date must be YYYY-MM-DD');

  const run = <R>(work: (t: DbTransaction) => Promise<R>) => outerTx ? work(outerTx) : db.runTransaction(work);
  return run(async (t) => {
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

    // A8-016: convert each payment from its own currency/minor-units into workspace base currency
    // (or read exact baseAmountCents if present) so foreign/JPY/KWD payments clear Undeposited Funds
    // cleanly instead of summing raw foreign minor units as base currency.
    const totalCents = payments.reduce((sum, p) => {
      const pCurrency = String(p.currency || baseCurrency).toUpperCase();
      if (typeof p.baseAmountCents === 'number' && Number.isSafeInteger(p.baseAmountCents) && p.baseAmountCents > 0) {
        return sum + p.baseAmountCents;
      }
      const pRate = typeof p.exchangeRate === 'number' && Number.isFinite(p.exchangeRate) && p.exchangeRate > 0 ? p.exchangeRate : 1;
      const converted = pCurrency === baseCurrency
        ? (Number(p.amountCents) || 0)
        : convertMinorUnits(Number(p.amountCents) || 0, pRate, pCurrency, baseCurrency);
      return sum + converted;
    }, 0);
    if (!Number.isSafeInteger(totalCents) || totalCents <= 0) throw new DepositError(400, 'Nothing to deposit');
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
        { accountId: input.bankAccountId, accountName: bank.name, amountCents: totalCents, description },
        { accountId: holdingId, accountName: holding.name, amountCents: -totalCents, description },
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
