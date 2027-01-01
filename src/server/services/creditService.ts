import { inOneSaving, workspaceIn } from '../db/oneSaving';
import { FieldValue } from '../db/firestore';
import { BILL_PAID_BEFORE_APPROVAL, billAwaitsApproval } from './billApprovalGuard';
import { ledgerCreate } from './ledgerDoor';
import { bookCurrencyOf } from './balanceSnapshots';
import type { DocumentData, DocumentReference, Firestore, Transaction as DbTransaction } from '../db/firestore';
import { openAmountCents, recordsClearedBaseCents, settledStatus } from '../../lib/documentMath';
import { inChartOrder, resolveAccountRole, tradeFirst } from '../../lib/accountUtils';
import { accountInUse, BETWEEN_LABELS_KEY, DEFAULT_ACCOUNT_SLOTS } from '../../lib/accountDefaults';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import type { ChartAccount, Transaction } from '../../types';
import { formatMoney as formatCurrency } from '../../lib/moneyFormat';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { lockMessage, postingLock, worldValuesOfEntry } from '../../lib/periodLock';
import { formatTzDate } from '../../lib/calendarDate';
import { accountToClear, addedUp, linesOfParts, payeeLabels, paymentFxAccount, type ClearedPart } from './paymentOffsetLines';
import { creditOpen, documentOpen, liveIssuance, remainingOf, takeFrom, type CreditKind, type OpenAmounts } from './openAmounts';
import { effectiveDocument } from '../../areas/accounting/server/postedState';
import { amountMoved, baseOf, mergedParts, partsToKeep, takeParts, withBase, withTotal, type OpenPart } from '../../lib/openParts';
import { labelKey, shareOverLines } from '../../kernel/templates/TransactionTemplates';
import { createHash } from 'crypto';
import { deriveScopedOperationKey } from '../utils/idempotency';
import { ALLOCATION_OPERATIONS, AllocationError, allocationId, allocationLedgerReady, assertApplicationDate, realizedFxFor, recordAllocation, type AllocationSide, type NewAllocation } from './allocationLedger';
import { prepareCustomerBalanceRefreshes, stageCustomerBalanceRefresh, type ContactBalancePlan } from '../../areas/accounting/server/contactBalanceRefresh';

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

export type { CreditKind } from './openAmounts';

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

/**
 * #646: a credit is used only when its own entry is in the books, live (not reversed) and at least as large as
 * the credit (in the books' currency, a cent of rounding allowed). A credit note or vendor credit written from a
 * browser with no entry, or whose amount was raised after it was posted, is refused: applying or refunding it
 * would settle a document or pay out money the ledger never recorded.
 */
async function postedCreditProblem(
  db: Firestore, t: EntryReads,
  kind: CreditKind, workspaceId: string, creditId: string, credit: DocumentData, baseCurrency: string, posted = false,
): Promise<string | null> {
  const live = await liveIssuance(db, t, kind, workspaceId, creditId, posted);
  const label = SIDES[kind].label;
  if (!live.length) return `${label} ${credit.number || creditId} has no entry in the books, so it can't be used. Issue it first.`;
  const postedCents = live.reduce((sum, e) => sum + amountMoved(e as Parameters<typeof amountMoved>[0]), 0);
  // the credit's amount in the books' currency, converted as issuance converts it (ISO minor units: ¥ has none)
  const owed = convertMinorUnits(Number(credit.amountCents) || 0, rateOf(credit, baseCurrency), String(credit.currency || baseCurrency), baseCurrency);
  if (postedCents + 1 < owed || remainingOf(credit) > (Number(credit.amountCents) || 0)) {
    return `${label} ${credit.number || creditId} is larger than its entry in the books, so it can't be used. Correct it first.`;
  }
  return null;
}

const rateOf = (r: DocumentData, baseCurrency: string) =>
  String(r.currency || baseCurrency) === baseCurrency ? 1 : (typeof r.exchangeRate === 'number' && r.exchangeRate > 0 ? r.exchangeRate : 1);

const todayIn = (workspace: DocumentData) => formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');

type CreditRowArgs = {
  workspaceId: string; workspace: DocumentData; creditId: string; credit: DocumentData; documentId: string; document: DocumentData;
  amountCents: number; dueCents: number; date: string; operationId: string; uid: string;
  /** what this use takes off the credit and what it clears of the document (`takeParts`), and the accounts they stand on */
  used?: OpenPart[];
  cleared?: OpenPart[];
  creditAccountId?: string;
  documentAccountId?: string;
};

/** The `credit` row of one application (EG-2), before it is staged. */
function creditRowOf(kind: CreditKind, a: CreditRowArgs): NewAllocation {
  const side = SIDES[kind];
  const baseCurrency = booksOf(a.workspace);
  const cleared = a.cleared || [], used = a.used || [];
  const baseClearedCents = baseOf(cleared), baseSettledCents = baseOf(used);
  return {
    workspaceId: a.workspaceId, side: side.side as AllocationSide, partyId: (a.document[side.party] as string) || null,
    documentType: side.documentType, documentId: a.documentId, kind: 'credit', sourceType: side.sourceType, sourceId: a.creditId,
    operationId: a.operationId, date: a.date, amountCents: a.amountCents, currency: String(a.document.currency || baseCurrency),
    documentRate: rateOf(a.document, baseCurrency), settlementRate: rateOf(a.credit, baseCurrency),
    baseClearedCents, baseSettledCents, realizedFxCents: realizedFxFor(side.side as AllocationSide, baseClearedCents, baseSettledCents),
    transactionId: null, fxLineIndex: null, createdBy: a.uid, clearedLabels: partsToKeep(cleared), settledLabels: partsToKeep(used),
  };
}

/** The books' currency is stated once by the workspace; a credit row must not invent dollars. */
function booksOf(workspace: DocumentData): string {
  const books = bookCurrencyOf(workspace);
  if (!books) throw new CreditError(409, 'The workspace has no currency set, so a credit cannot be applied to its books.');
  return books;
}

type Accounts = Array<ChartAccount & { id: string }>;
type Reads = { get: (q: never) => Promise<{ docs: Array<{ id: string; data: () => DocumentData }> }> };

/** The workspace's chart, read inside the transaction (before any write), only when an entry is needed. */
async function chartOf(db: Firestore, t: Reads, workspaceId: string): Promise<Accounts> {
  const snap = await t.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId) as never);
  return inChartOrder(snap.docs.map(d => ({ ...(d.data() as ChartAccount), id: d.id })));
}

/** The account chosen for what branches (or other labels) owe each other; none when the owner chose none. */
const betweenLabels = (workspace: DocumentData, accounts: Accounts) =>
  accountInUse(DEFAULT_ACCOUNT_SLOTS.find(s => s.key === BETWEEN_LABELS_KEY)!, accounts, workspace.defaultAccountMappings).account;

/**
 * HARD-10: takes each use off its credit and off its document, in turn, so that uses of one credit (or on one document) in
 * the same request share what is open. A document is cleared under the credit's own labels first. Read before any write.
 */
async function takeUses(db: Firestore, t: DbTransaction, kind: CreditKind, rows: CreditRowArgs[], accounts: Accounts): Promise<void> {
  const credits = new Map<string, OpenAmounts>(), documents = new Map<string, OpenAmounts>();
  for (const a of rows) {
    const books = booksOf(a.workspace);
    const credit = credits.get(a.creditId) ?? await creditOpen(db, t, { workspaceId: a.workspaceId, kind, id: a.creditId, credit: a.credit, books, chart: accounts });
    const document = documents.get(a.documentId) ?? await documentOpen(db, t, { workspaceId: a.workspaceId, type: SIDES[kind].documentType, id: a.documentId, document: a.document, books, chart: accounts, mappings: a.workspace.defaultAccountMappings, ledgerReady: true });
    credits.set(a.creditId, credit);
    documents.set(a.documentId, document);
    a.used = takeFrom(credit, a.amountCents);
    a.cleared = takeFrom(document, a.amountCents, a.used);
    a.creditAccountId = credit.accountId;
    a.documentAccountId = document.accountId;
    // the cent between them is an exchange difference; books with no account for that keep the plain figures: a cent is
    // no reason to refuse a credit
    if (baseOf(a.used) !== baseOf(a.cleared) && rateOf(a.credit, books) === rateOf(a.document, books) && !paymentFxAccount(accounts, false)) {
      a.used = withBase(a.used, credit.inBooks(a.amountCents));
      a.cleared = withBase(a.cleared, document.inBooks(a.amountCents));
    }
  }
}

const byLabel = <T extends { dimensions?: Record<string, string> }>(list: readonly T[], amountOf: (item: T) => number) => {
  const totals = new Map<string, number>();
  for (const item of list) totals.set(labelKey(item.dimensions), (totals.get(labelKey(item.dimensions)) || 0) + amountOf(item));
  return totals;
};

/** What was cleared, account by account, under the labels of the credit instead of its own. */
function underLabelsOf(used: OpenPart[], cleared: OpenPart[]): OpenPart[] {
  const inBase = (p: OpenPart) => ({ ...p, cents: p.base });
  let left = withBase(used.map(inBase), baseOf(cleared)).map(inBase);
  return mergedParts(cleared.map(({ dimensions: _own, ...p }) => p)).flatMap(part => {
    const step = takeParts(left, part.base, part.base);
    left = step.left;
    return step.taken.map(p => ({ cents: p.cents, base: p.base, ...(p.dimensions ? { dimensions: p.dimensions } : {}), ...(part.accountId ? { accountId: part.accountId } : {}), ...(part.kept ? { kept: part.kept } : {}) }));
  });
}

/**
 * The entry one use of a credit needs, in the books' currency, or none. The credit leaves its account and the document is
 * cleared on its own; on the same account under the same labels that is nothing. What is left over is
 * - the exchange difference (EG-2): another rate, or a cent of rounding, on the exchange gain/loss account;
 * - ANY-4: a move from one receivable (payable) to another;
 * - ANY-17: what labels owe each other when a credit of one is used on a document of another, on the account the owner
 *   chose for that. None chosen: the document is cleared under the credit's labels, and nothing is posted for it.
 * With fx side-normalized (gain > 0) the exchange line is −fx: a gain is a credit, a loss a debit.
 */
function creditEntry(db: Firestore, kind: CreditKind, row: NewAllocation, a: CreditRowArgs, accounts: Accounts) {
  const side = SIDES[kind];
  const used = a.used!, cleared = a.cleared!, sign = kind === 'customer' ? 1 : -1, fx = row.realizedFxCents;
  const standsOn = a.documentAccountId || accounts.find(x => x.id === a.document[kind === 'customer' ? 'arAccountId' : 'apAccountId'] && !x.isArchived)?.id
    || accounts.find(x => x.id === a.workspace.defaultAccountMappings?.[side.control])?.id || tradeFirst(accounts).find(x => !x.isArchived && resolveAccountRole(x) === side.control)?.id || '';
  // a document no entry speaks for (an imported balance) is taken to stand where the credit does
  const from = (a.documentAccountId && a.creditAccountId) || standsOn;
  const fxAccount = paymentFxAccount(accounts, false);
  if (fx !== 0 && !fxAccount) throw new CreditError(400, 'Add an exchange gain/loss account (category "Rounding Differences") before applying a credit at a different rate');

  const between = betweenLabels(a.workspace, accounts);
  const takenByLabel = byLabel(used, p => p.cents), clearedByLabel = byLabel(cleared, p => p.cents);
  const sameLabels = Boolean(fxAccount) && takenByLabel.size === clearedByLabel.size && [...takenByLabel].every(([key, cents]) => clearedByLabel.get(key) === cents);
  const accountOf = accountToClear(standsOn);
  // the document's own labels, or (no account between labels) all of it under the credit's
  const clearing = linesOfParts(sameLabels || between ? cleared : underLabelsOf(used, cleared), sign === 1 ? -1 : 1, accountOf);
  const moved = addedUp([...linesOfParts(used, sign, () => from), ...clearing]);
  if (!moved.length) return null;
  if (!standsOn) throw new CreditError(400, `Add an ${side.control === 'ar' ? 'Accounts Receivable' : 'Accounts Payable'} account first`);

  const labels = new Map([...used, ...cleared].map(p => [labelKey(p.dimensions), p.dimensions]));
  const lineFor = (accountId: string, key: string, amountCents: number): ClearedPart => ({ accountId, amountCents, ...(labels.get(key) ? { dimensions: labels.get(key) } : {}) });
  const open = byLabel(moved, l => l.amountCents);
  const crossed = !sameLabels && Boolean(between);
  const differences = crossed
    ? shareOverLines(-fx, cleared.map(p => p.cents)).map((cents, i) => lineFor(String(fxAccount?.id), labelKey(cleared[i].dimensions), cents))
    : [...open].map(([key, cents]) => lineFor(String(fxAccount?.id), key, -cents));
  const exchange = addedUp(differences);
  const already = byLabel(exchange, l => l.amountCents);
  const owed = crossed ? [...open.keys(), ...already.keys()].filter((key, i, all) => all.indexOf(key) === i).map(key => lineFor(String(between!.id), key, -(open.get(key) || 0) - (already.get(key) || 0))).filter(l => l.amountCents) : [];

  const allocation = allocationId(row.kind, row.operationId, row.sourceId, row.documentId);
  const label = `${side.label} ${a.credit.number || a.creditId} applied to ${side.documentLabel} ${a.document.number || a.documentId}`;
  const lines = [
    ...[...moved, ...owed].map(line => ({ ...line, accountName: accounts.find(x => x.id === line.accountId)?.name || '', description: label })),
    ...exchange.map(line => ({ ...line, accountName: fxAccount!.name, description: `Realized exchange ${line.amountCents < 0 ? 'gain' : 'loss'}: ${label}` })),
  ];
  const transfer = owed.length > 0 || clearing.some(l => l.accountId !== from);
  const ref = db.collection('transactions').doc(`cafx-${allocation}`);
  return {
    ref, fxLineIndex: exchange.length ? lines.findIndex(l => l.accountId === fxAccount!.id) : null,
    entry: {
      id: ref.id, uid: a.uid, workspaceId: a.workspaceId, date: a.date, description: transfer ? label : `Exchange difference: ${label}`,
      totalAmountCents: lines.reduce((sum, l) => sum + Math.max(0, l.amountCents), 0), currency: bookCurrencyOf(a.workspace), exchangeRate: 1, status: 'completed', type: 'actual',
      createdAt: new Date().toISOString(),
      metadata: {
        type: transfer ? 'credit-application-transfer' : 'credit-application-fx', allocationId: allocation, creditId: a.creditId, creditKind: kind, documentId: a.documentId,
        documentType: side.documentType, [side.party]: a.document[side.party] || null, realizedFxCents: fx,
        documentCurrency: row.currency, documentAmountCents: row.amountCents, documentExchangeRate: row.documentRate, creditExchangeRate: row.settlementRate,
      },
      lines,
    },
  };
}

/** Stages the `credit` row and the entry it needs, if any (EG-2). */
function stageCreditRow(db: Firestore, t: Parameters<typeof recordAllocation>[1] & Parameters<typeof ledgerCreate>[0], kind: CreditKind, a: CreditRowArgs, accounts: Accounts): string | null {
  const row = creditRowOf(kind, a);
  const posted = creditEntry(db, kind, row, a, accounts);
  // the credit note itself need not say its company, only the entry it was issued with does: what is taken of both sides
  // says it, also when nothing has to be posted
  const lock = postingLock(a.date, a.workspace, a.uid, [{ lines: [...(a.used || []), ...(a.cleared || [])] }, posted?.entry].flatMap(said => (said ? worldValuesOfEntry(said as never, a.workspace) : [])));
  if (lock) throw new CreditError(409, lockMessage(a.date, lock));
  if (posted) {
    ledgerCreate(t, posted.ref, posted.entry);
    row.transactionId = posted.ref.id;
    row.fxLineIndex = posted.fxLineIndex;
  }
  recordAllocation(db, t, row, { dueCents: a.dueCents });
  return row.transactionId;
}

function creditStatus(remaining: number): 'applied' | 'partially_applied' {
  return remaining === 0 ? 'applied' : 'partially_applied';
}

/** The invoice (bill) a credit was made from: it says the company where the credit itself does not. */
async function creditedDocument(db: Firestore, t: DbTransaction, kind: CreditKind, credit: DocumentData): Promise<DocumentData> {
  const id = kind === 'customer' ? credit.invoiceId : credit.billId;
  if (typeof id !== 'string' || !id) return {};
  const document = (await t.get(db.collection(SIDES[kind].documents).doc(id))).data();
  return document && document.workspaceId === credit.workspaceId ? document : {};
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

  return inOneSaving(db, outerTx, async (t) => {
    const operationRef = ledgerReady && input.operationId ? db.collection(ALLOCATION_OPERATIONS).doc(deriveScopedOperationKey(input.workspaceId, 'CREDIT_APPLY', `${input.creditId}:${input.operationId}`)) : null;
    const [creditSnap, documentSnap, workspaceSnap, operationSnap] = await t.getAll(creditRef, documentRef, workspaceRef, ...(operationRef ? [operationRef] : []));
    if (operationSnap?.exists) {
      const previous = operationSnap.data() || {};
      if (previous.requestHash !== requestHash || previous.actor !== (input.uid || null)) throw new CreditError(409, 'Idempotency key reused for a different application or actor');
      return { ...(previous.result as { creditRemainingCents: number; documentAmountDueCents: number }), replayed: true };
    }
    const overlayCredit = creditSnap.data();
    const overlayDocument = documentSnap.data();
    const workspace = workspaceSnap.data() || {};
    if (!overlayCredit || overlayCredit.workspaceId !== input.workspaceId) throw new CreditError(404, `${side.label} not found`);
    if (!overlayDocument || overlayDocument.workspaceId !== input.workspaceId) throw new CreditError(404, `The ${side.documentLabel} was not found`);
    const creditState = await effectiveDocument(db, t, input.workspaceId, side.credits, input.creditId, overlayCredit);
    const documentState = await effectiveDocument(db, t, input.workspaceId, side.documents, input.documentId, overlayDocument);
    const credit = creditState.doc;
    const document = documentState.doc;
    if (!USABLE_CREDIT.has(credit.status)) throw new CreditError(409, `${side.label} is ${credit.status}; nothing left to apply`);
    const unposted = await postedCreditProblem(db, t as never, input.kind, input.workspaceId, input.creditId, credit, bookCurrencyOf(workspace) ?? '', creditState.posted);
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
    const due = openAmountCents(document);
    if (due === 0) throw new CreditError(409, `The ${side.documentLabel} is already paid`);
    const [left, stillDue] = [formatCurrency(remaining, creditCurrency), formatCurrency(due, documentCurrency)];
    if (amountCents > remaining) throw new CreditError(400, `Only ${left} is left on this credit`);
    if (amountCents > due) throw new CreditError(400, `Only ${stillDue} is still due on this ${side.documentLabel}`);
    const date = input.date || todayIn(workspace);
    // the application is dated: a closed period refuses it as it refuses a posting (soft close: owners/accountants only)
    const lock = postingLock(date, workspace, input.uid || '', [credit, document, await creditedDocument(db, t, input.kind, credit)].flatMap(said => worldValuesOfEntry(said as never, workspace)));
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
    // what it takes off the credit and off the document, before any write
    const accounts = ledgerReady ? await chartOf(db, t, input.workspaceId) : null;
    if (accounts) await takeUses(db, t, input.kind, [rowArgs], accounts);

    const newRemaining = remaining - amountCents;
    const newPaid = (document.amountPaidCents || 0) + amountCents;
    const now = new Date().toISOString();
    const books = booksOf(workspace);
    const clearedBase = rowArgs.cleared ? baseOf(rowArgs.cleared) : convertMinorUnits(amountCents, rateOf(document, books), String(document.currency || books), books);
    const applyBalancePlans: ContactBalancePlan[] = input.kind === 'customer' && credit.customerId
      ? await prepareCustomerBalanceRefreshes(db, t, input.workspaceId, [{
        customerId: String(credit.customerId),
        overlay: {
          creditNotes: [{ id: input.creditId, data: { remainingCents: newRemaining, status: creditStatus(newRemaining) }, merge: true }],
          invoices: [{
            id: input.documentId,
            data: {
              amountPaidCents: newPaid,
              settledByRecordsCents: (document.settledByRecordsCents || 0) + amountCents,
              settledByRecordsBaseCents: recordsClearedBaseCents(document, books) + clearedBase,
              status: settledStatus(document, newPaid),
            },
            merge: true,
          }],
          ...(ledgerReady && rowArgs.used && rowArgs.cleared ? {
            settlements: { credits: [{ sourceId: input.creditId, date, difference: baseOf(rowArgs.cleared) - baseOf(rowArgs.used) }] },
          } : {}),
        },
      }], workspace) : [];
    t.update(creditRef, { remainingCents: newRemaining, status: creditStatus(newRemaining), updatedAt: now });
    t.update(documentRef, {
      amountPaidCents: newPaid,
      settledByRecordsCents: (document.settledByRecordsCents || 0) + amountCents,
      settledByRecordsBaseCents: recordsClearedBaseCents(document, books) + clearedBase,
      status: settledStatus(document, newPaid),
      updatedAt: now,
    });
    const result: { creditRemainingCents: number; documentAmountDueCents: number; currency: string; fxTransactionId?: string } = {
      creditRemainingCents: newRemaining,
      documentAmountDueCents: due - amountCents,
      currency: String(creditCurrency).toUpperCase(),
    };
    if (ledgerReady) {
      const fxTransactionId = stageCreditRow(db, t, input.kind, rowArgs, accounts!);
      if (fxTransactionId) result.fxTransactionId = fxTransactionId;
      if (operationRef) t.set(operationRef, { id: operationRef.id, workspaceId: input.workspaceId, actor: input.uid || null, operationType: 'CREDIT_APPLY', creditId: input.creditId, requestHash, result, createdAt: now });
    }
    stageCustomerBalanceRefresh(t, applyBalancePlans);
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
  const open = documents.filter(d => !CLOSED_DOCUMENT.has(String(d.status)) && openAmountCents(d) > 0).sort(byOldest(d => d.dueDate || d.date));
  const dueLeft = new Map(open.map(d => [d.id, openAmountCents(d)]));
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
  return inOneSaving(db, outerTx, async (t) => {
    const workspace = await workspaceIn(db, t, input.workspaceId) || {};
    let creditQuery = db.collection(side.credits).where('workspaceId', '==', input.workspaceId);
    if (input.partyId) creditQuery = creditQuery.where(side.party, '==', input.partyId);
    const credits: Row[] = [];
    const creditPosted = new Map<string, boolean>();
    for (const d of (await t.get(creditQuery)).docs) {
      const settled = await effectiveDocument(db, t, input.workspaceId, side.credits, d.id, { ...d.data(), id: d.id });
      const credit = { ...settled.doc, id: d.id } as Row;
      if (!USABLE_CREDIT.has(String(credit.status)) || remainingOf(credit) <= 0) continue;
      credits.push(credit);
      creditPosted.set(d.id, settled.posted);
    }
    // #646: only credits with their own live entry in the books take part; the rest are left alone
    for (let i = credits.length - 1; i >= 0; i--) {
      if (await postedCreditProblem(db, t as never, input.kind, input.workspaceId, String(credits[i].id), credits[i], bookCurrencyOf(workspace) ?? '', creditPosted.get(String(credits[i].id)))) credits.splice(i, 1);
    }
    const parties = [...new Set(credits.map(c => String(c[side.party] || '')).filter(Boolean))];
    const documents: Row[] = [];
    for (const partyId of parties) {
      const snap = await t.get(db.collection(side.documents).where('workspaceId', '==', input.workspaceId).where(side.party, '==', partyId));
      for (const d of snap.docs) {
        const settled = await effectiveDocument(db, t, input.workspaceId, side.documents, d.id, { ...d.data(), id: d.id });
        documents.push({ ...settled.doc, id: d.id } as Row);
      }
    }
    // EG-2: dated today; an application dated before its credit or document is left for later (not refused:
    // the rest of the plan still applies)
    const date = todayIn(workspace);
    // a bill without `date` is dated by `issueDate`, as on the manual path
    const datable = (r: Row) => { const d = r.date || r.issueDate; return !d || String(d).slice(0, 10) <= date; };
    // G-19 (#893): bills still waiting for approval over the limit are left out
    const settleable = input.kind === 'vendor' ? documents.filter(d => !billAwaitsApproval(d, workspace)) : documents;
    const applications = planCreditApplications(input.kind, ledgerReady ? credits.filter(c => datable(c)) : credits, ledgerReady ? settleable.filter(d => datable(d)) : settleable, bookCurrencyOf(workspace));
    // only what takes part: a closed month of one company is no reason to leave another's credits unused
    const takingPart = new Set(applications.flatMap(a => [a.creditId, a.documentId]));
    const saying: DocumentData[] = [...credits, ...documents].filter(row => takingPart.has(String(row.id)));
    for (const credit of credits) if (takingPart.has(String(credit.id))) saying.push(await creditedDocument(db, t, input.kind, credit));
    const lock = postingLock(date, workspace, input.uid || '', saying.flatMap(row => worldValuesOfEntry(row as never, workspace)));
    if (lock) throw new CreditError(409, lockMessage(date, lock));
    // EG-2: the rows and their FX entries, worked out before any write
    const operationId = db.collection(ALLOCATION_OPERATIONS).doc().id;
    const rowArgs: CreditRowArgs[] = [];
    if (ledgerReady) {
      const dueLeft = new Map(documents.map(d => [d.id, openAmountCents(d)]));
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
    if (accounts) await takeUses(db, t, input.kind, rowArgs, accounts);
    const now = new Date().toISOString();
    const creditUsed = new Map<string, number>();
    const documentPaid = new Map<string, number>();
    for (const a of applications) {
      creditUsed.set(a.creditId, (creditUsed.get(a.creditId) || 0) + a.amountCents);
      documentPaid.set(a.documentId, (documentPaid.get(a.documentId) || 0) + a.amountCents);
    }
    const clearedBaseByDoc = new Map<string, number>();
    // keep every real figure, including a zero cleared amount, so the fallback behind it runs only when one is missing
    for (const a of rowArgs) {
      if (!a.cleared) continue;
      const base = baseOf(a.cleared);
      if (!Number.isFinite(base)) continue;
      clearedBaseByDoc.set(a.documentId, (clearedBaseByDoc.get(a.documentId) || 0) + base);
    }
    const books = bookCurrencyOf(workspace);
    const autoBalancePlans: ContactBalancePlan[] = input.kind === 'customer' && applications.length > 0
      ? await prepareCustomerBalanceRefreshes(db, t, input.workspaceId, [...new Set(applications.map(a => String(credits.find(c => String(c.id) === a.creditId)?.customerId || '')).filter(Boolean))].map(customerKey => ({
        customerId: customerKey,
        overlay: {
          creditNotes: [...creditUsed].map(([id, used]) => {
            const remaining = remainingOf(credits.find(c => String(c.id) === id)!) - used;
            return { id, data: { remainingCents: remaining, status: creditStatus(remaining) }, merge: true };
          }),
          invoices: [...documentPaid].map(([id, paid]) => {
            const document = documents.find(d => String(d.id) === id)!;
            const newPaid = (document.amountPaidCents || 0) + paid;
            const clearedBase = clearedBaseByDoc.get(id) ?? (books ? convertMinorUnits(paid, rateOf(document, books), String(document.currency || books), books) : 0);
            return {
              id,
              data: {
                amountPaidCents: newPaid,
                settledByRecordsCents: (document.settledByRecordsCents || 0) + paid,
                ...(books ? { settledByRecordsBaseCents: recordsClearedBaseCents(document, books) + clearedBase } : {}),
                status: settledStatus(document, newPaid),
              },
              merge: true,
            };
          }),
          ...(rowArgs.some(a => a.used && a.cleared) ? {
            settlements: { credits: rowArgs.filter(a => a.used && a.cleared).map(a => ({ sourceId: a.creditId, date, difference: baseOf(a.cleared!) - baseOf(a.used!) })) },
          } : {}),
        },
      })), workspace) : [];
    for (const [id, used] of creditUsed) {
      const remaining = remainingOf(credits.find(c => c.id === id)!) - used;
      t.update(db.collection(side.credits).doc(id), { remainingCents: remaining, status: creditStatus(remaining), updatedAt: now });
    }
    for (const [id, paid] of documentPaid) {
      const document = documents.find(d => d.id === id)!;
      const newPaid = (document.amountPaidCents || 0) + paid;
      const clearedBase = clearedBaseByDoc.get(id) ?? (books ? convertMinorUnits(paid, rateOf(document, books), String(document.currency || books), books) : 0);
      t.update(db.collection(side.documents).doc(id), {
        amountPaidCents: newPaid,
        settledByRecordsCents: (document.settledByRecordsCents || 0) + paid,
        ...(books ? { settledByRecordsBaseCents: recordsClearedBaseCents(document, books) + clearedBase } : {}),
        status: settledStatus(document, newPaid),
        updatedAt: now,
      });
    }
    // one operation per request; two credits to one invoice are two rows (sourceId differs)
    const fxTransactionIds = rowArgs.map(r => stageCreditRow(db, t, input.kind, r, accounts!)).filter((x): x is string => Boolean(x));
    const currencyTotals = new Map<string, number>();
    for (const application of applications) {
      const credit = credits.find(row => row.id === application.creditId);
      const document = documents.find(row => row.id === application.documentId);
      const currency = String(document?.currency || credit?.currency || bookCurrencyOf(workspace) || '').toUpperCase();
      if (currency) currencyTotals.set(currency, (currencyTotals.get(currency) || 0) + application.amountCents);
    }
    stageCustomerBalanceRefresh(t, autoBalancePlans);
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

export async function refundCredit(db: Firestore, input: RefundCreditInput, outerTx?: DbTransaction) {
  const side = SIDES[input.kind];
  const amountCents = positiveCents(input.amountCents);
  if (input.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new CreditError(400, 'Date must be YYYY-MM-DD');
  const workspaceRef = db.collection('workspaces').doc(input.workspaceId);
  const creditRef = db.collection(side.credits).doc(input.creditId);
  const cashRef = db.collection('chartAccounts').doc(input.cashAccountId);

  return inOneSaving(db, outerTx, async (t) => {
    const [workspaceSnap, creditSnap, cashSnap] = await t.getAll(workspaceRef, creditRef, cashRef);
    const workspace = workspaceSnap.data();
    const overlayCredit = creditSnap.data();
    const cash = cashSnap.data() as ChartAccount | undefined;
    if (!workspace) throw new CreditError(404, 'Workspace not found');
    if (!overlayCredit || overlayCredit.workspaceId !== input.workspaceId) throw new CreditError(404, `${side.label} not found`);
    if (!cash || cash.workspaceId !== input.workspaceId || resolveAccountRole(cash) !== 'cash') {
      throw new CreditError(400, 'Choose a cash or bank account of this workspace');
    }
    const creditState = await effectiveDocument(db, t, input.workspaceId, side.credits, input.creditId, overlayCredit);
    const credit = creditState.doc;
    const refundDate = input.date || todayIn(workspace);
    const lock = postingLock(refundDate, workspace, input.uid, [credit, await creditedDocument(db, t, input.kind, credit)].flatMap(said => worldValuesOfEntry(said as never, workspace)));
    if (lock) throw new CreditError(400, lockMessage(refundDate, lock));
    // CR-02 (audit #1002): a refund of a credit cannot come before the credit exists — the same rule the
    // credit-application path enforces (assertApplicationDate)
    const creditDate = String(credit.date || credit.issueDate || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(creditDate) && refundDate < creditDate) {
      throw new CreditError(400, `The refund is dated ${refundDate}, before the ${side.label.toLowerCase()} was issued on ${creditDate}; date it on or after ${creditDate}`);
    }
    if (!USABLE_CREDIT.has(credit.status)) throw new CreditError(409, `${side.label} is ${credit.status}; nothing left to refund`);
    const unposted = await postedCreditProblem(db, t as never, input.kind, input.workspaceId, input.creditId, credit, bookCurrencyOf(workspace) ?? '', creditState.posted);
    if (unposted) throw new CreditError(409, unposted);
    const remaining = remainingOf(credit);
    const left = formatCurrency(remaining, String(credit.currency || bookCurrencyOf(workspace) || ''));
    if (amountCents > remaining) throw new CreditError(400, `Only ${left} is left on this credit`);

    // Receivables / payables account: the workspace mapping, else the chart's first account with that role
    const accountsSnap = await t.get(db.collection('chartAccounts').where('workspaceId', '==', input.workspaceId));
    const accounts = accountsSnap.docs.map(d => ({ ...(d.data() as ChartAccount), id: d.id }));
    const mappedId = workspace.defaultAccountMappings?.[side.control];
    // HARD-10: the money goes back with the labels the credit still has open, on the account its own entry put it on; the
    // part that pays the last of it back takes what the books still hold, so no cent stays open (ANY-18)
    const books = booksOf(workspace);
    const open = await creditOpen(db, t, { workspaceId: input.workspaceId, kind: input.kind, id: input.creditId, credit, books, chart: accounts });
    const control = accounts.find(a => a.id === open.accountId) || accounts.find(a => a.id === mappedId) || tradeFirst(accounts).find(a => resolveAccountRole(a) === side.control);
    if (!control) throw new CreditError(400, `Add an ${side.control === 'ar' ? 'Accounts Receivable' : 'Accounts Payable'} account first`);

    const description = `${side.label} ${credit.number || input.creditId} refund${input.memo ? `: ${input.memo}` : ''}`;
    const controlLine = { accountId: control.id, accountName: control.name, description };
    const cashLine = { accountId: cash.id || input.cashAccountId, accountName: cash.name, description };
    const creditIn = String(credit.currency || books), foreign = creditIn !== books;
    // the bank pays the amount at the credit's rate; the cent between them is an exchange difference
    const cashCents = open.inBooks(amountCents);
    const taken = takeFrom(open, amountCents);
    const fxAccount = baseOf(taken) !== cashCents ? paymentFxAccount(accounts, true) : undefined;
    const parts = fxAccount || baseOf(taken) === cashCents ? taken : withBase(taken, cashCents);
    const refundCents = baseOf(parts);
    // a fils of dinar is no yen at all: there is nothing the bank could pay
    if (!cashCents && !refundCents) throw new CreditError(400, `This amount of ${creditIn} is worth less than the smallest amount of ${books}, so it cannot be paid back. Use the credit on a document instead`);
    const out = input.kind === 'customer' ? 1 : -1;
    const settled = linesOfParts(parts, out, () => control.id).filter(l => l.amountCents).map(l => ({ ...controlLine, ...l })), paid = { ...cashLine, amountCents: -out * cashCents };
    const lines = payeeLabels(parts, 0, [
      ...(input.kind === 'customer' ? [...settled, paid] : [paid, ...settled]),
      ...(fxAccount ? [{ accountId: fxAccount.id, accountName: fxAccount.name, amountCents: out * (cashCents - refundCents), description: `Currency rounding difference: ${description}` }] : []),
    ], settled);
    const ledgerTx = await TransactionValidator.validateAndPrepare(withTotal({
      id: db.collection('transactions').doc().id,
      workspaceId: input.workspaceId,
      uid: input.uid,
      date: refundDate,
      description,
      currency: books,
      exchangeRate: 1,
      status: 'completed',
      type: 'actual',
      metadata: { type: 'credit-refund', refundOfCreditId: input.creditId, creditKind: input.kind, [side.party]: credit[side.party], ...(foreign ? { documentCurrency: creditIn, documentAmountCents: amountCents, documentExchangeRate: rateOf(credit, books) } : {}), ...(partsToKeep(parts) ? { clearedParts: partsToKeep(parts) } : {}) },
      lines,
    }), { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t);

    const newRemaining = remaining - amountCents;
    const refundBalancePlans: ContactBalancePlan[] = input.kind === 'customer' && credit.customerId
      ? await prepareCustomerBalanceRefreshes(db, t, input.workspaceId, [{
        customerId: String(credit.customerId),
        overlay: {
          creditNotes: [{
            id: input.creditId,
            data: {
              remainingCents: newRemaining,
              refundedCents: (credit.refundedCents || 0) + amountCents,
              refundTransactionIds: [...refundIds(credit), ledgerTx.id],
              status: creditStatus(newRemaining),
            },
            merge: true,
          }],
          settlements: { refunds: [{ sourceId: input.creditId, date: refundDate, cents: amountCents, taken: refundCents }] },
        },
      }], workspace) : [];
    ledgerCreate(t, db.collection('transactions').doc(ledgerTx.id), { ...ledgerTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    // refundedCents: statements and balance summaries count a credit less what was paid back (L-160)
    t.update(creditRef, { remainingCents: newRemaining, refundedCents: (credit.refundedCents || 0) + amountCents, refundTransactionIds: [...refundIds(credit), ledgerTx.id], status: creditStatus(newRemaining), updatedAt: new Date().toISOString() });
    stageCustomerBalanceRefresh(t, refundBalancePlans);
    return { transactionId: ledgerTx.id, creditRemainingCents: newRemaining, currency: creditIn.toUpperCase() };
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
  const cents = Number(metadata.documentAmountCents) || amountMoved(entry);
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

