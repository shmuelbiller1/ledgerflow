/**
 * D-36 (il-books): the Form 856 review worksheet/dataset and the NII Form 102 review totals,
 * hand-worked: which payments are included, which are excluded and under which reason and
 * currency, the exact blocker/notice/warning texts, and the totals in agorot.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FORM_856_REVIEW_HEADERS,
  form856Dataset,
  form856ReviewExport,
  type Form856ReviewPayment,
} from '../areas/tax/domain/tax/form856ReviewExport';
import { exactIlsCents, israel102Review, type Israel102ReviewRun } from '../areas/tax/domain/tax/israel102Review';

const pay = (id: string, fields: Partial<Form856ReviewPayment> = {}): Form856ReviewPayment => ({
  id, date: '2025-04-10', direction: 'made', contactId: 'v1', contactName: 'Cohen', contactTaxId: '51400011',
  amountCents: 100000, withheldCents: 5000, withholdingRatePercent: 5, withholdingCertificate: 'C-1', status: 'posted', currency: 'ILS', ...fields,
});
const NOTICES = [
  'Review worksheet only; NOT an Israeli Tax Authority Form 856 upload or filing.',
  'Verify complete posted payment history, withholding classifications, payer details and amounts with an accountant.',
  'Contains taxpayer identifiers: store and share the downloaded file securely.',
];

test('D-36 il-books: the 856 dataset sorts every left-out payment by reason, then currency', () => {
  const data = form856Dataset([
    pay('ok', { currency: undefined }),
    pay('ok2', { currency: ' ils ', amountCents: 5000, vatCents: 5000, withheldCents: 5000 }), // VAT and withholding may equal the amount
    pay('draft', { status: 'draft', currency: 'ils' }),
    pay('draft-usd', { status: 'draft', currency: 'USD', amountCents: 300, withheldCents: 30 }),
    pay('usd', { currency: 'USD', amountCents: 2000, withheldCents: 200 }),
    pay('usd2', { currency: 'usd', amountCents: 1000, withheldCents: 100 }),
    pay('eur', { currency: 'EUR', amountCents: 700, withheldCents: 70 }),
    pay('bad-code', { currency: 'SHEKEL', amountCents: 10, withheldCents: 1 }),
    pay('bad-date', { date: '2025-02-30' }),
    pay('vat-over', { amountCents: 100, vatCents: 101, withheldCents: 1 }),
    pay('neg', { amountCents: -100, withheldCents: 1 }),
    pay('frac', { amountCents: 100.5, withheldCents: 1 }),
    pay('last-year', { date: '2024-12-31' }),
    pay('received', { direction: 'received' }),
  ], '2025', ' ils ');
  assert.deepEqual(data.included.map(payment => payment.id), ['ok', 'ok2']);
  // invalid (ILS): bad-date 1,000.00 + vat-over 1.00 + neg −1.00 (a safe integer, so it is added) + frac 0 (100.5 is
  // not a safe integer, so it adds nothing) = 1,000.00 paid; withheld 50.00 + 0.01 × 3 = 50.03
  assert.deepEqual(data.excluded, [
    { reason: 'unposted', currency: 'ILS', payments: 1, paidCents: 100000, withheldCents: 5000 },
    { reason: 'unposted', currency: 'USD', payments: 1, paidCents: 300, withheldCents: 30 },
    { reason: 'currency', currency: 'EUR', payments: 1, paidCents: 700, withheldCents: 70 },
    { reason: 'currency', currency: 'SHEKEL', payments: 1, paidCents: 10, withheldCents: 1 },
    { reason: 'currency', currency: 'USD', payments: 2, paidCents: 3000, withheldCents: 300 },
    { reason: 'invalid', currency: 'ILS', payments: 4, paidCents: 100000, withheldCents: 5003 },
  ]);
  assert.deepEqual(data.blockers, [
    'A draft or unverified-status payment has withholding in this year.',
    'Foreign/unknown-currency payments require verified conversion before this worksheet can be exported.',
    'A withholding payment has an invalid date.',
    'A payment has invalid minor-unit amounts or inconsistent VAT/withholding.',
  ]);
});

test('D-36 il-books: each invalid-payment reason on its own', () => {
  const only = (payment: Form856ReviewPayment) => form856Dataset([payment], '2025', 'ILS').blockers;
  const amounts = 'A payment has invalid minor-unit amounts or inconsistent VAT/withholding.';
  assert.deepEqual(only(pay('d', { date: '2025-13-01' })), ['A withholding payment has an invalid date.']);
  assert.deepEqual(only(pay('d', { date: '2025-04-10T09:00:00Z' })), ['A withholding payment has an invalid date.']);
  assert.deepEqual(only(pay('w', { withheldCents: 100001 })), [amounts]);
  assert.deepEqual(only(pay('v', { vatCents: -1 })), [amounts]);
  assert.deepEqual(only(pay('v', { vatCents: 0.5 })), [amounts]);
  assert.deepEqual(only(pay('a', { amountCents: 2 ** 53 })), [amounts]);
  assert.deepEqual(only(pay('fine', { vatCents: 0 })), []);
  assert.deepEqual(form856Dataset([], '2025', 'ILS'), { included: [], currency: 'ILS', excluded: [], blockers: [] });
  assert.deepEqual(form856Dataset([], '0000', 'ILSX').blockers, ['Select a valid four-digit tax year.', 'A valid home currency is required.']);
  for (const year of ['20255', 'x2025', '2025x', '']) {
    assert.deepEqual(form856Dataset([], year, 'ILS').blockers, ['Select a valid four-digit tax year.'], year);
  }
  for (const home of ['xILS', 'ILSx', 'IL']) {
    assert.deepEqual(form856Dataset([], '2025', home).blockers, ['A valid home currency is required.'], home);
  }
  assert.equal(form856Dataset([pay('x', { currency: 'xUSD' })], '2025', 'USD').excluded[0].reason, 'currency');
  assert.equal(form856Dataset([pay('x', { currency: 'USDx' })], '2025', 'USD').excluded[0].reason, 'currency');
});

test('D-36 il-books: the 856 review worksheet, row by row', () => {
  const out = form856ReviewExport([
    pay('a', { amountCents: 123456, withheldCents: 6173 }),
    pay('b', { date: '2025-06-01', withholdingCertificate: 'C-2' }),
    pay('c', { contactId: 'v2', contactName: 'Aleph', contactTaxId: ' ', withholdingCertificate: '', amountCents: 40000, withheldCents: 0, withholdingRatePercent: 0 }),
  ], '2025', 'ILS');
  assert.equal(out.readyForFiling, false);
  assert.equal(out.canDownloadForReview, true);
  assert.deepEqual(out.blockers, []);
  assert.deepEqual(out.headers, FORM_856_REVIEW_HEADERS);
  assert.deepEqual([...FORM_856_REVIEW_HEADERS], [
    'Tax year', 'Vendor reference', 'Vendor', 'Tax ID (sensitive)', 'Payments', 'Paid', 'Withholding base', 'Withheld',
    'Effective rate %', 'Recorded certificates', 'Months', 'Payments missing certificate',
  ]);
  // Cohen: 1,234.56 + 1,000.00 = 2,234.56 paid; 61.73 + 50.00 = 111.73 withheld → 111.73 / 2,234.56 = 5.00%
  assert.deepEqual(out.rows, [
    ['2025', 'v2', 'Aleph', ' ', '1', '400.00', '400.00', '0.00', '0', '', '2025-04', '1'],
    ['2025', 'v1', 'Cohen', '51400011', '2', '2234.56', '2234.56', '111.73', '5', 'C-1 C-2', '2025-04 2025-06', '0'],
  ]);
  assert.deepEqual(out.notices, [
    ...NOTICES,
    'Some vendors have no recorded tax ID; identify and verify them before filing.',
    'Some payments lack a recorded withholding certificate; check the underlying payments.',
  ]);

  const clean = form856ReviewExport([pay('a')], '2025', 'ILS');
  assert.deepEqual(clean.notices, NOTICES);
  assert.equal(clean.canDownloadForReview, true);
  const nothing = form856ReviewExport([], '2025', 'ILS');
  assert.equal(nothing.canDownloadForReview, false);
  assert.deepEqual(nothing.rows, []);
  assert.deepEqual(nothing.notices, NOTICES);
});

test('D-36 il-books: blocked worksheets carry no rows, unsafe aggregated totals included', () => {
  const draft = form856ReviewExport([pay('a'), pay('d', { status: 'draft' })], '2025', 'ILS');
  assert.equal(draft.canDownloadForReview, false);
  assert.deepEqual(draft.rows, []);
  assert.deepEqual(draft.blockers, ['A draft or unverified-status payment has withholding in this year.']);
  // two safe 5e15 payments overflow the safe-integer range once added together
  const huge = form856ReviewExport([pay('h1', { amountCents: 5e15, withheldCents: 1 }), pay('h2', { amountCents: 5e15, withheldCents: 1 })], '2025', 'ILS');
  assert.deepEqual(huge.blockers, ['The aggregated report contains invalid or unsafe totals.']);
  assert.deepEqual(huge.rows, []);
  assert.equal(huge.canDownloadForReview, false);
});

const run = (id: string, fields: Partial<Israel102ReviewRun> = {}): Israel102ReviewRun => ({
  id, period: '2025-03', status: 'processed', currency: 'ILS', employeeCount: 2, sourceReviewed: true,
  incomeTaxWithheldCents: 150000, nationalEmployeeCents: 70000, nationalEmployerCents: 90000, healthEmployeeCents: 50000, ...fields,
});
const WARNINGS = [
  'Review-only preview, not a filed Form 102 or an approved payroll calculation.',
  'Income-tax withholding is separate from National Insurance Form 102 reporting.',
  'Verify residency, payroll classifications, deductions and the complete month with your accountant.',
];

test('D-36 il-books: Form 102 review totals in agorot, worked by hand', () => {
  const out = israel102Review([
    run('r1'),
    run('r2', { currency: ' ils ', employeeCount: 1, incomeTaxWithheldCents: 0, nationalEmployeeCents: 1, nationalEmployerCents: 2, healthEmployeeCents: 3 }),
    run('r3', { status: 'draft' }),
    run('r4', { period: '2025-04' }),
  ], '2025-03');
  // NII: 700.00 + 0.01 employee, 900.00 + 0.02 employer, 500.00 + 0.03 health = 2,100.06
  assert.deepEqual(out, {
    readyForFiling: false, canReview: true, period: '2025-03', runCount: 2, employeeOccurrences: 3,
    incomeTaxWithheldCents: 150000, nationalEmployeeCents: 70001, nationalEmployerCents: 90002, healthEmployeeCents: 50003,
    nationalAndHealthCents: 210006,
    warnings: [...WARNINGS, 'Draft, awaiting-approval, reversed or rejected runs are excluded.'],
    errors: [],
  });
  const empty = israel102Review([], '2025-03');
  assert.equal(empty.canReview, false);
  assert.deepEqual(empty.warnings, [...WARNINGS, 'No posted reviewed payroll runs are available for this month.']);
  assert.deepEqual(empty.errors, []);
});

test('D-36 il-books: every Form 102 refusal zeroes the totals', () => {
  const out = israel102Review([
    run('r1'),
    run('r1', { currency: 'USD', sourceReviewed: false, employeeCount: 0 }),
    run(' ', { employeeCount: 1.5, incomeTaxWithheldCents: -1, nationalEmployeeCents: 1.5, nationalEmployerCents: undefined, healthEmployeeCents: Number.NaN }),
  ], '2025-03');
  assert.deepEqual(out.errors, [
    'Duplicate or missing pay-run identifier.',
    'Only independently reviewed ILS payroll amounts are supported.',
    'One or more runs lack confirmation of source figures and Israeli-resident employee scope.',
    'Each run needs a valid positive employee count.',
    'Missing or invalid exact-cent incomeTaxWithheldCents on a posted run.',
    'Missing or invalid exact-cent nationalEmployeeCents on a posted run.',
    'Missing or invalid exact-cent nationalEmployerCents on a posted run.',
    'Missing or invalid exact-cent healthEmployeeCents on a posted run.',
  ]);
  assert.equal(out.canReview, false);
  assert.deepEqual(
    [out.runCount, out.employeeOccurrences, out.incomeTaxWithheldCents, out.nationalEmployeeCents, out.nationalEmployerCents, out.healthEmployeeCents, out.nationalAndHealthCents],
    [0, 0, 0, 0, 0, 0, 0],
  );
  assert.deepEqual(israel102Review([run('r', { employeeCount: -1 })], '2025-03').errors, ['Each run needs a valid positive employee count.']);
  assert.deepEqual(israel102Review([run('r', { incomeTaxWithheldCents: '5' as never })], '2025-03').errors, ['Missing or invalid exact-cent incomeTaxWithheldCents on a posted run.']);
  for (const period of ['2025-13', '2025-00', '1999-03', '2025-3', 'x2025-03', '2025-03x']) {
    assert.deepEqual(israel102Review([], period).errors, ['Choose a valid YYYY-MM payroll month.'], period);
  }
  assert.deepEqual(israel102Review([], '2025-12').errors, []);
  // each run safe, the running total not
  const big = israel102Review([run('a', { nationalEmployeeCents: 2 ** 52 }), run('b', { nationalEmployeeCents: 2 ** 52 })], '2025-03');
  assert.deepEqual(big.errors, ['Total exceeds safe integer minor units.', 'National Insurance and health total is outside safe integer minor units.']);
  // employee, employer and health each safe, their sum not
  const sum = israel102Review([run('a', { nationalEmployeeCents: 2 ** 52, nationalEmployerCents: 2 ** 52, healthEmployeeCents: 0 })], '2025-03');
  assert.deepEqual(sum.errors, ['National Insurance and health total is outside safe integer minor units.']);
});

test('D-36 il-books: typed shekel amounts to agorot without floating-point rounding', () => {
  assert.equal(exactIlsCents('0'), 0);
  assert.equal(exactIlsCents('1234.5'), 123450);
  assert.equal(exactIlsCents(' 1234.56 '), 123456);
  assert.equal(exactIlsCents('999999999999.99'), 99999999999999);
  assert.equal(exactIlsCents('1000000000000'), undefined); // 13 whole digits
  assert.equal(exactIlsCents('0.1'), 10);
  assert.equal(exactIlsCents('01'), undefined);
  assert.equal(exactIlsCents('1.234'), undefined);
  assert.equal(exactIlsCents('1.'), undefined);
  assert.equal(exactIlsCents('-1'), undefined);
  assert.equal(exactIlsCents('x1'), undefined);
  assert.equal(exactIlsCents('1x'), undefined);
  assert.equal(exactIlsCents(undefined), undefined);
});
