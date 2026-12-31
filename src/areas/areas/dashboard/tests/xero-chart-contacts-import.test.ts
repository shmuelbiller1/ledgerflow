import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCsv } from '../lib/csv';
import { normalizeXeroCsv } from '../lib/xeroChartContactsImport';
import { toCsv } from '../lib/csvExport';
import { guessMapping, applyMapping, prepareImport, type ImportKind } from '../lib/recordImport';

const fixture = (name: string) => parseCsv(readFileSync(new URL('./fixtures/xero/' + name, import.meta.url), 'utf8'));

function prepared(kind: ImportKind, source: string[][]) {
  const table = normalizeXeroCsv(kind, source);
  return { table, prepared: prepareImport(kind, applyMapping(kind, table.slice(1), guessMapping(kind, table[0]))) };
}

test('E-44 a Xero chart-of-accounts export reads every documented type, YTD never imported', () => {
  const { prepared: result } = prepared('accounts', fixture('chart-of-accounts.csv'));
  assert.deepEqual(result.errors, []);
  const byCode = new Map(result.records.map(r => [r.data.code, r.data]));
  assert.equal(byCode.get('090')?.name, 'Business Bank Account');
  assert.equal(byCode.get('090')?.type, 'asset');
  assert.equal(byCode.get('090')?.category, 'Cash', 'Bank parses to a cash account');
  assert.equal(byCode.get('710')?.type, 'asset');
  assert.equal(byCode.get('710')?.category, 'Fixed Assets');
  assert.equal(byCode.get('800')?.type, 'liability', 'Xero "Liability" maps to liability');
  assert.equal(byCode.get('200')?.type, 'revenue', 'Xero "Revenue" maps to revenue');
  assert.equal(byCode.get('429')?.type, 'expense', 'Xero "Depreciation" parses as an expense account');
  assert.equal(byCode.get('300')?.type, 'equity');
  assert.ok(result.records.every(r => !('balanceCents' in r.data) && !('balance' in r.data)), 'no balance or YTD figure is carried');
  assert.ok(result.records.every(r => String(r.data.currency || '') === ''), 'no invented account currency');
});

test('E-44 Xero contacts read into customers with the PO address and tax number', () => {
  const { prepared: result } = prepared('customers', fixture('contacts.csv'));
  assert.deepEqual(result.errors, []);
  assert.equal(result.records.length, 3);
  const acme = result.records[0].data;
  assert.equal(acme.name, 'Acme Ltd');
  assert.equal(acme.email, 'acme@example.com');
  assert.equal(acme.phone, '+972-3-555-0101');
  assert.equal(acme.address, '1 Herzl St, Floor 2, Tel Aviv, Tel Aviv, 6100001, Israel');
  assert.equal(acme.taxId, '516123456', 'TaxNumber lands in the tax ID field');
  const miriam = result.records[2].data;
  assert.equal(miriam.phone, '059555303', 'MobileNumber is used when there is no PhoneNumber');
  assert.equal(miriam.address, undefined, 'a blank Xero address stays out of the record');
});

test('E-44 the same Xero contacts file reads as vendors when the screen says vendors', () => {
  const { prepared: result } = prepared('vendors', fixture('contacts.csv'));
  assert.deepEqual(result.errors, []);
  assert.equal(result.records.length, 3);
  assert.equal(result.records[0].data.name, 'Acme Ltd');
  assert.equal(result.records[0].data.taxId, '516123456');
});

test('E-44 a header with a starred required column and an unstarred one are both found', () => {
  const table = normalizeXeroCsv('accounts', [
    ['*Code', 'Name', '*Type', 'Tax Code', 'Description'],
    ['100', 'Test Income', 'Revenue', 'Tax on Sales', 'row'],
  ]);
  assert.deepEqual(table[1].slice(0, 3), ['Test Income', '100', 'Revenue']);
});

test('E-44 a file that is not the documented Xero layout fails the required-name check rather than guessing', () => {
  const { prepared: result } = prepared('accounts', fixture('sales-invoices.csv'));
  assert.ok(result.errors.length > 0, 'an invoice export is not a chart of accounts — rows are named with their problems');
});

// J-13: Xero's own contacts export (Contacts → All contacts → Export) — the full 57-column header,
// `*ContactName` rather than `*Name`, Hebrew names and addresses, a street-only address and a DDI-only phone.
test('J-13 a real-shaped Xero contacts export reads names, emails, tax numbers and addresses (English and Hebrew)', () => {
  const source = fixture('contacts-export-full.csv');
  assert.equal(source[0].length, 57, 'the fixture carries the whole export header, not a trimmed one');
  const { table, prepared: result } = prepared('customers', source);
  assert.deepEqual(table[0], ['Name', 'Email', 'Phone', 'Address', 'Tax ID', 'Website']);
  const byName = new Map(result.records.map(r => [r.data.name, r.data]));

  const northwind = byName.get('Northwind Traders, Inc.');
  assert.ok(northwind, 'the ContactName column is the name (a comma inside the quoted cell stays in it)');
  assert.equal(northwind.email, 'ap@northwind.example');
  assert.equal(northwind.phone, '+1 716 555 0100');
  assert.equal(northwind.taxId, '12-3456789');
  assert.equal(northwind.website, 'https://northwind.example');
  assert.equal(northwind.address, 'PO Box 77, Buffalo, NY, 14202, United States', 'the postal address wins over the street address');
  assert.ok(!('balanceCents' in northwind) && !('accountNumber' in northwind), 'bank, terms and account columns are not imported');

  const hadar = byName.get('מאפיית הדר בע"מ');
  assert.ok(hadar, 'a Hebrew company name with a quote mark is kept exactly');
  assert.equal(hadar.email, 'orders@hadar.example.co.il');
  assert.equal(hadar.phone, '050-555-0144', 'MobileNumber when there is no PhoneNumber');
  assert.equal(hadar.taxId, '514888777');
  assert.equal(hadar.address, 'רחוב הרצל 15, קומה 3, חיפה, 3303115, ישראל', 'no postal address: the street address is used');

  const sarah = byName.get('שרה לוי');
  assert.ok(sarah, 'a blank ContactName falls back to FirstName LastName, in Hebrew');
  assert.equal(sarah.phone, '03-555-0199', 'DDINumber is the last phone fallback');
  assert.equal(sarah.address, 'דרך מנחם בגין 132, תל אביב, ישראל');
  assert.equal(sarah.taxId, undefined, 'a blank TaxNumber stays out of the record');
});

test('J-13 the same Xero export reads as vendors without a website column (the vendor list has none)', () => {
  const { table, prepared: result } = prepared('vendors', fixture('contacts-export-full.csv'));
  assert.deepEqual(table[0], ['Name', 'Email', 'Phone', 'Address', 'Tax ID']);
  const names = result.records.map(r => r.data.name);
  assert.ok(names.includes('Northwind Traders, Inc.'));
  assert.ok(names.includes('מאפיית הדר בע"מ'));
  assert.ok(result.records.every(r => !('website' in r.data)));
});

test('J-13 a formula-looking cell from a Xero export is stored as plain text and neutralised when exported again', () => {
  const { prepared: result } = prepared('customers', fixture('contacts-export-full.csv'));
  assert.deepEqual(result.errors, []);
  assert.equal(result.records.length, 4, 'all four contacts are read');
  const cafe = result.records.find(r => r.data.name === 'Café "Olé" Ltd');
  assert.ok(cafe, 'accents and quote marks in a name survive');
  // `=` and `|` are legal in an e-mail local part (RFC 5322 atext), so the value is kept as typed —
  // the protection is on the way out: the shared CSV writer never lets a spreadsheet run it.
  assert.equal(cafe.data.email, '=cmd|calc@example.com');
  assert.equal(cafe.data.phone, '+44 20 7946 0000', 'PhoneNumber wins over MobileNumber');
  const line = toCsv(['Email'], [[String(cafe.data.email)]]).split('\r\n')[1];
  assert.ok(!line.startsWith('"=') && !line.startsWith('='), `exported cell is neutralised: ${line}`);
});
