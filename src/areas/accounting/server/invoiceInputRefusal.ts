import type { Firestore } from '../../../server/db/firestore';
import {
  dueBeforeIssueProblem, impossibleDateProblem, missingPartyProblem, revenueAccountProblem, unknownCurrencyProblem,
} from '../domain/entryInputGuards';
import {
  billDueBeforeDateProblem, cashLineOnSalesDocumentProblem, currencyMismatchProblem, dateInSaneRangeProblem,
  realCurrencyProblem, singleCurrencyBooksProblem, unnecessaryZeroLineProblem,
} from '../domain/inputChecks';
import { isOpeningBalanceEquity } from '../../../lib/openingBalances';
import { resolveAccountRole } from '../../../lib/accountUtils';

/**
 * TB-14 (#2086) and F-22: inputs no document should be able to save — a currency that is not a currency or does not
 * match single-currency books, a day that is not on the calendar or outside a sane range, a due date before the
 * document date, a customer or supplier that is not in these books, revenue on a non-sales or cash account, a
 * missing or foreign account, item or tax code, and a zero line that is not needed for tax.
 *
 * Every document door asks this helper: the document commands and the post route the browser's own screen uses.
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
}

const KIND_LABEL: Record<string, string> = {
  invoices: 'invoice',
  bills: 'bill',
  creditNotes: 'credit note',
  vendorCredits: 'vendor credit',
};
const SALES_COLLECTIONS = new Set(['invoices', 'creditNotes']);

function rowsOf(data: Record<string, unknown>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const key of ['items', 'lines', 'splits', 'returnedGoods'] as const) {
    const list = data[key];
    if (Array.isArray(list)) {
      for (const row of list) if (row && typeof row === 'object' && !Array.isArray(row)) out.push(row as Record<string, unknown>);
    }
  }
  return out;
}

export async function documentInputRefusal(
  db: Firestore,
  workspaceId: string,
  collection: string,
  data: Record<string, unknown>,
  touched?: ReadonlySet<string>,
  options: InvoiceInputOptions = {},
): Promise<InvoiceInputRefusal | null> {
  const asked = (...fields: string[]) => !touched || fields.some(field => touched.has(field));
  const kind = KIND_LABEL[collection] || 'document';
  const sales = SALES_COLLECTIONS.has(collection);
  try {
    if (asked('currency')) {
      const currency = unknownCurrencyProblem(data.currency);
      if (currency) throw new InvoiceInputRefusal(currency, 400, 'INVALID_INPUT');
    }
    for (const field of ['date', 'dueDate', 'issueDate', 'paymentDate'] as const) {
      if (!asked(field)) continue;
      const impossible = impossibleDateProblem(field, data[field]);
      if (impossible) throw new InvoiceInputRefusal(impossible, 400, 'INVALID_INPUT');
      const range = dateInSaneRangeProblem(field, data[field]);
      if (range) throw new InvoiceInputRefusal(range, 400, 'INVALID_INPUT');
    }
    const due = asked('date', 'issueDate', 'dueDate')
      ? (collection === 'bills'
        ? billDueBeforeDateProblem(data.date ?? data.issueDate, data.dueDate)
        : dueBeforeIssueProblem(data.date, data.dueDate))
      : null;
    if (due) throw new InvoiceInputRefusal(due, 400, 'INVALID_INPUT');

    // A currency that does not match the books, unless an explicit exchange rate says these books hold more than one.
    if (asked('currency', 'exchangeRate') && data.currency !== undefined && data.currency !== null && data.currency !== '') {
      const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() as Record<string, unknown> | undefined;
      const mismatch = singleCurrencyBooksProblem(workspace, data.currency, data.exchangeRate, { field: 'Currency' });
      if (mismatch) throw new InvoiceInputRefusal(mismatch, 400, 'INVALID_INPUT');
    }

    if (options.parties !== false && asked('customerId') && typeof data.customerId === 'string' && data.customerId) {
      const customer = await db.collection('customers').doc(data.customerId).get();
      const stored = customer.data() as { workspaceId?: unknown } | undefined;
      // TB-14: a customer in another set of books is a wrong-object reference (403), one in no books at all is a bad
      // input (400), so a caller cannot probe other books' ids by the difference.
      const missing = missingPartyProblem('customer', data.customerId, !!stored && stored.workspaceId === workspaceId);
      if (missing) throw new InvoiceInputRefusal(missing, stored ? 403 : 400, stored ? 'WRONG_WORKSPACE' : 'INVALID_INPUT');
    }
    if (options.parties !== false && asked('vendorId') && typeof data.vendorId === 'string' && data.vendorId) {
      const vendor = await db.collection('vendors').doc(data.vendorId).get();
      const stored = vendor.data() as { workspaceId?: unknown } | undefined;
      const missing = missingPartyProblem('supplier', data.vendorId, !!stored && stored.workspaceId === workspaceId);
      if (missing) throw new InvoiceInputRefusal(missing, stored ? 403 : 400, stored ? 'WRONG_WORKSPACE' : 'INVALID_INPUT');
    }

    const rows = rowsOf(data);
    const rowsAsked = asked('lines', 'items', 'splits', 'returnedGoods', 'revenueAccountId', 'accountId');
    if (rowsAsked && rows.length) {
      const zero = unnecessaryZeroLineProblem(rows.filter(row => row.amountCents !== undefined));
      // A zero line that is not for tax is not needed. Only ask when a real amount is present so an all-zero shell
      // saved from a form is left to the amount rules (the journal rule refuses every all-zero entry).
      if (zero && rows.some(row => Number(row.amountCents) !== 0)) {
        throw new InvoiceInputRefusal(zero, 400, 'INVALID_INPUT');
      }
    }
    if (sales && rowsAsked && rows.length) {
      for (const [index, row] of rows.entries()) {
        const accountId = typeof row.accountId === 'string' ? row.accountId : '';
        if (!accountId) continue;
        const account = (await db.collection('chartAccounts').doc(accountId).get()).data() as Record<string, unknown> | undefined;
        if (!account || account.workspaceId !== workspaceId) {
          const message = `Line ${index + 1} of this ${kind} names account ${accountId}, which does not exist in this workspace; choose an account from the chart`;
          throw new InvoiceInputRefusal(message, account ? 403 : 400, account ? 'WRONG_WORKSPACE' : 'INVALID_INPUT', { line: index + 1, accountId });
        }
        const chartAccount = { ...account, id: accountId } as never;
        const role = resolveAccountRole(chartAccount);
        if (role === 'revenue' || isOpeningBalanceEquity(chartAccount)) continue;
        if (role === 'cash' && collection !== 'invoices') {
          throw new InvoiceInputRefusal(
            cashLineOnSalesDocumentProblem(kind, index + 1, String(account.name || accountId)), 400, 'INVALID_INPUT',
            { line: index + 1, accountId },
          );
        }
        // TB-14 keeps the exact invoice words for a non-sales revenue account (including a bank account).
        const wrong = revenueAccountProblem({ type: account.type, name: account.name, role });
        if (wrong) throw new InvoiceInputRefusal(wrong, 400, 'INVALID_INPUT', { line: String(row.description || accountId), accountId });
      }
    }
    if (asked('revenueAccountId') && typeof data.revenueAccountId === 'string' && data.revenueAccountId) {
      const account = (await db.collection('chartAccounts').doc(data.revenueAccountId).get()).data() as Record<string, unknown> | undefined;
      if (!account || account.workspaceId !== workspaceId) {
        throw new InvoiceInputRefusal('The sales account named on this invoice is not one of these books\' accounts; choose one from the chart', account ? 403 : 400, account ? 'WRONG_WORKSPACE' : 'INVALID_INPUT');
      }
      const wrong = revenueAccountProblem({ type: account.type, name: account.name, role: resolveAccountRole({ ...account, id: data.revenueAccountId } as never) });
      if (wrong) throw new InvoiceInputRefusal(wrong, 400, 'INVALID_INPUT');
    }

    // Named items and tax codes on rows have to exist in this workspace.
    if (rowsAsked) {
      for (const [index, row] of rows.entries()) {
        const rowMeta = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
          ? row.metadata as Record<string, unknown> : {};
        const itemId = typeof (row.itemId ?? rowMeta.itemId) === 'string' && String(row.itemId ?? rowMeta.itemId).trim() ? String(row.itemId ?? rowMeta.itemId) : '';
        if (itemId) {
          const stored = (await db.collection('inventory').doc(itemId).get()).data() as { workspaceId?: unknown } | undefined;
          if (!stored || stored.workspaceId !== workspaceId) {
            const foreign = !!stored;
            const message = foreign
              ? `Line ${index + 1} names item ${itemId}, which belongs to another workspace; choose one from this workspace's items list`
              : `Line ${index + 1} names item ${itemId}, which does not exist in this workspace; choose one from the items list`;
            throw new InvoiceInputRefusal(message, foreign ? 403 : 400, foreign ? 'WRONG_WORKSPACE' : 'INVALID_INPUT', { line: index + 1, itemId });
          }
        }
        const taxId = typeof (row.taxCodeId ?? rowMeta.taxCodeId) === 'string' && String(row.taxCodeId ?? rowMeta.taxCodeId).trim() ? String(row.taxCodeId ?? rowMeta.taxCodeId) : '';
        if (taxId) {
          const stored = (await db.collection('taxRates').doc(taxId).get()).data() as { workspaceId?: unknown } | undefined;
          if (!stored || stored.workspaceId !== workspaceId) {
            const foreign = !!stored;
            const message = foreign
              ? `Line ${index + 1} names tax code ${taxId}, which belongs to another workspace; choose one from this workspace's tax list`
              : `Line ${index + 1} names tax code ${taxId}, which does not exist in this workspace; choose one from the tax list`;
            throw new InvoiceInputRefusal(message, foreign ? 403 : 400, foreign ? 'WRONG_WORKSPACE' : 'INVALID_INPUT', { line: index + 1, taxCodeId: taxId });
          }
        }
      }
    }
    const dataMeta = data.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata)
      ? data.metadata as Record<string, unknown> : {};
    const docTax = typeof (data.taxCodeId ?? dataMeta.taxCodeId) === 'string' && String(data.taxCodeId ?? dataMeta.taxCodeId).trim() ? String(data.taxCodeId ?? dataMeta.taxCodeId) : '';
    if (asked('taxCodeId') && docTax) {
      const stored = (await db.collection('taxRates').doc(docTax).get()).data() as { workspaceId?: unknown } | undefined;
      if (!stored || stored.workspaceId !== workspaceId) {
        const foreign = !!stored;
        const message = foreign
          ? `Tax code ${docTax} belongs to another workspace; choose one from this workspace's tax list`
          : `Tax code ${docTax} does not exist in this workspace; choose one from the tax list`;
        throw new InvoiceInputRefusal(message, foreign ? 403 : 400, foreign ? 'WRONG_WORKSPACE' : 'INVALID_INPUT', { taxCodeId: docTax });
      }
    }
    // A document in a currency the books do not use touches accounts kept in that currency, with no exchange rate.
    if (asked('currency', 'exchangeRate', 'lines', 'items') && data.currency) {
      const books = (await db.collection('workspaces').doc(workspaceId).get()).data() as Record<string, unknown> | undefined;
      const home = typeof books?.currency === 'string' ? books.currency.toUpperCase() : '';
      const actual = String(data.currency).trim().toUpperCase();
      const rate = Number(data.exchangeRate);
      const hasRate = Number.isFinite(rate) && rate > 0 && rate !== 1;
      const forcedSingle = books?.multiCurrency === false || books?.multipleCurrencies === false;
      if (home && actual && actual !== home && (!hasRate || forcedSingle)) {
        throw new InvoiceInputRefusal(currencyMismatchProblem('Currency', actual, home, 'books')!, 400, 'INVALID_INPUT');
      }
    }
    if (asked('customerId') && sales && data.customerId === undefined) {
      const rows = rowsOf(data);
      // A receivable line needs its customer named. Documents usually carry customerId; if the caller left it blank
      // while posting a receivable account on a row, refuse and say what to add.
      for (const [index, row] of rows.entries()) {
        if (typeof row.accountId !== 'string' || !row.accountId) continue;
        const account = (await db.collection('chartAccounts').doc(row.accountId).get()).data() as Record<string, unknown> | undefined;
        if (account && account.workspaceId === workspaceId && resolveAccountRole({ ...account, id: row.accountId } as never) === 'ar') {
          throw new InvoiceInputRefusal(`Line ${index + 1} is on Accounts Receivable, so name the customer it belongs to`, 400, 'INVALID_INPUT');
        }
      }
    }
    if (asked('vendorId') && collection === 'bills' && data.vendorId === undefined) {
      const rows = rowsOf(data);
      for (const [index, row] of rows.entries()) {
        if (typeof row.accountId !== 'string' || !row.accountId) continue;
        const account = (await db.collection('chartAccounts').doc(row.accountId).get()).data() as Record<string, unknown> | undefined;
        if (account && account.workspaceId === workspaceId && resolveAccountRole({ ...account, id: row.accountId } as never) === 'ap') {
          throw new InvoiceInputRefusal(`Line ${index + 1} is on Accounts Payable, so name the vendor it belongs to`, 400, 'INVALID_INPUT');
        }
      }
    }
  } catch (error) {
    return error instanceof InvoiceInputRefusal ? error : Promise.reject(error);
  }
  return null;
}

/** TB-14's invoice entry point, now going through the shared document checks. */
export async function invoiceInputRefusal(
  db: Firestore,
  workspaceId: string,
  data: Record<string, unknown>,
  touched?: ReadonlySet<string>,
  options: InvoiceInputOptions = {},
): Promise<InvoiceInputRefusal | null> {
  const refusal = await documentInputRefusal(db, workspaceId, 'invoices', data, touched, options);
  if (!refusal) return null;
  // Keep the exact TB-14 wording for a non-currency invoice when the currency check did not change it.
  const currency = unknownCurrencyProblem(data.currency);
  if (currency && refusal.message === currency) return refusal;
  return refusal;
}

export { realCurrencyProblem };
