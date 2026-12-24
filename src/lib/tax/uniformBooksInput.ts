/**
 * E-33: assemble the Uniform Structure writer's input from the books (read-only).
 *
 * Maps the workspace's own records — postable journal entries, the chart of accounts, issued
 * invoices/bills/credit notes/vendor credits and the payments applied to them — into the
 * `UniformFixtureInput` shape `writeUniformFiles` consumes. Nothing is calculated beyond
 * reading recorded figures (line amounts in the books' minor units via `lineAmount`, document
 * totals as recorded); no money is converted, posted or invented.
 *
 * Deliberate limitations, surfaced as `notes` the screen shows:
 * - Inventory (M100) is not written: opening/in/out totals per item are not carried by the
 *   item records, and fabricating them would misstate the stock file. `inventory` is empty.
 * - UF1: each posted customer payment of the period is written as its own receipt (type 400)
 *   with a D120 line, as spec 1.31 §4.5 describes; D120 lines never sit under a tax invoice or a
 *   bill. Payments made to vendors are not documents this business issues and are not written.
 * - UF3: an account's opening balance (B110 field 1414) is its balance at the end of the year
 *   before — the stored opening plus every earlier posted entry, debit positive. Income and
 *   expense accounts open at zero: the books record no year-end close, so earlier years' profit is
 *   not moved into an equity account here, and a note says so.
 * - Document numbers come from the record itself; a document with no number is reported by
 *   the writer as a problem rather than given an invented number.
 *
 * Pure: no store, no I/O.
 */
import { isPostable, lineAmount, isTransactionInDateRange } from '../txFilters';
import { balancesAsOf } from '../closingSnapshot';
import { openingDebitCents } from '../accountUtils';
import { includedTaxExact } from '../documentMath';
import type {
  Bill,
  ChartAccount,
  CreditNote,
  Invoice,
  Payment,
  Transaction,
  VendorCredit,
} from '../../types';
import type { TaxProfiles } from './profile';
import type { UniformDocumentType, UniformFixtureInput, UniformPaymentMethod } from './uniformStructure';

/**
 * The Israeli dealer number (עוסק מורשה) the books-level tax profile records — A000 field 1003,
 * the file's primary tax identity. Same rule as `ilWithholdingFileNo` (form856AuthorityCsv.ts):
 * an IL registration of the right kind whose number is the right shape; '' when the profile has
 * none, which the writer then reports as a missing tax ID rather than inventing.
 */
export function ilDealerNumber(profiles: TaxProfiles | null | undefined): string {
  const registrations = profiles?.books?.registrations || [];
  const hit = registrations.find(registration =>
    registration.kind === 'vat'
    && String(registration.place?.country || '').trim().toUpperCase() === 'IL'
    && /^\d{9}$/.test(String(registration.number || '').trim()));
  return hit ? String(hit.number).trim() : '';
}

/** The parts of a workspace the assembler reads. */
export interface UniformBooksSource {
  business: {
    name: string;
    /** Israeli dealer number (עוסק מורשה), when the tax profile records one. */
    taxId?: string;
    /** First line of the business address (branding.address), when it fits field 1019. */
    addressLine?: string;
  };
  /** Calendar tax year the export covers, 'YYYY'. */
  taxYear: string;
  baseCurrency: string;
  withholdingFileNo?: string;
  accounts: readonly ChartAccount[];
  transactions: readonly Transaction[];
  /**
   * UF3: the server's sums of every posted entry dated up to 31 Dec of the year before, by account id,
   * debit positive, without the accounts' stored openings (GET /api/v1/balances). The browser does
   * not hold the entries of closed years, so the screen passes this; without it the loaded entries
   * are summed (tests and callers that hold every entry).
   */
  priorEntryBalances?: Readonly<Record<string, number>>;
  invoices: readonly Invoice[];
  bills: readonly Bill[];
  creditNotes: readonly CreditNote[];
  vendorCredits: readonly VendorCredit[];
  payments: readonly Payment[];
  /** Read only to report the M100 gap honestly; never written in this version. */
  inventoryItemCount: number;
}

export interface UniformBooksResult {
  input: UniformFixtureInput;
  /** Assembly-level refusals (e.g. foreign-currency money) the screen must show next to the writer's. */
  problems: string[];
  /** Assembly-level limitations the screen must show (the writer adds its own `problems`). */
  notes: string[];
  skipped: {
    /** Documents in the period that are drafts/void and therefore not written. */
    documents: number;
    /** Posted customer payments in the period with no number, written without one (the writer reports it). */
    receiptsWithoutNumber: number;
    /** Posted payments made to vendors in the period: not receipts, so not written. */
    vendorPayments: number;
  };
  /** Base currency and תיק ניכויים, passed through for the writer's options. */
  baseCurrency: string;
  withholdingFileNo?: string;
}

const INVOICE_STATUSES = new Set(['pending', 'sent', 'paid', 'partially_paid', 'overdue', 'approved', 'invoiced']);
const BILL_STATUSES = new Set(['pending', 'approved', 'paid', 'partially_paid', 'overdue', 'unpaid']);
const CREDIT_STATUSES = new Set(['open', 'applied', 'partially_applied']);
const PROFIT_AND_LOSS_TYPES = new Set(['income', 'revenue', 'expense', 'cost_of_goods', 'cogs']);

const PAYMENT_METHOD_CODES: Record<string, UniformPaymentMethod> = {
  cash: '1',
  check: '2',
  card: '3',
  bank_transfer: '4',
  other: '9',
};

/** 'YYYY-MM-DD…' → 'YYYYMMDD' for the fixed-width date fields; '' when there is no real date. */
export function uniformDate8(date: string | undefined): string {
  const day = (date || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day.replace(/-/g, '') : '';
}

/** First line of a free-text address, the only part field 1019 can carry without guessing. */
function firstAddressLine(address: string | undefined): string | undefined {
  const line = (address || '').split(/\r?\n/)[0]?.trim();
  return line ? line : undefined;
}

type ExportableDocument = Invoice | Bill | CreditNote | VendorCredit;

function documentTaxCents(doc: ExportableDocument): number {
  const legacy = 'taxCents' in doc ? doc.taxCents : undefined;
  const sales = 'salesTaxCents' in doc ? doc.salesTaxCents : undefined;
  return doc.taxAmountCents ?? legacy ?? sales ?? 0;
}

function documentTaxRate(doc: ExportableDocument): number | undefined {
  return 'taxRate' in doc ? doc.taxRate : undefined;
}

function documentNumber(doc: { number?: string; id: string }): string {
  // No invented numbers: an unnumbered document is reported by the writer (field 1204 etc.).
  return doc.number || '';
}

function documentCurrency(doc: ExportableDocument): string | undefined {
  return 'currency' in doc ? doc.currency : undefined;
}

function inYear(date8: string, year: string): boolean {
  return date8.slice(0, 4) === year;
}

type DocumentLine = UniformFixtureInput['documents'][number]['lines'][number];

/** Split `total` over `weights` in proportion, whole units, largest remainder; Σ result = total. */
function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((acc, w) => acc + w, 0);
  const exact = weights.map(w => (total * w) / sum);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((acc, v) => acc + v, 0);
  const order = exact.map((v, i) => [v - Math.floor(v), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0 && k < order.length; k += 1, left -= 1) out[order[k][1]] += 1;
  return out;
}

/**
 * D110 lines of one document. UF2: the lines as entered can include VAT (prices-include-tax) and
 * sit before the document discount, so when they do not add up to the document's net amount
 * (C100 1221) they are restated: the pre-discount net is P = N·G/(G−D) (G the lines as entered,
 * D the discount in the same terms), P and N are spread over the lines by their entered amount,
 * and each line gets unit price (1265) from its share of P, total (1267) = its share of N, and the
 * discount (1266) that makes 1265 × 1264 − 1266 = 1267 exactly, so Σ1267 = C100 net. Negative lines
 * (a returned item) are spread with their sign. Recorded figures only, no new rates.
 */
function documentLines(doc: ExportableDocument, documentNo: string, netCents: number, taxCents = 0): DocumentLine[] {
  const raw: Array<{ description: string; quantity: number; grossCents: number; rateCents?: number; vatRatePercent?: number }> = [];
  if ('items' in doc && doc.items && doc.items.length > 0) {
    for (const item of doc.items) {
      raw.push({ description: item.description, quantity: item.quantity, grossCents: item.amountCents, rateCents: item.rateCents, vatRatePercent: item.taxRate });
    }
  } else if ('splits' in doc && doc.splits && doc.splits.length > 0) {
    for (const split of doc.splits) {
      const quantity = split.quantity && split.quantity > 0 ? split.quantity : 1;
      raw.push({ description: split.description || documentNo, quantity, grossCents: split.amountCents, rateCents: Math.round(split.amountCents / quantity), vatRatePercent: split.taxRate ?? documentTaxRate(doc) });
    }
  } else {
    // No recorded lines (credits, line-less invoices): one line carrying the document's own
    // figures — quantity 1 so the line total is exactly the amount, never a rounded guess.
    return [{ description: documentNo, quantity: 1, unitPriceExclVatCents: Math.max(0, netCents), vatRatePercent: documentTaxRate(doc) }];
  }
  const entered = raw.reduce((acc, line) => acc + line.grossCents, 0);
  const discount = 'discountCents' in doc ? Math.max(0, Math.round(doc.discountCents || 0)) : 0;
  const asIs = raw.map(line => ({ description: line.description, quantity: line.quantity, unitPriceExclVatCents: line.rateCents, vatRatePercent: line.vatRatePercent }));
  // Lines that already add up to the net go through the same identity (P = N), so a recorded unit
  // price that does not multiply out (3 × 333 for 1000) still gives Σ1267 = net.
  // Nothing to spread over, or no net amount the lines can be scaled to: keep the lines as recorded.
  if (!Number.isFinite(entered) || entered <= 0 || entered - discount <= 0 || netCents <= 0) return asIs;
  const preDiscountNet = Math.round((netCents * entered) / (entered - discount));
  // Lines entered with VAT included and at different rates: each line's share of the net comes
  // from its own amount without its own VAT (its gross without its own rate of VAT), so a 0% line is not charged part
  // of another line's VAT. The document's recorded pricesIncludeTax decides; without one, the
  // lines after the discount adding up to net + VAT does. Lines entered
  // without VAT, or all at one rate, keep the plain spread by entered amount (the same proportions).
  const rates = raw.map(line => line.vatRatePercent);
  const mixedRates = new Set(rates).size > 1 && rates.every(rate => typeof rate === 'number' && Number.isFinite(rate) && rate >= 0);
  const recordedInclusive = 'pricesIncludeTax' in doc ? doc.pricesIncludeTax : undefined;
  const vatIncluded = recordedInclusive ?? (taxCents > 0 && Math.abs(entered - discount - (netCents + taxCents)) <= raw.length);
  const weights = mixedRates && vatIncluded
    // Keep the allocation weights unrounded, including negative lines, in the books' minor units.
    ? raw.map(line => line.grossCents - includedTaxExact(line.grossCents, (line.vatRatePercent as number) / 100))
    : raw.map(line => line.grossCents);
  const pre = allocate(preDiscountNet, weights);
  const net = allocate(netCents, weights);
  return raw.map((line, i) => {
    // The spec's line identity is 1265 × 1264 − 1266 = 1267. The unit price is rounded away from zero
    // so the discount that closes the gap keeps the sign of a reduction (≥ 0 on a positive line).
    const unit = line.quantity > 0 ? (pre[i] >= 0 ? Math.ceil(pre[i] / line.quantity) : Math.floor(pre[i] / line.quantity)) : pre[i];
    const beforeDiscount = line.quantity > 0 ? Math.round(unit * line.quantity) : unit;
    return {
      description: line.description,
      quantity: line.quantity,
      unitPriceExclVatCents: unit,
      lineDiscountCents: beforeDiscount - net[i] || undefined,
      lineTotalCents: net[i],
      vatRatePercent: line.vatRatePercent,
    };
  });
}

/**
 * Build the writer's input for one calendar tax year.
 *
 * Journal lines carry the books' own home-currency amounts (`lineAmount`: `baseAmountCents`
 * when the posting stored one, otherwise the rate-adjusted line amount), so the exported
 * journal is the same money the reports read — no conversion of our own.
 */
export function buildUniformBooksInput(source: UniformBooksSource): UniformBooksResult {
  const notes: string[] = [];
  const problems: string[] = [];
  const skipped = { documents: 0, receiptsWithoutNumber: 0, vendorPayments: 0 };
  const base = String(source.baseCurrency || 'ILS').trim().toUpperCase();
  const sameCurrency = (currency: string | undefined): boolean =>
    !currency || String(currency).trim().toUpperCase() === base;
  const year = source.taxYear;
  const start = `${year}-01-01`;
  const end = `${year}-12-31`;

  // ---- Journal: postable entries of the year, one B100 line per line of the entry ----
  const transactions = source.transactions
    .filter(tx => isPostable(tx) && isTransactionInDateRange(tx, start, end))
    .slice()
    .sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date.localeCompare(b.date)));

  const accountById = new Map(source.accounts.map(account => [account.id, account]));
  const debitByAccount = new Map<string, number>();
  const creditByAccount = new Map<string, number>();
  const journalEntries: UniformFixtureInput['journalEntries'] = [];
  let transactionNo = 0;
  for (const tx of transactions) {
    transactionNo += 1;
    const date8 = uniformDate8(tx.date);
    for (const line of tx.lines) {
      const amountCents = lineAmount(line, tx, source.baseCurrency);
      if (!amountCents) continue;
      const account = accountById.get(line.accountId);
      const accountKey = account?.code || line.accountId;
      if (amountCents > 0) debitByAccount.set(accountKey, (debitByAccount.get(accountKey) ?? 0) + amountCents);
      else creditByAccount.set(accountKey, (creditByAccount.get(accountKey) ?? 0) + -amountCents);
      journalEntries.push({
        transactionNo: String(transactionNo),
        date: date8,
        valueDate: date8,
        accountKey,
        debitCredit: amountCents > 0 ? '1' : '2',
        amountCents: Math.abs(amountCents),
        // full text: the writer reports a >50-character overflow as a problem instead of a silent cut
        details: line.description || tx.description || '',
      });
    }
  }

  // ---- Accounts: every chart account, plus the period's debit/credit totals from the journal ----
  const referencedKeys = new Set(journalEntries.map(entry => entry.accountKey));
  // UF3: balance at the end of the year before, debit positive (balancesAsOf), summed per key
  const priorYearEnd = `${String(Number(year) - 1).padStart(4, '0')}-12-31`;
  const prior: Record<string, number> = source.priorEntryBalances
    ? Object.fromEntries(source.accounts.map(account => [account.id, openingDebitCents(account) + (source.priorEntryBalances?.[account.id] ?? 0)]))
    : balancesAsOf(source.accounts as ChartAccount[], source.transactions as Transaction[], priorYearEnd, { homeCurrency: source.baseCurrency }).balances;
  const openingByKey = new Map<string, number>();
  let earlierProfitAccounts = 0;
  for (const account of source.accounts) {
    const cents = prior[account.id] ?? 0;
    if (!cents) continue;
    if (PROFIT_AND_LOSS_TYPES.has(String(account.type || ''))) {
      earlierProfitAccounts += 1;
      continue;
    }
    const key = account.code || account.id;
    openingByKey.set(key, (openingByKey.get(key) ?? 0) + cents);
  }
  if (earlierProfitAccounts > 0) {
    notes.push(`${earlierProfitAccounts} income or expense account(s) have entries before ${year}; they open the year at zero and that earlier profit or loss is not added to an equity account's opening balance, because the books record no year-end close.`);
  }
  const seenKeys = new Set<string>();
  const accounts: UniformFixtureInput['accounts'] = [];
  for (const account of source.accounts) {
    const accountKey = account.code || account.id;
    if (seenKeys.has(accountKey)) continue;
    seenKeys.add(accountKey);
    accounts.push({
      accountKey,
      accountName: account.name,
      trialBalanceCode: account.code || account.id,
      trialBalanceCodeDescription: account.category || account.type || account.name,
      openingBalanceCents: openingByKey.get(accountKey) ?? 0,
      totalDebitsCents: debitByAccount.get(accountKey) ?? 0,
      totalCreditsCents: creditByAccount.get(accountKey) ?? 0,
    });
  }
  // An entry line whose account is not in the chart would reference a missing B110: report it.
  for (const key of referencedKeys) {
    if (seenKeys.has(key)) continue;
    notes.push(`Journal account ${key} is not in the chart of accounts; the writer will report the missing B110 record.`);
    accounts.push({
      accountKey: key,
      accountName: key,
      trialBalanceCode: key,
      trialBalanceCodeDescription: 'Not in the chart of accounts',
      totalDebitsCents: debitByAccount.get(key) ?? 0,
      totalCreditsCents: creditByAccount.get(key) ?? 0,
    });
    seenKeys.add(key);
  }

  // ---- Documents: issued records of the year, mapped to the spec's Appendix 1 types ----
  const documents: UniformFixtureInput['documents'] = [];

  const addDocument = (
    doc: ExportableDocument,
    documentType: UniformDocumentType,
    counterpartyName: string | undefined,
    statuses: Set<string>,
  ): void => {
    const date8 = uniformDate8(doc.date);
    if (!inYear(date8, year)) return;
    if (!statuses.has(doc.status)) {
      skipped.documents += 1;
      return;
    }
    const currency = documentCurrency(doc);
    if (!sameCurrency(currency)) {
      // The figures are in the document's own currency; converting or relabelling them would
      // misstate the file, so the document is left out and the download is blocked instead.
      problems.push(`Document ${documentNumber(doc)} is in ${currency}; the Uniform Structure file needs ${source.baseCurrency} amounts, so it cannot be written.`);
      return;
    }
    const taxCents = documentTaxCents(doc);
    const amountInclVatCents = doc.amountCents;
    const documentNo = documentNumber(doc);

    const lines = documentLines(doc, documentNo, amountInclVatCents - taxCents, taxCents);
    documents.push({
      documentType,
      documentNo,
      issueDate: date8,
      customerName: counterpartyName,
      amountAfterDiscountExclVatCents: amountInclVatCents - taxCents,
      vatAmountCents: taxCents,
      amountInclVatCents,
      lines,
      payments: [],
    });
  };

  for (const invoice of source.invoices) addDocument(invoice, '305', invoice.customerName, INVOICE_STATUSES);
  for (const bill of source.bills) addDocument(bill, '700', bill.vendorName, BILL_STATUSES);
  for (const credit of source.creditNotes) addDocument(credit, '330', credit.customerName, CREDIT_STATUSES);
  for (const credit of source.vendorCredits) addDocument(credit, '710', credit.vendorName, CREDIT_STATUSES);

  // ---- UF1: each posted customer payment is its own receipt (400) with its D120 line ----
  for (const payment of source.payments) {
    const date8 = uniformDate8(payment.date);
    if (!inYear(date8, year) || payment.status !== 'posted') continue;
    if (payment.direction !== 'received') {
      skipped.vendorPayments += 1;
      continue;
    }
    if (!sameCurrency(payment.currency)) {
      problems.push(`A posted payment on ${date8} is in ${payment.currency}; the Uniform Structure file needs ${source.baseCurrency} amounts, so it cannot be written.`);
      continue;
    }
    const documentNo = documentNumber(payment);
    if (!documentNo) skipped.receiptsWithoutNumber += 1;
    documents.push({
      documentType: '400',
      documentNo,
      issueDate: date8,
      customerName: payment.contactName,
      // spec clarification 4: a receipt carries the amount received; it has no VAT of its own
      amountAfterDiscountExclVatCents: payment.amountCents,
      vatAmountCents: 0,
      amountInclVatCents: payment.amountCents,
      lines: [],
      payments: [{ paymentMethod: PAYMENT_METHOD_CODES[payment.method] ?? '9', amountCents: payment.amountCents, date: date8 }],
    });
  }

  documents.sort((a, b) => (a.issueDate === b.issueDate ? a.documentNo.localeCompare(b.documentNo) : a.issueDate.localeCompare(b.issueDate)));

  if (skipped.documents > 0) {
    notes.push(`${skipped.documents} draft or void document(s) in ${year} are not written to the file.`);
  }
  if (skipped.receiptsWithoutNumber > 0) {
    notes.push(`${skipped.receiptsWithoutNumber} posted customer payment(s) in ${year} have no receipt number; the writer reports each one rather than inventing a number.`);
  }
  if (skipped.vendorPayments > 0) {
    notes.push(`${skipped.vendorPayments} posted payment(s) to vendors in ${year} are not receipts and are not written as documents.`);
  }
  if (source.inventoryItemCount > 0) {
    notes.push(`${source.inventoryItemCount} inventory item(s) exist, but M100 stock records are not written by this version: opening/in/out totals are not carried by the item records and are not invented.`);
  }

  const input: UniformFixtureInput = {
    business: {
      taxId: source.business.taxId ?? '',
      name: source.business.name,
      street: firstAddressLine(source.business.addressLine),
      taxYear: year,
      startDate: `${year}0101`,
      endDate: `${year}1231`,
    },
    accounts,
    journalEntries,
    documents,
    inventory: [],
  };
  return { input, problems, notes, skipped, baseCurrency: source.baseCurrency, withholdingFileNo: source.withholdingFileNo };
}
