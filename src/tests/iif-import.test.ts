import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMapping, guessMapping, prepareImport } from '../lib/recordImport';
import { decodeIifBytes, readIif } from '../lib/iifImport';
import { planLabelImport } from '../lib/labelImport';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../lib/dimensionUtils';

/**
 * E-29 worked figures (fixtures/iif/lists.iif):
 *   accounts 5 usable (BANK, AR, AP, INCOME, EXPENSE) + 1 refused (WEIRDTYPE)
 *   customers 2 usable (Acme Ltd, Beta Co) + 1 refused (no NAME)
 *   vendors   1 usable (Office Supplies Ltd)
 *   items     2 usable (Consulting hour 150.00 price; Paper box 40.00 price / 25.00 cost)
 *   transactions 2 records (one TRNS, one SPL) refused; the section markers are not records
 */
const fixture = (name: string) => readFileSync(new URL('./fixtures/iif/' + name, import.meta.url), 'utf8');

test('E-29 reads the four list sections into the app\'s own import columns', () => {
  const result = readIif(fixture('lists.iif'), 'USD');
  assert.deepEqual(result.counts, { accounts: 5, customers: 2, vendors: 1, items: 2 });

  assert.deepEqual(result.tables.accounts[0], ['Name', 'Code', 'Type', 'Category', 'Subtype', 'Description', 'Currency']);
  assert.deepEqual(result.tables.accounts[1], ['Checking', '1010', 'Bank', '', '', 'Main operating account', '']);
  assert.deepEqual(result.tables.accounts[2], ['Accounts Receivable', '1100', 'Accounts Receivable', '', '', 'What customers owe', '']);
  assert.deepEqual(result.tables.accounts[4], ['Consulting Income', '4000', 'Income', '', '', 'Services', '']);

  assert.deepEqual(result.tables.customers[1], ['Acme Ltd', 'acme@example.com', '+972-3-555-0101', '1 Herzl St, Apt 4, Tel Aviv', '', 'VIP', 'Net 30']);
  assert.deepEqual(result.tables.customers[2], ['Beta Co', 'beta@example.com', '+972-2-555-0202', '9 Rothschild, Jerusalem', '', '', 'Net 15']);

  assert.deepEqual(result.tables.vendors[1], ['Office Supplies Ltd', 'supplies@example.com', '03-555-0303', '5 Haifa Rd, Haifa', 'Supplier']);

  assert.deepEqual(result.tables.items[1], ['Consulting hour', 'CONS-1', 'Hourly consulting', '150.00', '0', '', 'SERV']);
  assert.deepEqual(result.tables.items[2], ['Paper box', 'PAP-1', 'A box of paper', '40.00', '25.00', '', 'INVENTORY']);
});

test('E-29 transaction groups are structured for review, never imported into a list', () => {
  const result = readIif(fixture('lists.iif'), 'USD');
  // one TRNS + one SPL, and the block does not balance (-100.00 + -100.00 ≠ 0), so it is refused
  assert.equal(result.transactionsRefused, 1, 'one group is refused (the fixture journal is out of balance)');
  const group = result.transactions.find(g => g.line === 20);
  assert.ok(group, 'the fixture journal is parsed as a structured group');
  assert.equal(group.issues.length, 1);
  assert.match(group.issues[0], /does not balance.*add up to -\$200.00/);
  // the lists tables carry list rows only: the journal's money never reaches them
  const everyCell = Object.values(result.tables).flat(2).join('|');
  assert.equal(everyCell.includes('Paper'), true, 'the item description legitimately contains "Paper box"');
  assert.equal(everyCell.includes('-100.00'), false);
  assert.equal(everyCell.includes('JOURNAL'), false);
});

test('E-29 a row it cannot read is reported with its line, never guessed', () => {
  const result = readIif(fixture('lists.iif'), 'USD');
  assert.equal(result.skipped.length, 2);
  const accounts = result.skipped.find(entry => entry.type === 'ACCNT');
  assert.equal(accounts?.line, 8);
  assert.match(accounts?.reason || '', /WEIRDTYPE.*not a recognized account type/);
  const customers = result.skipped.find(entry => entry.type === 'CUST');
  assert.equal(customers?.line, 12);
  assert.match(customers?.reason || '', /no NAME/);
});

test('E-29 the tables feed the shared importer unchanged: the chart of accounts parses, no row invents stock', () => {
  const { tables } = readIif(fixture('lists.iif'), 'USD');
  const accountsHeader = tables.accounts[0];
  const accountsMapping = guessMapping('accounts', accountsHeader);
  const preparedAccounts = prepareImport('accounts', applyMapping('accounts', tables.accounts.slice(1), accountsMapping));
  assert.equal(preparedAccounts.errors.length, 0);
  assert.deepEqual(preparedAccounts.records.map(record => [record.data.name, record.data.type]), [
    ['Checking', 'asset'],
    ['Accounts Receivable', 'asset'],
    ['Accounts Payable', 'liability'],
    ['Consulting Income', 'revenue'],
    ['Office Costs', 'expense'],
  ]);

  const itemsMapping = guessMapping('items', tables.items[0]);
  const preparedItems = prepareImport('items', applyMapping('items', tables.items.slice(1), itemsMapping));
  assert.equal(preparedItems.errors.length, 0);
  assert.deepEqual(preparedItems.records.map(record => [record.data.name, record.data.unitPriceCents, record.data.unitCostCents, record.data.quantityAtHand]), [
    ['Consulting hour', 15000, 0, 0],
    ['Paper box', 4000, 2500, 0],
  ]);

  const customersMapping = guessMapping('customers', tables.customers[0]);
  const preparedCustomers = prepareImport('customers', applyMapping('customers', tables.customers.slice(1), customersMapping));
  assert.equal(preparedCustomers.errors.length, 0);
  assert.deepEqual(preparedCustomers.records.map(record => record.data.name), ['Acme Ltd', 'Beta Co']);
});

test('E-29 the classes fixture reads the classes, their parents and their descriptions', () => {
  const result = readIif(fixture('classes.iif'), 'USD');
  assert.deepEqual(result.classes, [
    { row: 3, name: 'Retail', parent: '', description: 'Store' },
    { row: 4, name: 'Online', parent: 'Retail', description: 'E-commerce' },
    { row: 6, name: 'Legacy', parent: 'Retail', description: '' },
  ]);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].line, 5);
  assert.equal(result.skipped[0].type, 'CLASS');
  assert.match(result.skipped[0].reason, /no NAME/);
  assert.deepEqual(result.unknownSections, []);
});

test('E-29 classes are read as the books\' Class label, with parent and description kept', () => {
  const result = readIif([
    '!HDR\tPROD\tVER',
    '!CLASS\tNAME\tPARENT\tDESC',
    'CLASS\tRetail\t\tStore',
    'CLASS\tOnline\tRetail\tE-commerce',
    '!CUST\tNAME\tEMAIL',
    'CUST\tAcme\ta@example.com',
  ].join('\n'), 'USD');
  assert.deepEqual(result.classes, [
    { row: 3, name: 'Retail', parent: '', description: 'Store' },
    { row: 4, name: 'Online', parent: 'Retail', description: 'E-commerce' },
  ]);
  assert.deepEqual(result.unknownSections, [], 'an imported section is never named as an unknown one');
  assert.equal(result.counts.customers, 1);
  assert.equal(result.counts.accounts, 0);
});

test('E-29 a class row with no NAME is skipped with its line number; the section before its header is refused', () => {
  const result = readIif([
    '!HDR\tPROD\tVER',
    'CLASS\tNowhere',
    '!CLASS\tNAME\tPARENT',
    'CLASS\tRetail\t',
    'CLASS\t\t',
  ].join('\n'), 'USD');
  assert.equal(result.classes.length, 1, 'the one row with a name is read');
  assert.deepEqual(result.classes[0].name, 'Retail');
  assert.equal(result.skipped.length, 2);
  assert.equal(result.skipped[0].line, 2, 'the row before its !CLASS header is refused');
  assert.equal(result.skipped[0].type, 'CLASS');
  assert.match(result.skipped[0].reason, /before its !CLASS column header/);
  assert.equal(result.skipped[1].line, 5);
  assert.match(result.skipped[1].reason, /no NAME/);
});

test('E-29 an unknown section is named once and skipped; a file with no sections is refused', () => {
  const result = readIif([
    '!HDR\tPROD\tVER',
    '!BUD\tNAME\tREFNUM',
    'BUD\tRetail\tX1',
    '!CUST\tNAME\tEMAIL',
    'CUST\tAcme\ta@example.com',
  ].join('\n'), 'USD');
  assert.deepEqual(result.unknownSections, ['!BUD', 'BUD']);
  assert.equal(result.counts.customers, 1);
  assert.throws(() => readIif('name,email\nAcme,a@example.com', 'USD'), /does not look like a QuickBooks IIF file/);
  assert.throws(() => readIif('   ', 'USD'), /file is empty/);
});

test('E-29 a section that is not in the file yields its header and zero rows, so the screen can say so', () => {
  const result = readIif(['!HDR\tPROD', '!ACCNT\tNAME\tACCNTTYPE', 'ACCNT\tCash\tBANK'].join('\n'), 'USD');
  assert.equal(result.counts.accounts, 1);
  assert.equal(result.counts.customers, 0);
  assert.deepEqual(result.tables.customers, [['Name', 'Email', 'Phone', 'Address', 'Currency', 'Notes', 'Payment terms']]);
});

test.describe('IIF files in QuickBooks Desktop\'s real export shape (#1477)', () => {
  const crlf = (rows: string[][]) => rows.map(r => r.join('\t')).join('\r\n') + '\r\n';

  test.it('reads the INVITEM item list and the INC/EXP short account codes, with CRLF and trailing tabs', () => {
    const result = readIif(crlf([
      ['!ACCNT', 'NAME', 'ACCNTTYPE', 'DESC', ''],
      ['ACCNT', 'Lawn sales', 'INC', '', ''],
      ['ACCNT', 'Mower fuel', 'EXP', '', ''],
      ['ACCNT', 'Loan interest', 'OTHEXP', '', ''],
      ['ACCNT', 'Quotes', 'NONPOSTING', '', ''],
      ['!INVITEM', 'NAME', 'INVITEMTYPE', 'DESC', 'PRICE', 'COST', ''],
      ['INVITEM', 'Hedge trim', 'SERV', 'Per hour', '45.00', '0.00', ''],
    ]), 'USD');
    assert.equal(result.counts.accounts, 3);
    assert.deepEqual(result.tables.accounts.slice(1).map(r => r[2]), ['Income', 'Expense', 'Other Expense']);
    assert.equal(result.counts.items, 1);
    assert.equal(result.tables.items[1][0], 'Hedge trim');
    assert.equal(result.skipped.length, 1, 'a non-posting account is reported, never given a guessed type');
    assert.match(result.skipped[0].reason, /NONPOSTING/);
  });

  test.it('reports a transaction-only file as refused transactions instead of "not an IIF file"', () => {
    const result = readIif(crlf([
      ['!TRNS', 'TRNSTYPE', 'DATE', 'ACCNT', 'AMOUNT'],
      ['!SPL', 'TRNSTYPE', 'DATE', 'ACCNT', 'AMOUNT'],
      ['!ENDTRNS'],
      ['TRNS', 'CHECK', '3/3/2010', 'Main Checking', '-70'],
      ['SPL', 'CHECK', '3/3/2010', 'Fuel', '70'],
      ['ENDTRNS'],
    ]), 'USD');
    assert.equal(result.transactions.length, 1);
    assert.equal(result.transactionsRefused, 0, 'the one group is balanced and readable');
    assert.equal(result.counts.accounts, 0);
  });

  test.it('still rejects a file that is not IIF at all', () => {
    assert.throws(() => readIif('name,amount\nA,1\n', 'USD'), /does not look like/);
  });
});

test('decodeIifBytes keeps accented names from Windows-1252 QuickBooks files and from UTF-8 files (#1477)', () => {
  // "Café" as QuickBooks Desktop writes it (é = byte 0xE9), and as a UTF-8 tool writes it (é = C3 A9).
  const cp1252 = Uint8Array.from([0x43, 0x61, 0x66, 0xe9]);
  const utf8 = new TextEncoder().encode('Café 山田');
  assert.equal(decodeIifBytes(cp1252), 'Café');
  assert.equal(decodeIifBytes(utf8), 'Café 山田');
});

test('#1477 SF-03: a class named by its path sits under its parent, and a hidden class is not added', () => {
  const read = readIif([
    '!CLASS\tNAME\tREFNUM\tTIMESTAMP\tHIDDEN',
    'CLASS\tNorth\t1\t1\tN', 'CLASS\tNorth:Shop\t2\t1\tN', 'CLASS\tSouth\t3\t1\tN', 'CLASS\tSouth:Shop\t4\t1\tN',
    'CLASS\tEast:Shop\t5\t1\tN', 'CLASS\tOld\t6\t1\tY', '',
  ].join('\n'), 'USD');
  assert.deepEqual(read.classes.map(c => [c.name, c.parent]), [['North', ''], ['North:Shop', 'North'], ['South', ''], ['South:Shop', 'South'], ['East:Shop', '']]);
  assert.match(read.skipped.map(s => s.reason).join(), /"Old" is hidden in QuickBooks/);
  const plan = planLabelImport(read.classes.map(c => ({ row: c.row, label: 'Class', name: c.name, ...(c.parent ? { parent: c.parent } : {}) })), DEFAULT_WORKSPACE_DIMENSIONS, []);
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.create.map(n => [n.description, plan.create.find(p => p.id === n.parentId)?.description]),
    [['North', undefined], ['North:Shop', 'North'], ['South', undefined], ['South:Shop', 'South'], ['East:Shop', undefined]]);
});
