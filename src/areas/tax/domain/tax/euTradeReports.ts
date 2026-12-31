/**
 * T-10 EC Sales List and T-11 Intrastat: two read-only EU reports built from posted documents.
 * Nothing here posts, changes a document or guesses a missing fact: a sale or line that cannot be
 * placed (no VAT number, no commodity code, no net mass, no item) is listed for the user to fix.
 *
 * Amounts are minor units of the books' currency. Each document's net (documentMath, the same net
 * the tax return uses) is converted with its own exchange rate and then split over its lines by
 * the lines' amounts, largest remainder first, so the parts add up to the document's net exactly.
 *
 * EC Sales List (Directive 2006/112/EC Art. 262): supplies to a customer registered for VAT in
 * another member state, with no VAT charged (reverse charge or zero-rated), per customer VAT
 * number, split into goods, services and triangular goods (an invoice tagged "triangular").
 * Intrastat (Regulation (EU) 2019/2152): goods (stock-item lines) sent to or bought from a
 * business in another member state, per commodity code, partner country and flow, with value and
 * net mass (quantity × the item's net mass).
 */
import { calculateDocumentNet } from '../../../../lib/documentMath';
import { convertMinorUnits, minorToMajor } from '../../../../lib/currencyMinorUnits';
import { COUNTED_PURCHASES, COUNTED_SALES } from '../taxCodes';
import type { TaxableDocument } from '../../../../lib/taxReturnDocs';
import { checkVatNumber, VAT_COUNTRY_FORMATS, type VatCountry } from './vatNumberFormat';
import { EU_MEMBER_STATE_CODES } from '../../../../lib/rules/packs/euReverseChargePack';
import type { ItemTrade } from '../../../../lib/itemTrade';

export interface EuReportParty {
  id: string;
  name?: string;
  metadata?: Record<string, unknown>;
}

export interface EuReportItem {
  id: string;
  name?: string;
  sku?: string;
  /** none = stock (InventoryItem.itemType) */
  itemType?: 'stock' | 'service';
  metadata?: Record<string, unknown>;
}

export interface EuReportLine {
  id?: string;
  itemId?: string;
  description?: string;
  quantity?: number;
  amountCents: number;
}

export interface EuSaleDocument extends TaxableDocument {
  customerId: string;
  number?: string;
  tags?: string[];
  items?: EuReportLine[];
}

export interface EuSaleCredit extends TaxableDocument {
  customerId: string;
  number?: string;
  invoiceId?: string;
}

export interface EuPurchaseDocument extends TaxableDocument {
  vendorId: string;
  number?: string;
  splits?: EuReportLine[];
}

export type EuBooksProblem = 'no-books-country' | 'books-not-in-eu';

/** Greece is EL in VAT; GR is accepted as the same country. */
export function euCountry(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  const canonical = code === 'GR' ? 'EL' : code;
  return EU_MEMBER_STATE_CODES.includes(canonical) ? canonical : null;
}

function vatPrefixCountry(vatNumber: unknown): string | null {
  if (typeof vatNumber !== 'string') return null;
  const compact = vatNumber.trim().toUpperCase().replace(/[ .-]/g, '');
  if (compact.length < 3) return null;
  const prefix = compact.slice(0, 2);
  if (!/^[A-Z]{2}$/.test(prefix)) return null;
  return euCountry(prefix);
}

function partyCountry(party: EuReportParty | undefined): string | null {
  const place = party?.metadata?.taxPlace as { country?: unknown } | undefined;
  const rawCountry = typeof place?.country === 'string' ? place.country.trim() : '';
  if (rawCountry) return euCountry(rawCountry);
  return vatPrefixCountry(party?.metadata?.vatNumber);
}

function booksProblem(booksCountry: unknown): EuBooksProblem | null {
  if (typeof booksCountry !== 'string' || !booksCountry.trim()) return 'no-books-country';
  return euCountry(booksCountry) ? null : 'books-not-in-eu';
}

/** Splits `total` over `weights` in whole minor units, largest remainder first; the parts add up to `total`. */
export function splitMinorUnits(total: number, weights: number[]): number[] {
  const clean = weights.map(w => (Number.isFinite(w) && w > 0 ? w : 0));
  const sum = clean.reduce((a, b) => a + b, 0);
  if (sum === 0) return clean.map(() => 0);
  const raw = clean.map(w => (total * w) / sum);
  const out = raw.map(r => Math.trunc(r));
  let rest = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, frac: Math.abs(r - Math.trunc(r)) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; rest !== 0 && k < order.length; k++, rest -= Math.sign(rest)) out[order[k].i] += Math.sign(rest);
  return out;
}

function inPeriod(doc: TaxableDocument, counted: Set<string>, startDate: string, endDate: string): boolean {
  const day = String(doc.date || doc.issueDate || '').slice(0, 10);
  return counted.has(String(doc.status)) && day >= startDate && day <= endDate;
}

/** True when the document is in the books' currency or carries a positive finite exchange rate. */
function hasValidRate(doc: TaxableDocument, booksCurrency: string): boolean {
  const docCurrency = String(doc.currency || booksCurrency).trim().toUpperCase();
  const baseCurrency = String(booksCurrency || '').trim().toUpperCase();
  if (!docCurrency || docCurrency === baseCurrency) return true;
  return typeof doc.exchangeRate === 'number' && Number.isFinite(doc.exchangeRate) && doc.exchangeRate > 0;
}

/** The document's net in the books' currency (a document without a currency is in the books' currency). */
function netInBooks(doc: TaxableDocument, booksCurrency: string): number {
  return convertMinorUnits(calculateDocumentNet(doc), doc.exchangeRate!, doc.currency || booksCurrency, booksCurrency);
}

export interface EuMissingExchangeRate {
  documentType: 'invoice' | 'creditNote' | 'bill';
  documentId: string;
  documentNumber: string;
  currency: string;
  amountCents: number;
}

/** Period bounds for "YYYY-Qn" or "YYYY-MM"; null when the text is neither. */
export function euReportPeriod(text: string): { startDate: string; endDate: string } | null {
  const quarter = /^(\d{4})-Q([1-4])$/.exec(text);
  const month = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(text);
  if (!quarter && !month) return null;
  const year = Number((quarter || month)![1]);
  const first = quarter ? (Number(quarter[2]) - 1) * 3 + 1 : Number(month![2]);
  const last = quarter ? first + 2 : first;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const lastDay = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][last - 1];
  const pad = (n: number) => String(n).padStart(2, '0');
  return { startDate: `${year}-${pad(first)}-01`, endDate: `${year}-${pad(last)}-${pad(lastDay)}` };
}

// ---------------------------------------------------------------- T-10 EC Sales List

export type EslKind = 'goods' | 'services' | 'triangular' | 'unclassified';

export interface EcSalesListRow {
  /** Every customer card carrying this VAT number (two cards for one business are one row). */
  customerIds: string[];
  customerName: string;
  country: string;
  vatNumber: string;
  goodsCents: number;
  servicesCents: number;
  triangularCents: number;
  /** Lines with no item (or an item that no longer exists): goods or services is not known. */
  unclassifiedCents: number;
  totalCents: number;
}

export interface EcSalesListMissingVat {
  customerId: string;
  customerName: string;
  country: string;
  problem: 'empty' | 'format';
  totalCents: number;
}

export type EcSalesListResult =
  | { status: 'refused'; problem: EuBooksProblem }
  | {
      status: 'ok';
      startDate: string;
      endDate: string;
      booksCountry: string;
      booksCurrency: string;
      rows: EcSalesListRow[];
      /** Sales that belong on the list but whose customer has no usable VAT number. */
      missingVatNumber: EcSalesListMissingVat[];
      /** Foreign-currency documents left off the list because they have no valid exchange rate. */
      missingExchangeRate: EuMissingExchangeRate[];
      totals: { goodsCents: number; servicesCents: number; triangularCents: number; unclassifiedCents: number; totalCents: number };
    };

const NO_VAT_CHARGED = new Set(['reverse_charge', 'zero_rated']);

/**
 * The national part of a VAT number that checkVatNumber accepted, decided the way the validator
 * decided it: a number that already fits the country's own format keeps its leading letters
 * (France's two-character key can be "FR" itself); otherwise the leading letters are the prefix.
 */
function nationalVatPart(value: string, country: VatCountry): string {
  const compact = value.toUpperCase().replace(/[ .-]/g, '');
  return VAT_COUNTRY_FORMATS[country].pattern.test(compact) ? compact : compact.slice(2);
}

function lineKind(line: EuReportLine, items: Map<string, EuReportItem>): 'goods' | 'services' | 'unclassified' {
  const item = line.itemId ? items.get(line.itemId) : undefined;
  if (!item) return 'unclassified';
  return item.itemType === 'service' ? 'services' : 'goods';
}

/** Proportional weights for an invoice's goods / services / triangular / unclassified split (currency-independent). */
function invoiceKindWeights(invoice: EuSaleDocument, items: Map<string, EuReportItem>): number[] {
  const triangular = (invoice.tags || []).some(t => String(t).trim().toLowerCase() === 'triangular');
  const kinds: EslKind[] = ['goods', 'services', 'triangular', 'unclassified'];
  const weights: Record<EslKind, number> = { goods: 0, services: 0, triangular: 0, unclassified: 0 };
  for (const line of invoice.items || []) {
    const kind = lineKind(line, items);
    weights[kind === 'goods' && triangular ? 'triangular' : kind] += Number(line.amountCents) || 0;
  }
  if (kinds.every(k => weights[k] <= 0)) weights.unclassified = 1;
  return kinds.map(k => weights[k]);
}

/** The invoice's net split into goods / services / triangular / unclassified (books' currency). */
function invoiceShares(invoice: EuSaleDocument, items: Map<string, EuReportItem>, booksCurrency: string): Record<EslKind, number> {
  const net = netInBooks(invoice, booksCurrency);
  const parts = splitMinorUnits(net, invoiceKindWeights(invoice, items));
  return { goods: parts[0], services: parts[1], triangular: parts[2], unclassified: parts[3] };
}

export function buildEcSalesList(input: {
  startDate: string;
  endDate: string;
  booksCountry: unknown;
  booksCurrency: string;
  invoices: EuSaleDocument[];
  creditNotes?: EuSaleCredit[];
  customers: EuReportParty[];
  items: EuReportItem[];
}): EcSalesListResult {
  const problem = booksProblem(input.booksCountry);
  if (problem) return { status: 'refused', problem };
  const booksCountry = euCountry(input.booksCountry)!;
  const customers = new Map(input.customers.map(c => [c.id, c]));
  const items = new Map(input.items.map(i => [i.id, i]));
  const invoicesById = new Map(input.invoices.map(i => [i.id, i]));

  const byCustomer = new Map<string, Record<EslKind, number>>();
  const add = (customerId: string, shares: Record<EslKind, number>, sign: 1 | -1) => {
    const sum = byCustomer.get(customerId) || { goods: 0, services: 0, triangular: 0, unclassified: 0 };
    for (const k of Object.keys(sum) as EslKind[]) sum[k] += sign * shares[k];
    byCustomer.set(customerId, sum);
  };
  const qualifies = (customerId: string, treatment: unknown) => {
    const country = partyCountry(customers.get(customerId));
    return Boolean(country && country !== booksCountry && NO_VAT_CHARGED.has(String(treatment)));
  };

  const missingExchangeRate: EuMissingExchangeRate[] = [];
  for (const invoice of input.invoices) {
    if (!inPeriod(invoice, COUNTED_SALES, input.startDate, input.endDate)) continue;
    if (!qualifies(invoice.customerId, invoice.taxTreatment)) continue;
    if (!hasValidRate(invoice, input.booksCurrency)) {
      missingExchangeRate.push({ documentType: 'invoice', documentId: invoice.id, documentNumber: invoice.number || invoice.id, currency: String(invoice.currency || '').trim().toUpperCase(), amountCents: calculateDocumentNet(invoice) });
      continue;
    }
    add(invoice.customerId, invoiceShares(invoice, items, input.booksCurrency), 1);
  }
  for (const credit of input.creditNotes || []) {
    if (!inPeriod(credit, COUNTED_SALES, input.startDate, input.endDate)) continue;
    const invoice = credit.invoiceId ? invoicesById.get(credit.invoiceId) : undefined;
    if (!qualifies(credit.customerId, credit.taxTreatment || invoice?.taxTreatment)) continue;
    if (!hasValidRate(credit, input.booksCurrency)) {
      missingExchangeRate.push({ documentType: 'creditNote', documentId: credit.id, documentNumber: credit.number || credit.id, currency: String(credit.currency || '').trim().toUpperCase(), amountCents: calculateDocumentNet(credit) });
      continue;
    }
    const net = netInBooks(credit, input.booksCurrency);
    // A credit is split like the invoice it credits; with no invoice, goods or services is not known.
    const shares: Record<EslKind, number> = { goods: 0, services: 0, triangular: 0, unclassified: net };
    if (invoice) {
      const kinds: EslKind[] = ['goods', 'services', 'triangular', 'unclassified'];
      const parts = splitMinorUnits(net, invoiceKindWeights(invoice, items));
      if (parts.some(p => p !== 0)) kinds.forEach((k, i) => { shares[k] = parts[i]; });
    }
    add(credit.customerId, shares, -1);
  }

  const byVat = new Map<string, EcSalesListRow>();
  const missingVatNumber: EcSalesListMissingVat[] = [];
  for (const [customerId, s] of byCustomer) {
    const totalCents = s.goods + s.services + s.triangular + s.unclassified;
    const customer = customers.get(customerId);
    const country = partyCountry(customer)!;
    const customerName = customer?.name || customerId;
    const raw = customer?.metadata?.vatNumber;
    const check = checkVatNumber(raw, country);
    if (check.status !== 'valid-format') {
      if (s.goods === 0 && s.services === 0 && s.triangular === 0 && s.unclassified === 0) continue;
      missingVatNumber.push({ customerId, customerName, country, problem: check.status === 'empty' ? 'empty' : 'format', totalCents });
      continue;
    }
    const vatNumber = check.country + nationalVatPart(String(raw), check.country);
    const row = byVat.get(vatNumber);
    if (!row) {
      byVat.set(vatNumber, { customerIds: [customerId], customerName, country, vatNumber, goodsCents: s.goods, servicesCents: s.services, triangularCents: s.triangular, unclassifiedCents: s.unclassified, totalCents });
      continue;
    }
    row.customerIds.push(customerId);
    row.customerName = [row.customerName, customerName].filter((n, i, all) => all.indexOf(n) === i).join(', ');
    row.goodsCents += s.goods; row.servicesCents += s.services; row.triangularCents += s.triangular;
    row.unclassifiedCents += s.unclassified; row.totalCents += totalCents;
  }
  const rows = [...byVat.values()].filter(r => r.goodsCents !== 0 || r.servicesCents !== 0 || r.triangularCents !== 0 || r.unclassifiedCents !== 0);
  rows.sort((a, b) => a.country.localeCompare(b.country) || a.vatNumber.localeCompare(b.vatNumber));
  missingVatNumber.sort((a, b) => a.customerName.localeCompare(b.customerName));
  const totals = rows.reduce((t, r) => ({
    goodsCents: t.goodsCents + r.goodsCents,
    servicesCents: t.servicesCents + r.servicesCents,
    triangularCents: t.triangularCents + r.triangularCents,
    unclassifiedCents: t.unclassifiedCents + r.unclassifiedCents,
    totalCents: t.totalCents + r.totalCents,
  }), { goodsCents: 0, servicesCents: 0, triangularCents: 0, unclassifiedCents: 0, totalCents: 0 });
  return { status: 'ok', startDate: input.startDate, endDate: input.endDate, booksCountry, booksCurrency: input.booksCurrency, rows, missingVatNumber, missingExchangeRate, totals };
}

// ---------------------------------------------------------------- T-11 Intrastat

export type IntrastatFlow = 'dispatch' | 'arrival';

export function itemTradeFacts(item: EuReportItem | undefined): { commodityCode: string | null; netMassGrams: number | null } {
  const trade = (item?.metadata?.trade || {}) as ItemTrade;
  const code = typeof trade.commodityCode === 'string' ? trade.commodityCode.replace(/\s/g, '') : '';
  const mass = Number(trade.netMassGrams);
  return {
    commodityCode: /^\d{8}$/.test(code) ? code : null,
    netMassGrams: Number.isFinite(mass) && mass > 0 ? mass : null,
  };
}

export interface IntrastatRow {
  flow: IntrastatFlow;
  commodityCode: string;
  partnerCountry: string;
  valueCents: number;
  /** Total net mass in grams (quantity × the item's net mass per unit). */
  netMassGrams: number;
  quantity: number;
}

export interface IntrastatIncompleteLine {
  flow: IntrastatFlow;
  documentId: string;
  documentNumber: string;
  partnerCountry: string;
  itemId: string | null;
  itemName: string;
  problem: 'no-item' | 'no-commodity-code' | 'no-net-mass';
  valueCents: number;
}

export type IntrastatResult =
  | { status: 'refused'; problem: EuBooksProblem }
  | {
      status: 'ok';
      startDate: string;
      endDate: string;
      booksCountry: string;
      booksCurrency: string;
      rows: IntrastatRow[];
      /** Goods-to-be lines that could not be placed; not counted in the rows. */
      incomplete: IntrastatIncompleteLine[];
      /** Foreign-currency documents left off the report because they have no valid exchange rate. */
      missingExchangeRate: EuMissingExchangeRate[];
      totals: Record<IntrastatFlow, { valueCents: number; netMassGrams: number }>;
    };

export function buildIntrastat(input: {
  startDate: string;
  endDate: string;
  booksCountry: unknown;
  booksCurrency: string;
  invoices: EuSaleDocument[];
  bills: EuPurchaseDocument[];
  customers: EuReportParty[];
  vendors: EuReportParty[];
  items: EuReportItem[];
}): IntrastatResult {
  const problem = booksProblem(input.booksCountry);
  if (problem) return { status: 'refused', problem };
  const booksCountry = euCountry(input.booksCountry)!;
  const items = new Map(input.items.map(i => [i.id, i]));
  const rows = new Map<string, IntrastatRow>();
  const incomplete: IntrastatIncompleteLine[] = [];
  const missingExchangeRate: EuMissingExchangeRate[] = [];

  const take = (flow: IntrastatFlow, docType: 'invoice' | 'bill', doc: TaxableDocument & { number?: string }, partner: EuReportParty | undefined, lines: EuReportLine[]) => {
    const partnerCountry = partyCountry(partner);
    if (!partnerCountry || partnerCountry === booksCountry || lines.length === 0) return;
    if (!lines.some(l => items.get(l.itemId || '')?.itemType !== 'service')) return;
    if (!hasValidRate(doc, input.booksCurrency)) {
      missingExchangeRate.push({ documentType: docType, documentId: doc.id, documentNumber: doc.number || doc.id, currency: String(doc.currency || '').trim().toUpperCase(), amountCents: calculateDocumentNet(doc) });
      return;
    }
    const values = splitMinorUnits(netInBooks(doc, input.booksCurrency), lines.map(l => Number(l.amountCents) || 0));
    lines.forEach((line, i) => {
      const item = line.itemId ? items.get(line.itemId) : undefined;
      if (item?.itemType === 'service') return;
      const facts = itemTradeFacts(item);
      const quantity = Number(line.quantity) || 0;
      const fault = !item ? 'no-item' : !facts.commodityCode ? 'no-commodity-code' : !facts.netMassGrams ? 'no-net-mass' : null;
      if (fault) {
        incomplete.push({ flow, documentId: doc.id, documentNumber: doc.number || doc.id, partnerCountry, itemId: item?.id || line.itemId || null, itemName: item?.name || line.description || '', problem: fault, valueCents: values[i] });
        return;
      }
      const key = `${flow}|${facts.commodityCode}|${partnerCountry}`;
      const row = rows.get(key) || { flow, commodityCode: facts.commodityCode!, partnerCountry, valueCents: 0, netMassGrams: 0, quantity: 0 };
      row.valueCents += values[i];
      row.netMassGrams += Math.round(quantity * facts.netMassGrams! * 1000) / 1000;
      row.quantity += quantity;
      rows.set(key, row);
    });
  };

  const customers = new Map(input.customers.map(c => [c.id, c]));
  const vendors = new Map(input.vendors.map(v => [v.id, v]));
  for (const invoice of input.invoices) {
    if (inPeriod(invoice, COUNTED_SALES, input.startDate, input.endDate)) take('dispatch', 'invoice', invoice, customers.get(invoice.customerId), invoice.items || []);
  }
  for (const bill of input.bills) {
    if (inPeriod(bill, COUNTED_PURCHASES, input.startDate, input.endDate)) take('arrival', 'bill', bill, vendors.get(bill.vendorId), bill.splits || []);
  }

  const list = [...rows.values()]
    .filter(r => r.valueCents !== 0 || r.netMassGrams !== 0)
    .sort((a, b) => a.flow.localeCompare(b.flow) || a.commodityCode.localeCompare(b.commodityCode) || a.partnerCountry.localeCompare(b.partnerCountry));
  const totals: Record<IntrastatFlow, { valueCents: number; netMassGrams: number }> = {
    dispatch: { valueCents: 0, netMassGrams: 0 },
    arrival: { valueCents: 0, netMassGrams: 0 },
  };
  for (const r of list) {
    totals[r.flow].valueCents += r.valueCents;
    totals[r.flow].netMassGrams += r.netMassGrams;
  }
  return { status: 'ok', startDate: input.startDate, endDate: input.endDate, booksCountry, booksCurrency: input.booksCurrency, rows: list, incomplete, missingExchangeRate, totals };
}

// ---------------------------------------------------------------- CSV

export const EC_SALES_LIST_CSV_HEADERS = ['Country', 'VAT number', 'Kind', 'Amount', 'Currency'];

/**
 * One line per customer and kind (goods, triangular, services, not classified), amounts in major
 * units of the books' currency with the currency beside them. A plain layout, not an authority's
 * upload format.
 */
export function ecSalesListCsvRows(report: Extract<EcSalesListResult, { status: 'ok' }>): Array<Array<string | number>> {
  const kinds: Array<[keyof EcSalesListRow, string]> = [['goodsCents', 'goods'], ['triangularCents', 'triangular'], ['servicesCents', 'services'], ['unclassifiedCents', 'not classified']];
  return report.rows.flatMap(row => kinds
    .filter(([key]) => row[key] !== 0)
    .map(([key, kind]) => [row.country, row.vatNumber, kind, minorToMajor(row[key] as number, report.booksCurrency), report.booksCurrency]));
}

export const INTRASTAT_CSV_HEADERS = ['Flow', 'Commodity code', 'Partner country', 'Value', 'Currency', 'Net mass (kg)', 'Quantity'];

export function intrastatCsvRows(report: Extract<IntrastatResult, { status: 'ok' }>): Array<Array<string | number>> {
  return report.rows.map(row => [row.flow, row.commodityCode, row.partnerCountry, minorToMajor(row.valueCents, report.booksCurrency), report.booksCurrency, row.netMassGrams / 1000, row.quantity]);
}
