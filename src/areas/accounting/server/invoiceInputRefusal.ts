import type { Firestore, Transaction as FirestoreTransaction } from '../../../server/db/firestore';
import {
  dueBeforeIssueProblem, impossibleDateProblem, missingPartyProblem, revenueAccountProblem, unknownCurrencyProblem,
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
