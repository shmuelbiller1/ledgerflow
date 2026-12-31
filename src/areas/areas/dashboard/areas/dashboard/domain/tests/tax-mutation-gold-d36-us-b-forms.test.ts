/**
 * D-36 (us-b): the year-end worksheets and the reference tables' own checks, read to the letter. Amounts are worked
 * by hand: $50,000 of wages is 5,000,000 cents, Social Security 6.2% of it is $3,100, Medicare 1.45% is $725; the
 * 2026 ordinary 1099 floor is $2,000 (200,000 cents), $600 through 2025, royalties $10, attorney proceeds $600.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { exactW2Cents, usW2Review, US_W2_REVIEW_HEADERS, type W2ReviewEmployee } from '../areas/tax/domain/tax/usW2Review';
import { certificateReminderDraft, certificateReminderRows, needsCertificateReminder, type CertificateReminderRow } from '../areas/tax/domain/tax/certificateReminder';
import { build1099Preview, threshold1099Cents, us1099ReviewCsvRows, type Form1099Total } from '../areas/tax/domain/tax/us1099Preview';
import { is1099Reportable, threshold1099CentsFor, threshold1099Row, us1099ThresholdProblems, US_1099_THRESHOLDS } from '../areas/tax/domain/tax/us1099Thresholds';
import { formatMileageRateUsd, mileageRateForYear, mileageRateOn, usMileageRateProblems, US_MILEAGE_RATES } from '../areas/tax/domain/tax/usMileageRates';
import { certificateTypeName, exemptionCertificateProblems, SST_MEMBER_STATES, US_EXEMPTION_CERTIFICATE_TYPES } from '../areas/tax/domain/tax/usExemptionCertificates';
import { checkUsTaxId, formatUsTaxIdForInput, maskUsTaxId, usTaxIdWarning } from '../areas/tax/domain/tax/usTaxIdFormat';
import { marketplaceFacilitatorRow } from '../areas/tax/domain/tax/usMarketplaceFacilitator';
import { usNexusWatch, type NexusSaleDocument } from '../areas/tax/domain/tax/usNexusWatch';

const error = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  assert.fail('no error');
};

const NOTICES = [
  'Review worksheet only; NOT an IRS Form W-2 or SSA EFW2 submission file.',
  'Verify the full calendar-year payroll history and reconcile with Forms 941 and W-3.',
  'Boxes 7-20, employer and employee official identifiers, addresses, correction rules and special wage treatments are not included.',
  'No social security numbers are included. Share the downloaded file only with authorised payroll reviewers.',
];
const TIPS = 'A nonzero box 4 with zero box 3 may require separately documented Social Security tips.';
const ann = (over: Partial<W2ReviewEmployee> = {}): W2ReviewEmployee => ({
  employeeId: 'E1', name: 'Ann', currency: ' usd ', sourceReviewed: true,
  box1Cents: 5_000_000, box2Cents: 600_000, box3Cents: 5_000_000, box4Cents: 310_000, box5Cents: 5_000_000, box6Cents: 72_500, ...over,
});
const blockers = (rows: W2ReviewEmployee[], year = 2026) => usW2Review(rows, year).blockers;

test('D-36 us-b W-2: a clean worksheet, sorted by name then reference, every box in dollars', () => {
  assert.deepEqual(usW2Review([ann({ employeeId: 'E2', name: 'Bob' }), ann({ employeeId: 'E9' }), ann()], 2025), {
    readyForFiling: false,
    canDownloadForReview: true,
    year: 2025,
    blockers: [],
    notices: NOTICES,
    headers: US_W2_REVIEW_HEADERS,
    rows: [
      ['2025', 'E1', 'Ann', '50000.00', '6000.00', '50000.00', '3100.00', '50000.00', '725.00', 'REVIEW ONLY — NOT SSA/IRS'],
      ['2025', 'E9', 'Ann', '50000.00', '6000.00', '50000.00', '3100.00', '50000.00', '725.00', 'REVIEW ONLY — NOT SSA/IRS'],
      ['2025', 'E2', 'Bob', '50000.00', '6000.00', '50000.00', '3100.00', '50000.00', '725.00', 'REVIEW ONLY — NOT SSA/IRS'],
    ],
  });
});

test('D-36 us-b W-2: each blocker in its own words, once, and no rows while any stands', () => {
  const refused = usW2Review([ann()], 2024);
  assert.deepEqual([refused.blockers, refused.canDownloadForReview, refused.rows], [['Only independently reviewed 2025 and 2026 tax-year worksheets are supported.'], false, []]);
  assert.deepEqual(blockers([]), ['There are no employee wage figures to review.']);
  const missing = 'An employee reference or name is missing.';
  assert.deepEqual(blockers([ann({ employeeId: '' })]), [missing]);
  assert.deepEqual(blockers([ann({ employeeId: '  ' })]), [missing]);
  assert.deepEqual(blockers([ann({ name: ' ' })]), [missing]);
  assert.deepEqual(blockers([ann(), ann(), ann()]), ['An employee appears more than once in the selected tax year.']);
  assert.deepEqual(blockers([ann({ contractor: true })]), ['Contractor payments do not belong on this employee worksheet.']);
  assert.deepEqual(blockers([ann({ currency: 'EUR' })]), ['Only reviewed USD wage figures are supported.']);
  assert.deepEqual(blockers([ann({ sourceReviewed: false })]), ['Each employee needs independent source-figure confirmation.']);
  const boxes = 'All six boxes must have safe, nonnegative, exact-cent values; blanks are not zero.';
  // a box that cannot be read stops that employee's other checks (box 5 below box 3 is not also reported)
  assert.deepEqual(blockers([ann({ box6Cents: undefined, box5Cents: 1 })]), [boxes]);
  assert.deepEqual(blockers([ann({ box1Cents: -1 })]), [boxes]);
  assert.deepEqual(blockers([ann({ box2Cents: 1.5 })]), [boxes]);
  const huge = Number.MAX_SAFE_INTEGER;
  assert.deepEqual(blockers([ann({ box1Cents: huge, box2Cents: huge, box3Cents: huge, box4Cents: huge, box5Cents: huge, box6Cents: huge })]), [
    'An employee has amounts outside the safe integer range.',
    'Box 3 exceeds the selected year’s Social Security wage base; review tips and wage treatment.',
  ]);
  // the wage base: $184,500 in 2026, $176,100 in 2025; reaching it is fine
  const base = 'Box 3 exceeds the selected year’s Social Security wage base; review tips and wage treatment.';
  assert.deepEqual(blockers([ann({ box3Cents: 18_450_000, box5Cents: 18_450_000 })]), []);
  assert.deepEqual(blockers([ann({ box3Cents: 18_450_001, box5Cents: 18_450_001 })]), [base]);
  assert.deepEqual(blockers([ann({ box3Cents: 17_610_001, box5Cents: 17_610_001 })], 2025), [base]);
  assert.deepEqual(blockers([ann({ box5Cents: 4_999_999 })]), ['Medicare wages (box 5) cannot be below Social Security wages (box 3).']);
  assert.deepEqual(blockers([ann({ box3Cents: 0, box4Cents: 0, box5Cents: 0, box6Cents: 1 })]), ['Medicare tax withheld (box 6) needs corresponding Medicare wages in box 5.']);
  assert.deepEqual(blockers([ann({ box3Cents: 0, box4Cents: 0, box5Cents: 0, box6Cents: 0 })]), []);
  // box 4 with no box 3 is a notice, once however many employees have it; it does not block
  const tips = usW2Review([ann({ box3Cents: 0 }), ann({ employeeId: 'E2', box3Cents: 0 })], 2026);
  assert.deepEqual([tips.blockers, tips.notices, tips.rows.length], [[], [...NOTICES, TIPS], 2]);
  assert.deepEqual(usW2Review([ann({ box3Cents: 0, box4Cents: 0 })], 2026).notices, NOTICES);
});

test('D-36 us-b W-2: typed dollars become cents exactly, or nothing', () => {
  assert.equal(exactW2Cents('1234.5'), 123_450);
  assert.equal(exactW2Cents(' 12.34 '), 1_234);
  assert.equal(exactW2Cents('0'), 0);
  assert.equal(exactW2Cents('0.05'), 5);
  assert.equal(exactW2Cents('999999999999.99'), 99_999_999_999_999);
  for (const raw of [undefined, '', '01', '1.234', '1.', '.5', '-1', '1e3', 'x1', '1x', '1000000000000', '1,000']) assert.equal(exactW2Cents(raw), undefined, String(raw));
});

const reminder = (over: Partial<CertificateReminderRow> = {}): CertificateReminderRow => ({
  id: 'C1', customer: 'Acme Ltd', number: ' NY-123 ', expires: '2026-12-01', state: 'Expiring within 30 days', email: ' buyer@acme.test ', ...over,
});

test('D-36 us-b: a certificate reminder is drafted only for an expired, expiring or undated certificate', () => {
  assert.deepEqual((['Expired', 'Expiring within 30 days', 'No expiry recorded', 'Needs review', 'Current by recorded date'] as const).map(needsCertificateReminder), [true, true, true, false, false]);
  const body = [
    'Hello Acme Ltd,',
    '',
    'Our records show the following tax exemption certificate: number NY-123, expiry 2026-12-01 (checked on 2026-11-20).',
    'Please send us a current tax exemption certificate so we can keep the account in order.',
    'This letter is a request only; it is not a decision about your tax status.',
    '',
    'Kind regards,\nBooks & Co',
  ].join('\n');
  const subject = 'Request for an updated tax exemption certificate — Acme Ltd';
  assert.deepEqual(certificateReminderDraft(reminder(), 'en', { entityName: ' Books & Co ', today: '2026-11-20' }), {
    id: 'C1', customer: 'Acme Ltd', language: 'en', subject, body,
    mailto: `mailto:buyer@acme.test?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`,
  });
  const he = certificateReminderDraft(reminder({ id: undefined, number: ' ', expires: '', state: 'No expiry recorded', email: '  ' }), 'he', { today: '2026-11-20' });
  assert.deepEqual(he, {
    id: 'Acme Ltd', customer: 'Acme Ltd', language: 'he',
    subject: 'בקשה לאישור פטור ממס מעודכן — Acme Ltd',
    body: [
      'שלום Acme Ltd,',
      '',
      'ברשומותינו לא נרשם תוקף לאישור הפטור ממס שלכם: מספר לא נרשם, תוקף לא נרשם (נבדק ב-2026-11-20).',
      'לשם המשך העבודה התקינה אנא שלחו לנו אישור פטור ממס בתוקף.',
      'מסמך זה הוא בקשה בלבד ואינו מהווה קביעה בדבר חבות המס שלכם.',
      '',
      'בברכה,',
    ].join('\n'),
  });
  assert.match(certificateReminderDraft(reminder({ state: 'Expired' }), 'he', { entityName: 'ספרים', today: '2026-11-20' })!.body, /ברשומותינו נרשם תוקף .* מספר NY-123, תוקף 2026-12-01 [^]*\n\nבברכה,\nספרים$/);
  const plain = certificateReminderDraft(reminder({ number: '', expires: ' ', email: undefined }), 'en', { entityName: '  ', today: '2026-11-20' })!;
  assert.match(plain.body, /number not recorded, expiry not recorded \(checked on 2026-11-20\)[^]*\n\nKind regards,$/);
  assert.equal('mailto' in plain, false);
  assert.equal(certificateReminderDraft(reminder({ state: 'Current by recorded date' }), 'en', { today: '2026-11-20' }), null);
  assert.deepEqual(certificateReminderRows([
    reminder({ id: 'A', state: 'Needs review' }), reminder({ id: 'B', state: 'Expired' }), reminder({ id: 'C', state: 'Current by recorded date' }), reminder({ id: 'D' }),
  ], 'en', { today: '2026-11-20' }).map(d => d.id), ['B', 'D']);
});

const paid = (vendorId: string, vendorName: string, form: Form1099Total['form'], box: Form1099Total['box'], paidCents: number, tinLastFour?: string): Form1099Total => ({
  vendorId, vendorName, form, box, paidCents, ...(tinLastFour === undefined ? {} : { tinLastFour }),
});

test('D-36 us-b 1099: each form and box has its floor for the year; an unsupported year or box is refused', () => {
  assert.equal(threshold1099Cents(2025, '1099-NEC', '1a'), 60_000);
  assert.equal(threshold1099Cents(2026, '1099-NEC', '1a'), 200_000);
  assert.equal(threshold1099Cents(2027, '1099-NEC', '1a'), 210_000);
  assert.equal(threshold1099Cents(2027, '1099-MISC', '1'), 210_000);
  assert.equal(threshold1099Cents(2026, '1099-MISC', '1'), 200_000);
  assert.equal(threshold1099Cents(2020, '1099-MISC', '3'), 60_000);
  assert.equal(threshold1099Cents(2027, '1099-MISC', '2'), 1_000);
  assert.equal(threshold1099Cents(2026, '1099-MISC', '10'), 60_000);
  for (const year of [2019, 2100, 2026.5]) assert.equal(error(() => threshold1099Cents(year, '1099-NEC', '1a')), 'Unsupported 1099 tax year.');
  assert.equal(threshold1099Cents(2099, '1099-MISC', '2'), 1_000);
  assert.equal(error(() => threshold1099Cents(2026, '1099-NEC', '1')), '1099-NEC box must be 1a.');
  assert.equal(error(() => threshold1099Cents(2026, '1099-MISC', '1a')), 'Unsupported 1099-MISC box.');
  assert.equal(error(() => threshold1099Cents(2028, '1099-NEC', '1a')), 'No IRS 1099 threshold is recorded for 2028 yet; the ordinary floor is inflation-adjusted after 2026.');
});

test('D-36 us-b 1099: payments are added per payee, form and box; at the floor a form is drafted, below it is counted out', () => {
  const preview = build1099Preview([
    paid('V1', 'Zed', '1099-NEC', '1a', 150_000),
    paid('V1', 'Zed', '1099-NEC', '1a', 50_000),
    paid('V2', 'Amy', '1099-NEC', '1a', 199_999),
    paid('V3', 'Bob', '1099-MISC', '1', 250_000, '1234'),
    paid('V3', 'Bob', '1099-MISC', '2', 1_000, '1234'),
    paid('V4', 'Cal', '1099-MISC', '10', 59_999),
    paid('V0', 'Bob', '1099-MISC', '10', 60_000),
  ], 2026);
  assert.deepEqual(preview, {
    forms: [
      { vendorId: 'V0', vendorName: 'Bob', form: '1099-MISC', box: '10', amountCents: 60_000, thresholdCents: 60_000, taxYear: 2026, tinLastFour: undefined, needsTaxDetails: true },
      { vendorId: 'V3', vendorName: 'Bob', form: '1099-MISC', box: '1', amountCents: 250_000, thresholdCents: 200_000, taxYear: 2026, tinLastFour: '1234', needsTaxDetails: true },
      { vendorId: 'V3', vendorName: 'Bob', form: '1099-MISC', box: '2', amountCents: 1_000, thresholdCents: 1_000, taxYear: 2026, tinLastFour: '1234', needsTaxDetails: true },
      { vendorId: 'V1', vendorName: 'Zed', form: '1099-NEC', box: '1a', amountCents: 200_000, thresholdCents: 200_000, taxYear: 2026, tinLastFour: undefined, needsTaxDetails: true },
    ],
    // one payee's boxes on one MISC are one form: V0 and V3 are two forms, $600 + $2,500 + $10 = $3,110
    form1096: [
      { form: '1099-NEC', taxYear: 2026, forms: 1, totalCents: 200_000 },
      { form: '1099-MISC', taxYear: 2026, forms: 2, totalCents: 311_000 },
    ],
    excluded: 2,
    filingReady: false,
  });
  assert.deepEqual(us1099ReviewCsvRows(preview), [
    [2026, '1099-MISC', '10', 'V0', 'Bob', 'MISSING', '600.00', 'REVIEW ONLY — NOT IRIS'],
    [2026, '1099-MISC', '1', 'V3', 'Bob', '****1234', '2500.00', 'REVIEW ONLY — NOT IRIS'],
    [2026, '1099-MISC', '2', 'V3', 'Bob', '****1234', '10.00', 'REVIEW ONLY — NOT IRIS'],
    [2026, '1099-NEC', '1a', 'V1', 'Zed', 'MISSING', '2000.00', 'REVIEW ONLY — NOT IRIS'],
  ]);
  assert.equal(error(() => build1099Preview([], 2019)), 'Unsupported 1099 tax year.');
  const invalid = 'Invalid 1099 vendor or whole-cent total.';
  assert.equal(error(() => build1099Preview([paid('', 'Amy', '1099-NEC', '1a', 1)], 2026)), invalid);
  assert.equal(error(() => build1099Preview([paid('V', ' ', '1099-NEC', '1a', 1)], 2026)), invalid);
  assert.equal(error(() => build1099Preview([paid('V', 'Amy', '1099-NEC', '1a', 1.5)], 2026)), invalid);
  assert.equal(error(() => build1099Preview([paid('V', 'Amy', '1099-NEC', '1a', -1)], 2026)), invalid);
  assert.deepEqual(build1099Preview([paid('V', 'Amy', '1099-NEC', '1a', 0)], 2026).excluded, 1);
  assert.equal(error(() => build1099Preview([paid('V', 'Amy', '1099-NEC', '1', 1)], 2026)), '1099-NEC box must be 1a.');
  for (const tin of ['123', '12345', 'abcd']) assert.equal(error(() => build1099Preview([paid('V', 'Amy', '1099-NEC', '1a', 1, tin)], 2026)), 'Only the final four TIN digits may be displayed.');
  const huge = Number.MAX_SAFE_INTEGER;
  assert.equal(error(() => build1099Preview([paid('V', 'Amy', '1099-NEC', '1a', huge), paid('V', 'Amy', '1099-NEC', '1a', huge)], 2026)), '1099 total exceeds safe cent range.');
});

test('D-36 us-b 1099: the threshold table, its first year, reportability, and its own check', () => {
  assert.equal(threshold1099CentsFor('1099-NEC', 2020), 60_000);
  assert.equal(threshold1099Row('1099-NEC', 2025)?.validTo, '2025-12-31');
  assert.equal(threshold1099Row('1099-NEC', 2019), undefined);
  for (const year of [2019, 2100, 2026.5]) assert.equal(error(() => threshold1099CentsFor('1099-MISC-royalties', year)), 'Unsupported 1099 tax year.');
  assert.equal(is1099Reportable('1099-NEC', 2025, 59_999), false);
  assert.equal(is1099Reportable('1099-NEC', 2025, 60_000), true);
  for (const cents of [-1, 1.5]) assert.equal(error(() => is1099Reportable('1099-NEC', 2025, cents)), 'The 1099 total must be whole cents.');

  assert.deepEqual(us1099ThresholdProblems(), []);
  const table = () => US_1099_THRESHOLDS.map(r => ({ ...r, source: { ...r.source } }));
  const royalties = (change: (r: (typeof US_1099_THRESHOLDS)[number]) => void) => {
    const rows = table();
    change(rows.find(r => r.kind === '1099-MISC-royalties')!);
    return us1099ThresholdProblems(rows);
  };
  assert.deepEqual(royalties(r => { r.source.url = 'http://www.irs.gov'; }), ['1099-MISC-royalties 2020-01-01: the source must be an https URL']);
  assert.deepEqual(royalties(r => { r.source.url = 'see https://www.irs.gov'; }), ['1099-MISC-royalties 2020-01-01: the source must be an https URL']);
  assert.deepEqual(royalties(r => { r.validFrom = '2020-1-01'; }), ['1099-MISC-royalties 2020-1-01: validFrom is not a date']);
  assert.deepEqual(royalties(r => { r.validFrom = '2020-01-01x'; }), ['1099-MISC-royalties 2020-01-01x: validFrom is not a date']);
  assert.deepEqual(royalties(r => { r.validTo = '2099-12-31x'; }), ['1099-MISC-royalties 2020-01-01: validTo is not a date']);
  assert.deepEqual(royalties(r => { r.validTo = 'x2099-12-31'; }), ['1099-MISC-royalties 2020-01-01: validTo is not a date']);
  assert.deepEqual(royalties(r => { r.validTo = '2019-12-31'; }), ['1099-MISC-royalties 2020-01-01: the row ends before it starts', 'royalties should stay at $10']);
  assert.deepEqual(royalties(r => { r.validTo = '2020-01-01'; }), ['royalties should stay at $10']);
  assert.deepEqual(royalties(r => { r.thresholdCents = 0; }), ['1099-MISC-royalties 2020-01-01: the threshold is not whole positive cents', 'royalties should stay at $10']);
  assert.deepEqual(royalties(r => { r.thresholdCents = 10.5; }), ['1099-MISC-royalties 2020-01-01: the threshold is not whole positive cents', 'royalties should stay at $10']);
  const attorney = table();
  attorney.find(r => r.kind === '1099-MISC-attorney')!.thresholdCents = 70_000;
  assert.deepEqual(us1099ThresholdProblems(attorney), ['attorney proceeds should stay at $600']);
  const nec = table();
  nec.find(r => r.kind === '1099-NEC' && r.validFrom === '2020-01-01')!.thresholdCents = 70_000;
  assert.deepEqual(us1099ThresholdProblems(nec), ['2025 1099-NEC should be $600']);
  assert.deepEqual(us1099ThresholdProblems(table().filter(r => !(r.kind === '1099-NEC' && r.validFrom === '2026-01-01'))), ['1099-NEC: no row covers 2026', '2026 1099-NEC should be $2,000']);
  assert.deepEqual(us1099ThresholdProblems(table().filter(r => !(r.kind === '1099-MISC-ordinary' && r.validFrom === '2020-01-01'))),
    [2020, 2021, 2022, 2023, 2024, 2025].map(year => `1099-MISC-ordinary: no row covers ${year}`));
});

test('D-36 us-b: the IRS mileage rate in force, its display, and the table\'s own check', () => {
  assert.equal(mileageRateOn('2022-06-30')?.rateCentsPerMile, 5_850);
  assert.equal(mileageRateOn('2022-07-01')?.rateCentsPerMile, 6_250);
  assert.equal(mileageRateOn('2020-01-01')?.rateCentsPerMile, 5_750);
  assert.equal(mileageRateOn('2019-12-31'), undefined);
  assert.equal(mileageRateOn('2026-06-30')?.rateCentsPerMile, 7_250);
  assert.equal(mileageRateOn('2026-07-01')?.rateCentsPerMile, 7_600);
  assert.equal(mileageRateOn('2026-12-31')?.rateCentsPerMile, 7_600);
  assert.equal(mileageRateOn('2027-01-01'), undefined);
  assert.equal(mileageRateForYear(2022)?.rateCentsPerMile, 6_250);
  assert.equal(mileageRateForYear(2027), undefined);
  const shown = [575, 700, 1005, 1050, 1000, 5, 60, 725].map(rateThousandths => formatMileageRateUsd({ rateThousandths }));
  assert.deepEqual(shown, ['$0.575/mi', '$0.70/mi', '$1.005/mi', '$1.05/mi', '$1.00/mi', '$0.005/mi', '$0.06/mi', '$0.725/mi']);

  assert.deepEqual(usMileageRateProblems(), []);
  const table = () => US_MILEAGE_RATES.map(r => ({ ...r, source: { ...r.source } }));
  const row2020 = (change: (r: (typeof US_MILEAGE_RATES)[number]) => void) => {
    const rows = table();
    change(rows[0]);
    return usMileageRateProblems(rows);
  };
  assert.deepEqual(row2020(r => { r.source.url = 'http://www.irs.gov'; }), ['2020-01-01: source must be https']);
  assert.deepEqual(row2020(r => { r.source.url = 'see https://www.irs.gov'; }), ['2020-01-01: source must be https']);
  assert.deepEqual(row2020(r => { r.validFrom = '2020-1-01'; }), ['2020-1-01: validFrom is not a date']);
  assert.deepEqual(row2020(r => { r.validFrom = '2020-01-01x'; }), ['2020-01-01x: validFrom is not a date']);
  assert.deepEqual(row2020(r => { r.validTo = '2020-12-31x'; }), ['2020-01-01: validTo is not a date']);
  assert.deepEqual(row2020(r => { r.validTo = ' 2020-12-31'; }), ['2020-01-01: validTo is not a date', '2020-01-01: ends before it starts']);
  assert.deepEqual(row2020(r => { r.validTo = '2019-12-31'; }), ['2020-01-01: ends before it starts']);
  assert.deepEqual(row2020(r => { r.validTo = '2020-01-01'; }), []);
  assert.deepEqual(row2020(r => { r.rateCentsPerMile = 0; r.rateThousandths = 0; }), ['2020-01-01: rate is not positive integer cents']);
  assert.deepEqual(row2020(r => { r.rateCentsPerMile = 57.5; r.rateThousandths = 6; }), ['2020-01-01: rate is not positive integer cents']);
  assert.deepEqual(row2020(r => { r.rateThousandths = 576; }), ['2020-01-01: rateThousandths must be rateCentsPerMile/10']);
  const year = (from: string, cents: number) => {
    const rows = table();
    const r = rows.find(x => x.validFrom === from)!;
    r.rateCentsPerMile = cents;
    r.rateThousandths = cents / 10;
    return usMileageRateProblems(rows);
  };
  assert.deepEqual(year('2023-01-01', 6_600), ['2023 must be 65.5¢']);
  assert.deepEqual(year('2024-01-01', 6_800), ['2024 must be 67¢']);
  assert.deepEqual(year('2025-01-01', 7_100), ['2025 must be 70¢']);
  assert.deepEqual(year('2022-01-01', 5_900), ['2022 H1 must be 58.5¢']);
  assert.deepEqual(year('2022-07-01', 6_300), ['2022 H2 must be 62.5¢']);
  assert.deepEqual(usMileageRateProblems(table().filter(r => r.validFrom !== '2023-01-01')), ['2023 must be 65.5¢']);
});

test('D-36 us-b: the exemption certificate table\'s own check, and a recorded type\'s name', () => {
  assert.deepEqual(exemptionCertificateProblems(), []);
  const types = () => US_EXEMPTION_CERTIFICATE_TYPES.map(r => ({ ...r, source: { ...r.source } }));
  const first = (change: (r: (typeof US_EXEMPTION_CERTIFICATE_TYPES)[number]) => void) => {
    const rows = types();
    change(rows[0]);
    return exemptionCertificateProblems(rows);
  };
  const id = US_EXEMPTION_CERTIFICATE_TYPES[0].id;
  assert.deepEqual(exemptionCertificateProblems([...types(), types()[0]]), [`${id}: duplicate type`]);
  assert.deepEqual(first(r => { r.name = ''; }), [`${id}: the row needs a name and what it claims`]);
  assert.deepEqual(first(r => { r.whatItClaims = ''; }), [`${id}: the row needs a name and what it claims`]);
  assert.deepEqual(first(r => { r.source.url = 'http://x.gov'; }), [`${id}: the source must be an https URL`]);
  assert.deepEqual(first(r => { r.source.url = 'see https://x.gov'; }), [`${id}: the source must be an https URL`]);
  assert.deepEqual(first(r => { r.validFrom = 'x2000-01-01'; }), [`${id}: validFrom is not a date`]);
  assert.deepEqual(first(r => { r.validFrom = '2000-01-01x'; }), [`${id}: validFrom is not a date`]);
  assert.deepEqual(exemptionCertificateProblems(types(), [...SST_MEMBER_STATES, 'AR']), ['SST member states contain a duplicate']);
  assert.deepEqual(exemptionCertificateProblems(types(), ['AK', 'DE', 'MT', 'NH', 'OR', 'TX']), ['AK', 'DE', 'MT', 'NH', 'OR'].map(s => `${s} has no sales tax but is listed as an SST member`));
  assert.equal(certificateTypeName(' Custom form '), 'Custom form');
  assert.equal(certificateTypeName(null), '');
  assert.equal(certificateTypeName('RESALE'), US_EXEMPTION_CERTIFICATE_TYPES.find(r => r.id === 'resale')?.name);
});

test('D-36 us-b: a US tax ID is checked against its own layout, and never shown in full outside the input', () => {
  const problem = (value: unknown, kind: 'ein' | 'ssn') => checkUsTaxId(value, kind).problem;
  for (const value of ['x12345678', '12-3456789x', '12_3456789']) assert.equal(problem(value, 'ein'), 'characters');
  assert.equal(problem(123456789, 'ein'), 'characters');
  for (const value of ['112-3456789', '12-34567890', '123-45-6789']) assert.equal(problem(value, 'ein'), 'layout');
  for (const value of ['1123-45-6789', '123-45-67890', '1123 45 6789', '123 45 67890', '12-3456789', '123-45 6789']) assert.equal(problem(value, 'ssn'), 'layout');
  assert.equal(problem('000000000', 'ein'), 'placeholder');
  // an EIN has no SSN area rules
  assert.deepEqual(checkUsTaxId('00-1234567', 'ein'), { state: 'valid-format', kind: 'ein', problem: null, masked: '**-***4567' });
  assert.equal(formatUsTaxIdForInput('001234567', 'ein'), '00-1234567');
  assert.equal(formatUsTaxIdForInput(' 123 45 6789 ', 'ssn'), '123-45-6789');
  assert.equal(formatUsTaxIdForInput('000-12-3456', 'ssn'), null);
  assert.equal(maskUsTaxId('123456789', 'ssn'), '***-**-6789');
  assert.deepEqual(checkUsTaxId('  ', 'ssn'), { state: 'empty', kind: 'ssn', masked: null, problem: null });
  assert.deepEqual(['characters', 'layout', 'area', 'group', 'serial', 'placeholder'].map(p => usTaxIdWarning({ state: 'warning', kind: 'ssn', masked: null, problem: p as never })), [
    'Enter only ASCII digits and the standard separators for the selected tax ID type.',
    'Enter nine digits in the selected EIN or SSN layout.',
    'This SSN begins with a number that the SSA does not assign.',
    'The SSN middle two digits cannot be 00.',
    'The SSN last four digits cannot be 0000.',
    'An all-zero number is a placeholder, not a usable tax ID.',
  ]);
  assert.equal(usTaxIdWarning(checkUsTaxId('123-45-6789', 'ssn')), null);
});

test('D-36 us-b: the marketplace row is in force from its first day', () => {
  assert.equal(marketplaceFacilitatorRow('tx', '2025-12-31'), undefined);
  assert.equal(marketplaceFacilitatorRow('tx', '2026-01-01')?.state, 'TX');
});

const sale = (id: string, fields: Partial<NexusSaleDocument> = {}): NexusSaleDocument => ({ id, status: 'sent', date: '2026-03-01', amountCents: 0, ...fields });

test('D-36 us-b: the nexus watch counts the first and last day, ignores a rate that is not positive, and puts a crossed state first', () => {
  // TX this year: $10 + $20 (a zero or negative rate leaves the figure as it is) + $30 on the as-of day, with a time,
  // + $40 on 1 January = $100.00. TX last year: $500,000 = the threshold, crossed. NY: $600,000 but one order, and
  // NY needs both → 1.2 of the way, a warning only, so it sorts after TX even though it is further along.
  const watch = usNexusWatch({ currency: 'USD', asOf: '2026-06-30', customers: [], invoices: [
    sale('a', { amountCents: 1_000, exchangeRate: 0, shippingAddress: { state: 'TX' } }),
    sale('b', { amountCents: 2_000, exchangeRate: -1, currency: 'EUR', shippingAddress: { state: 'TX' } }),
    sale('c', { amountCents: 3_000, date: '2026-06-30T10:00:00', shippingAddress: { state: 'TX' } }),
    sale('d', { amountCents: 4_000, date: '2026-01-01', shippingAddress: { state: 'TX' } }),
    // only a credit note follows the invoice it names: an invoice that names another is unplaced
    sale('f', { amountCents: 6_000, invoiceId: 'a' }),
    sale('g', { amountCents: 60_000_000, shippingAddress: { state: 'NY' } }),
    sale('h', { amountCents: 50_000_000, shippingAddress: { state: 'TX' }, date: '2025-04-01' }),
    // a place with no state rules: listed, with no figures and nothing crossed
    sale('i', { amountCents: 100, shippingAddress: { state: 'PR' } }),
    sale('j', { amountCents: 100, shippingAddress: { state: 'GU' } }),
  ] });
  assert.deepEqual(watch.states.map(s => [s.state, s.crossed, s.warning, s.thisYear?.salesCents, s.thisYear?.ratio, s.lastYear?.ratio, s.noTest]), [
    ['TX', true, true, 10_000, 0.0002, 1, false],
    ['NY', false, true, 60_000_000, 1.2, 0, false],
    ['GU', false, false, undefined, undefined, undefined, false],
    ['PR', false, false, undefined, undefined, undefined, false],
  ]);
  assert.equal(watch.unplacedDocuments, 1);
});
