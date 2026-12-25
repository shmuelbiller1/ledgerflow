import { formatMoney } from '../../lib/moneyFormat';
import { workspaceIn } from '../db/oneSaving';
import { withPersonOrigin } from '../utils/entryOriginContext';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import { FieldValue } from '../db/firestore';
import { ledgerCreate } from './ledgerDoor';
import { readReplacedSuggestion, retireReplacedSuggestion } from './bankLineSuggestion';
import type { DocumentData, Firestore } from '../db/firestore';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { resolveAccountRole } from '../../lib/accountUtils';
import type { ChartAccount } from '../../types';
import { createPaymentInTransaction } from './paymentService';
import { dayRateOf } from './dayRateService';
import { refusedLabels, refusedLabelsMessage } from '../../lib/requiredLabels';
import { budgetWarningsFor, enforceBudgetControl, type BudgetWarning } from './budgetGuard';
import type { Transaction } from '../../types';

type PaymentRecord = DocumentData;

/**
 * Clearing a pending bank statement line, each in one database transaction that also marks the
 * line matched:
 * - payFromBankLine: a deposit that pays one or more invoices (or a withdrawal that pays bills)
 *   becomes a payment record (Y-10 / CA-01).
 * - splitBankLine: one line spread over several accounts, e.g. a card payment that is part
 *   supplies, part fuel (Y-09).
 * Bank lines hold the amount as seen by the bank: positive = money in, negative = money out.
 */

/** The books' currency, or a refusal: a bank line's entry is kept in it, so there is no dollar default. */
function bookCurrency(workspace: DocumentData | undefined): string {
  const code = bookCurrencyFrom(workspace);
  if (!code) throw new BankLineError(409, BOOK_CURRENCY_MISSING);
  return code;
}

export class BankLineError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'BankLineError';
  }
}

type FirebaseTx = Parameters<Parameters<Firestore['runTransaction']>[0]>[0];

const code = (value: unknown) => String(value || '').trim().toUpperCase();
/** The line's own currency, else its bank account's; empty for the books' own. */
const moneyOf = (line: DocumentData, account: { currency?: unknown } | undefined) => code(line.currency) || code(account?.currency);

async function readPendingLine(db: Firestore, t: FirebaseTx, workspaceId: string, bankLineId: string, inItsOwnMoney = false) {
  const ref = db.collection('bankLines').doc(bankLineId);
  const snap = await t.get(ref);
  const line = snap.data();
  if (!line || line.workspaceId !== workspaceId) throw new BankLineError(404, 'Bank line not found');
  if (line.status !== 'pending') throw new BankLineError(409, `This bank line is already ${line.status}`);
  const amountCents = Number(line.amountCents);
  if (!Number.isSafeInteger(amountCents) || amountCents === 0) throw new BankLineError(400, 'This bank line has no amount');
  // AF-001 (Codex on #439): a line in another currency holds that currency's minor units; splitting it here would
  // book them as the books' own money, so it waits for a conversion. Paying converts them at the day's rate.
  const lineCurrency = code(line.currency);
  if (lineCurrency && !inItsOwnMoney) {
    const home = bookCurrency(await workspaceIn(db, t, workspaceId));
    if (lineCurrency !== home) throw new BankLineError(409, `This bank line is in ${lineCurrency}, not ${home}; it can't be booked until it is converted`);
  }
  return { ref, line, amountCents };
}

async function readBankAccount(db: Firestore, t: FirebaseTx, workspaceId: string, accountId: string | undefined) {
  if (!accountId) throw new BankLineError(400, 'Choose the bank account this statement belongs to');
  const account = (await t.get(db.collection('chartAccounts').doc(accountId))).data() as ChartAccount | undefined;
  if (!account || account.workspaceId !== workspaceId || resolveAccountRole(account) !== 'cash') {
    throw new BankLineError(400, 'The bank account must be a bank or cash account of this workspace');
  }
  return { ...account, id: accountId };
}

export interface PayFromBankLineInput {
  workspaceId: string;
  uid: string;
  bankLineId: string;
  bankAccountId?: string;
  allocations: { documentId: string; amountCents: number }[];
}

/** What paying a line needs read before the transaction opens. */
export interface PayFromBankLinePrepared {
  allocations: PayFromBankLineInput['allocations'];
  /** the rate of the day the money moved, for a line in another currency; the server reads it, nobody sends it */
  dayRate?: { currency: string; home: string; date: string; rate: number };
}

/** Refuse a payment with nothing to allocate before any transaction opens. */
export function preparePayFromBankLine(input: PayFromBankLineInput): PayFromBankLinePrepared {
  if (input.allocations.length === 0) throw new BankLineError(400, 'Choose at least one invoice or bill');
  return { allocations: input.allocations };
}

/** The same, and for a line in another currency the rate of its day: nothing may be fetched once the transaction is open. */
export async function preparePayFromBankLineRate(db: Firestore, input: PayFromBankLineInput): Promise<PayFromBankLinePrepared> {
  const base = preparePayFromBankLine(input);
  const line = (await db.collection('bankLines').doc(input.bankLineId).get()).data();
  if (line?.workspaceId !== input.workspaceId) return base;
  const accountId = input.bankAccountId || line.accountId;
  const account = accountId ? (await db.collection('chartAccounts').doc(String(accountId)).get()).data() : undefined;
  const home = bookCurrencyFrom((await db.collection('workspaces').doc(input.workspaceId).get()).data());
  const currency = moneyOf(line, account?.workspaceId === input.workspaceId ? account : undefined);
  if (!home || !currency || currency === home) return base;
  const date = String(line.date).slice(0, 10);
  const rate = await dayRateOf(currency, home, date);
  return rate ? { ...base, dayRate: { currency, home, date, rate } } : base;
}

/**
 * The payment itself inside the caller's transaction: the bank line is read again, the invoices or
 * bills are checked against it, and the payment and the line's match commit together.
 */
export async function payFromBankLineInTransaction(
  db: Firestore,
  t: FirebaseTx,
  input: PayFromBankLineInput,
  prepared?: PayFromBankLinePrepared,
): Promise<{ record: PaymentRecord; result: { paymentId: string; transactionId: string; unappliedCents: number } }> {
  return withPersonOrigin({ via: 'bank_line', from: { kind: 'bankLine', id: input.bankLineId } }, async () => {
    const { ref, line, amountCents } = await readPendingLine(db, t, input.workspaceId, input.bankLineId, true);
    const bank = await readBankAccount(db, t, input.workspaceId, input.bankAccountId || line.accountId);
    // BL1c: the line's suggested draft, read before the payment writes anything; voided with the match
    const replaced = await readReplacedSuggestion(db, t, input.workspaceId, input.bankLineId, line, 'matched', 'payment');
    const isDeposit = amountCents > 0;
    const documentType = isDeposit ? 'invoice' : 'bill';
    const snaps = await t.getAll(...input.allocations.map(a => db.collection(isDeposit ? 'invoices' : 'bills').doc(a.documentId)));
    const docs: DocumentData[] = snaps.map(s => s.data() || {});
    const partyKey = isDeposit ? 'customerId' : 'vendorId';
    const parties = new Set(docs.map(d => d[partyKey]));
    if (parties.size !== 1 || !docs[0][partyKey]) {
      throw new BankLineError(400, `All the ${documentType}s paid by one bank line must be for the same ${isDeposit ? 'customer' : 'vendor'}`);
    }
    const home = bookCurrency(await workspaceIn(db, t, input.workspaceId));
    const money = moneyOf(line, bank) || home;
    // the line and what it pays are one currency, or the line's figure would be booked as another currency's amount;
    // another workspace's id is left for the payment to refuse as not found
    const own = docs.filter(d => d.workspaceId === input.workspaceId);
    const other = own.find(d => (code(d.currency) || home) !== money);
    if (other) {
      const currency = code(other.currency) || home;
      throw new BankLineError(409, `This ${documentType} is in ${currency}, not ${money}. Record its payment on the ${documentType} itself, with the day's rate, then match this bank line to it`);
    }
    const paidOn = String(line.date).slice(0, 10);
    const dayRate = money === home ? undefined : prepared?.dayRate;
    if (money !== home) {
      if (own.some(d => !(Number(d.exchangeRate) > 0))) throw new BankLineError(409, `This ${documentType} is in ${money} and has no exchange rate; add its rate first`);
      if (dayRate?.currency !== money || dayRate.home !== home || dayRate.date !== paidOn) throw new BankLineError(409, `The exchange rate of ${money} on ${paidOn} is not available right now; record the payment on the ${documentType} itself with the rate you know, then match this bank line to it`);
    }
    const allocated = input.allocations.reduce((sum, a) => sum + a.amountCents, 0);
    if (allocated > Math.abs(amountCents)) throw new BankLineError(400, `The ${documentType}s add up to more than the bank line`);

    const payment = await createPaymentInTransaction(db, t, {
      workspaceId: input.workspaceId,
      uid: input.uid,
      paymentDate: paidOn,
      amountCents: Math.abs(amountCents),
      paymentMethod: 'bank_transfer',
      referenceNumber: String(line.description || '').slice(0, 200),
      customerId: isDeposit ? docs[0].customerId : undefined,
      vendorId: isDeposit ? undefined : docs[0].vendorId,
      entityName: docs[0].customerName || docs[0].vendorName || '',
      cashAccountId: bank.id,
      allocations: input.allocations.map(a => ({ ...a, documentType })),
      ...(dayRate ? { paymentExchangeRate: dayRate.rate, paymentRateSource: 'live' as const } : {}),
    });
    t.update(ref, { status: 'matched', matchedTransactionId: payment.transactionId, matchedPaymentId: payment.paymentId, accountId: bank.id, updatedAt: new Date().toISOString() });
    retireReplacedSuggestion(t, replaced);
    return {
      record: payment.payment as PaymentRecord,
      result: { paymentId: payment.paymentId, transactionId: payment.transactionId, unappliedCents: Math.abs(amountCents) - allocated },
    };
  });
}

export interface SplitBankLineInput {
  workspaceId: string;
  uid: string;
  bankLineId: string;
  bankAccountId?: string;
  splits: { accountId: string; amountCents: number; description?: string; dimensions?: Record<string, string> }[];
  /** what a rule adds to the entry itself; the public command does not take these */
  entry?: { payee?: string; tags?: string[]; metadata?: Record<string, unknown> };
}

export interface SplitBankLinePrepared {
  splits: SplitBankLineInput['splits'];
  budgetWarnings?: BudgetWarning[];
}

/** Read budget exposure before the ledger transaction opens; policy is re-read and enforced inside it. */
export async function prepareSplitBankLineBudget(db: Firestore, input: SplitBankLineInput): Promise<SplitBankLinePrepared> {
  const base = prepareSplitBankLine(input);
  const [lineSnap, wsSnap] = await Promise.all([db.collection('bankLines').doc(input.bankLineId).get(), db.collection('workspaces').doc(input.workspaceId).get()]);
  const line = lineSnap.data(); const workspace = wsSnap.data();
  if (!line || line.workspaceId !== input.workspaceId || !workspace) return base;
  const amount = Number(line.amountCents);
  if (!Number.isSafeInteger(amount) || !amount) return base;
  const sign = amount > 0 ? 1 : -1;
  const tx = { id: `budget-preview-${input.bankLineId}`, workspaceId: input.workspaceId, uid: input.uid, date: String(line.date).slice(0, 10), status: 'completed', type: 'actual', currency: String(workspace.currency || ''), totalAmountCents: Math.abs(amount), lines: [
    { accountId: input.bankAccountId || String(line.accountId || ''), amountCents: sign * Math.abs(amount) },
    ...input.splits.map(split => ({ accountId: split.accountId, amountCents: -sign * split.amountCents })),
  ] } as unknown as Transaction;
  return { ...base, budgetWarnings: await budgetWarningsFor(db, input.workspaceId, workspace, [tx]) };
}

/** Refuse a split with no lines before any transaction opens. */
export function prepareSplitBankLine(input: SplitBankLineInput): SplitBankLinePrepared {
  if (input.splits.length === 0) throw new BankLineError(400, 'Add at least one line');
  return { splits: input.splits };
}

export async function splitBankLine(db: Firestore, input: SplitBankLineInput) {
  const prepared = await prepareSplitBankLineBudget(db, input);
  return db.runTransaction(async (t) => splitBankLineInTransaction(db, t, input, prepared));
}

/** One line spread over several accounts, written inside the caller's transaction. */
export async function splitBankLineInTransaction(
  db: Firestore,
  t: FirebaseTx,
  input: SplitBankLineInput,
  _prepared?: SplitBankLinePrepared,
): Promise<{ transactionId: string }> {
  return withPersonOrigin({ via: 'bank_line', from: { kind: 'bankLine', id: input.bankLineId } }, async () => {
    const { ref, line, amountCents } = await readPendingLine(db, t, input.workspaceId, input.bankLineId);
    const bank = await readBankAccount(db, t, input.workspaceId, input.bankAccountId || line.accountId);
    // BL1c: the line's suggested draft, read before anything is written; voided with the match
    const replaced = await readReplacedSuggestion(db, t, input.workspaceId, input.bankLineId, line, 'matched', 'split');
    if (input.splits.some(s => s.accountId === bank.id)) throw new BankLineError(400, 'A split line cannot use the bank account itself');
    const workspace = await workspaceIn(db, t, input.workspaceId) || {};
    // a line without a currency of its own is its account's money
    const home = bookCurrency(workspace), lineCurrency = moneyOf(line, bank) || home;
    if (lineCurrency !== home) throw new BankLineError(409, `This bank line is in ${lineCurrency}, not ${home}; it can't be booked until it is converted`);
    const total = input.splits.reduce((sum, s) => sum + s.amountCents, 0);
    if (total !== Math.abs(amountCents)) {
      throw new BankLineError(400, `The lines add up to ${formatMoney(total, home)}; the bank line is ${formatMoney(Math.abs(amountCents), home)}`);
    }
    const sign = amountCents > 0 ? 1 : -1; // money in: DR bank, CR each split; money out: the reverse
    const description = String(line.description || 'Bank line');
    const ledgerTx = await TransactionValidator.validateAndPrepare({
      id: db.collection('transactions').doc().id,
      workspaceId: input.workspaceId,
      uid: input.uid,
      date: String(line.date).slice(0, 10),
      description,
      totalAmountCents: Math.abs(amountCents),
      currency: home,
      exchangeRate: 1,
      status: 'completed',
      type: 'actual',
      ...(input.entry?.payee ? { payee: input.entry.payee } : {}), ...(input.entry?.tags?.length ? { tags: input.entry.tags } : {}),
      metadata: { ...input.entry?.metadata, type: 'bank-line-split', bankLineId: input.bankLineId },
      lines: [
        { accountId: bank.id, accountName: bank.name, amountCents: sign * Math.abs(amountCents), description },
        ...input.splits.map(s => ({ accountId: s.accountId, amountCents: -sign * s.amountCents, description: s.description || description,
          ...(s.dimensions && Object.keys(s.dimensions).length ? { dimensions: s.dimensions } : {}) })),
      ],
    }, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t);
    // the person labels the parts; the bank's own side has no field, so Data Health lists it and nothing refuses it
    const typed = { ...ledgerTx, lines: (ledgerTx as unknown as Transaction).lines?.filter(l => l.accountId !== bank.id) };
    const missing = refusedLabels(typed as unknown as Transaction, workspace.dimensions);
    if (missing.length > 0) throw new BankLineError(400, refusedLabelsMessage(missing));
    const warnings = await budgetWarningsFor(db, input.workspaceId, workspace, [ledgerTx as unknown as Transaction], t);
    enforceBudgetControl(workspace, warnings);
    ledgerCreate(t, db.collection('transactions').doc(ledgerTx.id), { ...ledgerTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    t.update(ref, { status: 'matched', matchedTransactionId: ledgerTx.id, accountId: bank.id, updatedAt: new Date().toISOString() });
    retireReplacedSuggestion(t, replaced);
    return { transactionId: ledgerTx.id };
  });
}
