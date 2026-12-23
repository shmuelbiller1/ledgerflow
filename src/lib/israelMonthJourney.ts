/**
 * A-152 (P2-3): the Israeli month journey — one read-only path from an invoice that needs an
 * allocation number, through the periodic VAT report (form 836 figures) and the historical PCN874
 * draft, to closing the month.
 *
 * Every money figure is computed by the library the target screen already uses, so the journey
 * cannot disagree with it:
 * - the VAT return: `israelVatReturn` (`src/lib/tax/ilVatReturn.ts`), which itself reads
 *   `buildTaxReturn` (the same `computeTaxReturn` as the Tax return screen);
 * - the allocation number: `needsAllocationNumber` / `allocationNumberProblem`
 *   (`src/lib/tax/ilAllocation.ts`), with the threshold in force on the invoice date;
 * - the PCN874 rows: `buildPcn874FixtureDraft` (`src/lib/tax/pcn874Draft.ts`), the historical
 *   Appendix A layout. It is explicitly **not filing-ready**: the layout dates to 2010, and current
 *   validation, document classification, allocation-number rules and Tax Authority acceptance must
 *   be verified independently. This file says so on every draft it builds.
 * - the month's close state: `monthCloseState` from the workspace's own locks.
 *
 * What this is: a checklist of what the recorded data shows for one month, and which screen does
 * the work. What it is not: a filing, a payment, a posting, a close, or a conclusion that a return
 * is owed. The recorded filing frequency on the registration is the workspace's own statement; the
 * Tax Authority assigns the frequency. Read-only; money is whole cents of the workspace currency.
 */
import { calculateDocumentNet, calculateDocumentTax } from './documentMath';
import { monthEnd, type MonthCloseState } from './periodLock';
import { COUNTED_PURCHASES, COUNTED_SALES } from './taxCodes';
import { allocationNumberProblem, allocationOpenQuestion, allocationThresholdCents, assessAllocationNumber, type AllocationStatus } from './tax/ilAllocation';
import { belongsTo, israelVatReturnWithBoxes, type IlVatDocument, type IlVatReturn } from './tax/ilVatReturn';
import { filedRegistrationChanges, type FiledReturnChange } from './tax/filedReturns';
import {
  buildPcn874FixtureDraft, type Pcn874DraftOutput, type Pcn874FixtureDocument,
} from './tax/pcn874Draft';
import { registrationKey, registrationsOn, type TaxProfiles } from './tax/profile';
import { ilVatReportPeriod, type IlVatReportPeriod } from './tax/ilVatFilingFrequency';
import { withEquipment } from './tax/ilVatEquipment';
import type { ChartAccount } from '../types';
import { csvMoneyForCurrency } from './csvExport';
import { formatMoneyCode } from './moneyFormat';
import { taxWords } from '../locales/areas/tax-words';
import { taxShared } from '../locales/areas/tax-shared';

/** A document as the screens hold it: the VAT fields, its own number, currency and party. */
export interface IlJourneyDocument extends IlVatDocument {
  number?: string;
  currency?: string;
  customerId?: string;
  vendorId?: string;
  metadata?: { ilAllocationNumber?: string; fixedAsset?: boolean; [key: string]: unknown } | null;
  /** a bill whose lines are fixed assets: its input VAT is reported apart */
  fixedAsset?: boolean;
}

export interface IlJourneyParty {
  id: string;
  name?: string;
  metadata?: unknown;
}

export type IlMonthStepId = 'registration' | 'allocation' | 'vat-report' | 'pcn874' | 'close';
export type IlMonthStepStatus = 'done' | 'attention' | 'not-applicable';

/** A figure on the journey: money in whole cents, or a count of things. */
export interface IlMonthFigure {
  label: string;
  cents?: number;
  count?: number;
  note?: string;
}

/** One VAT registration's return for the month, as the return screen computes it. */
export interface IlMonthReturn extends IlVatReturn {
  /** the registration this return belongs to (a permit in force on the month's last day) */
  from: string;
  /** the frequency the registration itself records, when it states one */
  filing?: string;
  /** the planning due date (the 15th of the month after the report period) when the registration states its frequency */
  dueDate?: string;
  /** CON-4: the report period's first and last months (two months for a bimonthly registration) */
  startMonth: string;
  endMonth: string;
  /** the caller recorded a return for exactly this period */
  filed: boolean;
  /** CON-4: the period runs past this month (the first month of a bimonthly pair): not yet due, not owed to close the month */
  pending: boolean;
  /** a return for exactly these dates is recorded for the workspace (with several registrations, not attributable) */
  recordedForDates: boolean;
  /**
   * T-08: box-by-box differences between the filed copy for exactly this registration and period and
   * the same boxes recomputed now; [] when nothing changed. Absent when no filed copy with figures
   * exists for this registration, or the caller said its document data is partial.
   */
  changes?: FiledReturnChange[];
}

/** An invoice that needs an allocation number, and what is wrong with the one recorded. */
export interface IlAllocationCase {
  invoiceId: string;
  number?: string;
  customerName?: string;
  date: string;
  netCents: number;
  thresholdCents: number;
  /** AR-02/03: `required`, or a case whose answer is open (a missing fact, or a mixed-tax invoice to review) */
  status: Exclude<AllocationStatus, 'not-required'>;
  recorded?: string;
  problem: string | null;
}

export interface IlMonthStep {
  id: IlMonthStepId;
  title: string;
  what: string;
  screen: string;
  tab: string;
  screenLabel: string;
  status: IlMonthStepStatus;
  detail: string;
  figures: IlMonthFigure[];
  returns: IlMonthReturn[];
  allocation: IlAllocationCase[];
}

export interface IsraelMonth {
  month: string;
  startDate: string;
  endDate: string;
  year: number;
  steps: IlMonthStep[];
  done: number;
  attention: number;
  /** no step needs attention: the month's recorded work is complete here */
  readyToClose: boolean;
  nextStep?: IlMonthStepId;
  problems: string[];
  /** CON-4: the period the PCN874 step covers (the first registration's report period, else the month) */
  pcn874Period: { startMonth: string; endMonth: string };
}

export interface IsraelMonthInput {
  /** '2026-09' */
  month: string;
  /** today, YYYY-MM-DD: used only to say whether a due date has passed */
  today: string;
  /** the workspace currency label; every figure is whole cents of it */
  currency?: string;
  profiles?: TaxProfiles | null;
  /** label order for the seller profile, the World/Entity dimension first (as on the invoice screens) */
  order?: string[];
  invoices?: IlJourneyDocument[];
  bills?: IlJourneyDocument[];
  creditNotes?: IlJourneyDocument[];
  vendorCredits?: IlJourneyDocument[];
  customers?: IlJourneyParty[];
  vendors?: IlJourneyParty[];
  /** ISS-160: the chart of accounts, so saved bills on fixed-asset accounts are reported as equipment (ilVatEquipment.ts) */
  accounts?: ChartAccount[];
  /** the close state of the month; a month not listed is open */
  periods?: Array<{ month: string; state: MonthCloseState }>;
  /**
   * returns the server keeps for this workspace: a return for exactly this period counts as filed.
   * `boxes` is the copy the server kept at filing (T-08 compares it with the boxes recomputed now).
   */
  filedPeriods?: Array<{ startDate: string; endDate: string; /** CON-4b: the registration a return was filed for ('vat:IL:…'); absent: the whole workspace */ registration?: string; boxes?: Array<{ key: string; label: string; cents: number }> }>;
  /**
   * T-08: the caller's document data is truncated or failed for this run, so nothing is compared with
   * the filed copy (a phantom difference from a missing document would be worse than no comparison).
   */
  partial?: boolean;
}

const MONTH_TEXT = /^(\d{4})-(0[1-9]|1[0-2])$/;
const pad = (n: number) => String(n).padStart(2, '0');

/** '2026-09' → its first and last dates, or undefined when the text is not a month. */
export function israelMonthOf(text: string): { month: string; startDate: string; endDate: string; year: number } | undefined {
  const found = MONTH_TEXT.exec(String(text || '').trim());
  if (!found) return undefined;
  const year = Number(found[1]);
  if (year < 2000 || year > 2099) return undefined;
  const month = `${found[1]}-${found[2]}`;
  return { month, startDate: `${month}-01`, endDate: monthEnd(month), year };
}

/** What is wrong with a month or a date written by hand, or null. */
export function israelMonthProblem(month: string, today = ''): string | null {
  if (!israelMonthOf(month)) return taxWords.t('israelMonthJourney.monthWrittenAs202609');
  if (today && !/^\d{4}-\d{2}-\d{2}$/.test(today)) return taxWords.t('israelMonthJourney.todayYyyyMmDdDate');
  return null;
}

/** The planning due date of a monthly report: the 15th of the month after the month. */
export function ilMonthlyDueDate(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01-15` : `${y}-${pad(m + 1)}-15`;
}

const inMonth = (date: string | undefined, month: string) => String(date || '').slice(0, 7) === month;
/** CON-4: a date in the report period from `month` through `endMonth` (one month when it is omitted) */
const inPeriod = (date: string | undefined, month: string, endMonth?: string) => {
  const of = String(date || '').slice(0, 7);
  return of >= month && of <= (endMonth || month) && /^\d{4}-\d{2}$/.test(of);
};
// The journey is a tax form's own work, so its figures are shekels: PCN874 and Form 836 take whole
// NIS, and an ILS book's minor units are agorot. `currency-fixed: ILS` — this is not a USD fallback.
const money = (cents: number, currency: string) => formatMoneyCode(cents, currency);

export interface IlVatRegistrationSummary {
  registration: string;
  number: string;
  from: string;
  filing?: string;
}

/** The Israeli VAT registrations in force on the month's last day, one per registration. */
export function ilVatRegistrations(profiles: TaxProfiles | null | undefined, endDate: string): IlVatRegistrationSummary[] {
  const out: IlVatRegistrationSummary[] = [];
  const seen = new Set<string>();
  const all: Array<[string, NonNullable<TaxProfiles['books']>]> = [
    ...(profiles?.books ? [['books', profiles.books] as [string, NonNullable<TaxProfiles['books']>]] : []),
    ...Object.entries(profiles?.labels || {}).map(([key, profile]) => [key, profile] as [string, NonNullable<TaxProfiles['books']>]),
  ];
  for (const [from, profile] of all) {
    for (const registration of registrationsOn(profile, 'vat', endDate)) {
      if (registration.place?.country !== 'IL') continue;
      const key = registrationKey(registration);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        registration: key, number: registration.number, from,
        ...(registration.filing ? { filing: registration.filing } : {}),
      });
    }
  }
  return out.sort((a, b) => a.number.localeCompare(b.number));
}

const partyOf = (list: IlJourneyParty[] | undefined, id: string | undefined) => (list || []).find(p => p.id === id);
/** The buyer's VAT number, recorded on the customer's own metadata (AllocationNumberField). */
const vatNumberOf = (party: IlJourneyParty | undefined): string | undefined => {
  const meta = (party?.metadata || {}) as { vatNumber?: unknown; taxId?: unknown };
  const value = typeof meta.vatNumber === 'string' ? meta.vatNumber : typeof meta.taxId === 'string' ? meta.taxId : '';
  return value.trim() || undefined;
};

/** Every invoice in the month that needs an allocation number, with what is recorded on it. */
export function ilAllocationCases(input: {
  invoices?: IlJourneyDocument[];
  customers?: IlJourneyParty[];
  month: string;
  currency?: string;
}): IlAllocationCase[] {
  const currency = input.currency || 'ILS';
  const cases: IlAllocationCase[] = [];
  for (const invoice of input.invoices || []) {
    if (!COUNTED_SALES.has(String(invoice.status)) || !inMonth(invoice.date || invoice.issueDate, input.month)) continue;
    const date = String(invoice.date || invoice.issueDate || '').slice(0, 10);
    const netCents = calculateDocumentNet(invoice);
    const taxCents = calculateDocumentTax(invoice);
    const customer = partyOf(input.customers, invoice.customerId);
    const buyerVatNumber = vatNumberOf(customer);
    const assessment = assessAllocationNumber({
      date, netCents, taxCents, currency: invoice.currency || currency,
      exchangeRate: invoice.exchangeRate, buyerVatNumber,
    });
    if (assessment.status === 'not-required') continue;
    const recorded = typeof invoice.metadata?.ilAllocationNumber === 'string' ? invoice.metadata.ilAllocationNumber.trim() : '';
    if (assessment.status !== 'required' && recorded && !allocationNumberProblem(recorded)) continue;
    cases.push({
      invoiceId: invoice.id,
      ...(invoice.number ? { number: invoice.number } : {}),
      ...(customer?.name ? { customerName: customer.name } : {}),
      date,
      netCents,
      thresholdCents: allocationThresholdCents(date) || 0,
      status: assessment.status,
      ...(recorded ? { recorded } : {}),
      problem: recorded ? allocationNumberProblem(recorded) : (allocationOpenQuestion(assessment) || taxWords.t('israelMonthJourney.noAllocationNumberRecordedWithout')),
    });
  }
  return cases.sort((a, b) => a.date.localeCompare(b.date) || a.invoiceId.localeCompare(b.invoiceId));
}

// ---------------------------------------------------------------------------------------------
// PCN874 (historical Appendix A draft)
// ---------------------------------------------------------------------------------------------

export interface IlPcn874Unmapped {
  documentId: string;
  kind: 'invoice' | 'credit-note' | 'bill' | 'vendor-credit';
  number?: string;
  reason: string;
}

export interface IlPcn874Totals {
  taxableSalesNis: number;
  outputVatNis: number;
  zeroRatedSalesNis: number;
  inputOtherNis: number;
  inputEquipmentNis: number;
}

export interface IlPcn874Mapping {
  rows: Pcn874FixtureDocument[];
  unmapped: IlPcn874Unmapped[];
  totals: IlPcn874Totals;
  /** exempt, reverse-charge and out-of-scope documents: named so they are never silently dropped */
  notRepresented: number;
}

export interface IlPcn874Comparison {
  label: string;
  /** the draft's own whole-shekel figure */
  draftNis: number;
  /** the VAT report's figure, rounded to whole shekels for the comparison */
  returnNis: number;
  differenceNis: number;
}

export interface IlPcn874Preview extends IlPcn874Mapping {
  dealerId?: string;
  /** the fixed-width text, only when the dealer number is 9 digits and every document maps */
  draft?: Pcn874DraftOutput;
  /** why no draft text was built */
  problem?: string;
  /** the draft's totals beside the VAT report's, to show a difference rather than hide it */
  comparison: IlPcn874Comparison[];
  /** CON-4: the report period the draft covers (the same month twice for a monthly report) */
  startMonth: string;
  endMonth: string;
}

const asFixedAsset = (doc: IlJourneyDocument) => doc.fixedAsset === true || doc.metadata?.fixedAsset === true;

export interface IlPcn874Input {
  month: string;
  /** CON-4: the last month of a bimonthly report period that starts at `month` */
  endMonth?: string;
  /** CON-4: only the documents of this VAT registration (the same ownership the VAT report uses) */
  registration?: string;
  profiles?: TaxProfiles | null;
  order?: string[];
  invoices?: IlJourneyDocument[];
  creditNotes?: IlJourneyDocument[];
  bills?: IlJourneyDocument[];
  vendorCredits?: IlJourneyDocument[];
  customers?: IlJourneyParty[];
  vendors?: IlJourneyParty[];
  /** the workspace currency, used when a document does not state one */
  currency?: string;
  /** ISS-160 / W7-GOLD: the chart, so a saved bill on a fixed-asset account is an equipment row (R), as in the VAT report */
  accounts?: ChartAccount[];
}

/**
 * The month's documents as the historical PCN874 transaction rows, and every document that cannot
 * be written as one (with the reason) instead of a guessed row. Whole shekels are the document's
 * own amounts rounded; only documents in shekels are written, because the layout takes whole NIS
 * from the source of record and no rate is invented here.
 */
export function ilPcn874Rows(given: IlPcn874Input): IlPcn874Mapping {
  // the bills classified the way the VAT report classifies them (ilVatEquipment.ts), so the two never disagree
  const equipment = given.accounts ? withEquipment(given.bills || [], given.vendorCredits || [], given.accounts) : null;
  const input: IlPcn874Input = equipment ? { ...given, bills: equipment.bills, vendorCredits: equipment.vendorCredits } : given;
  const currency = input.currency || 'ILS';
  const rows: Pcn874FixtureDocument[] = [];
  const unmapped: IlPcn874Unmapped[] = [];
  let notRepresented = 0;

  const add = (
    kind: IlPcn874Unmapped['kind'],
    doc: IlJourneyDocument,
    side: 'sale' | 'purchase',
    sign: '+' | '-',
  ) => {
    const party = partyOf(side === 'sale' ? input.customers : input.vendors, side === 'sale' ? doc.customerId : doc.vendorId);
    const fail = (reason: string) => unmapped.push({
      documentId: doc.id, kind, ...(doc.number ? { number: doc.number } : {}), reason,
    });
    const treatment = String(doc.taxTreatment || 'standard');
    const allowed = side === 'sale' ? ['standard', 'zero_rated'] : ['standard'];
    if (!allowed.includes(treatment)) {
      if (['exempt', 'reverse_charge', 'out_of_scope', 'zero_rated'].includes(treatment)) notRepresented++;
      fail(`Tax treatment “${treatment}” has no row in this historical layout.`);
      return;
    }
    if (!party) { fail(side === 'sale' ? 'The customer record is not loaded, so its tax ID is unknown.' : 'The vendor record is not loaded, so its tax ID is unknown.'); return; }
    const rawId = vatNumberOf(party)?.replace(/\D/g, '') || '';
    if (!rawId) { fail(`${party.name || 'The contact'} has no VAT/dealer number recorded.`); return; }
    if (rawId.length > 9) { fail(`The contact's tax ID has ${rawId.length} digits; the layout takes at most 9.`); return; }
    const number = String(doc.number || '').trim();
    if (!/^\d{1,9}$/.test(number)) { fail('The document number is not 1–9 digits, and the layout has only a numeric reference.'); return; }
    const docCurrency = doc.currency || currency;
    if (docCurrency !== 'ILS') { fail(`The document is in ${docCurrency}; the draft takes whole shekels from the ILS record.`); return; }
    // currency-fixed: ILS (the PCN874 row is whole shekels; the doc is already required to be ILS)
    const baseNis = Math.round(calculateDocumentNet(doc) / 100); // currency-fixed: ILS (whole shekels)
    const vatNis = Math.round(calculateDocumentTax(doc) / 100); // currency-fixed: ILS (whole shekels)
    const category = side === 'sale'
      ? (treatment === 'zero_rated' ? 'zero-sale' as const : 'taxable-sale' as const)
      : (asFixedAsset(doc) ? 'input-equipment' as const : 'input-other' as const);
    const allocation = typeof doc.metadata?.ilAllocationNumber === 'string' ? doc.metadata.ilAllocationNumber.trim() : '';
    if (allocation && allocationNumberProblem(allocation)) {
      fail('The allocation number recorded is not 9 digits, so the row would not be valid.');
      return;
    }
    rows.push({
      entryType: side === 'sale' ? (category === 'zero-sale' ? 'L' : 'S') : (category === 'input-equipment' ? 'R' : 'T'),
      category,
      counterpartyId: rawId,
      invoiceDate: String(doc.date || doc.issueDate || '').slice(0, 10),
      referenceGroup: '',
      referenceNumber: number,
      vatNis,
      baseNis,
      sign,
      ...(allocation ? { allocationNumber: allocation } : {}),
    });
  };

  // CON-4: a dealer's draft holds only its own registration's documents
  const mine = (docs: IlJourneyDocument[] | undefined) => (docs || []).filter(doc =>
    !input.registration || belongsTo(doc, input.profiles, input.order || [], input.registration));
  for (const doc of mine(input.invoices)) {
    if (COUNTED_SALES.has(String(doc.status)) && inPeriod(doc.date || doc.issueDate, input.month, input.endMonth)) add('invoice', doc, 'sale', '+');
  }
  for (const doc of mine(input.creditNotes)) {
    if (COUNTED_SALES.has(String(doc.status)) && inPeriod(doc.date || doc.issueDate, input.month, input.endMonth)) add('credit-note', doc, 'sale', '-');
  }
  for (const doc of mine(input.bills)) {
    if (COUNTED_PURCHASES.has(String(doc.status)) && inPeriod(doc.date || doc.issueDate, input.month, input.endMonth)) add('bill', doc, 'purchase', '+');
  }
  for (const doc of mine(input.vendorCredits)) {
    if (COUNTED_PURCHASES.has(String(doc.status)) && inPeriod(doc.date || doc.issueDate, input.month, input.endMonth)) add('vendor-credit', doc, 'purchase', '-');
  }

  const totals = rows.reduce((sum, row) => {
    const base = row.sign === '-' ? -row.baseNis : row.baseNis;
    const vat = row.sign === '-' ? -row.vatNis : row.vatNis;
    if (row.category === 'taxable-sale') { sum.taxableSalesNis += base; sum.outputVatNis += vat; }
    else if (row.category === 'zero-sale') { sum.zeroRatedSalesNis += base; }
    else if (row.category === 'input-equipment') { sum.inputEquipmentNis += vat; }
    else { sum.inputOtherNis += vat; }
    return sum;
  }, { taxableSalesNis: 0, outputVatNis: 0, zeroRatedSalesNis: 0, inputOtherNis: 0, inputEquipmentNis: 0 } as IlPcn874Totals);

  return { rows, unmapped, totals, notRepresented };
}

/**
 * The month's PCN874 preview: the historical draft text when a 9-digit dealer number is given and
 * every document maps, plus the draft's totals beside the VAT report's, so a rounding difference
 * is shown instead of hidden. It is never filing-ready (see the module comment).
 */
export function ilPcn874Preview(input: IlPcn874Input & {
  dealerId?: string;
  generatedOn: string;
  /** #235 review: the typed dealer number matches none of the workspace's registrations — no draft is built */
  dealerUnknown?: boolean;
  /** the selected dealer's report period runs past the month (a bimonthly pair's first month): its last month */
  pendingUntil?: string;
  /** the month's VAT returns, to compare the draft with the report the screen shows */
  returns?: Array<{ taxableSalesCents: number; outputVatCents: number; zeroRatedSalesCents: number; fixedAssetInputVatCents: number; otherInputVatCents: number }>;
}): IlPcn874Preview {
  const dealerId = String(input.dealerId || '').replace(/\D/g, '');
  // #244 review: an unknown dealer or a period not yet ended gets no rows, no comparison and no draft — never another
  // dealer's documents or a two-month draft before the second month is over
  const refusal = dealerId.length === 9 && input.dealerUnknown
    ? taxWords.t('israelMonthJourney.dealerNumberNotOneWorkspaces', { dealerId })
    : input.pendingUntil
      ? taxWords.t('israelMonthJourney.dealerReportsDraftBuiltAfter', { month: input.month, pendingUntil: input.pendingUntil })
      : undefined;
  if (refusal) {
    return { rows: [], unmapped: [], totals: { taxableSalesNis: 0, outputVatNis: 0, zeroRatedSalesNis: 0, inputOtherNis: 0, inputEquipmentNis: 0 }, notRepresented: 0, ...(dealerId.length === 9 ? { dealerId } : {}), problem: refusal, comparison: [], startMonth: input.month, endMonth: input.endMonth || input.month };
  }
  const mapping = ilPcn874Rows(input);
  const problems: string[] = [];
  if (dealerId.length !== 9) problems.push('A 9-digit dealer number is needed for the historical PCN874 draft.');
  if (mapping.unmapped.length) problems.push(`${mapping.unmapped.length} document(s) cannot be written in this layout; they are listed with the reason.`);
  let draft: Pcn874DraftOutput | undefined;
  if (!problems.length) {
    try {
      draft = buildPcn874FixtureDraft({ dealerId, month: input.month, ...(input.endMonth && input.endMonth !== input.month ? { endMonth: input.endMonth } : {}), generatedOn: input.generatedOn, documents: mapping.rows });
    } catch (err) {
      problems.push(err instanceof Error ? err.message : 'The draft could not be built.');
    }
  }
  const returnTotals = (input.returns || []).reduce((sum, r) => ({
    // currency-fixed: ILS (PCN874 takes whole shekels, so agorot round to the nearest one)
    taxableSalesNis: sum.taxableSalesNis + Math.round(r.taxableSalesCents / 100), // currency-fixed: ILS (whole shekels)
    outputVatNis: sum.outputVatNis + Math.round(r.outputVatCents / 100), // currency-fixed: ILS (whole shekels)
    zeroRatedSalesNis: sum.zeroRatedSalesNis + Math.round(r.zeroRatedSalesCents / 100), // currency-fixed: ILS (whole shekels)
    inputOtherNis: sum.inputOtherNis + Math.round(r.otherInputVatCents / 100), // currency-fixed: ILS (whole shekels)
    inputEquipmentNis: sum.inputEquipmentNis + Math.round(r.fixedAssetInputVatCents / 100), // currency-fixed: ILS (whole shekels)
  }), { taxableSalesNis: 0, outputVatNis: 0, zeroRatedSalesNis: 0, inputOtherNis: 0, inputEquipmentNis: 0 } as IlPcn874Totals);
  const labelled: Array<[string, keyof IlPcn874Totals]> = [
    [taxWords.t('israelMonthJourney.taxableSales'), 'taxableSalesNis'],
    [taxWords.t('israelMonthJourney.vatSales'), 'outputVatNis'],
    [taxShared.t('israelMonthJourney.zeroRatedSales'), 'zeroRatedSalesNis'],
    [taxWords.t('israelMonthJourney.inputVatOther'), 'inputOtherNis'],
    [taxWords.t('israelMonthJourney.inputVatEquipment'), 'inputEquipmentNis'],
  ];
  const comparison = (input.returns || []).length
    ? labelled.map(([label, key]) => ({
      label,
      draftNis: mapping.totals[key],
      returnNis: returnTotals[key],
      differenceNis: mapping.totals[key] - returnTotals[key],
    }))
    : [];
  return {
    ...mapping,
    ...(dealerId.length === 9 ? { dealerId } : {}),
    ...(draft ? { draft } : {}),
    ...(problems.length ? { problem: problems.join(' ') } : {}),
    comparison,
    startMonth: input.month,
    endMonth: input.endMonth || input.month,
  };
}

// ---------------------------------------------------------------------------------------------
// The journey
// ---------------------------------------------------------------------------------------------

export function israelMonthJourney(given: IsraelMonthInput): IsraelMonth {
  const currency = given.currency || 'ILS';
  const period = israelMonthOf(given.month);
  const problems: string[] = [];
  const monthProblem = israelMonthProblem(given.month, given.today);
  if (monthProblem) problems.push(monthProblem);
  // ISS-160: equipment input VAT from the saved bills' accounts; a bill mixing equipment and other purchases is named
  const equipment = given.accounts ? withEquipment(given.bills || [], given.vendorCredits || [], given.accounts) : null;
  const input: IsraelMonthInput = equipment ? { ...given, bills: equipment.bills, vendorCredits: equipment.vendorCredits } : given;
  for (const bill of equipment?.mixed || []) {
    const day = String(bill.date || bill.issueDate || '').slice(0, 10);
    if (period && day >= period.startDate && day <= period.endDate) {
      problems.push(`Bill ${bill.number || bill.id} (${day}) has both equipment and other purchases: its input VAT is reported as other input VAT. To report the equipment part on its own line, split it into two bills.`);
    }
  }
  const month = period?.month || String(input.month || '');
  const startDate = period?.startDate || '';
  const endDate = period?.endDate || '';
  const today = /^\d{4}-\d{2}-\d{2}$/.test(input.today) ? input.today : '';

  const registrations = period ? ilVatRegistrations(input.profiles, endDate) : [];
  // CON-4: each registration reports over its own period — the month, or the two months a bimonthly file reports together
  const reportPeriodOf = (filing?: string): IlVatReportPeriod | undefined =>
    filing === 'bimonthly' || filing === 'monthly' ? ilVatReportPeriod(month, filing) : undefined;
  const returns: IlMonthReturn[] = period
    ? registrations.map(registration => {
      let own = reportPeriodOf(registration.filing);
      // a two-month report needs the registration in force for both months; otherwise the month is shown alone
      if (own && own.startMonth !== own.endMonth) {
        const whole = [own.startDate, own.endDate].every(day => ilVatRegistrations(input.profiles, day).some(r => r.registration === registration.registration && r.filing === registration.filing));
        if (!whole) {
          problems.push(`Registration ${registration.number} is not recorded as ${registration.filing} for the whole ${own.startMonth} to ${own.endMonth} period (it starts, ends or changes frequency inside it), so ${month} is shown alone. Check the registration dates in Settings → Tax profiles.`);
          own = ilVatReportPeriod(month, 'monthly');
        }
      }
      const from = own?.startDate || startDate;
      const to = own?.endDate || endDate;
      const { return: figures, boxes } = israelVatReturnWithBoxes({
        registration: registration.registration,
        profiles: input.profiles,
        order: input.order || [],
        invoices: input.invoices || [],
        bills: input.bills || [],
        creditNotes: input.creditNotes || [],
        vendorCredits: input.vendorCredits || [],
        startDate: from, endDate: to,
        baseCurrency: input.currency,
      });
      // T-08: only an exact copy filed for THIS registration can be compared box by box; a partial run claims nothing
      const filedCopy = input.partial ? undefined : (input.filedPeriods || []).find(r =>
        r.registration === registration.registration && r.startDate === from && r.endDate === to
        && Array.isArray(r.boxes) && r.boxes.length > 0);
      const changes = filedCopy
        ? filedRegistrationChanges([filedCopy], from, to, registration.registration, boxes)
        : null;
      return {
        ...figures,
        from: registration.from,
        ...(registration.filing ? { filing: registration.filing } : {}),
        ...(own ? { dueDate: own.dueDate } : {}),
        startMonth: own?.startMonth || month,
        endMonth: own?.endMonth || month,
        // CON-4b: a return filed for this registration counts; one filed for the whole workspace (no registration) can be
        // told whose it is only when there is one registration
        filed: (input.filedPeriods || []).some(r => r.startDate === from && r.endDate === to
          && (r.registration ? r.registration === registration.registration : registrations.length === 1)),
        recordedForDates: (input.filedPeriods || []).some(r => r.startDate === from && r.endDate === to && !r.registration),
        ...(changes ? { changes } : {}),
        pending: (own?.endMonth || month) > month,
      };
    })
    : [];
  const pcn874Period = { startMonth: returns[0]?.startMonth || month, endMonth: returns[0]?.endMonth || month };

  const allocation = period
    ? ilAllocationCases({ invoices: input.invoices, customers: input.customers, month, currency })
    : [];
  const allocationMissing = allocation.filter(c => c.problem);
  // #235 review: every registration's own draft counts (a dealer whose documents cannot be written is not hidden behind
  // the first one), and a two-month draft that is not due yet does not block closing its first month
  const docs = { invoices: input.invoices, creditNotes: input.creditNotes, bills: input.bills, vendorCredits: input.vendorCredits, customers: input.customers, vendors: input.vendors, currency };
  const perRegistration = period
    ? (returns.length ? returns : [undefined]).map(r => ({
      pending: Boolean(r?.pending),
      mapping: ilPcn874Rows({
        month: r?.startMonth || month, endMonth: r?.endMonth || month,
        ...(r ? { registration: r.registration, profiles: input.profiles, order: input.order || [] } : {}),
        ...docs,
      }),
    }))
    : [{ pending: false, mapping: ilPcn874Rows({ month }) }];
  const dueMappings = perRegistration.filter(m => !m.pending).map(m => m.mapping);
  const mapping = {
    rows: dueMappings.flatMap(m => m.rows),
    unmapped: dueMappings.flatMap(m => m.unmapped),
    notRepresented: dueMappings.reduce((n, m) => n + m.notRepresented, 0),
  };
  const pcn874Pending = perRegistration.length > 0 && perRegistration.every(m => m.pending);
  const closeState = new Map((input.periods || []).map(p => [p.month, p.state]));
  const state: MonthCloseState = month ? (closeState.get(month) || 'open') : 'open';
  const closed = state === 'soft' || state === 'hard';
  const due = returns.filter(r => !r.pending);
  const unfiled = due.filter(r => !r.filed).length;

  const steps: IlMonthStep[] = [
    {
      id: 'registration',
      title: taxWords.t('israelMonthJourney.israeliVatRegistrationMonth'),
      what: taxWords.t('israelMonthJourney.checkEntitySoldIsraelHolds'),
      screen: 'tax-profiles',
      tab: 'settings',
      screenLabel: taxWords.t('israelMonthJourney.settingsTaxProfiles'),
      status: registrations.length ? 'done' : 'attention',
      detail: registrations.length
        ? (taxWords.t('israelMonthJourney.israeliVatRegistrationSForce', { count: registrations.length, endDate, registrations: registrations.map(r => r.number + (r.filing ? ` (${r.filing})` : '')).join(', ') }))
        : taxWords.t('israelMonthJourney.noIsraeliVatRegistrationRecorded', { endDate }),
      figures: [{ label: taxWords.t('israelMonthJourney.registrationsForce'), count: registrations.length }],
      returns: [],
      allocation: [],
    },
    {
      id: 'allocation',
      title: taxWords.t('israelMonthJourney.allocationNumbersBusinessInvoices'),
      what: taxWords.t('israelMonthJourney.everyTaxInvoiceBusinessBuyer'),
      screen: 'sales',
      tab: 'sales',
      screenLabel: 'Sales → Invoices',
      status: !allocation.length ? 'not-applicable' : allocationMissing.length ? 'attention' : 'done',
      detail: !allocation.length
        ? taxWords.t('israelMonthJourney.noInvoiceAboveAllocationThreshold', { month })
        : taxWords.t('israelMonthJourney.invoiceSNeedAllocationNumber', { count: allocation.length, count2: allocationMissing.length, value: allocationMissing.length ? ` (${allocationMissing.map(c => `#${c.number || c.invoiceId}`).join(', ')})` : '', amount: money(allocationThresholdCents(endDate) || 0, currency), endDate }),
      figures: [
        { label: taxWords.t('israelMonthJourney.invoicesNeedingNumber'), count: allocation.length },
        { label: taxWords.t('israelMonthJourney.missingUnusable'), count: allocationMissing.length },
      ],
      returns: [],
      allocation,
    },
    {
      id: 'vat-report',
      title: taxWords.t('israelMonthJourney.periodicVatReportForm836'),
      what: taxWords.t('israelMonthJourney.compareReturnScreensBoxesFigures'),
      screen: 'tax-liability',
      tab: 'reports',
      screenLabel: taxWords.t('israelMonthJourney.reportsTaxReturn'),
      status: !registrations.length
        ? 'not-applicable'
        : !due.length ? 'not-applicable' : due.every(r => r.filed) ? 'done' : 'attention',
      detail: !registrations.length
        ? taxWords.t('israelMonthJourney.noRegistrationRecordedSoThere')
        : returns.map(r => `${r.registration.replace(/^vat:/, '')}${r.startMonth !== r.endMonth ? ` (bimonthly report ${r.startMonth} to ${r.endMonth})` : ''}: taxable sales ${money(r.taxableSalesCents, currency)}, output VAT ${money(r.outputVatCents, currency)}, zero-rated ${money(r.zeroRatedSalesCents, currency)}, input VAT ${money(r.fixedAssetInputVatCents + r.otherInputVatCents, currency)} (equipment ${money(r.fixedAssetInputVatCents, currency)}), ${r.toPayCents >= 0 ? 'to pay' : 'to reclaim'} ${money(Math.abs(r.toPayCents), currency)}${r.filed ? ' — recorded as filed' : r.recordedForDates ? ` — a return for ${r.startDate} to ${r.endDate} is recorded for the workspace, but with ${registrations.length} registrations it cannot be told whose it is, so it is not counted as this one's` : r.pending ? ` — the two-month report is prepared after ${r.endMonth} ends (planning due date ${r.dueDate}); nothing is owed to close ${month}` : r.dueDate ? ` — planning due date ${r.dueDate}${today && r.dueDate < today ? ', already past' : ''}` : ' — the registration records no monthly or bimonthly frequency, so the month is shown and no due date'}.${r.pending || r.filed ? '' : ` On the return screen choose ${r.startDate} to ${r.endDate}.`}`).join(' '),
      figures: returns.flatMap(r => [
        { label: taxWords.t('israelMonthJourney.taxableSales2', { registration: r.registration.replace(/^vat:/, '') }), cents: r.taxableSalesCents, note: taxWords.t('israelMonthJourney.documentSCounted', { documentCount: r.documentCount }) },
        { label: taxWords.t('israelMonthJourney.outputVat', { registration: r.registration.replace(/^vat:/, '') }), cents: r.outputVatCents },
        { label: taxWords.t('israelMonthJourney.zeroRatedSales2', { registration: r.registration.replace(/^vat:/, '') }), cents: r.zeroRatedSalesCents },
        { label: taxWords.t('israelMonthJourney.inputVat', { registration: r.registration.replace(/^vat:/, '') }), cents: r.fixedAssetInputVatCents + r.otherInputVatCents },
        { label: `${r.registration.replace(/^vat:/, '')} ${r.toPayCents >= 0 ? 'to pay' : 'to reclaim'}`, cents: Math.abs(r.toPayCents) },
      ]),
      returns,
      allocation: [],
    },
    {
      id: 'pcn874',
      title: taxWords.t('israelMonthJourney.pcn874DraftMonth'),
      what: taxWords.t('israelMonthJourney.buildHistoricalAppendixDraftFrom'),
      screen: 'il-month-journey',
      tab: 'reports',
      screenLabel: taxWords.t('israelMonthJourney.reportsIsraelMonthJourney'),
      status: !registrations.length || pcn874Pending
        ? 'not-applicable'
        : mapping.unmapped.length ? 'attention' : 'done',
      detail: !registrations.length
        ? taxWords.t('israelMonthJourney.noRegistrationRecordedSoThere2')
        : pcn874Pending
          ? taxWords.t('israelMonthJourney.twoMonthDraftCoversPrepared', { startMonth: pcn874Period.startMonth, endMonth: pcn874Period.endMonth, month })
        : !mapping.rows.length && !mapping.unmapped.length
          ? (pcn874Period.startMonth === pcn874Period.endMonth ? taxWords.t('israelMonthJourney.noDocumentDatedCanBe', { month }) : taxWords.t('israelMonthJourney.noDocumentDatedCanBe2', { startMonth: pcn874Period.startMonth, endMonth: pcn874Period.endMonth }))
          : mapping.notRepresented ? taxWords.t('israelMonthJourney.rowSCanBeWritten', { count: mapping.rows.length, count2: mapping.unmapped.length, value: mapping.unmapped.length ? ` (${mapping.unmapped.slice(0, 3).map(u => u.number || u.documentId).join(', ')}${mapping.unmapped.length > 3 ? ', …' : ''})` : '', notRepresented: mapping.notRepresented }) : taxWords.t('israelMonthJourney.rowSCanBeWritten2', { count: mapping.rows.length, count2: mapping.unmapped.length, value: mapping.unmapped.length ? ` (${mapping.unmapped.slice(0, 3).map(u => u.number || u.documentId).join(', ')}${mapping.unmapped.length > 3 ? ', …' : ''})` : '' }),
      figures: [
        { label: taxWords.t('israelMonthJourney.rowsCanBeWritten'), count: mapping.rows.length },
        { label: taxWords.t('israelMonthJourney.documentsCannot'), count: mapping.unmapped.length },
        { label: taxWords.t('israelMonthJourney.notRepresentedLayout'), count: mapping.notRepresented },
      ],
      returns: [],
      allocation: [],
    },
    {
      id: 'close',
      title: taxWords.t('israelMonthJourney.closeMonth'),
      what: taxWords.t('israelMonthJourney.closeMonthAfterVatReport'),
      screen: 'month-end-close',
      tab: 'month-end-close',
      screenLabel: taxWords.t('israelMonthJourney.monthEndClose'),
      status: !period ? 'not-applicable' : closed && !unfiled ? 'done' : 'attention',
      detail: !period
        ? taxWords.t('israelMonthJourney.monthNotReadableSoIts')
        : [
          closed ? `${month} is ${state === 'hard' ? 'closed' : 'soft-closed'}.` : `${month} is still open.`,
          unfiled
            ? 'Record the VAT report on the return screen before closing the month.'
            : !returns.length
              ? `No Israeli VAT registration is recorded for ${month}, so no VAT report is due here.`
            : !due.length
              ? `No VAT report is due for ${month}: the two-month report is filed after ${returns.find(r => r.pending)?.endMonth || month} ends.`
              : 'A return for the report period is recorded.',
        ].join(' '),
      figures: [
        { label: taxWords.t('israelMonthJourney.monthsStillOpen'), count: closed ? 0 : 1 },
        { label: taxWords.t('israelMonthJourney.returnsNotRecordedAsFiled'), count: unfiled },
      ],
      returns: [],
      allocation: [],
    },
  ];

  const attention = steps.filter(s => s.status === 'attention').length;
  const next = steps.find(s => s.status === 'attention');
  return {
    month,
    startDate,
    endDate,
    year: period?.year || 0,
    steps,
    done: steps.filter(s => s.status === 'done').length,
    attention,
    readyToClose: attention === 0 && problems.length === 0,
    ...(next ? { nextStep: next.id } : {}),
    problems,
    pcn874Period,
  };
}

/** CON-4: the return of the dealer number typed on the screen, compared as digits (a registration may be saved as 514-000-000). */
export function ilReturnForDealer<R extends { registration: string }>(returns: R[], dealerId: string): R | undefined {
  const wanted = String(dealerId || '').replace(/\D/g, '');
  return wanted ? returns.find(r => (r.registration.split(':').pop() || '').replace(/\D/g, '') === wanted) : undefined;
}

export const IL_MONTH_JOURNEY_CSV_HEADERS = [
  'Month', 'Step', 'Status', 'What to do', 'Screen', 'Registration', 'Taxable sales', 'Output VAT',
  'Zero-rated sales', 'Input VAT, other', 'Input VAT, equipment', 'To pay', 'Due date', 'Recorded as filed',
  'Report period from', 'Report period to',
];

/** One row per step, plus one row per registration's return, for the export on the journey screen. */
export function ilMonthJourneyCsvRows(journey: IsraelMonth): string[][] {
  const rows: string[][] = [];
  // The return's figures are the ILS book's agorot; the file writes them as shekels, in ILS's digits.
  // currency-fixed: ILS (the form is a shekel form; this column is not a USD fallback)
  const cents = csvMoneyForCurrency('ILS');
  for (const step of journey.steps) {
    rows.push([journey.month, step.title, step.status, step.what, step.screenLabel, '', '', '', '', '', '', '', '', '', '', '']);
    for (const r of step.returns) {
      rows.push([
        journey.month, `${step.title} — ${r.registration}`, step.status, step.what, step.screenLabel,
        r.registration, cents(r.taxableSalesCents), cents(r.outputVatCents), cents(r.zeroRatedSalesCents),
        cents(r.otherInputVatCents), cents(r.fixedAssetInputVatCents), cents(r.toPayCents),
        r.dueDate || 'not stated', r.filed ? 'yes' : 'no', r.startMonth, r.endMonth,
      ]);
    }
  }
  return rows;
}
