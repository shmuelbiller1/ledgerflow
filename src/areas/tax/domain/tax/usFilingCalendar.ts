/**
 * A-28 / PLAN US-1: when each state's sales-tax return is usually due — one row per state (50 + DC),
 * the frequencies the state commonly assigns, the day of the following month the return is due, and
 * a link to the state's revenue department (the same source the A-22 rate table cites).
 *
 * What this is: a **planning** table. What it is not: your schedule — the state assigns the filing
 * frequency from your liability (and tells you on the account or the return), and a due date that
 * falls on a weekend or a holiday moves; `filingDueDate` moves a weekend only, so the holiday must
 * still be checked on the state's own calendar before anything is relied on. Nothing here files,
 * posts or pays anything. Rates and schedules are the taxpayer's; this table never concludes one.
 */
import { US_STATE_SALES_TAX } from './usStateSalesTax';
import { taxWords } from '../../../../locales/areas/tax-words';

export type FilingFrequency = 'monthly' | 'quarterly' | 'semiannual' | 'annual';

/** The day of the month after the period that the return is commonly due, or 'none' (no state tax). */
export type FilingDueDay = 15 | 20 | 23 | 25 | 30 | 'last-day' | 'none';

export interface UsFilingCalendarRow {
  state: string;
  stateName: string;
  /** the frequencies the state commonly assigns, most common first */
  frequencies: FilingFrequency[];
  dueDay: FilingDueDay;
  validFrom: string;
  source: string;
  checked: string;
  note?: string;
}

const CHECKED = '2026-10-11';
const SOURCE_BY_STATE = new Map(US_STATE_SALES_TAX.map(row => [row.state, { name: row.stateName, source: row.source }]));
const row = (state: string, frequencies: FilingFrequency[], dueDay: FilingDueDay, note?: () => string): UsFilingCalendarRow => {
  const base = SOURCE_BY_STATE.get(state);
  return { state, stateName: base?.name || state, frequencies, dueDay, validFrom: '2026-01-01', source: base?.source || '', checked: CHECKED, get note() { return note?.(); } };
};

/**
 * The rows, A→W. The common pattern for each state is the one its own return or filing page uses;
 * where the state assigns the schedule from liability, `note` says so. Five states have no state
 * sales tax at all ('none').
 */
export const US_FILING_CALENDAR: UsFilingCalendarRow[] = [
  row('AL', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.monthlyAbove1000Tax')),
  row('AK', [], 'none', () => taxWords.t('usFilingCalendar.noStateSalesTaxState')),
  row('AZ', ['monthly'], 20, () => taxWords.t('usFilingCalendar.electronicFilersMayHaveDifferent')),
  row('AR', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.frequencyReassignedEachYearFrom')),
  row('CA', ['monthly', 'quarterly', 'annual'], 'last-day', () => taxWords.t('usFilingCalendar.mostAccountsFileQuarterlyLarger')),
  row('CO', ['monthly'], 20, () => taxWords.t('usFilingCalendar.homeRuleCitiesFileSeparately')),
  row('CT', ['monthly', 'quarterly', 'annual'], 'last-day', () => taxWords.t('usFilingCalendar.stateAssignsFrequencyFromTax')),
  row('DC', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.lowLiabilityAccountMayBe')),
  row('DE', [], 'none', () => taxWords.t('usFilingCalendar.noStateSalesTaxGross')),
  row('FL', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.stateAssignsLargerBusinessesFile')),
  row('GA', ['monthly'], 20, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('HI', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.generalExciseTaxStateAssigns')),
  row('ID', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.lowerFrequencyNeedsStatesApproval')),
  row('IL', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.quarterlyAnnualLowerLiability')),
  row('IN', ['monthly'], 20, () => taxWords.t('usFilingCalendar.largerAccountsFile20thLower')),
  row('IA', ['monthly', 'annual'], 'last-day', () => taxWords.t('usFilingCalendar.stateAssignsMonthlyFilersPay')),
  row('KS', ['monthly', 'quarterly', 'annual'], 25, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('KY', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('LA', ['monthly', 'quarterly'], 20, () => taxWords.t('usFilingCalendar.quarterlyAllowedLowAverages')),
  row('ME', ['monthly', 'quarterly', 'semiannual'], 15, () => taxWords.t('usFilingCalendar.oneEarliestDeadlinesFrequencyFollows')),
  row('MD', ['monthly', 'quarterly'], 20, () => taxWords.t('usFilingCalendar.frequencyMayChangeActivity')),
  row('MA', ['monthly', 'quarterly', 'annual'], 30, () => taxWords.t('usFilingCalendar.frequencyFollowsAnnualTaxLiability')),
  row('MI', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('MN', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('MS', ['monthly'], 20, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('MO', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.stateAssignsMonthlyQuarterlyAnnual')),
  row('MT', [], 'none', () => taxWords.t('usFilingCalendar.noStateSalesTaxResort')),
  row('NE', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('NV', ['monthly', 'quarterly', 'annual'], 'last-day', () => taxWords.t('usFilingCalendar.stateAssignsReturnDueLast')),
  row('NH', [], 'none', () => taxWords.t('usFilingCalendar.noStateSalesTaxMeals')),
  row('NJ', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('NM', ['monthly'], 25, () => taxWords.t('usFilingCalendar.grossReceiptsTax25thFollowing')),
  row('NY', ['quarterly', 'monthly', 'annual'], 20, () => taxWords.t('usFilingCalendar.quarterlyCommonCaseQuartersNot')),
  row('NC', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('ND', ['monthly', 'quarterly', 'annual'], 'last-day', () => taxWords.t('usFilingCalendar.stateAssignsReturnDueLast')),
  row('OH', ['monthly', 'quarterly', 'annual'], 23, () => taxWords.t('usFilingCalendar.stateAssigns23rdFollowingMonth')),
  row('OK', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('OR', [], 'none', () => taxWords.t('usFilingCalendar.noStateSalesTax')),
  row('PA', ['monthly', 'quarterly', 'semiannual'], 20, () => taxWords.t('usFilingCalendar.assignedEachNovemberFromJuly')),
  row('RI', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.quarterlyOptionExists')),
  row('SC', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('SD', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('TN', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('TX', ['quarterly', 'monthly', 'annual'], 20, () => taxWords.t('usFilingCalendar.quarterlyCommonMonthlyAbove500')),
  row('UT', ['monthly', 'quarterly', 'annual'], 'last-day', () => taxWords.t('usFilingCalendar.stateAssignsReturnDueLast')),
  row('VT', ['monthly', 'quarterly', 'annual'], 25, () => taxWords.t('usFilingCalendar.25thFollowingMonth')),
  row('VA', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('WA', ['monthly', 'quarterly', 'annual'], 25, () => taxWords.t('usFilingCalendar.stateAssigns25thFollowingMonth')),
  row('WV', ['monthly', 'quarterly', 'annual'], 20, () => taxWords.t('usFilingCalendar.stateAssignsFrequency')),
  row('WI', ['monthly', 'quarterly', 'annual'], 'last-day', () => taxWords.t('usFilingCalendar.stateAssignsEarlyMonthlyFilers')),
  row('WY', ['monthly', 'quarterly', 'annual'], 'last-day', () => taxWords.t('usFilingCalendar.stateAssignsReturnDueLast')),
];

export const US_FILING_CALENDAR_STATES = US_FILING_CALENDAR.map(r => r.state);
export const NO_STATE_FILING: string[] = US_FILING_CALENDAR.filter(r => r.dueDay === 'none').map(r => r.state);

export function filingCalendarRow(state: string): UsFilingCalendarRow | undefined {
  return US_FILING_CALENDAR.find(r => r.state === state.trim().toUpperCase());
}

/** True when the state has no state-level sales-tax return (AK DE MT NH OR). */
export function hasNoStateFiling(state: string): boolean {
  return filingCalendarRow(state)?.dueDay === 'none';
}

const DAY_MS = 86_400_000;
/** The date's weekday: 0 = Sunday … 6 = Saturday (1 January 1970 was a Thursday). */
const weekdayOf = (iso: string) => (Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY_MS) + 4) % 7;
const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const isLeap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
const monthLength = (year: number, month: number) => [31, isLeap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];

/**
 * The return date for a period (a month or a quarter) that ends on `periodEnd`: the state's day in
 * the **following** month ('last-day' = the last day of it), moved to the next Monday when it lands
 * on a weekend. Holidays are not known here — the state's own calendar still governs. Undefined for
 * a state with no state return or an unknown state.
 */
export function filingDueDate(state: string, periodEnd: string): string | undefined {
  const row = filingCalendarRow(state);
  if (!row || row.dueDay === 'none') return undefined;
  const end = String(periodEnd).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return undefined;
  const year = Number(end.slice(0, 4));
  const month = Number(end.slice(5, 7));
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const lastDay = monthLength(nextYear, nextMonth);
  const day = row.dueDay === 'last-day' ? lastDay : Math.min(row.dueDay, lastDay);
  const due = `${nextYear}-${String(nextMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (weekdayOf(due) === 6) return addDays(due, 2); // Saturday
  if (weekdayOf(due) === 0) return addDays(due, 1); // Sunday
  return due;
}

/** The rows a guard runs over: one per jurisdiction, a real day, a source and the tax states all present. */
export function filingCalendarProblems(rows: UsFilingCalendarRow[] = US_FILING_CALENDAR): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.state)) problems.push(`Two rows for ${row.state}.`);
    seen.add(row.state);
    if (!/^https:\/\//.test(row.source)) problems.push(`${row.state} has no https source.`);
    if (row.dueDay === 'none' && row.frequencies.length) problems.push(`${row.state} pays no state tax but lists frequencies.`);
    if (row.dueDay !== 'none' && !row.frequencies.length) problems.push(`${row.state} lists no frequency.`);
  }
  const taxStates = US_STATE_SALES_TAX.length;
  if (rows.length !== taxStates) problems.push(`Expected ${taxStates} rows (the rate table's states and DC), found ${rows.length}.`);
  return problems;
}
