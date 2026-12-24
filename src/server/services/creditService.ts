import { FieldValue } from '../db/firestore';
import { BILL_PAID_BEFORE_APPROVAL, billAwaitsApproval } from './billApprovalGuard';
import { ledgerCreate } from './ledgerDoor';
import { bookCurrencyOf } from './balanceSnapshots';
import type { DocumentData, DocumentReference, Firestore, Transaction as DbTransaction } from '../db/firestore';
import { calculateAmountDue, settledStatus } from '../../lib/documentMath';
import { inChartOrder, resolveAccountRole, tradeFirst } from '../../lib/accountUtils';
import { accountInUse, BETWEEN_LABELS_KEY, DEFAULT_ACCOUNT_SLOTS } from '../../lib/accountDefaults';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import type { ChartAccount, Transaction } from '../../types';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { lockMessage, postingLock, worldValuesOfEntry } from '../../lib/periodLock';
import { formatTzDate } from '../../lib/calendarDate';
import { addedUp, clearedByCredit, clearedLabelsOf, documentClearing, openLabelWeights, payeeLabels, paymentFxAccount, underLabels, type LabelShare } from './paymentOffsetLines';
import { documentControl } from './postedControlService';
import { postedControl } from '../../lib/postedControl';
import { allocateCents, labelKey } from '../../kernel/templates/TransactionTemplates';
import { liveDocumentPostings } from '../../services/ledgerPost/postingCore';
import { createHash } from 'crypto';
import { deriveScopedOperationKey } from '../utils/idempotency';
import { ALLOCATION_OPERATIONS, AllocationError, allocationId, allocationLedgerReady, assertApplicationDate, baseFigures, liveStoredRowsOfSource, realizedFxFor, recordAllocation, type AllocationSide, type NewAllocation } from './allocationLedger';

/**
 * Customer credit notes and vendor credits after they are issued:
 * - apply: settle an open invoice (bill) with the credit. Issuing the credit already reduced receivables
 *   (payables); applying links the two documents and, only when the credit's rate differs from the document's,
 *   posts a small `credit-application-fx` entry (EG-2).
 * - refund: pay the credit out (customer) or receive it back (vendor): DR A/R, CR Cash
 *   (customer) or DR Cash, CR A/P (vendor), and lower what is left on the credit.
 * Each runs in one database transaction.
 * EG-2 step 2: each application is a `credit` payment-ledger row (source = the credit, dated the application
 * date, cleared at the document's rate and settled at the credit's). When the row's realized FX is not zero, a
 * `credit-application-fx` entry in the same transaction moves it between the control account (A/R or A/P) and the
 * exchange gain/loss account, so the control account clears to the document's booked base; the row's
 * `transactionId` / `fxLineIndex` point at it. Its id derives from the row id, so a retry cannot post it twice.
 * #1319 ANY-4: a credit linked to an old invoice stands on that invoice's receivable; used on an invoice that stands on
 * another one, a `credit-application-transfer` entry moves the amount across (with the FX in it), so both end at zero.
 * ANY-17: when an account is chosen for what labels owe each other (Settings, Default accounts), a credit of one branch used
 * on a document of another posts that entry too, on one receivable or two. None chosen: nothing is posted for it.
 * An applied credit can't be voided (creditPosting.ts), so there is no undo path to reverse it yet.
 */

export class CreditError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'CreditError';
  }
}

export type CreditKind = 'customer' | 'vendor';

const SIDES = {
  customer: { credits: 'creditNotes', documents: 'invoices', party: 'customerId', control: 'ar', label: 'Credit note', documentLabel: 'invoice', side: 'receivable', sourceType: 'creditNote', documentType: 'invoice' },
  vendor: { credits: 'vendorCredits', documents: 'bills', party: 'vendorId', control: 'ap', label: 'Vendor credit', documentLabel: 'bill', side: 'payable', sourceType: 'vendorCredit', documentType: 'bill' },
} as const;

const USABLE_CREDIT = new Set(['open', 'partially_applied']);
const CLOSED_DOCUMENT = new Set(['draft', 'void', 'cancelled', 'rejected']);

function positiveCents(amountCents: unknown): number {
  if (typeof amountCents !== 'number' || !Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new CreditError(400, 'Amount must be a positive whole number of cents.');
  }
  return amountCents;
}

type EntryReads = { get: (q: never) => Promise<{ docs: Array<{ id: string; data: () => DocumentData | undefined }> }> };

/** The credit's own issuance entries in force (not reversed, in the books). */
async function liveIssuance(db: Firestore, t: EntryReads, kind: CreditKind, workspaceId: string, creditId: string): Promise<DocumentData[]> {
  const key = kind === 'customer' ? 'creditNoteId' : 'vendorCreditId';
  const entries = (await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where(`metadata.${key}`, '==', creditId) as never)).docs
    .map(d => ({ ...(d.data() || {}), id: d.id }) as DocumentData);
  const reversed = new Set(entries.map(e => e.metadata?.reversesTxId || e.metadata?.reversedTransactionId).filter(Boolean).map(String));
  // only the credit's own issuance counts (a returned-goods stock entry carries the same id), and only if it is in the books
  const issuance = kind === 'customer' ? 'credit-note-issuance' : 'vendor-credit-issuance';
  return entries.filter(e => e.metadata?.type === issuance && isPostable(e as Transaction)
    && !e.metadata?.isReversal && !e.metadata?.reversesTxId && !e.reversalEventId && !reversed.has(String(e.id)));
}

/**
 * #646: a credit is used only when its own entry is in the books, live (not reversed) and at least as large as
 * the credit (in the books' currency, a cent of rounding allowed). A credit note or vendor credit written from a
 * browser with no entry, or whose amount was raised after it was posted, is refused: applying or refunding it
 * would settle a document or pay out money the ledger never recorded.
 */
async function postedCreditProblem(
  db: Firestore, t: EntryReads,
  kind: CreditKind, workspaceId: string, creditId: string, credit: DocumentData, baseCurrency: string,
): Promise<string | null> {
  const live = await liveIssuance(db, t, kind, workspaceId, creditId);
  const label = SIDES[kind].label;
  if (!live.length) return `${label} ${credit.number || creditId} has no entry in the books, so it can't be used. Issue it first.`;
  const posted = live.reduce((sum, e) => sum + Math.abs(Number(e.totalAmountCents) || 0), 0);
  // the credit's amount in the books' currency, converted as issuance converts it (ISO minor units: ¥ has none)
  const owed = convertMinorUnits(Number(credit.amountCents) || 0, rateOf(credit, baseCurrency), String(credit.currency || baseCurrency), baseCurrency);
  if (posted + 1 < owed || remainingOf(credit) > (Number(credit.amountCents) || 0)) {
    return `${label} ${credit.number || creditId} is larger than its entry in the books, so it can't be used. Correct it first.`;
  }
  return null;
}

function remainingOf(credit: DocumentData): number {
  return typeof credit.remainingCents === 'number' ? credit.remainingCents : credit.amountCents || 0;
}

const rateOf = (r: DocumentData, baseCurrency: string) =>
  String(r.currency || baseCurrency) === baseCurrency ? 1 : (typeof r.exchangeRate === 'number' && r.exchangeRate > 0 ? r.exchangeRate : 1);

const todayIn = (workspace: DocumentData) => formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');

type CreditRowArgs = {
  workspaceId: string; workspace: DocumentData; creditId: string; credit: DocumentData; documentId: string; document: DocumentData;
  amountCents: number; dueCents: number; date: string; operationId: string; uid: string;
  /** what this use clears and takes in the books' currency, when it is the last one and the rate alone would leave a cent */
  exact?: { cleared: number; settled: number };
  /** the account the document's own entry put it on */
  controlId?: string;
  /** the account the credit's own entry put it on, when that is another one: applying the credit moves it across */
  creditControl?: { id: string; name: string; shares: LabelShare[] };
  /** what the credit still has open per label, held once for all its uses in one request */
  creditOpen?: LabelShare[];
  /** ANY-17, only when the owner chose an account for what labels owe each other: that account, the credit's account with what it
   * still has open per label, and what the document has open per label (in its own currency) */
  between?: { account: ChartAccount; credit: { id: string; name: string; shares: LabelShare[] }; open: LabelShare[] };
};

/** The `credit` row of one application (EG-2), before it is staged. */
function creditRowOf(kind: CreditKind, a: CreditRowArgs): NewAllocation {
  const side = SIDES[kind];
  // The books' currency is stated once by the workspace; a credit row must not invent dollars.
  const baseCurrency = bookCurrencyOf(a.workspace);
  if (!baseCurrency) throw new CreditError(409, 'The workspace has no currency set, so a credit cannot be applied to its books.');
  const currency = String(a.document.currency || baseCurrency);
  const documentRate = rateOf(a.document, baseCurrency);
  const settlementRate = rateOf(a.credit, baseCurrency);
  const figures = baseFigures(side.side as AllocationSide, a.amountCents, currency, baseCurrency, documentRate, settlementRate);
  return {
    workspaceId: a.workspaceId, side: side.side as AllocationSide, partyId: (a.document[side.party] as string) || null,
    documentType: side.documentType, documentId: a.documentId, kind: 'credit', sourceType: side.sourceType, sourceId: a.creditId,
    operationId: a.operationId, date: a.date, amountCents: a.amountCents, currency, documentRate, settlementRate,
    ...(a.exact ? { baseClearedCents: a.exact.cleared, baseSettledCents: a.exact.settled, realizedFxCents: realizedFxFor(side.side as AllocationSide, a.exact.cleared, a.exact.settled) } : figures),
    transactionId: null, fxLineIndex: null, createdBy: a.uid,
  };
}

type Accounts = Array<ChartAccount & { id: string }>;
type Reads = { get: (q: never) => Promise<{ docs: Array<{ id: string; data: () => DocumentData }> }> };

/** The workspace's chart, read inside the transaction (before any write), only when an entry is needed. */
async function chartOf(db: Firestore, t: Reads, workspaceId: string): Promise<Accounts> {
  const snap = await t.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId) as never);
  return inChartOrder(snap.docs.map(d => ({ ...(d.data() as ChartAccount), id: d.id })));
}

/**
 * The `credit-application-fx` entry of one row with realized FX, in base currency. Accounts and signs as payment FX
 * (paymentService): the control account is the document's (else the workspace mapping, else the chart's first with
 * that role), the FX account the first exchange gain/loss account. With fx side-normalized (gain > 0): the control
 * line is +fx (debit A/R by a gain; credit A/P by a loss), the FX line −fx (a gain is a credit, a loss a debit).
 */
function creditFxEntry(db: Firestore, kind: CreditKind, row: NewAllocation, a: CreditRowArgs, accounts: Accounts) {
  const side = SIDES[kind];
  const fx = row.realizedFxCents;
  const ownControl = a.document[kind === 'customer' ? 'arAccountId' : 'apAccountId'];
  const mappedId = a.workspace.defaultAccountMappings?.[side.control];
  const control = (a.creditControl ? undefined : accounts.find(x => x.id === ownControl && !x.isArchived)) || accounts.find(x => x.id === a.controlId) || accounts.find(x => x.id === mappedId) || tradeFirst(accounts).find(x => !x.isArchived && resolveAccountRole(x) === side.control);
  if (!control) throw new CreditError(400, `Add an ${side.control === 'ar' ? 'Accounts Receivable' : 'Accounts Payable'} account first`);
  const fxAccount = fx === 0 ? undefined : paymentFxAccount(accounts, false);
  if (fx !== 0 && !fxAccount) throw new CreditError(400, 'Add an exchange gain/loss account (category "Rounding Differences") before applying a credit at a different rate');
  const allocation = allocationId(row.kind, row.operationId, row.sourceId, row.documentId);
  const label = `${side.label} ${a.credit.number || a.creditId} applied to ${side.documentLabel} ${a.document.number || a.documentId}`;
  const gain = fx > 0;
  const from = a.creditControl;
  const sign = kind === 'customer' ? 1 : -1;
  // a credit that stands on another account than the document leaves that one, under the labels it is still open with, and
  // clears the document's own under the same ones
  const crossed = crossedLines(a, row, sign, control, fxAccount, label);
  const leaving = from ? underLabels({ accountId: from.id, amountCents: sign * row.baseSettledCents }, from.shares).filter(l => l.amountCents).map(l => ({ ...l, accountName: from.name, description: label })) : [];
  const lines = crossed?.lines ?? payeeLabels(from?.shares || [], 0, [
    ...(from ? [
      ...leaving,
      { accountId: control.id, accountName: control.name, amountCents: -sign * row.baseClearedCents, description: label },
    ] : [{ accountId: control.id, accountName: control.name, amountCents: fx, description: label }]),
    ...(fxAccount ? [{ accountId: fxAccount.id, accountName: fxAccount.name, amountCents: -fx, description: `Realized exchange ${gain ? 'gain' : 'loss'}: ${label}` }] : []),
  ], leaving);
  const ref = db.collection('transactions').doc(`cafx-${allocation}`);
  return {
    ref, fxLineIndex: fxAccount ? lines.findIndex(l => l.accountId === fxAccount.id) : null,
    entry: {
      id: ref.id, uid: a.uid, workspaceId: a.workspaceId, date: a.date, description: from || crossed ? label : `Exchange difference: ${label}`,
      totalAmountCents: lines.reduce((sum, l) => sum + Math.max(0, l.amountCents), 0), currency: bookCurrencyOf(a.workspace), exchangeRate: 1, status: 'completed', type: 'actual',
      createdAt: new Date().toISOString(),
      metadata: {
        type: from || crossed ? 'credit-application-transfer' : 'credit-application-fx', allocationId: allocation, creditId: a.creditId, creditKind: kind, documentId: a.documentId,
        documentType: side.documentType, [side.party]: a.document[side.party] || null, realizedFxCents: fx,
        documentCurrency: row.currency, documentAmountCents: row.amountCents, documentExchangeRate: row.documentRate, creditExchangeRate: row.settlementRate,
      },
      lines,
    },
  };
}

/** What each label owes the others once this credit is used, or undefined when the owner did not ask for it or none does. */
function crossing(a: CreditRowArgs, row: NewAllocation, sign: 1 | -1) {
  if (!a.between) return undefined;
  const cleared = clearedByCredit(a.between.open, row.amountCents, a.between.credit.shares);
  const left = underLabels({ accountId: '', amountCents: sign * row.baseSettledCents }, a.between.credit.shares).filter(l => l.amountCents);
  const paid = underLabels({ accountId: '', amountCents: -sign * row.baseClearedCents }, cleared).filter(l => l.amountCents);
  const fx = underLabels({ accountId: '', amountCents: -row.realizedFxCents }, cleared).filter(l => l.amountCents);
  const owed = addedUp([...left, ...paid, ...fx].map(l => ({ ...l, amountCents: -l.amountCents })));
  return owed.length ? { left, paid, fx, owed } : undefined;
}

/**
 * #1319 ANY-17: a credit of one label (branch, project…) used on a document of another. The credit leaves its account under
 * its own labels, the document is cleared under its own, and the account the owner chose holds what they now owe each
 * other, so every label's part of the entry is zero.
 */
function crossedLines(a: CreditRowArgs, row: NewAllocation, sign: 1 | -1, control: ChartAccount, fxAccount: ChartAccount | undefined, description: string) {
  const parts = crossing(a, row, sign);
  if (!parts || !a.between) return undefined;
  const on = (account: { id?: string; name: string }, lines: typeof parts.left) => lines.map(l => ({ ...l, accountId: String(account.id), accountName: account.name, description }));
  return { lines: [
    ...on(a.between.credit, parts.left), ...on(control, parts.paid), ...on(a.between.account, parts.owed), ...(fxAccount ? on(fxAccount, parts.fx) : []),
  ] };
}

/** Looks up the accounts the credit's and the document's own entries stand on (read before any write). */
async function findControls(db: Firestore, t: DbTransaction, kind: CreditKind, a: CreditRowArgs, accounts: Accounts): Promise<void> {
  const side = SIDES[kind];
  const document = await documentControl(db, t, a.workspaceId, side.documentType, a.documentId, a.document, accounts);
  a.controlId = document?.id;
  const issuance = await liveIssuance(db, t as never, kind, a.workspaceId, a.creditId) as Transaction[];
  const credit = postedControl(issuance, accounts);
  const between = accountInUse(DEFAULT_ACCOUNT_SLOTS.find(s => s.key === BETWEEN_LABELS_KEY)!, accounts, a.workspace.defaultAccountMappings).account;
  if (!document || !credit || (credit.id === document.id && !between)) return;
  const books = bookCurrencyOf(a.workspace) ?? '';
  const inBooks = (cents: number) => convertMinorUnits(cents, rateOf(a.credit, books), String(a.credit.currency || books), books);
  const [refunds, moved, used] = await Promise.all([refundsOf(db, t, a.workspaceId, a.creditId), movedAcross(db, t, kind, a.workspaceId, a.creditId), usedInPlace(db, t, kind, a.workspaceId, a.creditId)]);
  const paidBack = refunds.map(e => ({ ...e, lines: (e.lines || []).map(l => ({ ...l, amountCents: lineAmount(l, e, books) })) }));
  const total = Number(a.credit.amountCents) || 0;
  const { open, issued } = openShares(issuance, [...paidBack, ...moved], credit.id, {
    amountCents: inBooks(total), appliedCents: inBooks(total - remainingOf(a.credit) - (Number(a.credit.refundedCents) || 0)) - movedCents(moved, credit.id), used,
  });
  const from = { id: credit.id, name: credit.name, shares: open.some(s => s.cents > 0) ? open.filter(s => s.cents > 0) : issued };
  if (credit.id !== document.id) a.creditControl = from;
  if (between) a.between = { account: between, credit: from, open: await openLabelWeights(db, t, a.workspaceId, a.document, { documentId: a.documentId, documentType: side.documentType, amountCents: calculateAmountDue(a.document) }, true) };
}

/**
 * #1319 ANY-18: parts of a foreign amount, converted one by one, can add up to a cent more or less than the whole. The use
 * that finishes a credit takes what its entry still holds in the books' currency, and the one that finishes a document
 * clears what is still open on it (`documentClearing`, as a payment does); the cent between them is an exchange
 * difference. Books with no account for that keep the plain figures: a cent is no reason to refuse a credit.
 */
async function finishExactly(db: Firestore, t: DbTransaction, kind: CreditKind, rows: CreditRowArgs[], accounts: Accounts): Promise<void> {
  const side = SIDES[kind];
  const used = new Map<string, NewAllocation[]>();
  const usedOn = new Map<string, NewAllocation[]>();
  for (const a of rows) {
    const books = bookCurrencyOf(a.workspace);
    const plain = creditRowOf(kind, a);
    const ofCredit = used.get(a.creditId) || [], ofDocument = usedOn.get(a.documentId) || [];
    if (books && plain.currency !== books) {
      const paidHere = ofDocument.reduce((sum, r) => sum + r.amountCents, 0);
      const document = paidHere ? { ...a.document, amountPaidCents: (Number(a.document.amountPaidCents) || 0) + paidHere, settledByRecordsCents: (Number(a.document.settledByRecordsCents) || 0) + paidHere } : a.document;
      const cleared = await documentClearing(db, t as never, a.workspaceId, document, { documentId: a.documentId, documentType: side.documentType, amountCents: a.amountCents }, plain.currency, books, plain.documentRate, true, ofDocument);
      const settled = await creditRemainder(db, t, kind, { ...a, plainCents: plain.baseSettledCents }, accounts, books, ofCredit);
      const exact = { cleared, settled };
      const changed = cleared !== plain.baseClearedCents || settled !== plain.baseSettledCents;
      if (changed && (cleared === settled || paymentFxAccount(accounts, false))) a.exact = exact;
    }
    const row = creditRowOf(kind, a);
    used.set(a.creditId, [...ofCredit, row]);
    usedOn.set(a.documentId, [...ofDocument, row]);
  }
}

/**
 * What the credit's own entry still holds in the books' currency when this use (or paying the rest back) finishes the
 * credit; else `plainCents`, the amount at the credit's rate.
 */
async function creditRemainder(
  db: Firestore, t: DbTransaction, kind: CreditKind,
  a: { workspaceId: string; creditId: string; credit: DocumentData; amountCents: number; plainCents: number },
  accounts: Accounts, books: string, earlier: ReadonlyArray<{ amountCents: number; baseSettledCents: number }> = [],
): Promise<number> {
  if (earlier.reduce((sum, r) => sum + r.amountCents, a.amountCents) !== remainingOf(a.credit)) return a.plainCents;
  const issuance = await liveIssuance(db, t as never, kind, a.workspaceId, a.creditId) as Transaction[];
  const account = postedControl(issuance, accounts);
  if (!account) return a.plainCents;
  const on = (entries: Transaction[]) => Math.abs(entries.flatMap(e => (e.lines || []).filter(l => l.accountId === account.id).map(l => lineAmount(l, e, books))).reduce((sum, cents) => sum + cents, 0));
  const refunds = await refundsOf(db, t, a.workspaceId, a.creditId);
  const rows = [...(await liveStoredRowsOfSource(db, t as never, a.workspaceId, SIDES[kind].sourceType, a.creditId)).map(r => ({ amountCents: Number(r.data.amountCents), baseSettledCents: Number(r.data.baseSettledCents) })), ...earlier];
  const recorded = rows.reduce((sum, r) => sum + r.amountCents, a.amountCents) + (Number(a.credit.refundedCents) || 0);
  const remainder = on(issuance) - on(refunds) - rows.reduce((sum, r) => sum + r.baseSettledCents, 0);
  // uses from before the ledger of settlements, or an entry that says something else, prove nothing about a cent
  if (recorded !== Number(a.credit.amountCents) || !Number.isSafeInteger(remainder) || Math.abs(remainder - a.plainCents) > rows.length + refunds.length + 2) return a.plainCents;
  return remainder;
}

const entriesWhere = async (db: Firestore, t: DbTransaction, workspaceId: string, field: string, creditId: string) =>
  liveDocumentPostings((await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where(field, '==', creditId))).docs.map(d => ({ ...d.data(), id: d.id }) as Transaction), e => !e.reversalEventId);

/** The entries in force that paid the credit back. */
const refundsOf = (db: Firestore, t: DbTransaction, workspaceId: string, creditId: string) => entriesWhere(db, t, workspaceId, 'metadata.refundOfCreditId', creditId);

/** The entries in force that used the credit under its own labels, in the books' currency: only the lines it left with (the others clear the document). */
const movedAcross = async (db: Firestore, t: DbTransaction, kind: CreditKind, workspaceId: string, creditId: string) =>
  (await entriesWhere(db, t, workspaceId, 'metadata.creditId', creditId)).filter(e => e.metadata?.type === 'credit-application-transfer')
    .map(e => ({ ...e, lines: (e.lines || []).filter(l => leaves(kind, l.amountCents)) }));

/** What the uses that needed no entry took off each label, in the books' currency: they cleared the credit's own labels. */
const usedInPlace = async (db: Firestore, t: DbTransaction, kind: CreditKind, workspaceId: string, creditId: string): Promise<LabelShare[]> =>
  (await liveStoredRowsOfSource(db, t as never, workspaceId, SIDES[kind].sourceType, creditId)).filter(r => !r.data.transactionId && r.data.clearedLabels).flatMap(({ data }) => {
    const cleared = data.clearedLabels as LabelShare[];
    return allocateCents(Number(data.baseSettledCents) || 0, cleared.map(s => s.cents)).map((cents, i) => ({ ...cleared[i], cents }));
  });

/** A customer's credit leaves the receivable with a debit, a vendor's the payable with a credit. */
const leaves = (kind: CreditKind, amountCents: number) => (kind === 'customer' ? amountCents > 0 : amountCents < 0);

const movedCents = (moved: Transaction[], controlId: string) =>
  Math.abs(moved.flatMap(e => e.lines || []).filter(l => l.accountId === controlId).reduce((sum, l) => sum + l.amountCents, 0));

/**
 * Stages the `credit` row and, when its FX is not zero or the credit stands on another control account than the
 * document, its entry (EG-2).
 */
function stageCreditRow(db: Firestore, t: Parameters<typeof recordAllocation>[1] & Parameters<typeof ledgerCreate>[0], kind: CreditKind, a: CreditRowArgs, accounts: Accounts | null): string | null {
  const row = creditRowOf(kind, a);
  let transactionId: string | null = null;
  const before = (a.between?.credit.shares || []).map(s => ({ ...s }));
  if (row.realizedFxCents !== 0 || a.creditControl || crossing(a, row, kind === 'customer' ? 1 : -1)) {
    if (!accounts) throw new Error('credit-application-fx: the chart was not read');
    const fx = creditFxEntry(db, kind, row, a, accounts);
    ledgerCreate(t, fx.ref, fx.entry);
    transactionId = fx.ref.id;
    row.transactionId = transactionId;
    row.fxLineIndex = fx.fxLineIndex;
  }
  // the same credit used on the next document of this request starts from what is left under each label, entry or not
  const shares = a.creditOpen ?? a.creditControl?.shares ?? a.between?.credit.shares;
  if (shares) allocateCents(row.baseSettledCents, shares.map(s => s.cents)).forEach((cents, i) => { shares[i].cents = Math.max(0, shares[i].cents - cents); });
  if (a.between) {
    // the next credit used on the same document in this request finds what this one left open
    const { open } = a.between;
    const cleared = clearedByCredit(open, row.amountCents, before);
    // on its row whether or not it needed an entry: worked out again from the credit alone, a cent could change labels
    Object.assign(row, clearedLabelsOf(cleared));
    for (const part of cleared) {
      let rest = part.cents;
      for (const share of open.filter(s => labelKey(s.dimensions) === labelKey(part.dimensions))) { const taken = Math.min(rest, share.cents); share.cents -= taken; rest -= taken; }
    }
  }
  recordAllocation(db, t, row, { dueCents: a.dueCents });
  return transactionId;
}

function creditStatus(remaining: number): 'applied' | 'partially_applied' {
  return remaining === 0 ? 'applied' : 'partially_applied';
}

export interface ApplyCreditInput {
  workspaceId: string;
  kind: CreditKind;
  creditId: string;
  documentId: string;
  amountCents: number;
  /** who applies it (the payment-ledger row's createdBy) */
  uid?: string;
  /** the application date (EG-2), default today in the workspace's timezone */
  date?: string;
  /** the client's idempotency key: a retry with the same key writes nothing */
  operationId?: string;
}

export async function applyCredit(db: Firestore, input: ApplyCreditInput, outerTx?: DbTransaction) {
  const side = SIDES[input.kind];
  const amountCents = positiveCents(input.amountCents);
  const creditRef = db.collection(side.credits).doc(input.creditId);
  const documentRef = db.collection(side.documents).doc(input.documentId);
  const workspaceRef = db.collection('workspaces').doc(input.workspaceId);
  if (input.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new CreditError(400, 'Date must be YYYY-MM-DD');
  const ledgerReady = await allocationLedgerReady(db, outerTx);
  const requestHash = createHash('sha256').update(JSON.stringify({ kind: input.kind, creditId: input.creditId, documentId: input.documentId, amountCents, date: input.date || null })).digest('hex');

  const run = <R>(work: (t: DbTransaction) => Promise<R>) => outerTx ? work(outerTx) : db.runTransaction(work);
  return run(async (t) => {
    const operationRef = ledgerReady && input.operationId ? db.collection(ALLOCATION_OPERATIONS).doc(deriveScopedOperationKey(input.workspaceId, 'CREDIT_APPLY', `${input.creditId}:${input.operationId}`)) : null;
    const [creditSnap, documentSnap, workspaceSnap, operationSnap] = await t.getAll(creditRef, documentRef, workspaceRef, ...(operationRef ? [operationRef] : []));
    if (operationSnap?.exists) {
      const previous = operationSnap.data() || {};
      if (previous.requestHash !== requestHash || previous.actor !== (input.uid || null)) throw new CreditError(409, 'Idempotency key reused for a different application or actor');
      return { ...(previous.result as { creditRemainingCents: number; documentAmountDueCents: number }), replayed: true };
    }
    const credit = creditSnap.data();
    const document = documentSnap.data();
    const workspace = workspaceSnap.data() || {};
    if (!credit || credit.workspaceId !== input.workspaceId) throw new CreditError(404, `${side.label} not found`);
    if (!document || document.workspaceId !== input.workspaceId) throw new CreditError(404, `The ${side.documentLabel} was not found`);
    if (!USABLE_CREDIT.has(credit.status)) throw new CreditError(409, `${side.label} is ${credit.status}; nothing left to apply`);
    const unposted = await postedCreditProblem(db, t as never, input.kind, input.workspaceId, input.creditId, credit, bookCurrencyOf(workspace) ?? '');
    if (unposted) throw new CreditError(409, unposted);
    if (CLOSED_DOCUMENT.has(document.status)) throw new CreditError(409, `A ${document.status} ${side.documentLabel} can't be settled`);
    // G-19 (#893): a bill over the approval limit is approved before anything settles it
    if (input.kind === 'vendor' && billAwaitsApproval(document, workspace)) throw new CreditError(409, BILL_PAID_BEFORE_APPROVAL);
    if (credit[side.party] !== document[side.party]) throw new CreditError(400, `The ${side.documentLabel} belongs to a different ${input.kind}`);
    // CUR-1b: when both documents name a currency, the two must agree; a document without one is in
    // the books' currency, so "none vs ILS" on an ILS book is not a mismatch (and "none vs none" is not a match).
    const bookCurrency = bookCurrencyOf(workspace);
    const creditCurrency = credit.currency || bookCurrency;
    const documentCurrency = document.currency || bookCurrency;
    if (!bookCurrency || creditCurrency !== documentCurrency) throw new CreditError(400, 'The credit and the document are in different currencies');

    const remaining = remainingOf(credit);
    const due = calculateAmountDue(document);
    if (due === 0) throw new CreditError(409, `The ${side.documentLabel} is already paid`);
    if (amountCents > remaining) throw new CreditError(400, `Only ${remaining} cents are left on this credit`);
    if (amountCents > due) throw new CreditError(400, `Only ${due} cents are due on this ${side.documentLabel}`);
    const date = input.date || todayIn(workspace);
    // the application is dated: a closed period refuses it as it refuses a posting (soft close: owners/accountants only)
    const lock = postingLock(date, workspace, input.uid || '', [
      ...worldValuesOfEntry(credit as never, workspace), ...worldValuesOfEntry(document as never, workspace),
    ]);
    if (lock) throw new CreditError(409, lockMessage(date, lock));
    if (ledgerReady) {
      try {
        assertApplicationDate(date, credit.date, document.date || document.issueDate, `the ${side.documentLabel}`);
      } catch (err) {
        throw new CreditError(err instanceof AllocationError ? err.status : 409, (err instanceof Error ? err.message : String(err)).replace("the payment's date", "the credit's date"));
      }
    }

    const operationId = ledgerReady ? input.operationId || db.collection(ALLOCATION_OPERATIONS).doc().id : '';
    const rowArgs: CreditRowArgs = {
      workspaceId: input.workspaceId, workspace, creditId: input.creditId, credit, documentId: input.documentId, document,
      amountCents, dueCents: due, date, operationId, uid: input.uid || 'system',
    };
    // the accounts both stand on, before any write
    const accounts = ledgerReady ? await chartOf(db, t, input.workspaceId) : null;
    if (accounts) {
      await findControls(db, t, input.kind, rowArgs, accounts);
      await finishExactly(db, t, input.kind, [rowArgs], accounts);
    }

    const newRemaining = remaining - amountCents;
    const newPaid = (document.amountPaidCents || 0) + amountCents;
    const now = new Date().toISOString();
    t.update(creditRef, { remainingCents: newRemaining, status: creditStatus(newRemaining), updatedAt: now });
    t.update(documentRef, {
      amountPaidCents: newPaid,
      settledByRecordsCents: (document.settledByRecordsCents || 0) + amountCents,
      status: settledStatus(document, newPaid),
      updatedAt: now,
    });
    const result: { creditRemainingCents: number; documentAmountDueCents: number; currency: string; fxTransactionId?: string } = {
      creditRemainingCents: newRemaining,
      documentAmountDueCents: due - amountCents,
      currency: String(creditCurrency).toUpperCase(),
    };
    if (ledgerReady) {
      const fxTransactionId = stageCreditRow(db, t, input.kind, rowArgs, accounts);
      if (fxTransactionId) result.fxTransactionId = fxTransactionId;
      if (operationRef) t.set(operationRef, { id: operationRef.id, workspaceId: input.workspaceId, actor: input.uid || null, operationType: 'CREDIT_APPLY', creditId: input.creditId, requestHash, result, createdAt: now });
    }
    return result;
  });
}

export interface CreditApplication { creditId: string; documentId: string; amountCents: number }
type Row = DocumentData & {
  id: string; status?: string; currency?: string; date?: string; dueDate?: string; createdAt?: string;
  amountCents?: number; amountPaidCents?: number; depositCents?: number; settledByRecordsCents?: number;
};

const byOldest = (dateOf: (r: Row) => unknown) => (a: Row, b: Row) =>
  String(dateOf(a) || '').localeCompare(String(dateOf(b) || '')) || a.id.localeCompare(b.id);

/**
 * Apply credits automatically (BE-06), pure: each open credit, oldest first, goes to the open
 * invoices (bills) of the same customer (vendor) and currency, the one due first first, until the
 * credit or what is due runs out. Drafts, voided and paid documents get nothing.
 */
export function planCreditApplications(kind: CreditKind, credits: Row[], documents: Row[], bookCurrency?: string): CreditApplication[] {
  // A document without a currency is in the books' currency, so it matches a credit that names that
  // same currency. Two documents that both name none only agree when this workspace's currency is
  // known and is not one of the currencies involved (EUR on a dollar book is still EUR).
  const sameCurrency = (a: Row, b: Row): boolean => {
    const raw = [a.currency, b.currency].filter((c): c is string => typeof c === 'string' && c !== '');
    if (raw.length === 2) return raw[0] === raw[1];
    if (raw.length === 0) return !!bookCurrency;
    return raw[0] === bookCurrency;
  };
  const party = SIDES[kind].party;
  const open = documents.filter(d => !CLOSED_DOCUMENT.has(String(d.status)) && calculateAmountDue(d) > 0).sort(byOldest(d => d.dueDate || d.date));
  const dueLeft = new Map(open.map(d => [d.id, calculateAmountDue(d)]));
  const out: CreditApplication[] = [];
  for (const credit of credits.filter(c => USABLE_CREDIT.has(String(c.status)) && remainingOf(c) > 0).sort(byOldest(c => c.date || c.createdAt))) {
    let left = remainingOf(credit);
    for (const doc of open) {
      if (left === 0) break;
      const due = dueLeft.get(doc.id) || 0;
      // A document without a currency is in the books' currency, so it matches a credit that names
      // that same currency; two documents that both name none are not assumed to agree.
      if (due === 0 || !credit[party] || doc[party] !== credit[party] || !sameCurrency(doc, credit)) continue;
      const amountCents = Math.min(left, due);
      out.push({ creditId: credit.id, documentId: doc.id, amountCents });
      left -= amountCents;
      dueLeft.set(doc.id, due - amountCents);
    }
  }
  return out;
}

/** Applies every open credit it can (of one customer/vendor, or all), in one database transaction. */
export async function autoApplyCredits(db: Firestore, input: { workspaceId: string; kind: CreditKind; partyId?: string; uid?: string }, outerTx?: DbTransaction) {
  const side = SIDES[input.kind];
  const ledgerReady = await allocationLedgerReady(db, outerTx);
  const run = <R>(work: (t: DbTransaction) => Promise<R>) => outerTx ? work(outerTx) : db.runTransaction(work);
  return run(async (t) => {
    const workspace = (await t.get(db.collection('workspaces').doc(input.workspaceId))).data() || {};
    let creditQuery = db.collection(side.credits).where('workspaceId', '==', input.workspaceId);
    if (input.partyId) creditQuery = creditQuery.where(side.party, '==', input.partyId);
    const credits: Row[] = (await t.get(creditQuery)).docs.map(d => ({ ...d.data(), id: d.id }) as Row)
      .filter(c => USABLE_CREDIT.has(String(c.status)) && remainingOf(c) > 0);
    // #646: only credits with their own live entry in the books take part; the rest are left alone
    for (let i = credits.length - 1; i >= 0; i--) {
      if (await postedCreditProblem(db, t as never, input.kind, input.workspaceId, String(credits[i].id), credits[i], bookCurrencyOf(workspace) ?? '')) credits.splice(i, 1);
    }
    const parties = [...new Set(credits.map(c => String(c[side.party] || '')).filter(Boolean))];
    const documents: Row[] = [];
    for (const partyId of parties) {
      const snap = await t.get(db.collection(side.documents).where('workspaceId', '==', input.workspaceId).where(side.party, '==', partyId));
      documents.push(...snap.docs.map(d => ({ ...d.data(), id: d.id }) as Row));
    }
    // EG-2: dated today; an application dated before its credit or document is left for later (not refused:
    // the rest of the plan still applies)
    const date = todayIn(workspace);
    const lock = postingLock(date, workspace, input.uid || '', [...credits, ...documents].flatMap(row => worldValuesOfEntry(row as never, workspace)));
    if (lock) throw new CreditError(409, lockMessage(date, lock));
    // a bill without `date` is dated by `issueDate`, as on the manual path
    const datable = (r: Row) => { const d = r.date || r.issueDate; return !d || String(d).slice(0, 10) <= date; };
    // G-19 (#893): bills still waiting for approval over the limit are left out
    const settleable = input.kind === 'vendor' ? documents.filter(d => !billAwaitsApproval(d, workspace)) : documents;
    const applications = planCreditApplications(input.kind, ledgerReady ? credits.filter(c => datable(c)) : credits, ledgerReady ? settleable.filter(d => datable(d)) : settleable, bookCurrencyOf(workspace));
    // EG-2: the rows and their FX entries, worked out before any write
    const operationId = db.collection(ALLOCATION_OPERATIONS).doc().id;
    const rowArgs: CreditRowArgs[] = [];
    if (ledgerReady) {
      const dueLeft = new Map(documents.map(d => [d.id, calculateAmountDue(d)]));
      for (const a of applications) {
        const due = dueLeft.get(a.documentId) || 0;
        rowArgs.push({
          workspaceId: input.workspaceId, workspace, creditId: a.creditId, credit: credits.find(c => c.id === a.creditId)!,
          documentId: a.documentId, document: documents.find(d => d.id === a.documentId)!, amountCents: a.amountCents, dueCents: due,
          date, operationId, uid: input.uid || 'system',
        });
        dueLeft.set(a.documentId, due - a.amountCents);
      }
    }
    const accounts = rowArgs.length ? await chartOf(db, t, input.workspaceId) : null;
    if (accounts) for (const r of rowArgs) await findControls(db, t, input.kind, r, accounts);
    // rows of one credit, or of one document, share what is left open: each takes its part off for the next
    for (const r of rowArgs) {
      if (r.creditControl) r.creditControl = rowArgs.find(x => x.creditId === r.creditId && x.creditControl)!.creditControl;
      const same = r.between && rowArgs.find(x => x.creditId === r.creditId && x.between)?.between;
      if (r.between && same) r.between = { ...r.between, credit: rowArgs.find(x => x.creditId === r.creditId && x.creditControl)?.creditControl ?? same.credit, open: rowArgs.find(x => x.documentId === r.documentId && x.between)!.between!.open };
      r.creditOpen = rowArgs.find(x => x.creditId === r.creditId && x.creditControl)?.creditControl?.shares ?? r.between?.credit.shares;
    }
    if (accounts) await finishExactly(db, t, input.kind, rowArgs, accounts);
    const now = new Date().toISOString();
    const creditUsed = new Map<string, number>();
    const documentPaid = new Map<string, number>();
    for (const a of applications) {
      creditUsed.set(a.creditId, (creditUsed.get(a.creditId) || 0) + a.amountCents);
      documentPaid.set(a.documentId, (documentPaid.get(a.documentId) || 0) + a.amountCents);
    }
    for (const [id, used] of creditUsed) {
      const remaining = remainingOf(credits.find(c => c.id === id)!) - used;
      t.update(db.collection(side.credits).doc(id), { remainingCents: remaining, status: creditStatus(remaining), updatedAt: now });
    }
    for (const [id, paid] of documentPaid) {
      const document = documents.find(d => d.id === id)!;
      const newPaid = (document.amountPaidCents || 0) + paid;
      t.update(db.collection(side.documents).doc(id), {
        amountPaidCents: newPaid,
        settledByRecordsCents: (document.settledByRecordsCents || 0) + paid,
        status: settledStatus(document, newPaid),
        updatedAt: now,
      });
    }
    // one operation per request; two credits to one invoice are two rows (sourceId differs)
    const fxTransactionIds = rowArgs.map(r => stageCreditRow(db, t, input.kind, r, accounts)).filter((x): x is string => Boolean(x));
    const currencyTotals = new Map<string, number>();
    for (const application of applications) {
      const credit = credits.find(row => row.id === application.creditId);
      const document = documents.find(row => row.id === application.documentId);
      const currency = String(document?.currency || credit?.currency || bookCurrencyOf(workspace) || '').toUpperCase();
      if (currency) currencyTotals.set(currency, (currencyTotals.get(currency) || 0) + application.amountCents);
    }
    return {
      applications,
      totalCents: applications.reduce((sum, a) => sum + a.amountCents, 0),
      currencyTotals: [...currencyTotals].map(([currency, amountCents]) => ({ currency, amountCents })),
      fxTransactionIds,
    };
  });
}

export interface RefundCreditInput {
  workspaceId: string;
  uid: string;
  kind: CreditKind;
  creditId: string;
  amountCents: number;
  cashAccountId: string;
  date?: string;
  memo?: string;
}

/**
 * What a credit is still open with under each label on its account: what it was issued with, less what left it with an
 * entry (paid back, or moved to another account: `out`) and what was used on documents without one (`appliedCents`, of which
 * `used` is known by label). All in one currency.
 */
export function openShares(issuance: Transaction[], out: Transaction[], controlId: string, credit: { amountCents: number; appliedCents: number; used?: LabelShare[] }): { open: LabelShare[]; issued: LabelShare[] } {
  const under = new Map<string, LabelShare>();
  const linesOf = (entries: Transaction[]) => entries.flatMap(e => e.lines || []).filter(l => l.accountId === controlId);
  for (const line of linesOf(issuance)) {
    const at = under.get(labelKey(line.dimensions)) || { cents: 0, ...(line.dimensions ? { dimensions: line.dimensions } : {}) };
    under.set(labelKey(line.dimensions), { ...at, cents: at.cents + Math.abs(line.amountCents) });
  }
  const shares = [...under.values()];
  // the issuance is in the books' currency, the amounts may be in the credit's: its own amount is shared the same way
  const issued = allocateCents(credit.amountCents, shares.map(s => s.cents));
  const used = credit.used || [];
  const applied = allocateCents(Math.max(0, credit.appliedCents - used.reduce((sum, s) => sum + s.cents, 0)), issued);
  const open = shares.map((share, i) => ({ ...share, cents: Math.max(0, issued[i] - applied[i]
    - used.filter(s => labelKey(s.dimensions) === labelKey(share.dimensions)).reduce((sum, s) => sum + s.cents, 0)
    - linesOf(out).filter(l => labelKey(l.dimensions) === labelKey(share.dimensions)).reduce((sum, l) => sum + Math.abs(l.amountCents), 0)) }));
  return { open, issued: shares.map((share, i) => ({ ...share, cents: issued[i] })) };
}

/** A refund's parts by label, so that the last part paid back leaves nothing open under any of them. */
export function refundShares(issuance: Transaction[], out: Transaction[], controlId: string, credit: Parameters<typeof openShares>[3], amountCents: number): LabelShare[] {
  const { open, issued } = openShares(issuance, out, controlId, credit);
  if (!open.length) return [];
  const parts = allocateCents(amountCents, (open.some(s => s.cents > 0) ? open : issued).map(s => s.cents));
  return open.map((share, i) => ({ ...share, cents: parts[i] })).filter(s => s.cents > 0);
}

export async function refundCredit(db: Firestore, input: RefundCreditInput, outerTx?: DbTransaction) {
  const side = SIDES[input.kind];
  const amountCents = positiveCents(input.amountCents);
  if (input.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new CreditError(400, 'Date must be YYYY-MM-DD');
  const workspaceRef = db.collection('workspaces').doc(input.workspaceId);
  const creditRef = db.collection(side.credits).doc(input.creditId);
  const cashRef = db.collection('chartAccounts').doc(input.cashAccountId);

  const run = <R>(work: (t: DbTransaction) => Promise<R>) => outerTx ? work(outerTx) : db.runTransaction(work);
  return run(async (t) => {
    const [workspaceSnap, creditSnap, cashSnap] = await t.getAll(workspaceRef, creditRef, cashRef);
    const workspace = workspaceSnap.data();
    const credit = creditSnap.data();
    const cash = cashSnap.data() as ChartAccount | undefined;
    if (!workspace) throw new CreditError(404, 'Workspace not found');
    if (!credit || credit.workspaceId !== input.workspaceId) throw new CreditError(404, `${side.label} not found`);
    if (!cash || cash.workspaceId !== input.workspaceId || resolveAccountRole(cash) !== 'cash') {
      throw new CreditError(400, 'Choose a cash or bank account of this workspace');
    }
    const refundDate = input.date || todayIn(workspace);
    const lock = postingLock(refundDate, workspace, input.uid, worldValuesOfEntry(credit as never, workspace));
    if (lock) throw new CreditError(400, lockMessage(refundDate, lock));
    // CR-02 (audit #1002): a refund of a credit cannot come before the credit exists — the same rule the
    // credit-application path enforces (assertApplicationDate)
    const creditDate = String(credit.date || credit.issueDate || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(creditDate) && refundDate < creditDate) {
      throw new CreditError(400, `The refund is dated ${refundDate}, before the ${side.label.toLowerCase()} was issued on ${creditDate}; date it on or after ${creditDate}`);
    }
    if (!USABLE_CREDIT.has(credit.status)) throw new CreditError(409, `${side.label} is ${credit.status}; nothing left to refund`);
    const unposted = await postedCreditProblem(db, t as never, input.kind, input.workspaceId, input.creditId, credit, bookCurrencyOf(workspace) ?? '');
    if (unposted) throw new CreditError(409, unposted);
    const remaining = remainingOf(credit);
    if (amountCents > remaining) throw new CreditError(400, `Only ${remaining} cents are left on this credit`);

    // Receivables / payables account: the workspace mapping, else the chart's first account with that role
    const accountsSnap = await t.get(db.collection('chartAccounts').where('workspaceId', '==', input.workspaceId));
    const accounts = accountsSnap.docs.map(d => ({ ...(d.data() as ChartAccount), id: d.id }));
    const mappedId = workspace.defaultAccountMappings?.[side.control];
    // the account the credit's own entry stands on comes first, so the refund clears that one
    const issuance = await liveIssuance(db, t as never, input.kind, input.workspaceId, input.creditId) as Transaction[];
    const control = postedControl(issuance, accounts) || accounts.find(a => a.id === mappedId) || tradeFirst(accounts).find(a => resolveAccountRole(a) === side.control);
    if (!control) throw new CreditError(400, `Add an ${side.control === 'ar' ? 'Accounts Receivable' : 'Accounts Payable'} account first`);

    const description = `${side.label} ${credit.number || input.creditId} refund${input.memo ? `: ${input.memo}` : ''}`;
    const controlLine = { accountId: control.id, accountName: control.name, description };
    const cashLine = { accountId: cash.id || input.cashAccountId, accountName: cash.name, description };
    // the money goes back with the labels the credit was issued with (a credit issued without labels has none here)
    const refunds = await refundsOf(db, t, input.workspaceId, input.creditId);
    const moved = await movedAcross(db, t, input.kind, input.workspaceId, input.creditId);
    // a foreign credit with labels is paid back in the books' currency: its whole amount is converted once and then
    // shared, because parts converted one by one can add up to a cent more or less
    const books = bookCurrencyOf(workspace);
    const creditIn = String(credit.currency || books);
    // ANY-18: the part that pays the rest of it back takes what the credit's own entry still holds, so no cent stays open;
    // the bank pays the amount at the credit's rate and the cent between them is an exchange difference
    const foreign = Boolean(books) && creditIn !== books;
    const plainCents = foreign ? convertMinorUnits(amountCents, rateOf(credit, books!), creditIn, books!) : amountCents;
    const lastCents = foreign ? await creditRemainder(db, t, input.kind, { ...input, credit, amountCents, plainCents }, accounts, books!) : plainCents;
    const fxAccount = lastCents !== plainCents ? paymentFxAccount(accounts, true) : undefined;
    const converted = foreign && (Boolean(fxAccount) || issuance.some(e => (e.lines || []).some(l => l.accountId === control.id && labelKey(l.dimensions))));
    const inBooks = (cents: number) => converted ? convertMinorUnits(cents, rateOf(credit, books!), creditIn, books!) : cents;
    const paidBack = refunds.map(e => converted ? { ...e, lines: (e.lines || []).map(l => ({ ...l, amountCents: lineAmount(l, e, books!) })) } : e);
    const cashCents = inBooks(amountCents);
    const refundCents = fxAccount ? lastCents : cashCents;
    const out = input.kind === 'customer' ? 1 : -1;
    const shares = refundShares(issuance, [...paidBack, ...moved], control.id, { amountCents: inBooks(Number(credit.amountCents) || 0), appliedCents: inBooks((Number(credit.amountCents) || 0) - remaining - (Number(credit.refundedCents) || 0)) - movedCents(moved, control.id), used: await usedInPlace(db, t, input.kind, input.workspaceId, input.creditId) }, refundCents);
    // each label's part is what it still has open, not what the other lines leave it
    const settled = underLabels({ ...controlLine, amountCents: out * refundCents }, shares).map(l => ({ ...controlLine, ...l })), paid = { ...cashLine, amountCents: -out * cashCents };
    const lines = payeeLabels(shares, 0, [
      ...(input.kind === 'customer' ? [...settled, paid] : [paid, ...settled]),
      ...(fxAccount ? [{ accountId: fxAccount.id, accountName: fxAccount.name, amountCents: out * (cashCents - refundCents), description: `Currency rounding difference: ${description}` }] : []),
    ], settled);
    const ledgerTx = await TransactionValidator.validateAndPrepare({
      id: db.collection('transactions').doc().id,
      workspaceId: input.workspaceId,
      uid: input.uid,
      date: refundDate,
      description,
      totalAmountCents: Math.max(refundCents, cashCents),
      // The refund is posted in the credit's currency, or in the books' when the credit names none.
      currency: converted ? books : credit.currency || books,
      exchangeRate: converted ? 1 : credit.exchangeRate || 1,
      status: 'completed',
      type: 'actual',
      metadata: { type: 'credit-refund', refundOfCreditId: input.creditId, creditKind: input.kind, [side.party]: credit[side.party], ...(converted ? { documentCurrency: creditIn, documentAmountCents: amountCents, documentExchangeRate: rateOf(credit, books!) } : {}) },
      lines,
    }, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t);

    const newRemaining = remaining - amountCents;
    ledgerCreate(t, db.collection('transactions').doc(ledgerTx.id), { ...ledgerTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    // refundedCents: statements and balance summaries count a credit less what was paid back (L-160)
    t.update(creditRef, { remainingCents: newRemaining, refundedCents: (credit.refundedCents || 0) + amountCents, refundTransactionIds: [...refundIds(credit), ledgerTx.id], status: creditStatus(newRemaining), updatedAt: new Date().toISOString() });
    return { transactionId: ledgerTx.id, creditRemainingCents: newRemaining, currency: String(converted ? creditIn : ledgerTx.currency).toUpperCase() };
  });
}

const refundIds = (credit: DocumentData): string[] => (Array.isArray(credit.refundTransactionIds) ? credit.refundTransactionIds.map(String) : []);

/**
 * The credit an entry paid back, and what it holds again once that entry is reversed. Null for any other entry. The
 * amount is the credit's own: kept on the entry since #1319 ANY-18, else read from the entry, which is then in the
 * credit's currency unless it says which amount it stands for.
 */
export async function refundToUndo(db: Firestore, t: DbTransaction, workspaceId: string, entry: Transaction, books: string | null | undefined): Promise<{ ref: DocumentReference; update: DocumentData } | null> {
  const metadata = (entry.metadata || {}) as Record<string, unknown>;
  if (metadata.type !== 'credit-refund') return null;
  const side = SIDES[metadata.creditKind === 'vendor' ? 'vendor' : 'customer'];
  const ref = db.collection(side.credits).doc(String(metadata.refundOfCreditId || ''));
  const credit = (await t.get(ref)).data();
  if (!credit || credit.workspaceId !== workspaceId) throw new CreditError(409, `The ${side.label.toLowerCase()} this refund paid back was not found, so the refund cannot be reversed`);
  const cents = Number(metadata.documentAmountCents) || (entry.lines || []).reduce((sum, l) => sum + Math.max(0, l.amountCents), 0);
  const refunded = Number(credit.refundedCents) || 0;
  const remaining = remainingOf(credit) + cents;
  const inCreditsCurrency = Boolean(metadata.documentAmountCents) || String(entry.currency || books) === String(credit.currency || books);
  // the entry's metadata can be typed by anyone who writes entries; the credit's own list is the server's
  if (!refundIds(credit).includes(entry.id) || !inCreditsCurrency || cents > refunded || remaining > (Number(credit.amountCents) || 0) || !['applied', ...USABLE_CREDIT].includes(String(credit.status))) {
    throw new CreditError(409, `${side.label} ${credit.number || ref.id} no longer shows this refund, so the refund cannot be reversed`);
  }
  return { ref, update: { remainingCents: remaining, refundedCents: refunded - cents, refundTransactionIds: refundIds(credit).filter(id => id !== entry.id), status: remaining === Number(credit.amountCents) ? 'open' : 'partially_applied', updatedAt: new Date().toISOString() } };
}

export const applyCreditInTransaction = (
  db: Firestore,
  tx: DbTransaction,
  input: ApplyCreditInput,
) => applyCredit(db, input, tx);

export const autoApplyCreditsInTransaction = (
  db: Firestore,
  tx: DbTransaction,
  input: Parameters<typeof autoApplyCredits>[1],
) => autoApplyCredits(db, input, tx);

export const refundCreditInTransaction = (
  db: Firestore,
  tx: DbTransaction,
  input: RefundCreditInput,
) => refundCredit(db, input, tx);

