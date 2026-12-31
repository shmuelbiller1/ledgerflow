import { formatMoney } from '../../../lib/moneyFormat';
import { workspaceIn } from '../../../server/db/oneSaving';
import { withPersonOrigin } from '../../../server/utils/entryOriginContext';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../../lib/bookCurrency';
import { FieldValue } from '../../../server/db/firestore';
import { ledgerCreate } from '../../../server/services/ledgerDoor';
import { readReplacedSuggestion, retireReplacedSuggestion } from './bankLineSuggestion';
import type { DocumentData, Firestore } from '../../../server/db/firestore';
import { TransactionValidator } from '../../../kernel/validation/TransactionValidator';
import { inChartOrder, isUndepositedFundsAccount, resolveAccountRole } from '../../../lib/accountUtils';
import type { ChartAccount } from '../../../types';
import { createPaymentInTransaction, planPaymentInTransaction, withPaymentRefusals } from '../../../server/services/paymentService';
import { planDeposit, waitingPayments, type DepositOtherLine } from '../../../server/services/depositService';
import { allocateSeveralInTransaction } from '../../../server/services/numberingService';
import { heldByLabels } from '../../../services/ledgerPost/ownLabels';
import { convertMinorUnits } from '../../../lib/currencyMinorUnits';
import { shareOverLines } from '../../../kernel/templates/TransactionTemplates';
import { dayRateOf } from '../../../server/services/dayRateService';
import { refusedLabels, refusedLabelsMessage } from '../../../lib/requiredLabels';
import { budgetWarningsFor, enforceBudgetControl, type BudgetWarning } from '../../../server/services/budgetGuard';
import type { Transaction } from '../../../types';

type PaymentRecord = DocumentData;

/**
 * Clearing a pending bank statement line, each in one database transaction that also marks the
 * line matched:
 * - payFromBankLine: a deposit that pays one or more invoices (or a withdrawal that pays bills)
 *   becomes a payment record (Y-10 / CA-01).
 * - splitBankLine: one line spread over several accounts, e.g. a card payment that is part
 *   supplies, part fuel (Y-09).
 * - depositFromBankLine: one deposit that holds the money of many customers, less a fee or a refund (a card company's payout).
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

interface DayRate { currency: string; home: string; date: string; rate: number; typed?: true }
/** A typed rate further from the day's own than this many times is a slip (1350 typed as 1.350), not a bank's rate. */
const RATE_SLIP = 10;

/** What paying a line needs read before the transaction opens. */
export interface PayFromBankLinePrepared {
  allocations: PayFromBankLineInput['allocations'];
  /** the rate of the day the money moved, for a line in another currency; the server reads it, nobody sends it */
  dayRate?: DayRate;
}

/** Refuse a payment with nothing to allocate before any transaction opens. */
export function preparePayFromBankLine(input: PayFromBankLineInput): PayFromBankLinePrepared {
  if (input.allocations.length === 0) throw new BankLineError(400, 'Choose at least one invoice or bill');
  return { allocations: input.allocations };
}

/** A line's own money and, when that is not the books', the rate of its day: nothing may be fetched once the transaction is open. */
export async function bankLineMoney(db: Firestore, input: { workspaceId: string; bankLineId: string; bankAccountId?: string }, { typedRate, withoutRate = false }: { typedRate?: number; withoutRate?: boolean } = {}): Promise<{ currency?: string; dayRate?: DayRate }> {
  const line = (await db.collection('bankLines').doc(input.bankLineId).get()).data();
  if (line?.workspaceId !== input.workspaceId) return {};
  const accountId = input.bankAccountId || line.accountId;
  const account = accountId ? (await db.collection('chartAccounts').doc(String(accountId)).get()).data() : undefined;
  const home = bookCurrencyFrom((await db.collection('workspaces').doc(input.workspaceId).get()).data());
  const currency = moneyOf(line, account?.workspaceId === input.workspaceId ? account : undefined) || home || undefined;
  if (!home || !currency || currency === home || withoutRate) return { currency };
  const date = String(line.date).slice(0, 10);
  const read = await dayRateOf(currency, home, date);
  if (typedRate === undefined) return { currency, ...(read ? { dayRate: { currency, home, date, rate: read } } : {}) };
  if (read && (typedRate / read > RATE_SLIP || read / typedRate > RATE_SLIP)) throw new BankLineError(400, `The exchange rate ${typedRate} is far from ${read}, what 1 ${currency} was worth in ${home} on ${date}: check it`);
  return { currency, dayRate: { currency, home, date, rate: typedRate, typed: true } };
}

/** What a payment needs read before the transaction opens. */
export async function preparePayFromBankLineRate(db: Firestore, input: PayFromBankLineInput): Promise<PayFromBankLinePrepared> {
  const base = preparePayFromBankLine(input);
  const { dayRate } = await bankLineMoney(db, input);
  return dayRate ? { ...base, dayRate } : base;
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

    const payment = await withPaymentRefusals(() => createPaymentInTransaction(db, t, {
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
    }));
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
  /** for a line in another currency: what one unit was worth in the books' currency, when the person knows it; else the rate of the line's day */
  exchangeRate?: number;
  /** what a rule adds to the entry itself; the public command does not take these */
  entry?: { payee?: string; tags?: string[]; metadata?: Record<string, unknown> };
}

export interface SplitBankLinePrepared {
  splits: SplitBankLineInput['splits'];
  dayRate?: DayRate;
  budgetWarnings?: BudgetWarning[];
}

/** Read budget exposure before the ledger transaction opens; policy is re-read and enforced inside it. */
export async function prepareSplitBankLineBudget(db: Firestore, input: SplitBankLineInput): Promise<SplitBankLinePrepared> {
  const base = prepareSplitBankLine(input);
  const { dayRate } = await bankLineMoney(db, input, { typedRate: input.exchangeRate });
  if (dayRate) base.dayRate = dayRate;
  const [lineSnap, wsSnap] = await Promise.all([db.collection('bankLines').doc(input.bankLineId).get(), db.collection('workspaces').doc(input.workspaceId).get()]);
  const line = lineSnap.data(); const workspace = wsSnap.data();
  if (!line || line.workspaceId !== input.workspaceId || !workspace) return base;
  const amount = Number(line.amountCents);
  if (!Number.isSafeInteger(amount) || !amount) return base;
  const sign = amount > 0 ? 1 : -1;
  const tx = { id: `budget-preview-${input.bankLineId}`, workspaceId: input.workspaceId, uid: input.uid, date: String(line.date).slice(0, 10), status: 'completed', type: 'actual', currency: dayRate?.currency ?? String(workspace.currency || ''), ...(dayRate ? { exchangeRate: dayRate.rate } : {}), totalAmountCents: Math.abs(amount), lines: [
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

/** The parts of an amount in the books' currency: together exactly what the whole amount is worth. */
function homeAmounts(parts: number[], { currency, home, rate }: DayRate): { total: number; parts: number[] } {
  const worth = (cents: number) => convertMinorUnits(cents, rate, currency, home);
  const total = worth(parts.reduce((sum, cents) => sum + cents, 0));
  if (parts.every(cents => cents > 0)) return { total, parts: shareOverLines(total, parts) };
  // with a fee taken off, each part is converted and the largest one takes the rounding
  const each = parts.map(worth), largest = parts.reduce((at, cents, i) => (Math.abs(cents) > Math.abs(parts[at]) ? i : at), 0);
  each[largest] += total - each.reduce((sum, cents) => sum + cents, 0);
  return { total, parts: each };
}

/** One line spread over several accounts, written inside the caller's transaction. */
export async function splitBankLineInTransaction(
  db: Firestore,
  t: FirebaseTx,
  input: SplitBankLineInput,
  prepared?: SplitBankLinePrepared,
): Promise<{ transactionId: string }> {
  return withPersonOrigin({ via: 'bank_line', from: { kind: 'bankLine', id: input.bankLineId } }, async () => {
    const { ref, line, amountCents } = await readPendingLine(db, t, input.workspaceId, input.bankLineId, true);
    const bank = await readBankAccount(db, t, input.workspaceId, input.bankAccountId || line.accountId);
    // BL1c: the line's suggested draft, read before anything is written; voided with the match
    const replaced = await readReplacedSuggestion(db, t, input.workspaceId, input.bankLineId, line, 'matched', 'split');
    if (input.splits.some(s => s.accountId === bank.id)) throw new BankLineError(400, 'A split line cannot use the bank account itself');
    const workspace = await workspaceIn(db, t, input.workspaceId) || {};
    // a line without a currency of its own is its account's money
    const home = bookCurrency(workspace), money = moneyOf(line, bank) || home, day = String(line.date).slice(0, 10);
    if (money === home && input.exchangeRate !== undefined) throw new BankLineError(400, `This bank line is in ${home}, the books' own currency: leave the exchange rate out`);
    const dayRate = money === home ? undefined : prepared?.dayRate;
    if (money !== home && (dayRate?.currency !== money || dayRate.home !== home || dayRate.date !== day)) throw new BankLineError(409, `The exchange rate of ${money} on ${day} is not available right now; give the rate you know`);
    const total = input.splits.reduce((sum, s) => sum + s.amountCents, 0);
    if (total !== Math.abs(amountCents)) {
      throw new BankLineError(400, `The lines add up to ${formatMoney(total, money)}; the bank line is ${formatMoney(Math.abs(amountCents), money)}`);
    }
    // in the books' currency the bank's side is the whole amount converted, and the parts share exactly that: a cent of
    // rounding never moves the bank's own balance, and a rate of 1 between yen and dollars still means dollars
    const inBooks = dayRate ? homeAmounts(input.splits.map(s => s.amountCents), dayRate) : undefined;
    if (inBooks?.total === 0) throw new BankLineError(400, `At the exchange rate ${dayRate!.rate} this bank line is worth nothing in ${home}: check the rate`);
    const sign = amountCents > 0 ? 1 : -1; // money in: DR bank, CR each split; money out: the reverse
    const description = String(line.description || 'Bank line');
    const ledgerTx = await TransactionValidator.validateAndPrepare({
      id: db.collection('transactions').doc().id,
      workspaceId: input.workspaceId,
      uid: input.uid,
      date: day,
      description,
      totalAmountCents: Math.abs(amountCents),
      currency: money,
      exchangeRate: dayRate?.rate ?? 1,
      status: 'completed',
      type: 'actual',
      ...(input.entry?.payee ? { payee: input.entry.payee } : {}), ...(input.entry?.tags?.length ? { tags: input.entry.tags } : {}),
      metadata: { ...input.entry?.metadata, type: 'bank-line-split', bankLineId: input.bankLineId, ...(dayRate ? { exchangeRateSource: dayRate.typed ? 'typed' : 'live' } : {}) },
      lines: [
        { accountId: bank.id, accountName: bank.name, amountCents: sign * Math.abs(amountCents), ...(inBooks ? { baseAmountCents: sign * inBooks.total } : {}), description },
        ...input.splits.map((s, i) => ({ accountId: s.accountId, amountCents: -sign * s.amountCents, ...(inBooks ? { baseAmountCents: -sign * inBooks.parts[i] } : {}), description: s.description || description,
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

export interface DepositFromBankLineInput {
  workspaceId: string;
  uid: string;
  bankLineId: string;
  bankAccountId?: string;
  /** invoices this deposit pays, of any customers: a payment is recorded for each customer */
  allocations?: { documentId: string; amountCents: number }[];
  /** payments already recorded, waiting in Undeposited Funds */
  paymentIds?: string[];
  otherLines?: DepositOtherLine[];
}

export interface DepositFromBankLineResult {
  transactionId: string;
  payments: { paymentId: string; customerId: string; amountCents: number }[];
  depositedPayments: number;
  totalCents: number;
  currency: string;
  bankAccountId: string;
}

type Chart = (ChartAccount & { id: string })[];

/** The account the money passes through: the books' own Undeposited Funds, or a new one, saved with the deposit. */
function holdingIn(db: Firestore, chart: Chart, input: DepositFromBankLineInput, home: string): { account: ChartAccount & { id: string }; opened: boolean } {
  const own = inChartOrder(chart.filter(a => isUndepositedFundsAccount(a) && !a.isArchived && !(a as { archived?: boolean }).archived && (code(a.currency) || home) === home))[0];
  if (own) return { account: own, opened: false };
  const taken = new Set(chart.map(a => String(a.code ?? '').trim()));
  const free = Array.from({ length: 50 }, (_, i) => String(1050 + i)).find(c => !taken.has(c));
  return {
    opened: true,
    account: {
      id: db.collection('chartAccounts').doc().id, workspaceId: input.workspaceId, uid: input.uid, name: 'Undeposited Funds', ...(free ? { code: free } : {}),
      type: 'asset', subtype: 'undeposited_funds', category: 'Undeposited Funds', balanceCents: 0, isArchived: false, createdAt: new Date().toISOString(),
    } as unknown as ChartAccount & { id: string },
  };
}

/**
 * One bank line that holds the money of many customers. Each customer gets a payment into Undeposited Funds, and one
 * entry takes them all to the bank less what was taken off, so the books show one deposit as the bank does. All of it
 * is worked out first and saved together, or nothing is.
 */
export async function depositFromBankLineInTransaction(db: Firestore, t: FirebaseTx, input: DepositFromBankLineInput): Promise<DepositFromBankLineResult> {
  return withPersonOrigin({ via: 'bank_line', from: { kind: 'bankLine', id: input.bankLineId } }, async () => {
    const { workspaceId, uid } = input;
    const allocations = input.allocations ?? [], waitingIds = [...new Set(input.paymentIds ?? [])], otherLines = input.otherLines ?? [];
    if (allocations.length + waitingIds.length === 0) throw new BankLineError(400, 'Choose at least one invoice or waiting payment');
    if (new Set(allocations.map(a => a.documentId)).size !== allocations.length) throw new BankLineError(400, 'Each invoice may appear only once');
    const { ref, line, amountCents } = await readPendingLine(db, t, workspaceId, input.bankLineId);
    if (amountCents < 0) throw new BankLineError(400, 'This bank line is money that went out; a deposit is money that came in');
    const bank = await readBankAccount(db, t, workspaceId, input.bankAccountId || line.accountId);
    if (isUndepositedFundsAccount(bank)) throw new BankLineError(400, 'Choose the bank account the money went into');
    const replaced = await readReplacedSuggestion(db, t, workspaceId, input.bankLineId, line, 'matched', 'payment');
    if (otherLines.some(l => l.accountId === bank.id)) throw new BankLineError(400, 'A line of the deposit cannot use the bank account itself');
    const workspace = await workspaceIn(db, t, workspaceId) || {};
    const home = bookCurrency(workspace), lineCurrency = moneyOf(line, bank) || home;
    if (lineCurrency !== home) throw new BankLineError(409, `This bank line is in ${lineCurrency}, not ${home}; it can't be booked until it is converted`);
    const date = String(line.date).slice(0, 10);

    const chart = (await t.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId))).docs.map(d => ({ ...d.data(), id: d.id }) as Chart[number]);
    if (otherLines.some(l => isUndepositedFundsAccount(chart.find(a => a.id === l.accountId)))) throw new BankLineError(400, 'Money that waits in Undeposited Funds is added by choosing its payments, not as another line');
    const waiting = waitingIds.length
      ? await waitingPayments(db, t, { workspaceId, baseCurrency: home, date, snaps: await t.getAll(...waitingIds.map(id => db.collection('payments').doc(id))) })
      : undefined;
    const existing = waiting && chart.find(a => a.id === waiting.holdingId);
    if (waiting && !isUndepositedFundsAccount(existing)) throw new BankLineError(400, 'These payments are not waiting in an Undeposited Funds account');
    const { account: holding, opened } = existing ? { account: existing, opened: false } : holdingIn(db, chart, input, home);

    const invoices = allocations.length ? await t.getAll(...allocations.map(a => db.collection('invoices').doc(a.documentId))) : [];
    const byCustomer = new Map<string, { name: string; allocations: { documentId: string; documentType: 'invoice'; amountCents: number }[] }>();
    invoices.forEach((snap, i) => {
      const invoice = snap.data();
      if (!invoice || invoice.workspaceId !== workspaceId) throw new BankLineError(404, `Invoice ${allocations[i].documentId} not found`);
      if (!invoice.customerId) throw new BankLineError(400, `Invoice ${invoice.number || snap.id} has no customer`);
      const currency = code(invoice.currency) || home;
      if (currency !== home) throw new BankLineError(409, `Invoice ${invoice.number || snap.id} is in ${currency}, not ${home}. Record its payment into Undeposited Funds on the invoice itself, with the day's rate, then add that payment to this deposit`);
      const customerId = String(invoice.customerId);
      const customer = byCustomer.get(customerId) ?? { name: String(invoice.customerName || ''), allocations: [] };
      customer.allocations.push({ ...allocations[i], documentType: 'invoice' });
      byCustomer.set(customerId, customer);
    });

    const planned = [];
    for (const [customerId, customer] of byCustomer) {
      const paidCents = customer.allocations.reduce((sum, a) => sum + a.amountCents, 0);
      const plan = await withPaymentRefusals(() => planPaymentInTransaction(db, t, {
        workspaceId, uid, paymentDate: date, amountCents: paidCents, paymentMethod: 'bank_transfer',
        referenceNumber: String(line.description || '').slice(0, 200), customerId, entityName: customer.name,
        cashAccountId: holding.id, allocations: customer.allocations,
      }, opened ? { newCashAccount: { id: holding.id, workspaceId } } : undefined));
      planned.push({ customerId, amountCents: paidCents, ...plan });
    }

    const deposit = await planDeposit(db, t, {
      workspaceId, workspace, uid, baseCurrency: home, date, memo: String(line.description || '').slice(0, 200),
      bank, holding, paymentIds: [...planned.map(p => p.paymentId), ...waitingIds],
      held: [...(waiting?.held ?? []), ...planned.flatMap(p => heldByLabels([p.ledgerTransaction as Transaction], holding.id, home))],
      sources: [...(waiting?.sources ?? []), ...planned.map(p => p.ledgerTransaction), ...invoices.map(i => i.data())],
      otherLines, bankLineId: input.bankLineId, accountsMap: new Map([...chart, holding].map(a => [a.id, a])),
    });
    if (deposit.totalCents !== amountCents) {
      throw new BankLineError(400, `The payments, less what is taken off, come to ${formatMoney(deposit.totalCents, home)}; the bank line is ${formatMoney(amountCents, home)}`);
    }
    // the person labels the other lines; the payments carry their invoices' own labels
    const typed = { ...deposit.entry, metadata: { type: 'bank-line-split' }, lines: deposit.entry.lines?.filter(l => l.accountId !== bank.id && l.accountId !== holding.id) };
    const missing = refusedLabels(typed as Transaction, workspace.dimensions);
    if (missing.length > 0) throw new BankLineError(400, refusedLabelsMessage(missing));
    enforceBudgetControl(workspace, await budgetWarningsFor(db, workspaceId, workspace, [deposit.entry], t));
    const numbers = await allocateSeveralInTransaction(db, t, workspaceId, 'payment', planned.length);

    if (opened) {
      const { id, ...account } = holding;
      t.set(db.collection('chartAccounts').doc(id), { ...account, id });
    }
    for (const [i, plan] of planned.entries()) await plan.save(numbers[i]);
    deposit.save();
    t.update(ref, { status: 'matched', matchedTransactionId: deposit.transactionId, accountId: bank.id, updatedAt: new Date().toISOString() });
    retireReplacedSuggestion(t, replaced);
    return {
      transactionId: deposit.transactionId, totalCents: deposit.totalCents, currency: home, bankAccountId: bank.id, depositedPayments: planned.length + waitingIds.length,
      payments: planned.map(p => ({ paymentId: p.paymentId, customerId: p.customerId, amountCents: p.amountCents })),
    };
  });
}
