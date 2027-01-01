import type { Firestore, Transaction as FirestoreTransaction } from '../../../server/db/firestore';
import {
  dueBeforeIssueProblem, impossibleDateProblem, invoiceLineQuantityIssue, invoiceStatusPosts, meaningfulInvoiceLines,
  missingPartyProblem, revenueAccountProblem, unknownCurrencyProblem,
} from '../domain/entryInputGuards';
import { isOpeningBalanceEquity } from '../../../lib/openingBalances';
import { resolveAccountRole } from '../../../lib/accountUtils';

/**
 * TB-14 (#2086): the invoices nobody should be able to save — a currency that is not a currency, a day that is not on
 * the calendar, a due date before the invoice date, a customer that is not in these books, revenue on an account that
 * is not a sales account.
 *
 * It lives here, beside the posting service, because two doors save an invoice: the document commands
 * (`invoice.create` / `invoice.update`) and the post route the browser's own screen uses (`document.post`, which goes
 * straight to `prepareDocumentPost`). Both ask this, so the same invoice is refused in the same words whichever door
 * it went through; each turns the refusal into its own kind of error.
 *
 * `touched` is the set of fields the caller sent: an update is judged on what it changes, so correcting a currency on
 * an old imported invoice does not fail on a due date the book already had. Without `touched`, every rule asks about
 * the whole document.
 */
export class InvoiceInputRefusal extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly details?: unknown) {
    super(message);
    this.name = 'InvoiceInputRefusal';
  }
}

export interface InvoiceInputOptions {
  /** Ask whether the customer is in these books. Off at the post door: posting writes no customer, and an invoice
   *  saved before its customer was removed must still be able to post (the save has already asked). */
  parties?: boolean;
  /** Use the command's open transaction for every authority and target read. */
  transaction?: FirestoreTransaction;
}

export async function invoiceInputRefusal(
  db: Firestore,
  workspaceId: string,
  data: Record<string, unknown>,
  touched?: ReadonlySet<string>,
  options: InvoiceInputOptions = {},
): Promise<InvoiceInputRefusal | null> {
  const read = <T>(target: { get: () => Promise<T> }): Promise<T> => options.transaction
    ? options.transaction.get(target as never) as unknown as Promise<T>
    : target.get();
  const asked = (...fields: string[]) => !touched || fields.some(field => touched.has(field));
  try {
    if (asked('currency')) {
      const currency = unknownCurrencyProblem(data.currency);
      if (currency) throw new InvoiceInputRefusal(currency, 400, 'INVALID_INPUT');
    }
    for (const [field, day] of [['date', impossibleDateProblem('date', data.date)], ['dueDate', impossibleDateProblem('dueDate', data.dueDate)]] as const) {
      if (asked(field) && day) throw new InvoiceInputRefusal(day, 400, 'INVALID_INPUT');
    }
    const due = asked('date', 'dueDate') ? dueBeforeIssueProblem(data.date, data.dueDate) : null;
    if (due) throw new InvoiceInputRefusal(due, 400, 'INVALID_INPUT');
    if (options.parties !== false && asked('customerId') && typeof data.customerId === 'string' && data.customerId) {
      const customer = await read(db.collection('customers').doc(data.customerId));
      const stored = customer.data() as { workspaceId?: unknown } | undefined;
      // TB-14: a customer that is not in these books. One that exists in *another* set of books is a wrong-object
      // reference — the same refusal a foreign invoice or bill gets (403), so a caller cannot probe other books' ids
      // by the difference between "not found" and "not yours"; an id in no books at all is a bad input (400).
      const missing = missingPartyProblem('customer', data.customerId, !!stored && stored.workspaceId === workspaceId);
      if (missing) throw new InvoiceInputRefusal(missing, stored ? 403 : 400, stored ? 'WRONG_WORKSPACE' : 'INVALID_INPUT');
    }
    // an invoice line names the account its revenue goes to; the posting quietly moves it to Sales when that account
    // is not a sales account, so a bank account there was a sale nobody could find. The posting's own rule, said out loud.
    const rows = [...(Array.isArray(data.items) ? data.items : []), ...(Array.isArray(data.lines) ? data.lines : [])] as Array<Record<string, unknown>>;
    // APW-14: an ordinary invoice line needs a positive quantity. Zero adds 0.00 to the invoice; a negative quantity is
    // a return or credit and belongs on a credit note. A draft with no lines stays allowed; posting it does not.
    const posts = invoiceStatusPosts(data.status);
    if (asked('lines', 'items', 'quantity') || (asked('status') && posts)) {
      for (const row of rows) {
        const issue = invoiceLineQuantityIssue(row.quantity);
        if (issue === 'zero') {
          throw new InvoiceInputRefusal('Each invoice line needs a quantity greater than zero, because a line with quantity 0 adds 0.00 to the invoice', 400, 'INVALID_INPUT', { line: String(row.description || '') });
        }
        if (issue === 'negative') {
          throw new InvoiceInputRefusal('An invoice line cannot have a negative quantity. A negative quantity goes to a credit note; enter a quantity greater than zero on this invoice.', 400, 'INVALID_INPUT', { line: String(row.description || '') });
        }
      }
    }
    // A header-only legacy/imported invoice (or one whose line field is not part of the parsed schema) can still carry
    // its amount in the document header; refuse only when there is neither a meaningful line nor an amount.
    const hasHeaderAmount = ['amountCents', 'lineSumCents'].some(key => Number.isFinite(Number(data[key])) && Number(data[key]) !== 0);
    if (posts && asked('lines', 'items', 'status', 'amountCents', 'lineSumCents') && !hasHeaderAmount && !meaningfulInvoiceLines(rows)) {
      throw new InvoiceInputRefusal('Add at least one line with a description or an amount before posting this invoice, or save it as a draft.', 400, 'INVALID_INPUT');
    }
    for (const row of asked('lines', 'items', 'revenueAccountId') ? rows : []) {
      const accountId = typeof row.accountId === 'string' ? row.accountId : '';
      if (!accountId) continue;
      const account = (await read(db.collection('chartAccounts').doc(accountId))).data() as Record<string, unknown> | undefined;
      if (!account || account.workspaceId !== workspaceId) continue;
      const chartAccount = { ...account, id: accountId } as never;
      if (resolveAccountRole(chartAccount) === 'revenue' || isOpeningBalanceEquity(chartAccount)) continue;
      const wrong = revenueAccountProblem({ type: account.type, name: account.name, role: resolveAccountRole(chartAccount) });
      if (wrong) throw new InvoiceInputRefusal(wrong, 400, 'INVALID_INPUT', { line: String(row.description || accountId), accountId });
    }
    if (asked('revenueAccountId') && typeof data.revenueAccountId === 'string' && data.revenueAccountId) {
      const account = (await read(db.collection('chartAccounts').doc(data.revenueAccountId))).data() as Record<string, unknown> | undefined;
      if (!account || account.workspaceId !== workspaceId) {
        throw new InvoiceInputRefusal('The sales account named on this invoice is not one of these books\' accounts; choose one from the chart', 400, 'INVALID_INPUT');
      }
      const wrong = revenueAccountProblem({ type: account.type, name: account.name, role: resolveAccountRole({ ...account, id: data.revenueAccountId } as never) });
      if (wrong) throw new InvoiceInputRefusal(wrong, 400, 'INVALID_INPUT');
    }
  } catch (error) {
    return error instanceof InvoiceInputRefusal ? error : Promise.reject(error);
  }
  return null;
}

/**
 * TB-14 (#2086): a bill names a supplier that must be in these books, checked the same way as an invoice's
 * customer: a missing id is bad input (400), and an id that belongs to another workspace is a wrong reference (403).
 * An email receipt may be staged as a draft without a supplier, so no id means nothing to ask here.
 * A partner bill proposal also stages its not-yet-saved supplier as an explicit `unverified:` placeholder;
 * the person resolves it in review, so that placeholder is not a vendor id to look up here.
 * A bill draft may name its supplier in words before that supplier is saved (the same rule as agentPrepare);
 * only an id with no vendor name must already be a vendor of these books.
 */
export async function billInputRefusal(
  db: Firestore,
  workspaceId: string,
  data: Record<string, unknown>,
  options: { transaction?: FirestoreTransaction } = {},
): Promise<InvoiceInputRefusal | null> {
  if (typeof data.vendorId !== 'string' || !data.vendorId || data.vendorId.startsWith('unverified:')) return null;
  if (typeof data.vendorName === 'string' && data.vendorName.trim()) return null;
  const ref = db.collection('vendors').doc(data.vendorId);
  const vendor = options.transaction ? await options.transaction.get(ref) : await ref.get();
  const stored = vendor.data() as { workspaceId?: unknown } | undefined;
  const missing = missingPartyProblem('supplier', data.vendorId, !!stored && stored.workspaceId === workspaceId);
  return missing ? new InvoiceInputRefusal(missing, stored ? 403 : 400, stored ? 'WRONG_WORKSPACE' : 'INVALID_INPUT') : null;
}
