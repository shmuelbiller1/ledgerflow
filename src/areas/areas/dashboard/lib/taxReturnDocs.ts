/**
 * Turns invoices, bills, credit notes and vendor credits into the tax return's inputs
 * (src/areas/tax/domain/taxCodes.ts computeTaxReturn), using the one money rule for net and tax
 * (documentMath.ts). Used by the Tax return screen and by the server when a return is filed.
 */
import { calculateDocumentNet, calculateDocumentTax } from './documentMath';
import type { DocumentTaxInput } from './documentMath';
import { minorUnitRate, roundConverted } from './currencyMinorUnits';
import { computeTaxReturn, COUNTED_PURCHASES, COUNTED_SALES } from '../areas/tax/domain/taxCodes';
import type { TaxReturn, TaxReturnDocument, TaxTreatment } from '../areas/tax/domain/taxCodes';
import { creditsOfSellers } from '../areas/tax/domain/tax/profile';

export interface TaxableDocument extends DocumentTaxInput {
  id: string;
  date?: string;
  issueDate?: string;
  status?: string;
  currency?: string;
  exchangeRate?: number;
  taxTreatment?: TaxTreatment;
  selfAssessedTaxCents?: number;
  /** The parts of the tax code as saved on the document ("GST 5%", "PST 7%"). */
  taxBreakdown?: Array<{ name: string; rate: number; taxCents: number }>;
  /** The invoice or bill a credit is for. */
  invoiceId?: string;
  billId?: string;
}

/** Whether a purchase's tax can be claimed back (src/lib/tax/purchaseTax.ts, bound to the books). */
export type TaxClaimable = (doc: TaxableDocument) => boolean;

/** A purchase as the return counts it: net and tax stay separate; tax that cannot be claimed back is marked as cost. */
const purchase = (claimable: TaxClaimable) => (doc: TaxableDocument): TaxReturnDocument => {
  const row = taxReturnDocument(doc);
  return claimable(doc) ? row : { ...row, taxTreatment: row.taxTreatment || (row.taxCents > 0 ? 'standard' : undefined), taxIsCost: true };
};

export function taxReturnDocument(doc: TaxableDocument): TaxReturnDocument {
  return {
    id: doc.id,
    date: doc.date || doc.issueDate,
    status: doc.status,
    currency: doc.currency,
    exchangeRate: doc.exchangeRate,
    taxTreatment: doc.taxTreatment,
    netCents: calculateDocumentNet(doc),
    taxCents: calculateDocumentTax(doc),
    selfAssessedCents: doc.selfAssessedTaxCents || 0,
  };
}

export function buildTaxReturn(input: {
  invoices: TaxableDocument[];
  bills: TaxableDocument[];
  creditNotes?: TaxableDocument[];
  vendorCredits?: TaxableDocument[];
  startDate: string;
  endDate: string;
  baseCurrency?: string;
  claimable: TaxClaimable;
}): TaxReturn {
  return computeTaxReturn({
    startDate: input.startDate,
    endDate: input.endDate,
    baseCurrency: input.baseCurrency,
    sales: input.invoices.map(taxReturnDocument),
    salesCredits: (input.creditNotes || []).map(taxReturnDocument),
    purchases: input.bills.map(purchase(input.claimable)),
    purchaseCredits: creditsOfSellers(input.vendorCredits, input.bills).map(purchase(input.claimable)),
  });
}

/** Box-by-box differences between a filed return and the same period recomputed now (T-07, T-08). */
export function returnChanges(filed: Pick<TaxReturn, 'boxes'>, now: Pick<TaxReturn, 'boxes'>): Array<{ key: string; label: string; filedCents: number; nowCents: number }> {
  return now.boxes
    .map(box => ({ key: box.key, label: box.label, filedCents: filed.boxes.find(b => b.key === box.key)?.cents ?? 0, nowCents: box.cents }))
    .filter(change => change.filedCents !== change.nowCents);
}

export interface TaxRateRow {
  name: string;
  rate: number;
  /** Net amount of the documents this tax was charged on (a two-part code counts it under both). */
  salesNetCents: number;
  salesTaxCents: number;
  purchasesNetCents: number;
  /** All tax charged on purchases, including tax that cannot be reclaimed and stays in the cost. */
  purchasesTaxCents: number;
  /** The part of purchasesTaxCents that is in the cost and does not lower the return (absent when zero). */
  purchasesTaxInCostCents?: number;
  /** Collected minus tax that can be reclaimed. */
  netTaxCents: number;
}

/** The parts of a document's tax. A credit records none itself: it takes back those of the invoice or bill it is for. */
export const taxPartsOf = <T extends Pick<TaxableDocument, 'taxBreakdown'>>(doc: T, credited: T | undefined) => (doc.taxBreakdown?.length ? doc.taxBreakdown : credited?.taxBreakdown) ?? [];

/** Splits `total` over `weights` in whole cents, largest remainder first, so the parts add up exactly. */
export function splitCents(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) return weights.map((_, i) => (i === 0 ? total : 0));
  const raw = weights.map(w => (total * w) / sum);
  const out = raw.map(r => Math.trunc(r));
  let rest = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, frac: Math.abs(r - Math.trunc(r)) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; rest !== 0 && k < order.length; k++, rest -= Math.sign(rest)) out[order[k].i] += Math.sign(rest);
  return out;
}

/**
 * Sales Tax Liability Summary (J-11): for each tax (part of a tax code, e.g. "GST 5%"), the tax
 * collected on sales and paid on purchases in the period, in the home currency; credit notes and
 * vendor credits reduce them. A document's tax (documentMath, the same figure as box 1 and box 4)
 * is split over its saved parts; taxed documents without saved parts are listed as "Tax" at their
 * effective rate. A credit note reduces the taxes of its invoice, not a "Tax" of its own.
 */
export function taxByRate(input: {
  invoices: TaxableDocument[];
  bills: TaxableDocument[];
  creditNotes?: TaxableDocument[];
  vendorCredits?: TaxableDocument[];
  startDate: string;
  endDate: string;
  baseCurrency: string;
  claimable: TaxClaimable;
}): TaxRateRow[] {
  const baseCurrency = String(input.baseCurrency || '').trim();
  if (!baseCurrency) throw new Error('taxByRate needs the books\' base currency');
  const rows = new Map<string, TaxRateRow>();
  const toBase = (cents: number, rate?: number, currency?: string) => {
    const r = rate && rate > 0 ? rate : 1;
    return roundConverted(cents * (currency ? minorUnitRate(r, currency, baseCurrency) : r));
  };
  const credited = { sales: new Map(input.invoices.map(d => [d.id, d])), purchases: new Map(input.bills.map(d => [d.id, d])) };
  const add = (docs: TaxableDocument[] | undefined, counted: Set<string>, sign: 1 | -1, side: 'sales' | 'purchases') => {
    for (const doc of docs || []) {
      const day = String(doc.date || doc.issueDate || '').slice(0, 10);
      if (!counted.has(String(doc.status)) || day < input.startDate || day > input.endDate) continue;
      const tax = calculateDocumentTax(doc);
      if (tax === 0) continue;
      const inCost = side === 'purchases' && !input.claimable(doc);
      const net = calculateDocumentNet(doc);
      const saved = taxPartsOf(doc, sign < 0 ? credited[side].get(String(side === 'sales' ? doc.invoiceId : doc.billId)) : undefined);
      const parts = saved.length > 0
        ? saved
        : [{ name: 'Tax', rate: net ? Math.round((tax / net) * 10000) / 100 : 0, taxCents: tax }];
      // put in the books' currency first and shared out after, or the parts are a cent off the return
      const shares = splitCents(toBase(tax, doc.exchangeRate, doc.currency), parts.map(p => Math.abs(p.taxCents || 0)));
      parts.forEach((part, i) => {
        const key = `${part.name}|${part.rate}`;
        const row = rows.get(key) || { name: part.name, rate: part.rate, salesNetCents: 0, salesTaxCents: 0, purchasesNetCents: 0, purchasesTaxCents: 0, purchasesTaxInCostCents: 0, netTaxCents: 0 };
        row[`${side}NetCents`] += sign * toBase(net, doc.exchangeRate, doc.currency);
        row[`${side}TaxCents`] += sign * shares[i];
        if (inCost) row.purchasesTaxInCostCents = (row.purchasesTaxInCostCents || 0) + sign * shares[i];
        rows.set(key, row);
      });
    }
  };
  add(input.invoices, COUNTED_SALES, 1, 'sales');
  add(input.creditNotes, COUNTED_SALES, -1, 'sales');
  add(input.bills, COUNTED_PURCHASES, 1, 'purchases');
  add(creditsOfSellers(input.vendorCredits, input.bills), COUNTED_PURCHASES, -1, 'purchases');
  return [...rows.values()]
    .map(({ purchasesTaxInCostCents = 0, ...row }) => ({
      ...row,
      ...(purchasesTaxInCostCents ? { purchasesTaxInCostCents } : {}),
      netTaxCents: row.salesTaxCents - (row.purchasesTaxCents - purchasesTaxInCostCents),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.rate - b.rate);
}
