/**
 * D-36 (il-books): Form 856 (yearly withholding at source) — the review rows in `form856.ts`
 * and the authority-order record-60 CSV in `form856AuthorityCsv.ts`, hand-worked: every header
 * and key of the 20 authority fields, numeric/text/identifier/rate cells at their exact widths,
 * every blocker and problem text, and the per-rate payee split.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { TaxProfiles } from '../areas/tax/domain/tax/profile';
import {
  FORM_856_CSV_HEADERS,
  form856Notes,
  form856Rows,
  form856Year,
  isForm856Payment,
  type Form856Payment,
} from '../areas/tax/domain/tax/form856';
import {
  FORM_856_RECORD_60_FIELDS,
  form856AuthorityCsv,
  form856AuthorityPayees,
  ilWithholdingFileNo,
  type Form856AuthorityPayee,
} from '../areas/tax/domain/tax/form856AuthorityCsv';

const PAYER = { withholdingFileNo: '912345678', taxYear: '2025' };
const NOTICES = [
  'Columns follow the Tax Authority record-60 field order for the 2017–2025 Form 856 interface; amounts are whole agorot, zero-padded to each field width.',
  'This CSV is not the fixed-width 218-byte transmission file, and nothing is filed from this app.',
  'Fields the books do not record (worker flag, payee file type, supplier account, street, city, VAT transferred, year-end balance, approving office, occupation, withholding type) are written as zeros or blank and must be completed before any real use.',
  'Contains taxpayer identifiers: store and share the downloaded file securely.',
];

test('D-36 il-books: the 20 record-60 headers, keys and kinds in the authority order', () => {
  assert.deepEqual(form856AuthorityCsv(PAYER, []).headers, [
    '1. מספר תיק ניכויים / Withholding file no. (1-9, 9)',
    '2. קוד הדיווח / Report code (10-11, 2)',
    '3. שנת מס / Tax year (12-15, 4)',
    '4. זיהוי עובד / Worker identification (16-16, 1)',
    '5. סוג התיק במס הכנסה של המקבל / Payee Income-Tax file type (17-17, 1)',
    '6. מספר תיק במס הכנסה / מספר תעודת זהות / Payee Income-Tax file no. / ID (18-26, 9)',
    '7. מספר ספק / חשבון / Supplier / account no. (27-40, 14)',
    '8. שם משפחה ושם פרטי / שם החברה / Payee name (41-62, 22)',
    '9. רחוב / שכונה ומספר בית / Street (63-83, 21)',
    '10. עיר / City (84-96, 13)',
    '11. סה״כ תשלומים ששולמו ברוטו (כולל מע״מ) / Gross payments (incl. VAT) (97-107, 11)',
    '12. סה״כ מס הכנסה שנוכה / Income tax withheld (108-116, 9)',
    '13. סה״כ מע״מ ששולם למס הכנסה / VAT paid to the Income Tax (117-124, 8)',
    '14. יתרות לזכות המקבל לסוף שנת המס / Year-end balance to the payee (125-132, 8)',
    '15. שיעור הניכוי / Withholding rate % (133-134, 2)',
    '16. משרד השומה נותן האישור וסמל פקיד השומה / Approving office and code (135-146, 12)',
    '17. עיסוק המקבל / Payee occupation (147-160, 14)',
    '18. ריק / Filler (161-212, 52)',
    '19. סוג הניכוי / Withholding type code (213-214, 2)',
    '20. סוג רשומה 60 / Record type (60) (215-216, 2)',
  ]);
  assert.deepEqual(FORM_856_RECORD_60_FIELDS.map(field => `${field.key}:${field.kind}`), [
    'withholdingFileNo:num', 'reportCode:num', 'taxYear:num', 'workerFlag:num', 'payeeFileType:num',
    'payeeItFileNo:num', 'supplierAccountNo:num', 'name:text', 'street:text', 'city:text',
    'payments:num', 'taxWithheld:num', 'vatTransferred:num', 'yearEndBalance:num', 'rate:num',
    'approvingOffice:text', 'occupation:text', 'filler:text', 'typeCode:num', 'recordType:num',
  ]);
});

test('D-36 il-books: a fully recorded payee, cell by cell', () => {
  const out = form856AuthorityCsv({ withholdingFileNo: ' 912345678 ', taxYear: ' 2025 ' }, [{
    name: ' Cohen Advisory Ltd ',
    workerFlag: '5',
    payeeFileType: '2',
    payeeItFileNo: ' 51400011 ',
    supplierAccountNo: '7',
    street: 'Herzl 12',
    city: 'Tel Aviv',
    paymentsCents: 99999999999, // 11 digits: the most field 11 holds
    taxWithheldCents: 2000000, // 20,000.00 withheld
    vatTransferredCents: 0,
    yearEndBalanceCents: 1,
    withholdingRatePercent: 5,
    approvingOffice: 'Tel Aviv 4',
    occupation: 'Consulting',
    withholdingTypeCode: '06',
  }]);
  assert.deepEqual(out.blockers, []);
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.notices, NOTICES);
  assert.equal(out.canDownload, true);
  assert.equal(out.readyForFiling, false);
  assert.deepEqual(out.rows, [[
    '912345678', '96', '2025', '5', '2', '051400011', '00000000000007', 'Cohen Advisory Ltd', 'Herzl 12', 'Tel Aviv',
    '99999999999', '002000000', '00000000', '00000001', '05', 'Tel Aviv 4', 'Consulting', '', '06', '60',
  ]]);
});

test('D-36 il-books: the empty forms, and each cell kind one past its width', () => {
  const out = form856AuthorityCsv(PAYER, [
    { name: 'Bare', paymentsCents: 100, taxWithheldCents: 0 },
    {
      name: 'Name of 22 characters.',
      payeeItFileNo: '1234567890',
      supplierAccountNo: 'ACC-1',
      city: 'Kiryat Shmona North',
      paymentsCents: 100000000000,
      taxWithheldCents: 5,
      withholdingRatePercent: 99,
    },
    { name: '🙂'.repeat(22), payeeItFileNo: '123456789', supplierAccountNo: '1'.repeat(14), paymentsCents: 0, taxWithheldCents: 0, withholdingRatePercent: 0 },
  ]);
  assert.deepEqual(out.blockers, []);
  assert.deepEqual(out.problems, [
    'Bare: no tax ID (field 6) is written as zeros.',
    'Bare: no supplier/account number (field 7) is written as zeros.',
    'Name of 22 characters.: "1234567890" is not up to 9 digits as the numeric field requires; written as recorded.',
    'Name of 22 characters.: "ACC-1" is not up to 14 digits as the numeric field requires; written as recorded.',
    'Name of 22 characters.: City is 19 characters; the field holds 13. The CSV keeps the full value.',
    "Name of 22 characters.: Gross payments (incl. VAT) (100000000000) has more than the field's 11 digits; the CSV keeps the full number, the fixed-width record could not.",
  ]);
  assert.deepEqual(out.rows.map(row => row.slice(3, 17)), [
    ['0', '0', '000000000', '00000000000000', 'Bare', '', '', '00000000100', '000000000', '00000000', '00000000', '00', '', ''],
    ['0', '0', '1234567890', 'ACC-1', 'Name of 22 characters.', '', 'Kiryat Shmona North', '100000000000', '000000005', '00000000', '00000000', '99', '', ''],
    ['0', '0', '123456789', '11111111111111', '🙂'.repeat(22), '', '', '00000000000', '000000000', '00000000', '00000000', '00', '', ''],
  ]);
  assert.deepEqual(out.rows.map(row => row[18]), ['00', '00', '00']);

  const long = form856AuthorityCsv(PAYER, [{ name: 'N'.repeat(23), paymentsCents: 1, taxWithheldCents: 0 }]);
  assert.ok(long.problems.includes(`${'N'.repeat(23)}: Payee name is 23 characters; the field holds 22. The CSV keeps the full value.`));
});

test('D-36 il-books: blockers stop every row; problems repeat once', () => {
  const payee = (fields: Partial<Form856AuthorityPayee>): Form856AuthorityPayee => ({ name: 'Vendor', paymentsCents: 100, taxWithheldCents: 10, ...fields });
  const out = form856AuthorityCsv({ withholdingFileNo: '91234567', taxYear: '0000' }, [
    payee({ name: '  ' }),
    payee({ withholdingTypeCode: '6', paymentsCents: -1 }),
    payee({ withholdingTypeCode: '106', taxWithheldCents: 1.5, withholdingRatePercent: 100 }),
    payee({ withholdingRatePercent: -1 }),
    payee({ withholdingRatePercent: 7.5 }),
    payee({}),
    payee({}),
  ]);
  assert.deepEqual(out.blockers, [
    'The withholding file number (תיק ניכויים) must be exactly nine digits.',
    'The tax year must be four digits (not 0000).',
    'A payee record has no name.',
    'Vendor: the withholding type code must be two digits (got 6).',
    'Vendor: Gross payments (incl. VAT) must be a non-negative whole amount (got -1).',
    'Vendor: the withholding type code must be two digits (got 106).',
    'Vendor: Income tax withheld must be a non-negative whole amount (got 1.5).',
    'Vendor: the withholding rate must be a whole percent from 0 to 99 (got 100).',
    'Vendor: the withholding rate must be a whole percent from 0 to 99 (got -1).',
    'Vendor: the withholding rate must be a whole percent from 0 to 99 (got 7.5).',
  ]);
  assert.deepEqual(out.problems, [
    'Vendor: no tax ID (field 6) is written as zeros.',
    'Vendor: no supplier/account number (field 7) is written as zeros.',
    'Vendor: tax was withheld but no withholding rate is recorded; field 15 is written as 00.',
  ]);
  assert.equal(out.canDownload, false);
  assert.deepEqual(out.rows, []);

  const fileNo = (withholdingFileNo: string, taxYear = '2025') => form856AuthorityCsv({ withholdingFileNo, taxYear }, [payee({ withholdingRatePercent: 10 })]);
  assert.deepEqual(fileNo('812345678').problems.slice(0, 1), ['The withholding file number 812345678 does not start with 9, the first digit the Income Tax office assigns.']);
  assert.equal(fileNo('812345678').rows[0][0], '812345678');
  assert.equal(fileNo('812345678').canDownload, true);
  for (const bad of ['9123456789', 'x912345678', '912345678x']) {
    assert.equal(fileNo(bad).blockers[0], 'The withholding file number (תיק ניכויים) must be exactly nine digits.', bad);
  }
  for (const bad of ['20255', 'x2025', '2025x']) {
    assert.deepEqual(fileNo('912345678', bad).blockers, ['The tax year must be four digits (not 0000).'], bad);
  }
  assert.equal(form856AuthorityCsv(PAYER, [payee({ withholdingTypeCode: 'x06' })]).blockers[0], 'Vendor: the withholding type code must be two digits (got x06).');
  assert.equal(form856AuthorityCsv(PAYER, [payee({ withholdingTypeCode: '06x' })]).blockers[0], 'Vendor: the withholding type code must be two digits (got 06x).');
  assert.equal(form856AuthorityCsv({} as never, [payee({})]).blockers.length, 2);
});

const pay = (id: string, fields: Partial<Form856Payment>): Form856Payment => ({
  id, date: '2025-03-10', direction: 'made', contactId: 'v1', contactName: 'Cohen', amountCents: 100000, withheldCents: 5000, withholdingRatePercent: 5, ...fields,
});

test('D-36 il-books: payments → one payee record per vendor and rate, worked by hand', () => {
  const { payees, problems } = form856AuthorityPayees([
    pay('p1', { contactTaxId: '' }),
    pay('p2', { contactTaxId: ' 51400011 ', amountCents: 50000, withheldCents: 2500 }),
    pay('p3', { contactTaxId: '99999999', withholdingRatePercent: 20, amountCents: 10000, withheldCents: 2000 }),
    pay('p4', { contactTaxId: '51400011', withholdingRatePercent: undefined, amountCents: 3000, withheldCents: 300 }),
    pay('p5', { withholdingRatePercent: 7.5, amountCents: 2000, withheldCents: 150 }),
    pay('p6', { contactId: 'v2', contactName: '  ', withholdingRatePercent: 0, withheldCents: 0, amountCents: 40000 }),
    pay('p7', { contactId: 'v3', contactName: 'Aleph', withholdingRatePercent: 100, amountCents: 700, withheldCents: 70 }),
    pay('p8', { contactId: 'v3', contactName: 'Aleph', withholdingRatePercent: 99, amountCents: 800, withheldCents: 80 }),
    pay('p9', { date: '2024-12-31' }),
    pay('p10', { direction: 'received' }),
    pay('p11', { status: 'void' }),
    pay('p12', { withheldCents: 0, withholdingRatePercent: 5 }),
  ], '2025');
  assert.deepEqual(problems, [
    'Cohen: payments carry different tax IDs (51400011 and 99999999); the first one recorded is written.',
    'Cohen: the recorded withholding rate 7.5 is not a whole percent from 0 to 99; the record is written with rate 00.',
    'Aleph: the recorded withholding rate 100 is not a whole percent from 0 to 99; the record is written with rate 00.',
  ]);
  // Cohen at 5%: 1,000.00 + 500.00 paid, 50.00 + 25.00 withheld; unrated: 30.00 + 20.00, 3.00 + 1.50
  assert.deepEqual(payees, [
    { name: 'Aleph', payeeItFileNo: undefined, paymentsCents: 700, taxWithheldCents: 70, withholdingRatePercent: undefined },
    { name: 'Aleph', payeeItFileNo: undefined, paymentsCents: 800, taxWithheldCents: 80, withholdingRatePercent: 99 },
    { name: 'Cohen', payeeItFileNo: '51400011', paymentsCents: 5000, taxWithheldCents: 450, withholdingRatePercent: undefined },
    { name: 'Cohen', payeeItFileNo: '51400011', paymentsCents: 150000, taxWithheldCents: 7500, withholdingRatePercent: 5 },
    { name: 'Cohen', payeeItFileNo: '51400011', paymentsCents: 10000, taxWithheldCents: 2000, withholdingRatePercent: 20 },
    { name: 'v2', payeeItFileNo: undefined, paymentsCents: 40000, taxWithheldCents: 0, withholdingRatePercent: 0 },
  ]);
});

test('D-36 il-books: the withholding file number is the first IL employer registration of nine digits', () => {
  const profiles = (registrations: unknown[]): TaxProfiles => ({ books: { registrations } }) as unknown as TaxProfiles;
  assert.equal(ilWithholdingFileNo(undefined), '');
  assert.equal(ilWithholdingFileNo({ books: {} } as unknown as TaxProfiles), '');
  assert.equal(ilWithholdingFileNo(profiles([
    { kind: 'vat', number: '911111111', place: { country: 'IL' } },
    { kind: 'employer', number: '922222222' },
    { kind: 'employer', number: '933333333', place: { country: 'US' } },
    { kind: 'employer', number: 'x944444444', place: { country: 'IL' } },
    { kind: 'employer', number: '955555555x', place: { country: 'IL' } },
    { kind: 'employer', place: { country: 'IL' } },
    { kind: 'employer', number: ' 912345678 ', place: { country: ' il ' } },
  ])), '912345678');
});

test('D-36 il-books: the Form 856 review rows, notes and CSV headers', () => {
  assert.equal(form856Year('2025-03-10T08:00:00Z'), '2025');
  assert.equal(form856Year('x2025-03-10'), '');
  assert.equal(form856Year('2025-3-10'), '');
  assert.equal(isForm856Payment(pay('z', { withheldCents: 0, withholdingRatePercent: 0 })), true);
  assert.equal(isForm856Payment(pay('z', { withheldCents: 0, withholdingRatePercent: 5 })), false);

  const rows = form856Rows([
    pay('a', { contactTaxId: undefined, withholdingCertificate: ' C-1 ' }),
    pay('b', { contactTaxId: '51400011', withholdingCertificate: 'C-1', date: '2025-03-20' }),
    pay('c', { withholdingCertificate: 'C-2', date: '2025-05-01', contactTaxId: '99' }),
    pay('d', { contactId: 'v2', contactName: undefined, withheldCents: 0, withholdingRatePercent: 0, amountCents: -500 }),
  ], '2025');
  // Cohen: 3 × 1,000.00 paid, 3 × 50.00 withheld → 5.00%; v2: a −5.00 refund, base floored at 0 → rate 0
  assert.deepEqual(rows, [
    {
      contactId: 'v1', name: 'Cohen', taxId: '51400011', payments: 3, paidCents: 300000, baseCents: 300000, withheldCents: 15000,
      effectiveRatePercent: 5, certificates: ['C-1', 'C-2'], months: ['2025-03', '2025-05'], missingCertificates: 0,
    },
    {
      contactId: 'v2', name: 'v2', taxId: '', payments: 1, paidCents: -500, baseCents: 0, withheldCents: 0,
      effectiveRatePercent: 0, certificates: [], months: ['2025-03'], missingCertificates: 1,
    },
  ]);
  assert.deepEqual(form856Notes(rows), [
    '1 payment in the year have no certificate number recorded; ask the vendor for it.',
    '1 vendor has no tax id on the record: v2.',
  ]);
  const two = form856Rows([
    pay('e', { contactId: 'x', contactName: 'Zed' }),
    pay('f', { contactId: 'y', contactName: 'Bet' }),
  ], '2025');
  assert.deepEqual(two.map(row => row.name), ['Bet', 'Zed']);
  assert.deepEqual(form856Notes(two), [
    '2 payments in the year have no certificate number recorded; ask the vendor for it.',
    '2 vendors have no tax id on the record: Bet, Zed.',
  ]);
  assert.deepEqual(FORM_856_CSV_HEADERS, ['Vendor', 'Tax id', 'Payments', 'Paid', 'Base', 'Withheld', 'Effective rate %', 'Certificates', 'Months', 'Missing certificates']);
});
