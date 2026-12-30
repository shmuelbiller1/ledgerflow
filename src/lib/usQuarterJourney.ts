/**
 * A-153 (P2-4): the US quarter journey — one read-only path from sales tax by state, through the
 * return screens and the 1099 preview, to closing the quarter's months.
 *
 * Every figure is computed by the existing pure library the screen already uses, so the journey
 * shows the same numbers that screen shows and no second rule is invented here:
 * - permits and the state returns: `usSalesTaxReturn` (the seller's permit on the invoice date, the
 *   buyer's state, the invoice's own saved tax breakdown; credit notes reduce the period they fall in)
 * - when a return is usually due: `filingDueDate` (the A-28 planning calendar; a weekend moves, a holiday does not)
 * - use tax on purchases: `reviewUseTax` (A-29)
 * - exemption certificates: `exemptionOn` (T-05)
 * - 1099: `vendor1099Readiness` (A-188), which reads the same threshold table as the 1099 preview (E-10)
 *
 * What this is: a checklist of what the recorded data shows for one quarter, and which screen does
 * the work. What it is not: a filing, a payment, a posting, a close, or a conclusion that a return
 * is owed. It never says "you must file" — the state assigns the frequency, the sourcing rules and
 * the deadline, and nothing here knows a holiday, a marketplace facilitator, a local return or a
 * transaction-count nexus test. Read-only; money is whole cents in the workspace currency.
 */
import { formatCurrency, formatDecimal } from './moneyFormat';
import { monthTitle } from './monthTitle';
import { formatDate } from './utils';
import { COUNTED_SALES, type TaxReturnBox } from '../areas/tax/domain/taxCodes';
import { exemptionOn } from '../areas/tax/domain/taxExemption';
import {
  placeState, registrationsOn, registrationKey,
  type FilingFrequency, type TaxProfiles,
} from '../areas/tax/domain/tax/profile';
import { filingCalendarRow, filingDueDate } from '../areas/tax/domain/tax/usFilingCalendar';
import { nexusThreshold } from '../areas/tax/domain/tax/usNexus';
import { threshold1099Row } from '../areas/tax/domain/tax/us1099Thresholds';
import { usSalesTaxReturn, usSalesTaxReturnBoxes, type UsSalesDocument } from '../areas/tax/domain/tax/usSalesTaxReturn';
import { filedRegistrationChanges, type FiledReturnChange } from '../areas/tax/domain/tax/filedReturns';
import { NO_STATE_SALES_TAX, US_STATE_SALES_TAX } from '../areas/tax/domain/tax/usStateSalesTax';
import { reviewUseTax, type UseTaxBill, type UseTaxItem, type UseTaxReview } from '../areas/tax/domain/tax/usUseTax';
import { productTaxabilityRows } from '../areas/tax/domain/tax/usProductTaxability';
import { effectiveTaxCategory } from '../areas/tax/domain/tax/taxCategories';
import {
  vendor1099Readiness,
  type ReadinessPayment, type ReadinessVendor, type VendorReadinessReport,
} from './vendor1099Readiness';
import { taxWords } from '../locales/areas/tax-words';

export type UsQuarterStepId = 'permits' | 'state-returns' | 'use-tax' | 'certificates' | 'form-1099' | 'close';
export type UsQuarterStepStatus = 'done' | 'attention' | 'not-applicable';
export type UsPeriodCloseState = 'open' | 'soft' | 'hard' | 'partly-open';

/** A figure on the journey: money in whole cents, or a count of things. */
export interface UsQuarterFigure {
  label: string;
  /** whole cents of the workspace currency */
  cents?: number;
  /** a count of documents, permits or months — shown as a number, never as money */
  count?: number;
  note?: string;
}

/** One state's return for the quarter, as the return screen computes it. */
export interface UsQuarterStateReturn {
  registration: string;
  permitNumber: string;
  state: string;
  stateName: string;
  startDate: string;
  endDate: string;
  grossSalesCents: number;
  exemptSalesCents: number;
  taxableSalesCents: number;
  taxCollectedCents: number;
  documentCount: number;
  /** the tax by part, as the invoices saved it ("Texas state sales tax", "Austin") */
  byJurisdiction: Array<{ name: string; taxCents: number }>;
  /** the tax of documents that say no part */
  unsplitTaxCents: number;
  /** the planning-calendar due date, moved off a weekend; undefined for a state with no state return */
  dueDate?: string;
  /** what the calendar row says about the frequency and the deadline */
  dueNote?: string;
  /** the caller recorded this return (or the whole quarter) as filed */
  filed: boolean;
  /** true when a whole-workspace return covers the period but multiple permits exist so the state is ambiguous */
  recordedForDates?: boolean;
  /**
   * T-08: box-by-box differences between the filed copy for exactly this permit and quarter and the
   * same boxes recomputed now; [] when nothing changed. Absent when no filed copy with figures exists
   * for this permit, or the caller said its document data is partial (then nothing is claimed).
   */
  changes?: FiledReturnChange[];
  /** the state's economic-nexus sales threshold in force at the quarter end, when it has one */
  nexusThresholdCents: number | null;
  /** the quarter's gross sales into the state reach that threshold (the sales test only) */
  nexusSalesReached: boolean;
}

/** A step on the journey: what to do, which screen does it, and what the data says now. */
export interface UsQuarterStep {
  id: UsQuarterStepId;
  title: string;
  /** plain words: the work itself */
  what: string;
  /** the registry screen (tab id) that does this step */
  screen: string;
  /** which tab the screen lives on: 'reports', 'settings' or a main tab */
  tab: string;
  screenLabel: string;
  status: UsQuarterStepStatus;
  /** what the recorded data shows, in words */
  detail: string;
  figures: UsQuarterFigure[];
  /** this quarter's state returns, one per permit (the state-returns step) */
  returns: UsQuarterStateReturn[];
}

/** The quarter itself: its dates, months and tax year. */
export interface UsQuarterPeriod {
  quarter: string;
  year: number;
  /** 1–4 */
  q: number;
  startDate: string;
  endDate: string;
  /** the calendar months of the quarter, '2026-07' */
  months: string[];
  /** the tax year the quarter falls in (the 1099 preview is a year-end view) */
  taxYear: number;
}

export interface UsQuarter extends UsQuarterPeriod {
  steps: UsQuarterStep[];
  done: number;
  attention: number;
  /** no step needs attention: the quarter's recorded work is complete */
  readyToClose: boolean;
  /** the first step that still needs attention, in journey order */
  nextStep?: UsQuarterStepId;
  problems: string[];
}

export interface UsQuarterPermit {
  registration: string;
  permitNumber: string;
  state: string;
  stateName: string;
  /** the profile it came from: 'books' or a label key */
  from: string;
  filing?: FilingFrequency;
}

export interface UsQuarterInput {
  /** '2026-Q3' */
  quarter: string;
  /** today, YYYY-MM-DD: used only to say whether a due date has passed */
  today: string;
  /** the workspace currency label; every figure is whole cents of it */
  currency: string;
  profiles?: TaxProfiles | null;
  /** label order for the seller profile, the World/Entity dimension first (as on the invoice screens) */
  order?: string[];
  customers?: Array<{ id: string; metadata?: unknown }>;
  invoices?: UsSalesDocument[];
  creditNotes?: UsSalesDocument[];
  bills?: UseTaxBill[];
  items?: UseTaxItem[];
  vendors?: ReadinessVendor[];
  payments?: ReadinessPayment[];
  /** the close state of each month of the quarter; a month not listed is open */
  periods?: Array<{ month: string; state: UsPeriodCloseState }>;
  /** registration keys, or the whole quarter, the caller has recorded as filed */
  filedReturns?: string[];
  /**
   * Filed returns the server keeps for this workspace (the same record the return screen lists):
   * a return recorded for this registration counts for its own permit; an unscoped whole-workspace
   * return counts only when the workspace holds a single US sales-tax permit (F-08, CON-4b).
   * The `boxes` are the copy the server kept at filing (T-08 compares them with the boxes recomputed now).
   */
  filedPeriods?: Array<{ startDate: string; endDate: string; registration?: string; kind?: 'vat' | 'sales_tax'; boxes?: TaxReturnBox[] }>;
  /** the state the use-tax review is run for; defaults to the first permit state of the quarter */
  useTaxState?: string;
  /**
   * T-08: the caller's document data is truncated or failed for this run, so nothing is compared with
   * the filed copy (a phantom difference from a missing document would be worse than no comparison).
   */
  partial?: boolean;
}

const QUARTER_TEXT = /^(\d{4})-Q([1-4])$/;
const MONTH_LENGTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const isLeap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
const pad = (n: number) => String(n).padStart(2, '0');

/** '2026-Q3' → its dates and months, or undefined when the text is not a quarter. */
export function usQuarterOf(text: string): UsQuarterPeriod | undefined {
  const found = QUARTER_TEXT.exec(String(text || '').trim());
  if (!found) return undefined;
  const year = Number(found[1]);
  const q = Number(found[2]);
  if (year < 2000 || year > 2099) return undefined;
  const first = (q - 1) * 3 + 1;
  const lastMonth = first + 2;
  const length = MONTH_LENGTH[lastMonth - 1] + (lastMonth === 2 && isLeap(year) ? 1 : 0);
  return {
    quarter: `${year}-Q${q}`, year, q,
    startDate: `${year}-${pad(first)}-01`,
    endDate: `${year}-${pad(lastMonth)}-${pad(length)}`,
    months: [0, 1, 2].map(i => `${year}-${pad(first + i)}`),
    taxYear: year,
  };
}

/** What is wrong with a quarter or a date written by hand, or null. */
export function usQuarterProblem(quarter: string, today = ''): string | null {
  if (!usQuarterOf(quarter)) return taxWords.t('usQuarterJourney.quarterWrittenAs2026Q3');
  if (today && !/^\d{4}-\d{2}-\d{2}$/.test(today)) return taxWords.t('israelMonthJourney.todayYyyyMmDdDate');
  return null;
}

const stateNameOf = (state: string) =>
  filingCalendarRow(state)?.stateName || US_STATE_SALES_TAX.find(r => r.state === state)?.stateName || state;

/** The US sales-tax permits in force on the quarter's last day, one per registration. */
export function usQuarterPermits(profiles: TaxProfiles | null | undefined, endDate: string): UsQuarterPermit[] {
  const out: UsQuarterPermit[] = [];
  const seen = new Set<string>();
  const all: Array<[string, NonNullable<TaxProfiles['books']>]> = [
    ...(profiles?.books ? [['books', profiles.books] as [string, NonNullable<TaxProfiles['books']>]] : []),
    ...Object.entries(profiles?.labels || {}).map(([key, profile]) => [key, profile] as [string, NonNullable<TaxProfiles['books']>]),
  ];
  for (const [from, profile] of all) {
    for (const registration of registrationsOn(profile, 'sales_tax', endDate)) {
      if (registration.place?.country !== 'US') continue;
      const key = registrationKey(registration);
      if (seen.has(key)) continue;
      seen.add(key);
      const state = placeState(registration.place);
      out.push({
        registration: key, permitNumber: registration.number, state, stateName: stateNameOf(state), from,
        ...(registration.filing ? { filing: registration.filing as FilingFrequency } : {}),
      });
    }
  }
  return out.sort((a, b) => a.state.localeCompare(b.state) || a.permitNumber.localeCompare(b.permitNumber));
}

/**
 * Money text for a detail line, in the currency's own minor unit (JPY has none, KWD three decimals):
 * a division by 100 with two decimals was right only for dollars (#1081, currency ratchet).
 */
function money(cents: number, currency?: string): string {
  return formatCurrency(cents, currency);
}

const CLOSED: UsPeriodCloseState[] = ['soft', 'hard', 'partly-open'];

/**
 * The quarter's journey. Pure: it reads only what it is given, changes nothing and posts nothing.
 */
export function usQuarterJourney(input: UsQuarterInput): UsQuarter {
  const quarter = usQuarterOf(input.quarter);
  const problems: string[] = [];
  if (!quarter) problems.push(usQuarterProblem(input.quarter) || taxWords.t('usQuarterJourney.quarterWrittenAs2026Q3'));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.today || ''))) problems.push(taxWords.t('israelMonthJourney.todayYyyyMmDdDate'));
  const startDate = quarter?.startDate || '';
  const endDate = quarter?.endDate || '';
  const months = quarter?.months || [];
  const taxYear = quarter?.taxYear || Number(String(input.today).slice(0, 4)) || 2026;
  const profiles = input.profiles || null;
  const order = input.order || ['world'];
  const customers = input.customers || [];
  const invoices = input.invoices || [];
  const creditNotes = input.creditNotes || [];
  const currency = input.currency;
  const homeCurrency = input.currency;
  const filed = new Set(input.filedReturns || []);
  const quarterKey = quarter?.quarter || '';

  // 1. the permits in force: without one there is no state return to prepare
  const permits = usQuarterPermits(profiles, endDate);

  // 2. the state returns, one per permit, from the quarter's invoices and credit notes
  // AF-004 (#518): US sales with no state are in no return. A seller with two permits sees the same sale under both,
  // and two sellers have different ones, so the distinct documents are counted once each.
  const unplacedDocuments = new Map<string, number>();
  const returnState = new Map<string, string>(); // invoice id → the state whose return counts it
  const returns: UsQuarterStateReturn[] = permits.map(permit => {
    const r = usSalesTaxReturn({
      registration: permit.registration, profiles, order, customers, startDate, endDate,
      invoices, creditNotes,
    });
    for (const d of r.unplaced.documents) unplacedDocuments.set(d.id, d.taxCents);
    for (const id of r.invoiceIds) returnState.set(id, permit.state);
    const calendar = filingCalendarRow(permit.state);
    const dueDate = filingDueDate(permit.state, endDate);
    const nexus = nexusThreshold(permit.state, endDate);
    const threshold = nexus?.salesThresholdCents ?? null;
    // T-08: only an exact copy filed for THIS permit can be compared box by box; a partial run claims nothing
    const filedCopy = input.partial ? undefined : (input.filedPeriods || []).find(f =>
      f.registration === permit.registration && f.startDate === startDate && f.endDate === endDate
      && Array.isArray(f.boxes) && f.boxes.length > 0);
    const changes = filedCopy
      ? filedRegistrationChanges([filedCopy], startDate, endDate, permit.registration, usSalesTaxReturnBoxes(r))
      : null;
    return {
      registration: permit.registration,
      permitNumber: permit.permitNumber,
      state: permit.state,
      stateName: permit.stateName,
      startDate, endDate,
      grossSalesCents: r.grossSalesCents,
      exemptSalesCents: r.exemptSalesCents,
      taxableSalesCents: r.taxableSalesCents,
      taxCollectedCents: r.taxCollectedCents,
      documentCount: r.documentCount,
      byJurisdiction: r.byJurisdiction,
      unsplitTaxCents: r.unsplitTaxCents,
      ...(dueDate ? { dueDate } : {}),
      ...(calendar?.note ? { dueNote: calendar.note } : {}),
      filed: filed.has(permit.registration) || filed.has(quarterKey)
        || (input.filedPeriods || []).some(f =>
          f.startDate === startDate && f.endDate === endDate
          && f.kind !== 'vat'
          && !(f.registration && !f.registration.startsWith('sales_tax:'))
          && (f.registration ? f.registration === permit.registration : permits.length === 1),
        ),
      recordedForDates: (input.filedPeriods || []).some(f =>
        f.startDate === startDate && f.endDate === endDate && !f.registration && f.kind !== 'vat' && permits.length > 1,
      ),
      ...(changes ? { changes } : {}),
      nexusThresholdCents: threshold,
      // the state's own wording: New York's "more than" is not reached at exactly the threshold
      nexusSalesReached: threshold !== null && (nexus?.strict ? r.grossSalesCents > threshold : r.grossSalesCents >= threshold),
    };
  });
  const unfiled = returns.filter(r => !r.filed && (r.taxCollectedCents !== 0 || r.documentCount > 0));

  const unplaced = { documentCount: unplacedDocuments.size, taxCents: [...unplacedDocuments.values()].reduce((sum, cents) => sum + cents, 0) };
  if (unplaced.documentCount > 0) {
    problems.push(unplaced.documentCount === 1 ? taxWords.t('usQuarterJourney.1UsSaleHasNo', { amount: formatCurrency(unplaced.taxCents, currency) }) : taxWords.t('usQuarterJourney.usSalesHaveNoState', { documentCount: unplaced.documentCount, amount: formatCurrency(unplaced.taxCents, currency) }));
  }

  // 3. use tax on purchases used in the permit state
  const useTaxState = (input.useTaxState || permits[0]?.state || '').toUpperCase();
  const useTax: UseTaxReview | null = useTaxState
    ? reviewUseTax({
      bills: input.bills || [], items: input.items || [], state: useTaxState,
      from: startDate, to: endDate, homeCurrency,
    })
    : null;

  // 4. the exemption certificates behind this quarter's zero-tax sales. The membership rule is the
  //    state return's own (counted status, the period, the seller's permit, the buyer's state with
  //    the seller's place as the over-the-counter fallback), so the two counts agree; credit notes
  //    are a reversal of a sale, not a new one, and are not counted here.
  //    W8-GOLD: a sale whose every line is a loaded item in a category the state's own table exempts on the date
  //    (Texas groceries) needs no certificate — the exemption is the product's, not the buyer's. A line with no
  //    item, or an item not loaded, still counts, so a missing certificate is never hidden.
  const customersById = new Map(customers.map(c => [c.id, c]));
  const itemCategory = new Map((input.items || []).map(item => [item.id, effectiveTaxCategory(item.productTaxCategory)]));
  const exemptByProduct = (doc: UsSalesDocument, state: string, date: string) => {
    const lines = (doc as { items?: Array<{ itemId?: string }> }).items || [];
    return lines.length > 0 && lines.every(line => {
      const category = line.itemId ? itemCategory.get(line.itemId) : undefined;
      return category !== undefined && productTaxabilityRows(state, category)
        .some(r => r.treatment === 'exempt' && r.validFrom <= date && (!r.validTo || date <= r.validTo));
    });
  };
  const certificates = { counted: 0, missing: 0, expired: 0 };
  for (const doc of invoices) {
    const date = String(doc.date || doc.issueDate || '').slice(0, 10);
    if (!COUNTED_SALES.has(String(doc.status)) || date < startDate || date > endDate) continue;
    if (Number(doc.taxAmountCents || 0) !== 0) continue;
    if (doc.taxTreatment !== 'exempt' && doc.taxTreatment !== 'zero_rated') continue;
    // membership is the state return's own (seller, permit, saved destination): a sale counts here only when a
    // state return counts it, in that return's state
    const buyerState = returnState.get(String(doc.id));
    if (!buyerState || exemptByProduct(doc, buyerState, date)) continue;
    const customer = doc.customerId ? customersById.get(doc.customerId) : undefined;
    certificates.counted++;
    const found = exemptionOn(customer, date);
    if (!found) certificates.missing++;
    else if (found.state === 'expired') certificates.expired++;
  }

  // 5. Read only an actually covered year, not a previous year's ordinary floor.
  const missing1099Threshold = taxYear >= 2020 && !threshold1099Row('1099-NEC', taxYear);
  const readiness: VendorReadinessReport | null = input.vendors && input.payments && taxYear >= 2020 && taxYear <= 2099 && !missing1099Threshold
    ? vendor1099Readiness({ vendors: input.vendors, payments: input.payments, taxYear, homeCurrency: homeCurrency })
    : null;

  // 6. closing the quarter's months
  const closeState = new Map((input.periods || []).map(p => [p.month, p.state]));
  const openMonths = months.filter(month => !CLOSED.includes(closeState.get(month) || 'open'));

  const steps: UsQuarterStep[] = [
    {
      id: 'permits',
      title: taxWords.t('usQuarterJourney.salesTaxPermitsQuarter'),
      what: taxWords.t('usQuarterJourney.checkEveryEntitySoldInto'),
      screen: 'tax-profiles',
      tab: 'settings',
      screenLabel: taxWords.t('israelMonthJourney.settingsTaxProfiles'),
      status: permits.length ? 'done' : 'attention',
      detail: permits.length
        ? taxWords.t('usQuarterJourney.usSalesTaxPermitS', { count: permits.length, endDate: formatDate(endDate), permits: permits.map(p => `${p.state} ${p.permitNumber}`).join(', ') })
        : taxWords.t('usQuarterJourney.noUsSalesTaxPermit', { endDate: formatDate(endDate) }),
      figures: [{ label: taxWords.t('usQuarterJourney.permitsForce'), count: permits.length }],
      returns: [],
    },
    {
      id: 'state-returns',
      title: taxWords.t('usQuarterJourney.salesTaxState'),
      what: taxWords.t('usQuarterJourney.openReturnScreenEachPermit'),
      screen: 'tax-liability',
      tab: 'reports',
      screenLabel: taxWords.t('israelMonthJourney.reportsTaxReturn'),
      status: !permits.length ? 'not-applicable' : returns.every(r => r.filed) ? 'done' : 'attention',
      detail: !permits.length
        ? taxWords.t('usQuarterJourney.noPermitRecordedSoThere')
        : returns.map(r => r.filed ? taxWords.t('usQuarterJourney.grossTaxableTaxRecordedAs', { state: r.state, permitNumber: r.permitNumber, amount: money(r.grossSalesCents, currency), amount2: money(r.taxableSalesCents, currency), amount3: money(r.taxCollectedCents, currency) }) : r.dueDate ? r.dueDate < input.today ? taxWords.t('usQuarterJourney.grossTaxableTaxPlanningDue', { state: r.state, permitNumber: r.permitNumber, amount: money(r.grossSalesCents, currency), amount2: money(r.taxableSalesCents, currency), amount3: money(r.taxCollectedCents, currency), dueDate: formatDate(r.dueDate) }) : taxWords.t('usQuarterJourney.grossTaxableTaxPlanningDue2', { state: r.state, permitNumber: r.permitNumber, amount: money(r.grossSalesCents, currency), amount2: money(r.taxableSalesCents, currency), amount3: money(r.taxCollectedCents, currency), dueDate: formatDate(r.dueDate) }) : taxWords.t('usQuarterJourney.grossTaxableTaxPlanningCalendar', { state: r.state, permitNumber: r.permitNumber, amount: money(r.grossSalesCents, currency), amount2: money(r.taxableSalesCents, currency), amount3: money(r.taxCollectedCents, currency) })).join(' '),
      figures: returns.flatMap(r => [
        { label: taxWords.t('usQuarterJourney.grossSales', { state: r.state }), cents: r.grossSalesCents, note: taxWords.t('israelMonthJourney.documentSCounted', { documentCount: r.documentCount }) },
        { label: taxWords.t('usQuarterJourney.exemptSales', { state: r.state }), cents: r.exemptSalesCents },
        { label: taxWords.t('usQuarterJourney.taxableSales', { state: r.state }), cents: r.taxableSalesCents },
        { label: taxWords.t('usQuarterJourney.taxCollected', { state: r.state }), cents: r.taxCollectedCents },
      ]),
      returns,
    },
    {
      id: 'use-tax',
      title: taxWords.t('usQuarterJourney.useTaxOutStatePurchases'),
      what: taxWords.t('usQuarterJourney.reviewPurchasesVendorDidNot'),
      screen: 'use-tax-review',
      tab: 'reports',
      screenLabel: taxWords.t('usQuarterJourney.reportsUseTaxReview'),
      status: !useTax || NO_STATE_SALES_TAX.includes(useTaxState)
        ? 'not-applicable'
        : useTax.problem || useTax.totals.estimatedUseTaxCents !== 0 || useTax.totals.unclearCents !== 0
          ? 'attention'
          : 'done',
      detail: !useTax
        ? taxWords.t('usQuarterJourney.noStateKnownUseTax')
        : NO_STATE_SALES_TAX.includes(useTaxState)
          ? taxWords.t('usQuarterJourney.hasNoStateSalesTax', { useTaxState })
          : useTax.problem
            ? useTax.problem
            : taxWords.t('usQuarterJourney.billSNoTaxCharged', { useTaxState, count: useTax.rows.length, amount: money(useTax.totals.estimatedUseTaxCents, currency), amount2: money(useTax.totals.unclearCents, currency) }),
      figures: useTax && !useTax.problem && !NO_STATE_SALES_TAX.includes(useTaxState)
        ? [
          { label: taxWords.t('usQuarterJourney.estimatedUseTax'), cents: useTax.totals.estimatedUseTaxCents },
          { label: taxWords.t('usQuarterJourney.baseReview'), cents: useTax.totals.unclearCents },
        ]
        : [],
      returns: [],
    },
    {
      id: 'certificates',
      title: taxWords.t('usQuarterJourney.exemptionCertificates'),
      what: taxWords.t('usQuarterJourney.everyZeroTaxSaleQuarter'),
      screen: 'customer-tax-certificates',
      tab: 'reports',
      screenLabel: taxWords.t('usQuarterJourney.reportsCustomerTaxCertificates'),
      status: !certificates.counted ? 'not-applicable' : certificates.missing || certificates.expired ? 'attention' : 'done',
      detail: !certificates.counted
        ? taxWords.t('usQuarterJourney.noZeroTaxSaleUs')
        : taxWords.t('usQuarterJourney.zeroTaxSaleSUs', { counted: certificates.counted, missing: certificates.missing, expired: certificates.expired }),
      figures: certificates.counted
        ? [
          { label: taxWords.t('usQuarterJourney.zeroTaxSales'), count: certificates.counted },
          { label: taxWords.t('usQuarterJourney.certificateMissing'), count: certificates.missing },
          { label: taxWords.t('usQuarterJourney.certificateExpired'), count: certificates.expired },
        ]
        : [],
      returns: [],
    },
    {
      id: 'form-1099',
      title: taxWords.t('usQuarterJourney.1099PreviewTaxYear'),
      what: taxWords.t('usQuarterJourney.compareYearsPostedPayments1099'),
      screen: 'vendor-1099-readiness',
      tab: 'reports',
      screenLabel: taxWords.t('usQuarterJourney.reportsVendor1099Readiness'),
      status: missing1099Threshold ? 'attention' : !readiness ? 'not-applicable' : readiness.rows.some(r => r.overThreshold) ? 'attention' : 'done',
      detail: missing1099Threshold
        ? taxWords.t('usQuarterJourney.irs1099ThresholdNotRecorded', { taxYear })
        : !readiness
          ? taxYear < 2020
            ? taxWords.t('usQuarterJourney.1099ThresholdTableCovers2020', { taxYear })
            : taxWords.t('usQuarterJourney.vendorsPaymentsNotReadScreen')
          : readiness.rows.some(r => r.overThreshold)
          ? taxWords.t('usQuarterJourney.vendorSOverThresholdCollect', { count: readiness.rows.filter(r => r.overThreshold).length, taxYear, amount: money(readiness.thresholdCents, currency) })
          : readiness.rows.length ? taxWords.t('usQuarterJourney.noVendorReachedThresholdFrom', { taxYear, amount: money(readiness.thresholdCents, currency), count: readiness.rows.length }) : taxWords.t('usQuarterJourney.noVendorReachedThresholdFrom2', { taxYear, amount: money(readiness.thresholdCents, currency) }),
      figures: readiness
        ? [
          { label: taxWords.t('usQuarterJourney.threshold'), cents: readiness.thresholdCents, note: String(taxYear) },
          { label: taxWords.t('usQuarterJourney.vendorsOverThreshold'), count: readiness.rows.filter(r => r.overThreshold).length },
        ]
        : [],
      returns: [],
    },
    {
      id: 'close',
      title: taxWords.t('usQuarterJourney.closeQuartersMonths'),
      what: taxWords.t('usQuarterJourney.closeEachMonthQuarterAfter'),
      screen: 'month-end-close',
      tab: 'month-end-close',
      screenLabel: taxWords.t('israelMonthJourney.monthEndClose'),
      status: !months.length ? 'not-applicable' : openMonths.length || unfiled.length ? 'attention' : 'done',
      detail: !months.length
        ? taxWords.t('usQuarterJourney.quarterNotReadableSoIts')
        : [
          openMonths.length ? taxWords.t('usQuarterJourney.stillOpen', { months: openMonths.map(m => monthTitle(m)).join(', ') }) : taxWords.t('usQuarterJourney.allClosed', { months: months.map(m => monthTitle(m)).join(', ') }),
          unfiled.length
            ? taxWords.t('usQuarterJourney.waitingBeRecordedAsFiled', { returns: unfiled.map(r => `${r.state} ${r.permitNumber}`).join(', ') })
            : taxWords.t('usQuarterJourney.noStateReturnQuarterWaiting'),
        ].join(' '),
      figures: [
        { label: taxWords.t('israelMonthJourney.monthsStillOpen'), count: openMonths.length },
        { label: taxWords.t('israelMonthJourney.returnsNotRecordedAsFiled'), count: unfiled.length },
      ],
      returns: [],
    },
  ];

  const attention = steps.filter(s => s.status === 'attention').length;
  const next = steps.find(s => s.status === 'attention');
  return {
    quarter: quarter?.quarter || String(input.quarter || ''),
    year: quarter?.year || 0,
    q: quarter?.q || 0,
    startDate,
    endDate,
    months,
    taxYear,
    steps,
    done: steps.filter(s => s.status === 'done').length,
    attention,
    readyToClose: attention === 0 && problems.length === 0,
    ...(next ? { nextStep: next.id } : {}),
    problems,
  };
}

export const US_QUARTER_JOURNEY_CSV_HEADERS = [
  'Quarter', 'Step', 'Status', 'What to do', 'Screen', 'Permit', 'Gross sales', 'Exempt sales',
  'Taxable sales', 'Tax collected', 'Due date', 'Recorded as filed', 'Since filed',
];

/** T-08: the changes of one filed return as one CSV cell: "box 3: filed 15, now 20 (+5); ...". */
function changesSummary(changes: FiledReturnChange[] | undefined, currency?: string): string {
  if (!changes) return '';
  if (changes.length === 0) return taxWords.t('usQuarterJourney.unchanged');
  // A CSV cell stays a plain decimal (a currency sign would make it text in a spreadsheet), written
  // in the book's digits: a yen book's figures have no decimal point, a dinar book's three digits.
  return changes.map(c => {
    const delta = c.nowCents - c.filedCents;
    return taxWords.t('usQuarterJourney.boxFiledNow', { key: c.key, filed: formatDecimal(c.filedCents, currency), now: formatDecimal(c.nowCents, currency), value: delta >= 0 ? '+' : '', delta: formatDecimal(delta, currency) });
  }).join('; ');
}

/** One row per step, plus one row per state return, for the export on the journey screen. */
export function usQuarterJourneyCsvRows(journey: UsQuarter, currency?: string): string[][] {
  const rows: string[][] = [];
  // Plain decimals for a spreadsheet cell, in the book's digits (a yen column has none).
  const cell = (minor: number) => formatDecimal(minor, currency);
  for (const step of journey.steps) {
    rows.push([journey.quarter, step.title, step.status, `${step.what} ${step.detail}`, step.screenLabel, '', '', '', '', '', '', '', '']);
    for (const r of step.returns) {
      rows.push([
        journey.quarter, `${step.title} — ${r.state}`, step.status, `Permit ${r.permitNumber}`, step.screenLabel,
        `${r.state} ${r.permitNumber}`,
        cell(r.grossSalesCents),
        cell(r.exemptSalesCents),
        cell(r.taxableSalesCents),
        cell(r.taxCollectedCents),
        r.dueDate || 'not in the planning calendar',
        r.filed ? 'yes' : 'no',
        changesSummary(r.changes, currency),
      ]);
    }
  }
  return rows;
}
