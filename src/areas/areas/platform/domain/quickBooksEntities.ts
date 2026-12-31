/**
 * OPEN-1209 (BK-02): QuickBooks Online API records → LedgerFlow import input, as pure functions.
 *
 * The adapter (`src/areas/platform/server/quickBooksSyncAdapter.ts`) calls these. Every result is either a
 * value ready for an existing command, or a refusal that names why the record is left for a person to
 * review. Nothing here fetches, saves, reads the clock, or converts money between currencies.
 *
 * Rules that come from the books' own written rules:
 * - Records are imported through the shared list rules (`prepareImport` in `src/lib/recordImport.ts`): the
 *   same type words, e-mail checks and money parsing as the CSV import. QBO account types use the words
 *   that parser already knows ("Accounts Receivable", "Cost of Goods Sold", "Bank", ...).
 * - QuickBooks item quantities on hand are NOT imported: the documented list-import boundary (no opening
 *   stock from a snapshot) applies to the API import the same way as to the CSV import.
 * - Money is minor units of its currency (`amountCents`, so yen has none and dinar has three). An amount is
 *   never converted: an item or document in another currency than the QuickBooks company's home currency
 *   is refused, and the adapter refuses a company whose home currency differs from the books' currency.
 * - Tax is not mapped yet. An invoice, bill or payment that carries a QuickBooks tax code or tax amount is
 *   refused (`UNMAPPED_TAX_RATE`), never posted with a guessed tax rate. See docs/FOR_YOU.md.
 * - Amounts are not guessed from parts: an invoice or bill whose lines do not add up to its total, or a
 *   payment whose applied lines do not add up to its total, is refused.
 */
import { BRAND_NAME } from '../../../config/brand';
import { prepareImport, type ImportKind, type ImportRow } from '../../../lib/recordImport';
import { amountCents } from '../../../lib/importAcceptance';

type Obj = Record<string, unknown>;

export type QuickBooksRefusalCode =
  | 'UNMAPPED_ACCOUNT'
  | 'UNMAPPED_TAX_RATE'
  | 'MISSING_COUNTERPARTY'
  | 'CURRENCY_MISMATCH'
  | 'VALIDATION_REFUSED';

export interface QuickBooksRefusal {
  reasonCode: QuickBooksRefusalCode;
  message: string;
  /** The reason without what to do about it. */
  detail?: string;
}

export type QuickBooksMapped<T> = { value: T; refusal?: undefined } | { value?: undefined; refusal: QuickBooksRefusal };

const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string =>
  typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
const refOf = (v: unknown): { id: string; name: string } => {
  const o = obj(v);
  return { id: str(o.value), name: str(o.name) };
};
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const qboIdOf = (raw: Obj): string => str(raw.Id);
const isIsoDay = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s);

const refuse = (reasonCode: QuickBooksRefusalCode, message: string, detail?: string): { refusal: QuickBooksRefusal } => ({
  refusal: { reasonCode, message, ...(detail ? { detail } : {}) },
});

const fromImport = (kind: ImportKind, row: ImportRow, currency: string): { data?: Record<string, string | number | boolean>; error?: string } => {
  const prepared = prepareImport(kind, [row], 2, currency);
  const issue = prepared.errors[0];
  if (issue) return { error: issue.field ? `${issue.field}: ${issue.message}` : issue.message };
  const record = prepared.records[0];
  if (!record) return { error: 'Nothing to import' };
  return { data: record.data };
};

// ----- accounts -----

export interface QuickBooksAccountInput {
  code: string;
  name: string;
  type: 'asset' | 'liability' | 'equity' | 'income' | 'revenue' | 'expense';
  category?: string;
  subtype?: string;
  description?: string;
}

const compact = (s: string): string => s.toLowerCase().replace(/[^a-z]/g, '');

/** QBO AccountType / AccountSubType → LedgerFlow account kind (`src/areas/accounting/domain/accountKind.ts`). */
export function quickBooksAccountKind(accountType: string, accountSubType: string): string | undefined {
  const type = compact(accountType);
  const sub = compact(accountSubType);
  if (sub === 'inventory') return 'inventory';
  if (type === 'bank') return sub === 'savings' ? 'savings' : sub === 'cashonhand' ? 'cash' : 'bank';
  if (type === 'accountsreceivable') return 'receivable';
  if (type === 'accountspayable') return 'payable';
  if (type === 'creditcard') return 'credit_card';
  if (type === 'fixedasset') return 'fixed_asset';
  if (type.includes('longterm') && type.includes('liability')) return 'loan';
  if (type === 'costofgoodssold' || sub === 'costofgoodssold') return 'cost_of_goods';
  if (type === 'expense' || type === 'otherexpense') return 'operating_expense';
  return undefined;
}

export function mapQuickBooksAccount(raw: Obj, homeCurrency: string): QuickBooksMapped<QuickBooksAccountInput> {
  const id = qboIdOf(raw);
  const name = str(raw.Name);
  if (!id || !name) return refuse('VALIDATION_REFUSED', 'A QuickBooks account has no Id or name.');
  if (raw.Active === false) {
    return refuse('VALIDATION_REFUSED', `QuickBooks account ${name} is inactive. Make it active in QuickBooks or add it by hand.`, 'Inactive QuickBooks accounts are not imported.');
  }
  const currency = refOf(raw.CurrencyRef).id.toUpperCase();
  if (currency && homeCurrency && currency !== homeCurrency) {
    return refuse('CURRENCY_MISMATCH', `QuickBooks account ${name} is in ${currency}, but the company's home currency is ${homeCurrency}.`, `Account ${name} is in another currency.`);
  }
  const accountType = str(raw.AccountType);
  if (!accountType) return refuse('VALIDATION_REFUSED', `QuickBooks account ${name} has no account type.`);
  const code = str(raw.AcctNum) || `QB-${id}`;
  const row: ImportRow = { name, code, type: accountType, description: str(raw.Description) };
  const { data, error } = fromImport('accounts', row, homeCurrency);
  if (error || !data) return refuse('VALIDATION_REFUSED', `QuickBooks account ${name} could not be read: ${error ?? 'unknown problem'}.`);
  let type = String(data.type);
  const kind = quickBooksAccountKind(accountType, str(raw.AccountSubType)) ?? (typeof data.subtype === 'string' ? data.subtype : undefined);
  // LedgerFlow keeps Cost of Goods Sold as an expense-kind account, not a type of its own.
  let subtype = kind;
  if (type === 'cost_of_goods') {
    type = 'expense';
    subtype = 'cost_of_goods';
  }
  const allowed = ['asset', 'liability', 'equity', 'income', 'revenue', 'expense'] as const;
  if (!allowed.includes(type as never)) return refuse('VALIDATION_REFUSED', `QuickBooks account ${name} has a type ${BRAND_NAME} does not use (${type}).`);
  const value: QuickBooksAccountInput = {
    code: String(data.code || code),
    name: String(data.name || name),
    type: type as QuickBooksAccountInput['type'],
    ...(typeof data.category === 'string' && data.category ? { category: data.category } : {}),
    ...(subtype ? { subtype } : {}),
    ...(typeof data.description === 'string' && data.description ? { description: data.description } : {}),
  };
  return { value };
}

// ----- customers and vendors -----

export interface QuickBooksContactInput {
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  website?: string;
  currency?: string;
  notes?: string;
  status?: string;
  category?: string;
  is1099?: boolean;
}

function addressText(v: unknown): string {
  const a = obj(v);
  return [str(a.Line1), str(a.Line2), str(a.City), str(a.SubDivision), str(a.PostalCode), str(a.Country)]
    .filter(Boolean)
    .join(', ');
}

export function mapQuickBooksCustomer(raw: Obj, homeCurrency: string): QuickBooksMapped<QuickBooksContactInput> {
  const id = qboIdOf(raw);
  const name = str(raw.DisplayName) || str(raw.CompanyName) || [str(raw.GivenName), str(raw.FamilyName)].filter(Boolean).join(' ');
  if (!id || !name) return refuse('VALIDATION_REFUSED', 'A QuickBooks customer has no Id or name.');
  const row: ImportRow = {
    name,
    email: str(obj(raw.PrimaryEmailAddr).Address),
    phone: str(obj(raw.PrimaryPhone).FreeFormNumber) || str(obj(raw.PrimaryPhoneNumber).FreeFormNumber),
    address: addressText(raw.BillAddr),
    website: str(obj(raw.WebAddr).URI),
    currency: refOf(raw.CurrencyRef).id,
    notes: str(raw.Notes),
    status: raw.Active === false ? 'inactive' : 'active',
  };
  const { data, error } = fromImport('customers', row, homeCurrency);
  if (error || !data) return refuse('VALIDATION_REFUSED', `QuickBooks customer ${name} could not be read: ${error ?? 'unknown problem'}.`);
  const value: QuickBooksContactInput = {
    name: String(data.name ?? name),
    ...(typeof data.email === 'string' && data.email ? { email: data.email } : {}),
    ...(typeof data.phone === 'string' && data.phone ? { phone: data.phone } : {}),
    ...(typeof data.address === 'string' && data.address ? { address: data.address } : {}),
    ...(typeof data.website === 'string' && data.website ? { website: data.website } : {}),
    ...(typeof data.currency === 'string' && data.currency ? { currency: data.currency } : {}),
    ...(typeof data.notes === 'string' && data.notes ? { notes: data.notes } : {}),
    ...(typeof data.status === 'string' && data.status ? { status: data.status } : {}),
  };
  return { value };
}

export function mapQuickBooksVendor(raw: Obj, homeCurrency: string): QuickBooksMapped<QuickBooksContactInput> {
  const id = qboIdOf(raw);
  const name = str(raw.DisplayName) || str(raw.PrintOnCheckName) || str(raw.CompanyName) || [str(raw.GivenName), str(raw.FamilyName)].filter(Boolean).join(' ');
  if (!id || !name) return refuse('VALIDATION_REFUSED', 'A QuickBooks vendor has no Id or name.');
  const row: ImportRow = {
    name,
    email: str(obj(raw.PrimaryEmailAddr).Address),
    phone: str(obj(raw.PrimaryPhone).FreeFormNumber) || str(obj(raw.PrimaryPhoneNumber).FreeFormNumber),
    address: addressText(raw.BillAddr),
    currency: refOf(raw.CurrencyRef).id,
    category: str(obj(raw.VendorTypeRef).name),
    is1099: raw.Vendor1099 === true ? 'yes' : 'no',
    status: raw.Active === false ? 'inactive' : 'active',
  };
  const { data, error } = fromImport('vendors', row, homeCurrency);
  if (error || !data) return refuse('VALIDATION_REFUSED', `QuickBooks vendor ${name} could not be read: ${error ?? 'unknown problem'}.`);
  const value: QuickBooksContactInput = {
    name: String(data.name ?? name),
    ...(typeof data.email === 'string' && data.email ? { email: data.email } : {}),
    ...(typeof data.phone === 'string' && data.phone ? { phone: data.phone } : {}),
    ...(typeof data.address === 'string' && data.address ? { address: data.address } : {}),
    ...(typeof data.website === 'string' && data.website ? { website: data.website } : {}),
    ...(typeof data.currency === 'string' && data.currency ? { currency: data.currency } : {}),
    ...(typeof data.category === 'string' && data.category ? { category: data.category } : {}),
    ...(typeof data.is1099 === 'boolean' ? { is1099: data.is1099 } : {}),
    ...(typeof data.status === 'string' && data.status ? { status: data.status } : {}),
  };
  return { value };
}

// ----- items -----

export interface QuickBooksItemInput {
  name: string;
  sku: string;
  description?: string;
  unitPriceCents: number;
  unitCostCents: number;
  reorderPoint: number;
  itemType: 'stock' | 'service';
  category?: string;
}

export function mapQuickBooksItem(raw: Obj, homeCurrency: string): QuickBooksMapped<QuickBooksItemInput> {
  const id = qboIdOf(raw);
  const name = str(raw.Name);
  if (!id || !name) return refuse('VALIDATION_REFUSED', 'A QuickBooks item has no Id or name.');
  const type = str(raw.Type);
  if (compact(type) === 'category') {
    return refuse('VALIDATION_REFUSED', `QuickBooks item ${name} is a category (a group of items), not an item.`);
  }
  const currency = refOf(raw.CurrencyRef).id.toUpperCase();
  if (currency && homeCurrency && currency !== homeCurrency) {
    return refuse('CURRENCY_MISMATCH', `QuickBooks item ${name} is in ${currency}, but the company's home currency is ${homeCurrency}.`, `Item ${name} is in another currency.`);
  }
  const price = raw.UnitPrice;
  const cost = raw.PurchaseCost;
  const row: ImportRow = {
    name,
    sku: str(raw.Sku),
    description: str(raw.SalesDesc) || str(raw.Description),
    unitPriceCents: typeof price === 'number' || typeof price === 'string' ? str(price) : '',
    unitCostCents: typeof cost === 'number' || typeof cost === 'string' ? str(cost) : '',
    // No quantityAtHand: a list import never invents opening stock from a snapshot.
  };
  const { data, error } = fromImport('items', row, homeCurrency);
  if (error || !data) return refuse('VALIDATION_REFUSED', `QuickBooks item ${name} could not be read: ${error ?? 'unknown problem'}.`);
  const value: QuickBooksItemInput = {
    name: String(data.name ?? name),
    sku: typeof data.sku === 'string' ? data.sku : '',
    ...(typeof data.description === 'string' && data.description ? { description: data.description } : {}),
    unitPriceCents: Number(data.unitPriceCents) || 0,
    unitCostCents: Number(data.unitCostCents) || 0,
    reorderPoint: Number(data.reorderPoint) || 0,
    itemType: compact(type) === 'inventory' ? 'stock' : 'service',
  };
  return { value };
}

// ----- documents: shared checks -----

function documentCurrency(raw: Obj, homeCurrency: string, label: string): { currency: string } | { refusal: QuickBooksRefusal } {
  const currency = refOf(raw.CurrencyRef).id.toUpperCase() || homeCurrency;
  if (!currency) return { refusal: refuse('CURRENCY_MISMATCH', `${label} has no currency.`).refusal };
  if (homeCurrency && currency !== homeCurrency) {
    return { refusal: refuse('CURRENCY_MISMATCH', `${label} is in ${currency}, but the company's home currency is ${homeCurrency}.`, `${label} is in another currency.`).refusal };
  }
  return { currency };
}

function carriesTax(raw: Obj, label: string): QuickBooksRefusal | null {
  const totalTax = str(obj(raw.TxnTaxDetail).TotalTax).replace(/,/g, '');
  // Any non-zero tax figure (in any number of decimals) means the document carries tax.
  const taxed = totalTax !== '' && !/^[+-]?0*(\.0*)?$/.test(totalTax);
  const taxCodeOnLines = list(raw.Line).some(line => {
    if (str(line.DetailType) === 'SubTotalLineDetail') return false;
    const code = str(obj(obj(line.SalesItemLineDetail).TaxCodeRef).value) || str(obj(obj(line.AccountBasedExpenseLineDetail).TaxCodeRef).value) || str(obj(line.TaxCodeRef).value);
    // QuickBooks pseudo tax codes: NON means non-taxable (US and other locales); NONE is also accepted as untaxed.
    const upper = code.toUpperCase();
    return code !== '' && upper !== 'NONE' && upper !== 'NON';
  });
  if (!taxed && !taxCodeOnLines) return null;
  const detail = `${label} carries QuickBooks tax details.`;
  return {
    reasonCode: 'UNMAPPED_TAX_RATE',
    detail,
    message: `${detail} QuickBooks tax codes are not mapped to ${BRAND_NAME} tax rates yet. Import tax-free documents, or record this one by hand with the right tax rate.`,
  };
}

function minor(text: unknown, currency: string): number | null {
  const s = str(text);
  if (!s) return null;
  return amountCents(s, currency);
}

// ----- invoices -----

export interface QuickBooksInvoiceLine {
  description?: string;
  quantity: number;
  rateCents?: number;
  amountCents: number;
  itemExternalId?: string;
}

export interface QuickBooksInvoiceDraft {
  id: string;
  number: string;
  date: string;
  dueDate?: string;
  currency: string;
  customerExternalId: string;
  customerName: string;
  amountCents: number;
  items: QuickBooksInvoiceLine[];
}

export function mapQuickBooksInvoice(raw: Obj, homeCurrency: string): QuickBooksMapped<QuickBooksInvoiceDraft> {
  const id = qboIdOf(raw);
  if (!id) return refuse('VALIDATION_REFUSED', 'A QuickBooks invoice has no Id.');
  const number = str(raw.DocNumber) || `QB-${id}`;
  const label = `Invoice ${number}`;
  const date = str(raw.TxnDate);
  if (!isIsoDay(date)) return refuse('VALIDATION_REFUSED', `${label} has no real invoice date.`);
  const currencyResult = documentCurrency(raw, homeCurrency, label);
  if ('refusal' in currencyResult) return { refusal: currencyResult.refusal };
  const currency = currencyResult.currency;
  const taxRefusal = carriesTax(raw, label);
  if (taxRefusal) return { refusal: taxRefusal };
  const customer = refOf(raw.CustomerRef);
  if (!customer.id) return refuse('VALIDATION_REFUSED', `${label} has no customer.`);
  const amount = minor(raw.TotalAmt, currency);
  if (amount === null || amount <= 0) return refuse('VALIDATION_REFUSED', `${label} has no readable total.`);
  const items: QuickBooksInvoiceLine[] = [];
  for (const line of list(raw.Line)) {
    const detailType = str(line.DetailType);
    // QuickBooks adds a SubTotalLineDetail line to invoice read responses. It repeats the items' sum; skip it
    // and keep the total check against the real item lines.
    if (detailType === 'SubTotalLineDetail') continue;
    const detail = obj(line.SalesItemLineDetail);
    if (detailType && detailType !== 'SalesItemLineDetail' && detailType !== 'DescriptionOnly') {
      return refuse('VALIDATION_REFUSED', `${label} has a ${detailType} line; only item lines are imported.`, `${label} has a line type ${BRAND_NAME} does not import yet.`);
    }
    const lineAmount = minor(line.Amount, currency);
    if (lineAmount === null || lineAmount < 0) return refuse('VALIDATION_REFUSED', `${label} has a line with no readable amount.`);
    if (lineAmount === 0) continue;
    const rawQty = Number(detail.Qty ?? 1);
    const quantity = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 1;
    const rate = detail.UnitPrice === undefined || detail.UnitPrice === null ? undefined : minor(detail.UnitPrice, currency);
    if (rate === null) return refuse('VALIDATION_REFUSED', `${label} has a line with no readable unit price.`);
    const description = str(line.Description) || refOf(detail.ItemRef).name;
    const itemExternalId = refOf(detail.ItemRef).id;
    items.push({ ...(description ? { description } : {}), quantity, ...(rate !== undefined ? { rateCents: rate } : {}), amountCents: lineAmount, ...(itemExternalId ? { itemExternalId } : {}) });
  }
  const linesTotal = items.reduce((sum, item) => sum + item.amountCents, 0);
  if (items.length === 0 || linesTotal !== amount) {
    return refuse('VALIDATION_REFUSED', `${label} lines add up to ${linesTotal} minor units, not the invoice total ${amount}.`, `${label} lines do not add up to its total.`);
  }
  const dueDate = str(raw.DueDate);
  return {
    value: {
      id,
      number,
      date,
      ...(isIsoDay(dueDate) ? { dueDate } : {}),
      currency,
      customerExternalId: customer.id,
      customerName: customer.name,
      amountCents: amount,
      items,
    },
  };
}

// ----- bills -----

export interface QuickBooksBillSplit {
  accountExternalId: string;
  description?: string;
  amountCents: number;
}

export interface QuickBooksBillDraft {
  id: string;
  number: string;
  date: string;
  dueDate: string;
  currency: string;
  vendorExternalId: string;
  vendorName: string;
  amountCents: number;
  splits: QuickBooksBillSplit[];
}

export function mapQuickBooksBill(raw: Obj, homeCurrency: string): QuickBooksMapped<QuickBooksBillDraft> {
  const id = qboIdOf(raw);
  if (!id) return refuse('VALIDATION_REFUSED', 'A QuickBooks bill has no Id.');
  const number = str(raw.DocNumber) || `QB-${id}`;
  const label = `Bill ${number}`;
  const date = str(raw.TxnDate);
  if (!isIsoDay(date)) return refuse('VALIDATION_REFUSED', `${label} has no real bill date.`);
  const dueDate = str(raw.DueDate);
  if (!isIsoDay(dueDate)) return refuse('VALIDATION_REFUSED', `${label} has no real due date.`);
  const currencyResult = documentCurrency(raw, homeCurrency, label);
  if ('refusal' in currencyResult) return { refusal: currencyResult.refusal };
  const currency = currencyResult.currency;
  const taxRefusal = carriesTax(raw, label);
  if (taxRefusal) return { refusal: taxRefusal };
  const vendor = refOf(raw.VendorRef);
  if (!vendor.id) return refuse('VALIDATION_REFUSED', `${label} has no vendor.`);
  const amount = minor(raw.TotalAmt, currency);
  if (amount === null || amount <= 0) return refuse('VALIDATION_REFUSED', `${label} has no readable total.`);
  const splits: QuickBooksBillSplit[] = [];
  for (const line of list(raw.Line)) {
    const detailType = str(line.DetailType);
    if (detailType === 'SubTotalLineDetail') continue;
    if (detailType !== 'AccountBasedExpenseLineDetail') {
      return refuse('VALIDATION_REFUSED', `${label} has a ${detailType || 'line'} that is not an account-based expense line; those are not imported yet.`, `${label} has a line type ${BRAND_NAME} does not import yet.`);
    }
    const detail = obj(line.AccountBasedExpenseLineDetail);
    const accountExternalId = refOf(detail.AccountRef).id;
    if (!accountExternalId) return refuse('VALIDATION_REFUSED', `${label} has a line with no account.`);
    const lineAmount = minor(line.Amount, currency);
    if (lineAmount === null || lineAmount <= 0) return refuse('VALIDATION_REFUSED', `${label} has a line with no readable amount.`);
    const description = str(line.Description);
    splits.push({ accountExternalId, ...(description ? { description } : {}), amountCents: lineAmount });
  }
  const linesTotal = splits.reduce((sum, split) => sum + split.amountCents, 0);
  if (splits.length === 0 || linesTotal !== amount) {
    return refuse('VALIDATION_REFUSED', `${label} lines add up to ${linesTotal} minor units, not the bill total ${amount}.`, `${label} lines do not add up to its total.`);
  }
  return {
    value: { id, number, date, dueDate, currency, vendorExternalId: vendor.id, vendorName: vendor.name, amountCents: amount, splits },
  };
}

// ----- payments -----

export interface QuickBooksPaymentAllocation {
  documentExternalId: string;
  amountCents: number;
}

export interface QuickBooksPaymentDraft {
  id: string;
  side: 'customer' | 'vendor';
  date: string;
  currency: string;
  amountCents: number;
  partyExternalId: string;
  cashAccountExternalId: string;
  allocations: QuickBooksPaymentAllocation[];
  method?: string;
  referenceNumber?: string;
  memo?: string;
}

/** A QuickBooks Payment (customer) or BillPayment (vendor). Invoices and bills are LinkedTxn links. */
export function mapQuickBooksPayment(raw: Obj, homeCurrency: string, side: 'customer' | 'vendor'): QuickBooksMapped<QuickBooksPaymentDraft> {
  const id = qboIdOf(raw);
  if (!id) return refuse('VALIDATION_REFUSED', `A QuickBooks ${side === 'customer' ? 'payment' : 'bill payment'} has no Id.`);
  const label = side === 'customer' ? `Payment ${id}` : `Bill payment ${id}`;
  const date = str(raw.TxnDate);
  if (!isIsoDay(date)) return refuse('VALIDATION_REFUSED', `${label} has no real payment date.`);
  const currencyResult = documentCurrency(raw, homeCurrency, label);
  if ('refusal' in currencyResult) return { refusal: currencyResult.refusal };
  const currency = currencyResult.currency;
  const amount = minor(raw.TotalAmt, currency);
  if (amount === null || amount <= 0) return refuse('VALIDATION_REFUSED', `${label} has no readable total.`);
  const party = refOf(side === 'customer' ? raw.CustomerRef : raw.VendorRef);
  if (!party.id) return refuse('VALIDATION_REFUSED', `${label} has no ${side}.`);
  const check = obj(raw.CheckPayment);
  const card = obj(raw.CreditCardPayment);
  const cashAccountExternalId = side === 'customer'
    ? refOf(raw.DepositToAccountRef).id
    : refOf(check.BankAccountRef).id || refOf(card.CCAccountRef).id;
  if (!cashAccountExternalId) return refuse('UNMAPPED_ACCOUNT', `${label} does not name the account the money moved through.`, `${label} has no deposit or bank account.`);
  const expectedType = side === 'customer' ? 'Invoice' : 'Bill';
  const allocations: QuickBooksPaymentAllocation[] = [];
  for (const line of list(raw.Line)) {
    const lineAmount = minor(line.Amount, currency);
    for (const link of list(line.LinkedTxn)) {
      const type = str(link.TxnType);
      const txnId = str(link.TxnId);
      if (!txnId) continue;
      if (type !== expectedType) return refuse('VALIDATION_REFUSED', `${label} is linked to a QuickBooks ${type || 'document'}; only ${expectedType}s are applied.`, `${label} pays another kind of document.`);
      if (lineAmount === null || lineAmount <= 0) return refuse('VALIDATION_REFUSED', `${label} has an applied line with no readable amount.`);
      allocations.push({ documentExternalId: txnId, amountCents: lineAmount });
    }
  }
  if (allocations.length === 0) {
    for (const link of list(raw.LinkedTxn)) {
      const type = str(link.TxnType);
      const txnId = str(link.TxnId);
      if (!txnId) continue;
      if (type !== expectedType) return refuse('VALIDATION_REFUSED', `${label} is linked to a QuickBooks ${type || 'document'}; only ${expectedType}s are applied.`, `${label} pays another kind of document.`);
      const linkedAmount = minor(link.Amount, currency);
      if (linkedAmount === null || linkedAmount <= 0) {
        return refuse('VALIDATION_REFUSED', `${label} does not say how much of it pays ${expectedType} ${txnId}.`, `${label} has a linked document with no applied amount.`);
      }
      allocations.push({ documentExternalId: txnId, amountCents: linkedAmount });
    }
  }
  if (allocations.length === 0) {
    return refuse('VALIDATION_REFUSED', `${label} is not applied to any ${expectedType}. Unapplied QuickBooks payments are not imported yet.`, `${label} is not applied to a document.`);
  }
  const applied = allocations.reduce((sum, allocation) => sum + allocation.amountCents, 0);
  if (applied !== amount) {
    return refuse('VALIDATION_REFUSED', `${label} applies ${applied} minor units of ${amount}. Unapplied or differing amounts are not imported yet.`, `${label} has an unapplied amount.`);
  }
  const method = str(obj(raw.PaymentMethodRef).name);
  const referenceNumber = str(raw.PaymentRefNum);
  const memo = str(raw.PrivateNote);
  return {
    value: {
      id,
      side,
      date,
      currency,
      amountCents: amount,
      partyExternalId: party.id,
      cashAccountExternalId,
      allocations,
      ...(method ? { method } : {}),
      ...(referenceNumber ? { referenceNumber } : {}),
      ...(memo ? { memo } : {}),
    },
  };
}
