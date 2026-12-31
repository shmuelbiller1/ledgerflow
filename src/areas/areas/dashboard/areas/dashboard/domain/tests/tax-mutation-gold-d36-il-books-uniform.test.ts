/**
 * D-36 (il-books): hand-transcribed pins that kill the Stryker survivors in
 * `uniformStructure.ts` and `uniformStructureWriter.ts`.
 *
 * - The layout table below is transcribed field by field from the SHAAM v1.31 field tables
 *   (docs/UNIFORM_STRUCTURE_RESEARCH.md): "<no> <key> <width><kind><req>" where kind is
 *   n = numeric (zero-padded) / t = text (space-padded) and req is blank = Required,
 *   ? = Optional, ~ = Conditional.
 * - The golden file is UNIFORM_FIXTURE written out by hand, every field of every record,
 *   so a change to any padding, sign, record number or constant shows as a whole-line diff.
 * - The refusal cases pin the exact problem text, so a dropped check or label shows too.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  UNIFORM_RECORD_LAYOUTS,
  UNIFORM_FIXTURE,
  type UniformFixtureInput,
} from '../areas/tax/domain/tax/uniformStructure';
import { writeUniformFiles, type UniformWriteOptions } from '../areas/tax/domain/tax/uniformStructureWriter';

const LAYOUTS: Record<string, readonly string[]> = {
  A000: [
    '1000 recordCode 4t', '1001 reserved 5t', '1002 totalRecordsInBkmvdata 15n', '1003 taxId 9n',
    '1004 primaryIdentifier 15n', '1005 systemConstant 8t', '1006 softwareRegistrationNo 8n', '1007 softwareName 20t',
    '1008 softwareVersion 20t', '1009 softwareVendorTaxId 9n', '1010 softwareVendorName 20t', '1011 softwareType 1n',
    '1012 fileOutputPath 50t', '1013 accountingType 1n', '1014 balanceRequired 1n~', '1015 companyRegistrarId 9n?',
    '1016 withholdingFileNo 9n?', '1017 reserved 10t?', '1018 businessName 50t', '1019 businessStreet 50t?',
    '1020 businessHouseNo 10t?', '1021 businessCity 30t?', '1022 businessZip 8t?', '1023 taxYear 4n~',
    '1024 startDate 8n~', '1025 endDate 8n~', '1026 processStartDate 8n', '1027 processStartTime 4n',
    '1028 languageCode 1n', '1029 characterEncoding 1n', '1030 compressionSoftwareName 20t?', '1031 reserved 0t?',
    '1032 baseCurrencyCode 3t?', '1033 reserved 0t?', '1034 branchInfoFlag 1n', '1035 reserved 46t?',
  ],
  A100: [
    '1100 recordCode 4t', '1101 recordNoInFile 9n', '1102 taxId 9n', '1103 primaryIdentifier 15n',
    '1104 systemConstant 8t', '1105 reserved 50t?',
  ],
  B100: [
    '1350 recordCode 4t', '1351 recordNoInFile 9n', '1352 taxId 9n', '1353 transactionNo 10n',
    '1354 transactionLineNo 5n', '1355 batchNo 8n?', '1356 transactionType 15t?', '1357 referenceDocument 20t?',
    '1358 referenceDocumentType 3n?', '1359 referenceDocument2 20t?', '1360 referenceDocumentType2 3n?', '1361 details 50t?',
    '1362 date 8n', '1363 valueDate 8n', '1364 accountKey 15t', '1365 counterAccountKey 15t?',
    '1366 debitCreditIndicator 1n', '1367 currencyCode 3t?', '1368 amountLocal 15t', '1369 amountForeign 15t?',
    '1370 quantityField 12t?', '1371 matchingField1 10t?', '1372 matchingField2 10t?', '1373 reserved 0t?',
    '1374 branchId 7t~', '1375 entryDate 8n', '1376 operatorUsername 9t?', '1377 reserved 25t?',
  ],
  B110: [
    '1400 recordCode 4t', '1401 recordNoInFile 9n', '1402 taxId 9n', '1403 accountKey 15t',
    '1404 accountName 50t', '1405 trialBalanceCode 15t', '1406 trialBalanceCodeDescription 30t', '1407 customerStreet 50t?',
    '1408 customerHouseNo 10t?', '1409 customerCity 30t?', '1410 customerZip 8t?', '1411 customerCountry 30t?',
    '1412 customerCountryCode 2t?', '1413 parentAccountKey 15t?', '1414 openingBalance 15t?', '1415 totalDebits 15t?',
    '1416 totalCredits 15t?', '1417 accountingClassificationCode 4n~', '1418 reserved 0t?', '1419 customerTaxId 9n~',
    '1420 reserved 0t?', '1421 branchId 7t~', '1422 openingBalanceForeign 15t?', '1423 openingBalanceCurrencyCode 3t?',
    '1424 reserved 16t?',
  ],
  C100: [
    '1200 recordCode 4t', '1201 recordNoInFile 9n', '1202 taxId 9n', '1203 documentType 3n',
    '1204 documentNo 20t', '1205 documentIssueDate 8n', '1206 documentIssueTime 4n?', '1207 customerName 50t?',
    '1208 customerStreet 50t?', '1209 customerHouseNo 10t?', '1210 customerCity 30t?', '1211 customerZip 8t?',
    '1212 customerCountry 30t?', '1213 customerCountryCode 2t?', '1214 customerPhone 15t?', '1215 customerTaxId 9n?',
    '1216 documentValueDate 8n?', '1217 amountForeign 15t?', '1218 currencyCode 3t?', '1219 amountBeforeDiscount 15t?',
    '1220 documentDiscount 15t?', '1221 amountAfterDiscountExclVat 15t?', '1222 vatAmount 15t?', '1223 amountInclVat 15t?',
    '1224 withholdingTaxAmount 12t?', '1225 customerKey 15t?', '1226 matchingField 10t?', '1227 reserved 8t?',
    '1228 cancelledDocument 1t?', '1229 reserved 8t?', '1230 documentDate 7n?', '1231 branchId 8t?',
    '1232 reserved 1t?', '1233 actionExecutor 13t?', '1234 reserved 0t?', '1235 reserved 0t?',
  ],
  D110: [
    '1250 recordCode 4t', '1251 recordNoInFile 9n', '1252 taxId 9n', '1253 documentType 3n',
    '1254 documentNo 20t', '1255 lineNo 4n', '1256 baseDocumentType 3n~', '1257 baseDocumentNo 20t~',
    '1258 transactionType 1n?', '1259 internalCatalogCode 20t?', '1260 description 30t', '1261 manufacturerName 50t?',
    '1262 serialNumber 30t?', '1263 unitOfMeasure 20t?', '1264 quantity 17t', '1265 unitPriceExclVat 15t?',
    '1266 lineDiscount 15t?', '1267 lineTotal 15t?', '1268 vatRate 4n?', '1269 reserved 0t?',
    '1270 branchId 7t~', '1271 reserved 0t?', '1272 documentDate 8n', '1273 headerLinkField 7n?',
    '1274 baseDocumentBranchId 7t?', '1275 reserved 21t?',
  ],
  D120: [
    '1300 recordCode 4t', '1301 recordNoInFile 9n', '1302 taxId 9n', '1303 documentType 3n',
    '1304 documentNo 20t', '1305 lineNo 4n', '1306 paymentMethod 1n', '1307 bankNo 10n~',
    '1308 branchNo 10n~', '1309 accountNo 15n~', '1310 checkNo 10n~', '1311 paymentDueDate 8n?',
    '1312 lineAmount 15t', '1313 acquirerCode 1n?', '1314 cardBrand 20t?', '1315 creditTransactionType 1n?',
    '1316 reserved 0t?', '1317 reserved 0t?', '1318 reserved 0t?', '1319 reserved 0t?',
    '1320 branchId 7t~', '1321 reserved 0t?', '1322 documentDate 8n', '1323 headerLinkField 7n?',
    '1324 reserved 60t?',
  ],
  M100: [
    '1450 recordCode 4t', '1451 recordNoInFile 9n', '1452 taxId 9n', '1453 universalItemCode 20t?',
    '1454 supplierItemCode 20t?', '1455 internalItemCode 20t', '1456 itemName 50t', '1457 classificationCode 10t?',
    '1458 classificationDescription 30t?', '1459 unitOfMeasure 20t?', '1460 openingStockQty 12t', '1461 totalStockIn 12t',
    '1462 totalStockOut 12t', '1463 endCostNonBonded 8n?', '1464 endCostBonded 8n?', '1465 reserved 50t?',
  ],
  Z900: [
    '1150 recordCode 4t', '1151 recordNoInFile 9n', '1152 taxId 9n', '1153 primaryIdentifier 15n',
    '1154 systemConstant 8t', '1155 totalRecordsInFile 15n', '1156 reserved 50t?',
  ],
};

const RECORD_WIDTHS: Record<string, number> = {
  A000: 466, A100: 95, B100: 317, B110: 376, C100: 445, D110: 339, D120: 222, M100: 294, Z900: 110,
};

test('D-36 il-books: every Uniform Structure field number, key, width, kind and requirement', () => {
  assert.deepEqual(UNIFORM_RECORD_LAYOUTS.map(layout => layout.code), Object.keys(LAYOUTS));
  for (const layout of UNIFORM_RECORD_LAYOUTS) {
    const kind = { num: 'n', text: 't' } as const;
    const req = { Required: '', Optional: '?', Conditional: '~' } as const;
    const actual = layout.fields.map(field => `${field.no} ${field.key} ${field.width}${kind[field.kind]}${req[field.required]}`);
    assert.deepEqual(actual, LAYOUTS[layout.code], layout.code);
    assert.equal(layout.width, RECORD_WIDTHS[layout.code], `${layout.code} width`);
  }
});

const OPTIONS: UniformWriteOptions = {
  processDate: '20260115',
  processTime: '0930',
  primaryIdentifier: '42',
  baseCurrency: 'ILS',
  software: { name: 'Ledgerflow', version: 'draft', vendorName: 'Ledgerflow', registrationNo: '', vendorTaxId: '' },
};

const sp = (n: number): string => ' '.repeat(n);
const z = (n: number): string => '0'.repeat(n);
/** A text value padded right to its field width. */
const t = (value: string, width: number): string => value + sp(width - value.length);
const lines = (text: string): string[] => text.split('\r\n').filter(line => line.length > 0);
const clone = (): UniformFixtureInput => JSON.parse(JSON.stringify(UNIFORM_FIXTURE)) as UniformFixtureInput;

const TAX_ID = '512345678';
const PRIMARY = '000000000000042';
const SYSTEM = '&OF1.31&';

function b100(recordNo: string, lineNo: string, details: string, account: string, dc: string, amount: string): string {
  return 'B100' + recordNo + TAX_ID + '0000000001' + lineNo + sp(8 + 15 + 20 + 3 + 20 + 3) + t(details, 50)
    + '20250115' + '20250115' + t(account, 15) + sp(15) + dc + sp(3) + amount + sp(15 + 12 + 10 + 10 + 7)
    + '20250115' + sp(9 + 25);
}

function b110(recordNo: string, key: string, name: string, description: string, opening: string, debits: string, credits: string): string {
  return 'B110' + recordNo + TAX_ID + t(key, 15) + t(name, 50) + t(key, 15) + t(description, 30)
    + sp(50 + 10 + 30 + 8 + 30 + 2 + 15) + opening + debits + credits + sp(4 + 9 + 7 + 15 + 3 + 16);
}

const GOLDEN_BKMV = [
  'A100' + '000000001' + TAX_ID + PRIMARY + SYSTEM + sp(50),
  b100('000000002', '00001', 'Tax invoice 1001 cash receipt', '1000', '1', '+00000001180000'),
  b100('000000003', '00002', 'Tax invoice 1001 cash receipt', '4000', '2', '+00000001000000'),
  b100('000000004', '00003', 'Tax invoice 1001 VAT', '2100', '2', '+00000000180000'),
  b110('000000005', '1000', 'Cash', 'Cash and bank', '+00000000000000', '+00000001180000', '+00000000000000'),
  b110('000000006', '4000', 'Sales', 'Revenue', sp(15), '+00000000000000', '+00000001000000'),
  b110('000000007', '2100', 'VAT Payable', 'Liabilities', sp(15), '+00000000000000', '+00000000180000'),
  'C100' + '000000008' + TAX_ID + '305' + t('1001', 20) + '20250115' + sp(4) + t('Acme Corp', 50)
    + sp(50 + 10 + 30 + 8 + 30 + 2 + 15) + '514000111' + sp(8 + 15 + 3 + 15 + 15)
    + '+00000001000000' + '+00000000180000' + '+00000001180000' + sp(12 + 15 + 10 + 8 + 1 + 8 + 7 + 8 + 1 + 13),
  'D110' + '000000009' + TAX_ID + '305' + t('1001', 20) + '0001' + sp(3 + 20 + 1 + 20) + t('Consulting services', 30)
    + sp(50 + 30 + 20) + '+0000000000100000' + '+00000000100000' + sp(15) + '+00000001000000' + '1800'
    + sp(7) + '20250115' + sp(7 + 7 + 21),
  'D120' + '000000010' + TAX_ID + '305' + t('1001', 20) + '0001' + '1' + sp(10 + 10 + 15 + 10 + 8)
    + '+00000001180000' + sp(1 + 20 + 1 + 7) + '20250115' + sp(7 + 60),
  'M100' + '000000011' + TAX_ID + sp(20 + 20) + t('WIDGET-1', 20) + t('Standard widget', 50) + sp(10 + 30 + 20)
    + '+00000010000' + '+00000005000' + '+00000003000' + sp(8 + 8 + 50),
  'Z900' + '000000012' + TAX_ID + PRIMARY + SYSTEM + '000000000000012' + sp(50),
];

const GOLDEN_A000 = 'A000' + sp(5) + '000000000000012' + TAX_ID + PRIMARY + SYSTEM
  + z(8) + t('Ledgerflow', 20) + t('draft', 20) + z(9) + t('Ledgerflow', 20) + '1'
  + t('OPENFRMT/512345678.2025/01150930', 50) + '2' + '1' + sp(9 + 9 + 10)
  + t('Example Consulting Ltd.', 50) + t('Herzl', 50) + t('12', 10) + t('Tel Aviv', 30) + t('6100001', 8)
  + '2025' + '20250101' + '20251231' + '20260115' + '0930' + '0' + '1' + sp(20) + 'ILS' + '0' + sp(46);

test('D-36 il-books: the fixture written out by hand, whole line by whole line', () => {
  const out = writeUniformFiles(UNIFORM_FIXTURE, OPTIONS);
  assert.deepEqual(out.problems, []);
  assert.equal(out.canDownload, true);
  assert.equal(out.readyForFiling, false);
  assert.equal(out.bkmvdataText, GOLDEN_BKMV.map(line => `${line}\r\n`).join(''));
  for (const line of GOLDEN_BKMV) assert.equal(line.length, RECORD_WIDTHS[line.slice(0, 4)], line.slice(0, 4));
  assert.equal(GOLDEN_A000.length, 466);
  assert.equal(out.iniText, [
    GOLDEN_A000,
    'A100000000000000001', 'B100000000000000003', 'B110000000000000003', 'C100000000000000001',
    'D110000000000000001', 'D120000000000000001', 'M100000000000000001', 'Z900000000000000001',
  ].map(line => `${line}\r\n`).join(''));
  assert.equal(out.totalRecords, 12);
  assert.deepEqual(out.recordCounts, [
    { code: 'A100', count: 1 }, { code: 'B100', count: 3 }, { code: 'B110', count: 3 }, { code: 'C100', count: 1 },
    { code: 'D110', count: 1 }, { code: 'D120', count: 1 }, { code: 'M100', count: 1 }, { code: 'Z900', count: 1 },
  ]);
  // 11,800.00 = 10,000.00 sales + 1,800.00 VAT; the cash debit equals both credits
  assert.deepEqual(out.documentTypeTotals, [{ documentType: '305', count: 1, totalInclVatCents: 1180000, vatAmountCents: 180000 }]);
  assert.equal(out.journalDebitsCents, 1180000);
  assert.equal(out.journalCreditsCents, 1000000 + 180000);
  assert.deepEqual(out.notes, [
    'The software registration number (field 1006) is not recorded; it is written as zeros.',
    "The software vendor's tax ID (field 1009) is not recorded; it is written as zeros.",
    'This file has not been checked by the Tax Authority simulator; no acceptance is claimed (readyForFiling: false).',
  ]);
});

test('D-36 il-books: recorded software numbers are written, without the not-recorded notes', () => {
  const out = writeUniformFiles(UNIFORM_FIXTURE, {
    ...OPTIONS,
    baseCurrency: undefined,
    withholdingFileNo: '937000123',
    software: { name: 'Ledgerflow', version: 'draft', registrationNo: '1234', vendorTaxId: '51400011' },
  });
  const a000 = lines(out.iniText)[0];
  assert.deepEqual(out.problems, []);
  assert.equal(a000.slice(56, 64), '00001234'); // field 1006, 9(8)
  assert.equal(a000.slice(104, 113), '051400011'); // field 1009, 9(9)
  assert.equal(a000.slice(113, 133), sp(20)); // field 1010 is optional
  assert.equal(a000.slice(186, 195), sp(9)); // field 1015 not written
  assert.equal(a000.slice(195, 204), '937000123'); // field 1016
  assert.equal(a000.slice(416, 419), 'ILS'); // field 1032 defaults to ILS
  assert.deepEqual(out.notes, [
    'This file has not been checked by the Tax Authority simulator; no acceptance is claimed (readyForFiling: false).',
  ]);
});

test('D-36 il-books: every bad value becomes its own problem, in field order, and blocks the download', () => {
  const bad = clone();
  bad.business.taxId = '51234567X';
  bad.business.taxYear = '20255';
  bad.business.startDate = '20250230';
  bad.business.endDate = '2025-12-31';
  bad.business.name = 'A'.repeat(51);
  bad.business.city = 'Tel Aviv 😀';
  bad.accounts.push({ ...bad.accounts[0] });
  bad.journalEntries[0].amountCents = 1180000.5;
  bad.journalEntries[1].debitCredit = '3' as never;
  bad.journalEntries[2].accountKey = '9999';
  bad.journalEntries[2].date = '';
  bad.documents[0].lines[0].quantity = Number.NaN;
  bad.documents[0].payments[0].amountCents = 10 ** 15;
  bad.documents.push({ ...bad.documents[0], documentType: '999' as never, documentNo: '1002' });
  bad.inventory[0].openingStockQty = Number.POSITIVE_INFINITY;
  bad.inventory[0].totalStockIn = 1e10;
  const out = writeUniformFiles(bad, {
    processDate: '20261301',
    processTime: '9:30',
    primaryIdentifier: '',
    software: { name: 'Ledgerflow', version: 'draft', registrationNo: '12a', vendorTaxId: '1234567890' },
  });
  assert.deepEqual(out.problems, [
    'Business tax ID (field 1003) must be digits, got "51234567X".',
    'Primary identifier (field 1004) is missing.',
    'Process start date (field 1026) is not a real calendar day (20261301).',
    'Process start time (field 1027) must be HHMM, got "9:30".',
    'Tax year (field 1023) has 5 digits; the field holds 4.',
    'Period start (field 1024) is not a real calendar day (20250230).',
    'Period end (field 1025) must be YYYYMMDD, got "2025-12-31".',
    'Software registration number (field 1006) must be digits, got "12a".',
    'Software vendor tax ID (field 1009) has 10 digits; the field holds 9.',
    'Business name (field 1018) is 51 characters; the field holds 50.',
    'Business city (field 1021) contains "😀", which ISO-8859-8 cannot hold.',
    'Journal lines do not balance: debits 1180000.5 vs credits 1180000 minor units.',
    'Journal amount (field 1368) is not a whole number of minor units (1180000.5).',
    'Journal transaction 1 line 2: debit/credit must be 1 or 2.',
    'Journal date (field 1362) is missing.',
    'Journal entry date (field 1375) is missing.',
    'Account key "1000" appears twice; B110 keys must be unique.',
    'Journal account "9999" has no B110 account record.',
    'Quantity of document 1001 line 1 is not a number (NaN).',
    'Line total of document 1001 line 1 is not a whole number of minor units (NaN).',
    'Payment amount of document 1001 (1000000000000000 minor units) does not fit the 15-character amount field.',
    'Document 1002: unknown document type "999".',
    'Opening stock (field 1460) is not a number (Infinity).',
    'Total stock in (field 1461) (10000000000) does not fit the 12-character quantity field.',
  ]);
  assert.equal(out.canDownload, false);
  const a000 = lines(out.iniText)[0];
  assert.equal(a000.slice(24, 33), z(9)); // bad tax ID → required zeros
  assert.equal(a000.slice(33, 48), z(15)); // missing primary identifier → zeros
  assert.equal(a000.slice(382, 390), z(8)); // field 1026: month 13 → zeros
  assert.equal(a000.slice(390, 394), z(4)); // field 1027: not HHMM → zeros
  assert.equal(a000.slice(56, 64), z(8)); // field 1006: not digits → zeros
  assert.equal(a000.slice(104, 113), z(9)); // field 1009: too long → zeros
  assert.equal(a000.slice(214, 264), sp(50)); // field 1018 overflow → blank, never truncated
  assert.equal(a000.slice(324, 354), sp(30)); // field 1021 unmappable → blank
  // the unknown document type writes no C100 at all: one C100, the second document skipped
  assert.deepEqual(out.recordCounts.find(entry => entry.code === 'C100'), { code: 'C100', count: 1 });
  const bkmv = lines(out.bkmvdataText);
  const b100 = bkmv.filter(line => line.startsWith('B100'));
  assert.equal(b100[0].slice(206, 221), '+00000000000000'); // not whole agorot → zero amount
  assert.equal(b100[2].slice(156, 164), z(8)); // missing journal date → zeros
  const d110 = bkmv.find(line => line.startsWith('D110'))!;
  assert.equal(d110.slice(223, 240), '+0000000000000000'); // NaN quantity
  const d120 = bkmv.find(line => line.startsWith('D120'))!;
  assert.equal(d120.slice(103, 118), '+00000000000000'); // overflowing payment
  const m100 = bkmv.find(line => line.startsWith('M100'))!;
  assert.equal(m100.slice(192, 204), '+00000000000'); // Infinity
  assert.equal(m100.slice(204, 216), '+00000000000'); // overflow
  assert.equal(m100.slice(216, 228), '+00000003000'); // 30.00 out, untouched
});
