/**
 * Israel's periodic VAT report (PLAN IL-3; the online report / form 836 fields), for one VAT
 * registration: the period's sales and purchases from the same document figures as every return
 * (taxReturnDocs.ts → computeTaxReturn), split the way the Tax Authority asks:
 *  - taxable sales (excluding VAT) and the VAT on them;
 *  - zero-rated and exempt sales;
 *  - input VAT on fixed assets (ציוד) and on everything else (תשומות אחרות), reported separately;
 *  - the amount to pay, or to get back when negative.
 * Documents belong to the registration whose seller profile carries it (their first line's entity
 * label, else the books: PLAN §6). Read-only; amounts in the home currency, whole shekels on the form
 * are the screen's rounding. Pure.
 */
import { buildTaxReturn, type TaxableDocument } from '../taxReturnDocs';
import { COUNTED_PURCHASES, type TaxReturnBox } from '../taxCodes';
import { registrationKey, registrationsOn, resolveSellerProfile, type TaxProfiles } from './profile';

export interface IlVatDocument extends TaxableDocument {
  /** labels kept on the document itself (older records); the screens keep them on the first line */
  dimensions?: Record<string, string>;
  /** a bill whose lines are fixed assets (its input VAT is reported apart) */
  fixedAsset?: boolean;
}

export interface IlVatReturn {
  registration: string;
  startDate: string;
  endDate: string;
  taxableSalesCents: number;
  outputVatCents: number;
  zeroRatedSalesCents: number;
  exemptSalesCents: number;
  fixedAssetInputVatCents: number;
  otherInputVatCents: number;
  /** output − inputs; negative: a refund */
  toPayCents: number;
  documentCount: number;
}

/**
 * CON-4b review: the entity labels of a document as the invoice and bill screens save them — the first line's
 * (items[0] on invoices, splits[0] on bills); labels on the document itself only when its first line has none.
 */
export function documentEntityLabels(doc: { dimensions?: Record<string, string>; items?: unknown; splits?: unknown; sellerLabels?: Record<string, string> }): Record<string, string> | undefined {
  // a document narrowed to one label's lines keeps the seller of the whole document (src/lib/reportLabelScope.ts)
  if (doc.sellerLabels && Object.keys(doc.sellerLabels).length > 0) return doc.sellerLabels;
  const firstLine = (lines: unknown) => {
    const line: unknown = Array.isArray(lines) ? lines[0] : undefined;
    const labels = line && typeof line === 'object' ? (line as { dimensions?: unknown }).dimensions : undefined;
    // an empty label set is no label: the document's own labels then apply
    return labels && typeof labels === 'object' && Object.keys(labels).length > 0 ? labels as Record<string, string> : undefined;
  };
  const documentLabels = doc.dimensions && Object.keys(doc.dimensions).length > 0 ? doc.dimensions : undefined;
  return firstLine(doc.items) || firstLine(doc.splits) || documentLabels;
}

/**
 * Mixed bills (equipment and operating lines, `withEquipment`'s `mixed`) that one return really counts: the same
 * counted-purchase status, period and VAT registration the return uses. Their input VAT is reported under
 * "other"; the VAT screen and the printed pack both say so. A mixed bill from another period or dealer is not
 * this return's caveat.
 */
export function countedMixedBills(
  mixed: readonly unknown[],
  input: { profiles: TaxProfiles | null | undefined; order: string[]; registration: string; startDate: string; endDate: string },
): number {
  return mixed.filter(bill => {
    const doc = bill as IlVatDocument;
    const day = String(doc.date || doc.issueDate || '').slice(0, 10);
    return COUNTED_PURCHASES.has(String(doc.status))
      && day >= input.startDate && day <= input.endDate
      && belongsTo(doc, input.profiles, input.order, input.registration);
  }).length;
}

/** Whether a document belongs to this VAT registration (by its entity label, else the books). */
export function belongsTo(doc: IlVatDocument, profiles: TaxProfiles | null | undefined, order: string[], registration: string): boolean {
  const date = String(doc.date || doc.issueDate || '').slice(0, 10);
  const seller = resolveSellerProfile(profiles, documentEntityLabels(doc as IlVatDocument & { items?: unknown; splits?: unknown }), order);
  return registrationsOn(seller, 'vat', date || '9999-12-31').some(r => registrationKey(r) === registration);
}

export function israelVatReturn(input: {
  registration: string;
  profiles: TaxProfiles | null | undefined;
  order: string[];
  invoices: IlVatDocument[];
  bills: IlVatDocument[];
  creditNotes?: IlVatDocument[];
  vendorCredits?: IlVatDocument[];
  startDate: string;
  endDate: string;
  /** #928: the workspace (book) currency, so a yen or dinar document is converted with its own minor units */
  baseCurrency?: string;
}): IlVatReturn {
  return israelVatReturnWithBoxes(input).return;
}

/**
 * T-08: the same computation as `israelVatReturn`, plus the nine generic boxes `tax.file` keeps on the
 * server for this registration's return (buildTaxReturn over its documents), so a filed copy can be
 * compared box by box. The journey uses both; the return alone keeps its long-standing shape.
 */
export function israelVatReturnWithBoxes(input: Parameters<typeof israelVatReturn>[0]): { return: IlVatReturn; boxes: TaxReturnBox[] } {
  const mine = (docs: IlVatDocument[] | undefined) => (docs || []).filter(d => belongsTo(d, input.profiles, input.order, input.registration));
  const period = { startDate: input.startDate, endDate: input.endDate };
  const baseCurrency = input.baseCurrency;
  const claimable = () => true; // a VAT registration's own documents
  const all = buildTaxReturn({ ...period, baseCurrency, claimable, invoices: mine(input.invoices), bills: mine(input.bills), creditNotes: mine(input.creditNotes), vendorCredits: mine(input.vendorCredits) });
  const assets = buildTaxReturn({ ...period, baseCurrency, claimable, invoices: [], bills: mine(input.bills).filter(b => b.fixedAsset), vendorCredits: mine(input.vendorCredits).filter(b => b.fixedAsset) });
  const box = (r: typeof all, key: string) => r.boxes.find(b => b.key === key)?.cents ?? 0;
  const fixedAssetInputVatCents = box(assets, '4');
  const outputVatCents = box(all, '3');
  const inputVatCents = box(all, '4');
  return {
    return: {
      registration: input.registration,
      ...period,
      taxableSalesCents: all.sales.standard.netCents,
      outputVatCents,
      zeroRatedSalesCents: all.sales.zero_rated.netCents,
      exemptSalesCents: all.sales.exempt.netCents,
      fixedAssetInputVatCents,
      otherInputVatCents: inputVatCents - fixedAssetInputVatCents,
      toPayCents: outputVatCents - inputVatCents,
      documentCount: all.documentCount,
    },
    boxes: all.boxes,
  };
}
