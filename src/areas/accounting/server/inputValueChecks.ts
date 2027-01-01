/**
 * The server side of the shared input-value checks: reads the chart, customers and vendors of these books and asks
 * the pure rules in `entryInputGuards`. Every door (commands, REST routes, document post and Flo) calls this, so the
 * same bad value gets the same stable code and plain sentence whichever way it arrives.
 */
import type { Firestore, Transaction as FirestoreTransaction } from '../../../server/db/firestore';
import type { ChartAccount } from '../../../types';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { isOpeningBalanceEquity } from '../../../lib/openingBalances';
import {
  dueBeforeIssueCheck, emptyEntryCheck, entryInputCheck, impossibleDateCheck, invoiceLineQuantityIssue, invoiceStatusPosts,
  isDraftPlaceholderId, isVoidDocumentStatus, meaningfulInvoiceLines, missingPartyCheck, partylessLedgerCheck,
  revenueAccountCheck, unknownCurrencyCheck, type InputProblem,
} from '../domain/entryInputGuards';

export type InputValueRefusal = { code: InputProblem['code'] | 'INVALID_INPUT' | 'WRONG_WORKSPACE'; message: string; status: number; details?: Record<string, unknown> };

function refusal(problem: InputProblem, status = problem.status ?? 400): InputValueRefusal {
  return { code: problem.code, message: problem.message, status, ...(problem.details ? { details: problem.details } : {}) };
}

type StoredAccount = Partial<ChartAccount> & { workspaceId?: unknown; id?: string; name?: unknown; type?: unknown; role?: unknown };
export type LedgerChart = Map<string, StoredAccount | undefined>;

/** The chart read once for a batch of entries, instead of once per entry. */
export async function loadLedgerChart(db: Firestore, workspaceId: string): Promise<LedgerChart> {
  const chart: LedgerChart = new Map();
  for (const doc of (await db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get()).docs) {
    chart.set(doc.id, { ...doc.data(), id: doc.id } as StoredAccount);
  }
  return chart;
}

async function readAccount(db: Firestore, workspaceId: string, accountId: string, transaction?: FirestoreTransaction): Promise<{ account?: StoredAccount; foreign: boolean }> {
  const ref = db.collection('chartAccounts').doc(accountId);
  const snap = transaction ? await transaction.get(ref) : await ref.get();
  const data = snap.data() as StoredAccount | undefined;
  if (data && data.workspaceId === workspaceId) return { account: { ...data, id: accountId }, foreign: false };
  return { foreign: Boolean(data) };
}

async function accountRefusal(db: Firestore, workspaceId: string, accountId: string): Promise<InputValueRefusal | null> {
  const { account, foreign } = await readAccount(db, workspaceId, accountId);
  if (account) return null;
  return refusal(missingPartyCheck('account', accountId, false, foreign)!);
}

async function partyRefusal(
  db: Firestore,
  workspaceId: string,
  kind: 'customer' | 'supplier',
  id: string,
  foreignMessage?: string,
  transaction?: FirestoreTransaction,
): Promise<InputValueRefusal | null> {
  // Connected apps and MCP deliberately build an unverified party id before a person accepts the draft.
  if (id.startsWith('unverified:')) return null;
  const collection = kind === 'customer' ? 'customers' : 'vendors';
  const ref = db.collection(collection).doc(id);
  const stored = (transaction ? await transaction.get(ref) : await ref.get()).data() as { workspaceId?: unknown } | undefined;
  const found = Boolean(stored && stored.workspaceId === workspaceId);
  const foreign = Boolean(stored && stored.workspaceId !== workspaceId);
  const problem = missingPartyCheck(kind, id, found, foreign);
  if (!problem) return null;
  // A book with no party directory yet (an import, a legacy test book, a bare workspace) has no list to check an id against.
  if (!stored) {
    const directoryQuery = db.collection(collection).where('workspaceId', '==', workspaceId).limit(1);
    const directory = transaction ? await transaction.get(directoryQuery) : await directoryQuery.get();
    if (directory.empty) return null;
  }
  const answer = refusal(foreign && foreignMessage ? { ...problem, message: foreignMessage } : problem);
  return foreign ? { ...answer, code: 'WRONG_WORKSPACE' } : answer;
}

async function savedPartyNameExists(
  db: Firestore,
  workspaceId: string,
  kind: 'customer' | 'supplier',
  name: string,
  transaction?: FirestoreTransaction,
): Promise<boolean> {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return false;
  const collection = kind === 'customer' ? 'customers' : 'vendors';
  const query = db.collection(collection).where('workspaceId', '==', workspaceId);
  const docs = (transaction ? await transaction.get(query) : await query.get()).docs;
  return docs.some(doc => {
    const storedName = (doc.data() as { name?: unknown }).name;
    return typeof storedName === 'string' && storedName.trim().toLowerCase() === wanted;
  });
}

/** A ledger line can only use an account of the same books; the posting door answers 400 INVALID_INPUT. */
function ledgerAccountRefusal(accountId: string, foreign: boolean): InputValueRefusal {
  const message = `That account does not exist in these books (${accountId}); another book's account does not exist or does not belong here. Choose one from the chart`;
  return { code: 'INVALID_INPUT', message, status: 400, details: { kind: 'account', id: accountId, foreign } };
}

function rowsOf(data: Record<string, unknown>): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  for (const key of ['items', 'lines', 'splits', 'returnedGoods'] as const) {
    const list = data[key];
    if (Array.isArray(list)) {
      for (const row of list) if (row && typeof row === 'object' && !Array.isArray(row)) rows.push(row as Record<string, unknown>);
    }
  }
  return rows;
}

function partyRefsOf(entry: Record<string, unknown>): { customerId?: unknown; vendorId?: unknown } {
  // The canonical party reference is stored on the entry. Line metadata is stripped by TransactionLineSchema, so
  // reading it here could pass a check for a customer that would never be written.
  const meta = entry.metadata && typeof entry.metadata === 'object' && !Array.isArray(entry.metadata)
    ? entry.metadata as Record<string, unknown> : {};
  return { customerId: meta.customerId ?? meta.customer, vendorId: meta.vendorId ?? meta.vendor };
}

/** Checks for a journal entry about to be saved or posted. */
export async function ledgerInputRefusal(
  db: Firestore,
  workspaceId: string,
  entry: Record<string, unknown>,
  preloadedChart?: LedgerChart,
  options: { posting?: boolean } = {},
): Promise<InputValueRefusal | null> {
  if (isVoidDocumentStatus(entry.status)) return null;
  const draft = !options.posting && String(entry.status || '').toLowerCase() === 'draft';
  const lines = Array.isArray(entry.lines) ? entry.lines as Array<Record<string, unknown>> : [];
  const chart = preloadedChart ?? await loadLedgerChart(db, workspaceId);
  const roleOf = (accountId: string) => resolveAccountRole(chart.get(accountId) as never);

  for (const field of ['date', 'dueDate'] as const) {
    const day = impossibleDateCheck(field, entry[field]);
    if (day) return refusal(day);
  }
  const currency = unknownCurrencyCheck(entry.currency);
  if (currency) return refusal(currency);

  for (const [index, line] of lines.entries()) {
    const accountId = typeof line.accountId === 'string' ? line.accountId : '';
    if (!accountId) continue;
    if (chart.has(accountId)) continue;
    const { account, foreign } = await readAccount(db, workspaceId, accountId);
    if (account) continue;
    const missing = ledgerAccountRefusal(accountId, foreign);
    return { ...missing, details: { line: index + 1, accountId, ...(missing.details || {}) } };
  }

  const party = partyRefsOf(entry);
  if (!draft) {
    const empty = emptyEntryCheck(lines as never);
    if (empty) return refusal(empty);
    // Only an explicit manual journal is held to the customer rule (TB-14). A plain ledger transaction with a
    // receivable line and no customer is allowed, as it always was.
    if (String(entry.type || '').toLowerCase() === 'journal') {
      const partyless = partylessLedgerCheck(lines as never, roleOf, party);
      if (partyless) return refusal(partyless);
    }
  } else {
    // draft still being filled in: only impossible values are refused, not incomplete lines
    const pure = entryInputCheck(entry as never, roleOf, { draft: true });
    if (pure) return refusal(pure);
  }

  for (const [key, kind] of [['customerId', 'customer'], ['vendorId', 'supplier']] as const) {
    const value = party[key];
    if (typeof value !== 'string' || !value.trim()) continue;
    if (draft && isDraftPlaceholderId(value)) continue;
    const missing = await partyRefusal(db, workspaceId, kind, value);
    if (missing) return missing;
  }
  return null;
}

export interface DocumentInputOptions {
  /** Skip party existence checks at the post door: an invoice saved before its customer was removed must still post. */
  parties?: boolean;
  /** Use the command's open transaction for every authority and target read. */
  transaction?: FirestoreTransaction;
}

/** Checks for an invoice, bill, credit note or vendor credit about to be saved or posted. */
export async function documentInputRefusal(
  db: Firestore,
  workspaceId: string,
  collection: 'invoices' | 'bills' | 'creditNotes' | 'vendorCredits' | string,
  data: Record<string, unknown>,
  touched?: ReadonlySet<string>,
  options: DocumentInputOptions = {},
): Promise<InputValueRefusal | null> {
  if (isVoidDocumentStatus(data.status)) return null;
  const asked = (...fields: string[]) => !touched || fields.some(field => touched.has(field));
  const draft = String(data.status || '').toLowerCase() === 'draft';
  const sales = collection === 'invoices' || collection === 'creditNotes';
  const kind: 'invoice' | 'bill' | 'credit note' = collection === 'invoices' ? 'invoice' : collection === 'bills' ? 'bill' : 'credit note';

  if (asked('currency')) {
    const currency = unknownCurrencyCheck(data.currency);
    if (currency) return refusal(currency);
  }
  for (const field of ['date', 'dueDate', 'issueDate'] as const) {
    if (!asked(field)) continue;
    const day = impossibleDateCheck(field, data[field]);
    if (day) return refusal(day);
  }
  if (asked('date', 'dueDate', 'issueDate')) {
    const meta = data.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata)
      ? data.metadata as Record<string, unknown> : {};
    // A server-built consignment settlement draft keeps its own due date, which can be before its posting day.
    // The due-date rule still applies to ordinary invoices, bills and credit notes.
    const due = kind === 'bill' && meta.consignmentSettlement ? null : dueBeforeIssueCheck(data.date ?? data.issueDate, data.dueDate, kind);
    if (due) return refusal(due);
  }

  if (sales) {
    const customerId = typeof data.customerId === 'string' ? data.customerId.trim() : '';
    const customerName = typeof data.customerName === 'string' ? data.customerName.trim() : '';
    if (customerId && !isDraftPlaceholderId(customerId)) {
      if (options.parties !== false && asked('customerId')) {
        const missing = await partyRefusal(db, workspaceId, 'customer', customerId, undefined, options.transaction);
        if (missing) {
          // A name with no saved customer is allowed (imports, legacy books, a connected app): refuse only a
          // real wrong reference — a foreign record, or a name that already belongs to a saved customer.
          const namedButUnsaved = missing.code !== 'WRONG_WORKSPACE' && customerName
            && !(await savedPartyNameExists(db, workspaceId, 'customer', customerName, options.transaction));
          if (!namedButUnsaved) return missing;
        }
      }
    } else if (!draft && asked('customerId', 'status') && !customerName) {
      // Issuing a draft with a placeholder or no customer at all must be refused even at the post door, which
      // otherwise skips party-existence checks so a document kept after its customer was removed can still post.
      // Old books, imports and connected apps may name the customer without a saved customer record: the name is
      // accepted, and those invoices stay editable, including a later status change.
      return { code: 'CUSTOMER_REQUIRED', message: 'A receivable needs a customer; choose one from the customer list', status: 400 };
    }
  } else if (options.parties !== false) {
    const vendorId = typeof data.vendorId === 'string' ? data.vendorId.trim() : '';
    const vendorName = typeof data.vendorName === 'string' ? data.vendorName.trim() : '';
    if (vendorId && !(draft && isDraftPlaceholderId(vendorId)) && asked('vendorId')) {
      const missing = await partyRefusal(db, workspaceId, 'supplier', vendorId, undefined, options.transaction);
      if (missing) {
        // Same rule as customers: a new supplier named only on the bill is accepted; a saved name or a
        // foreign vendor id is a real wrong reference and is refused.
        const namedButUnsaved = missing.code !== 'WRONG_WORKSPACE' && vendorName
          && !(await savedPartyNameExists(db, workspaceId, 'supplier', vendorName, options.transaction));
        if (!namedButUnsaved) return missing;
      }
    }
  }

  if (kind === 'invoice') {
    const invoiceRows = [...(Array.isArray(data.items) ? data.items : []), ...(Array.isArray(data.lines) ? data.lines : [])] as Array<Record<string, unknown>>;
    const posts = invoiceStatusPosts(data.status);
    // APW-14: an ordinary invoice line needs a positive quantity. Zero adds 0.00 to the invoice; a negative quantity is
    // a return or credit and belongs on a credit note. A draft with no lines stays allowed; posting it does not.
    if (asked('lines', 'items', 'quantity') || (asked('status') && posts)) {
      for (const row of invoiceRows) {
        const issue = invoiceLineQuantityIssue(row.quantity);
        if (issue === 'zero') {
          return { code: 'INVALID_INPUT', message: 'Each invoice line needs a quantity greater than zero, because a line with quantity 0 adds 0.00 to the invoice', status: 400, details: { line: String(row.description || '') } };
        }
        if (issue === 'negative') {
          return { code: 'INVALID_INPUT', message: 'An invoice line cannot have a negative quantity. A negative quantity goes to a credit note; enter a quantity greater than zero on this invoice.', status: 400, details: { line: String(row.description || '') } };
        }
      }
    }
    // A header-only legacy/imported invoice (or one whose line field is not part of the parsed schema) can still carry
    // its amount in the document header; refuse only when there is neither a meaningful line nor an amount.
    const hasHeaderAmount = ['amountCents', 'lineSumCents'].some(key => Number.isFinite(Number(data[key])) && Number(data[key]) !== 0);
    if (posts && asked('lines', 'items', 'status', 'amountCents', 'lineSumCents') && !hasHeaderAmount && !meaningfulInvoiceLines(invoiceRows)) {
      return { code: 'INVALID_INPUT', message: 'Add at least one line with a description or an amount before posting this invoice, or save it as a draft.', status: 400 };
    }
  }

  if (asked('lines', 'items', 'splits', 'returnedGoods', 'revenueAccountId')) {
    const rows = rowsOf(data);
    for (const [index, row] of rows.entries()) {
      const accountId = typeof row.accountId === 'string' ? row.accountId.trim() : '';
      if (!accountId) continue;
      const { account, foreign } = await readAccount(db, workspaceId, accountId, options.transaction);
      if (!account) return refusal(missingPartyCheck('account', accountId, false, foreign)!, undefined);
      if (sales) {
        const chartAccount = { ...account, id: accountId } as never;
        if (resolveAccountRole(chartAccount) === 'revenue' || isOpeningBalanceEquity(chartAccount)) continue;
        const wrong = revenueAccountCheck({ type: account.type, name: account.name, role: resolveAccountRole(chartAccount) });
        if (wrong) return refusal({ ...wrong, details: { line: String(row.description || accountId), accountId, index: index + 1 } });
      }
    }
    const revenueAccountId = typeof data.revenueAccountId === 'string' ? data.revenueAccountId.trim() : '';
    if (sales && revenueAccountId) {
      const { account, foreign } = await readAccount(db, workspaceId, revenueAccountId, options.transaction);
      if (!account) return refusal(missingPartyCheck('account', revenueAccountId, false, foreign)!);
      const chartAccount = { ...account, id: revenueAccountId } as never;
      if (resolveAccountRole(chartAccount) !== 'revenue' && !isOpeningBalanceEquity(chartAccount)) {
        const wrong = revenueAccountCheck({ type: account.type, name: account.name, role: resolveAccountRole(chartAccount) });
        if (wrong) return refusal(wrong);
      }
    }
  }
  return null;
}

/** Checks for a payment about to be saved: impossible date and references that are not in these books. */
export async function paymentInputRefusal(
  db: Firestore,
  workspaceId: string,
  input: Record<string, unknown>,
): Promise<InputValueRefusal | null> {
  const day = impossibleDateCheck('paymentDate', input.paymentDate);
  if (day) return refusal(day);
  for (const key of ['cashAccountId', 'offsetAccountId'] as const) {
    const value = typeof input[key] === 'string' ? String(input[key]).trim() : '';
    if (!value) continue;
    const missing = await accountRefusal(db, workspaceId, value);
    if (missing) return missing;
  }
  for (const [key, kind] of [['customerId', 'customer'], ['vendorId', 'supplier']] as const) {
    const value = typeof input[key] === 'string' ? String(input[key]).trim() : '';
    if (!value) continue;
    const missing = await partyRefusal(
      db, workspaceId, kind, value,
      kind === 'customer' ? 'Customer belongs to another workspace' : 'Vendor belongs to another workspace',
    );
    if (missing) return missing;
  }
  return null;
}
