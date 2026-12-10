/**
 * D-36 (il-tax): the Israeli advance income-tax calendar (section 175) read whole — every month's name in both
 * languages, February in a leap year and in a century year, and a 15th that falls on Friday or Shabbat moved to Sunday.
 * The weekdays are checked against a printed calendar: 15 March 2024 was a Friday, 15 June 2024 a Saturday,
 * 15 November 2024 a Friday; 15 July 2028 is a Saturday and 15 September 2028 a Friday.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IL_ADVANCE_TAX_SCHEDULE, ilAdvanceTaxCalendarCsvRows, ilAdvanceTaxEstimateCents, ilAdvanceTaxPeriods, ilAdvanceTaxPeriodStatus, ilAdvanceTaxProblems,
} from '../lib/tax/ilAdvanceTaxCalendar';

const BASIS = 'Section 175, Income Tax Ordinance [New Version], 5721-1961';
const ITA = 'https://www.gov.il/he/departments/israel_tax_authority';

test('D-36 il-tax: a monthly calendar, month by month, in both languages', () => {
  assert.deepEqual(ilAdvanceTaxCalendarCsvRows(2024, 'monthly'), [
    ['2024-01', 'January 2024', 'ינואר 2024', '2024-01-01', '2024-01-31', '2024-02-15', '2024-02-15', 'No', 'monthly', BASIS, ITA],
    ['2024-02', 'February 2024', 'פברואר 2024', '2024-02-01', '2024-02-29', '2024-03-15', '2024-03-17', 'Yes (moved to Sunday)', 'monthly', BASIS, ITA],
    ['2024-03', 'March 2024', 'מרץ 2024', '2024-03-01', '2024-03-31', '2024-04-15', '2024-04-15', 'No', 'monthly', BASIS, ITA],
    ['2024-04', 'April 2024', 'אפריל 2024', '2024-04-01', '2024-04-30', '2024-05-15', '2024-05-15', 'No', 'monthly', BASIS, ITA],
    ['2024-05', 'May 2024', 'מאי 2024', '2024-05-01', '2024-05-31', '2024-06-15', '2024-06-16', 'Yes (moved to Sunday)', 'monthly', BASIS, ITA],
    ['2024-06', 'June 2024', 'יוני 2024', '2024-06-01', '2024-06-30', '2024-07-15', '2024-07-15', 'No', 'monthly', BASIS, ITA],
    ['2024-07', 'July 2024', 'יולי 2024', '2024-07-01', '2024-07-31', '2024-08-15', '2024-08-15', 'No', 'monthly', BASIS, ITA],
    ['2024-08', 'August 2024', 'אוגוסט 2024', '2024-08-01', '2024-08-31', '2024-09-15', '2024-09-15', 'No', 'monthly', BASIS, ITA],
    ['2024-09', 'September 2024', 'ספטמבר 2024', '2024-09-01', '2024-09-30', '2024-10-15', '2024-10-15', 'No', 'monthly', BASIS, ITA],
    ['2024-10', 'October 2024', 'אוקטובר 2024', '2024-10-01', '2024-10-31', '2024-11-15', '2024-11-17', 'Yes (moved to Sunday)', 'monthly', BASIS, ITA],
    ['2024-11', 'November 2024', 'נובמבר 2024', '2024-11-01', '2024-11-30', '2024-12-15', '2024-12-15', 'No', 'monthly', BASIS, ITA],
    ['2024-12', 'December 2024', 'דצמבר 2024', '2024-12-01', '2024-12-31', '2025-01-15', '2025-01-15', 'No', 'monthly', BASIS, ITA],
  ]);
});

test('D-36 il-tax: a bimonthly calendar in a leap year, and the years it answers', () => {
  assert.deepEqual(ilAdvanceTaxCalendarCsvRows(2028, 'bimonthly').map(r => r.slice(0, 9)), [
    ['2028-01-02', 'Jan–Feb 2028', 'ינואר–פברואר 2028', '2028-01-01', '2028-02-29', '2028-03-15', '2028-03-15', 'No', 'bimonthly'],
    ['2028-03-04', 'Mar–Apr 2028', 'מרץ–אפריל 2028', '2028-03-01', '2028-04-30', '2028-05-15', '2028-05-15', 'No', 'bimonthly'],
    ['2028-05-06', 'May–Jun 2028', 'מאי–יוני 2028', '2028-05-01', '2028-06-30', '2028-07-15', '2028-07-16', 'Yes (moved to Sunday)', 'bimonthly'],
    ['2028-07-08', 'Jul–Aug 2028', 'יולי–אוגוסט 2028', '2028-07-01', '2028-08-31', '2028-09-15', '2028-09-17', 'Yes (moved to Sunday)', 'bimonthly'],
    ['2028-09-10', 'Sep–Oct 2028', 'ספטמבר–אוקטובר 2028', '2028-09-01', '2028-10-31', '2028-11-15', '2028-11-15', 'No', 'bimonthly'],
    ['2028-11-12', 'Nov–Dec 2028', 'נובמבר–דצמבר 2028', '2028-11-01', '2028-12-31', '2029-01-15', '2029-01-15', 'No', 'bimonthly'],
  ]);
  // 1900 is not a leap year (a century), 2000 is (divisible by 400); outside 1900..2100 or a fraction: no calendar
  assert.deepEqual([1900, 2000, 2100].map(y => ilAdvanceTaxPeriods(y, 'bimonthly')[0].endDate), ['1900-02-28', '2000-02-29', '2100-02-28']);
  for (const y of [1899, 2101, 2026.5]) assert.deepEqual(ilAdvanceTaxPeriods(y, 'monthly'), []);
});

test('D-36 il-tax: a period is upcoming before its first day, due soon in the last 15 days, past after the due day', () => {
  const jan = ilAdvanceTaxPeriods(2026, 'monthly')[0];
  assert.equal(jan.adjustedDueDate, '2026-02-15');
  assert.deepEqual(['2025-12-31', '2026-01-01', '2026-01-30', '2026-01-31', '2026-02-15', '2026-02-16'].map(d => ilAdvanceTaxPeriodStatus(jan, d)),
    ['upcoming', 'active', 'active', 'due-soon', 'due-soon', 'past']);
});

test('D-36 il-tax: the estimate is turnover × rate, and nothing for a figure out of the safe range', () => {
  // ₪100,000 at 30% = ₪30,000; 10^17 agorot at 100% is past the safe-integer range, so no estimate
  assert.equal(ilAdvanceTaxEstimateCents(10_000_000, 30), 3_000_000);
  assert.equal(ilAdvanceTaxEstimateCents(1e17, 100), 0);
});

test('D-36 il-tax: the schedule checks itself', () => {
  const rows = () => IL_ADVANCE_TAX_SCHEDULE.map(r => ({ ...r }));
  const [bi, mo] = rows();
  assert.deepEqual(ilAdvanceTaxProblems(null as never), ['Expected exactly 2 schedule rows (monthly and bimonthly), found 0.']);
  assert.deepEqual(ilAdvanceTaxProblems([bi, mo, bi]), ['Expected exactly 2 schedule rows (monthly and bimonthly), found 3.']);
  assert.deepEqual(ilAdvanceTaxProblems([{ ...bi, frequency: 'weekly' as never }, mo]), ['Unknown frequency: weekly']);
  assert.deepEqual(ilAdvanceTaxProblems([mo, mo]), ['Duplicate frequency row: monthly']);
  assert.deepEqual(ilAdvanceTaxProblems([{ ...bi, statutoryDueDay: 14 as never }, mo]), ['Statutory due day must be 15, got 14']);
  assert.deepEqual(ilAdvanceTaxProblems([{ ...bi, source: 'see https://x' }, mo]), ['Row bimonthly needs an HTTPS source URL.']);
  for (const validFrom of ['x2000-01-01', '2000-01-01x', '']) assert.deepEqual(ilAdvanceTaxProblems([{ ...bi, validFrom }, mo]), ['Row bimonthly needs a valid YYYY-MM-DD validFrom.']);
});
