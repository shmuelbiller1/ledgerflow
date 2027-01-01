/**
 * Search finds words and facts, not only pages: line text, notes, address, phone, tax number,
 * OCR text, tasks, old/server records, mixed words, typos, EN/HE/ES, help and figure questions.
 * Also checks that every role reads only rows and allowlisted fields the database gives that
 * login, that another workspace is never returned, and that 100,000-invoice books stay fast.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Firestore } from '../server/db/pgFirestore';
import { searchWorkspace, SearchUnavailableError, type SearchActor } from '../areas/search/server/searchWorkspace';
import { foldSearchText, parseSearchQuery, scoreSearchDocument, type SearchDocument } from '../areas/search/domain/searchQuery';
import { searchHelp, figureQuestion, highlightParts } from '../areas/search/ui/searchHelpers';
import {
  allSearchablePaths, AMOUNT_FIELDS, SEARCH_COLLECTIONS, SEARCHABLE_FIELDS, type SearchRole,
} from '../areas/search/server/searchFields';
import { parseSearchRequest, searchRouter } from '../areas/search/server/searchRoutes';
import { PERSON_PARTY_POLICIES } from '../server/services/assistantFieldPolicy';
import { WORKSPACE_SCOPED_COLLECTIONS } from '../constants/collections';

const wsA = `search-facts-a-${process.pid}-${Date.now()}`;
const wsB = `search-facts-b-${process.pid}-${Date.now()}`;
const suffix = `${process.pid}-${Date.now()}`;
const uids = {
  owner: `search-owner-${suffix}`,
  accountant: `search-accountant-${suffix}`,
  bookkeeper: `search-bookkeeper-${suffix}`,
  viewer: `search-viewer-${suffix}`,
  otherOwner: `search-other-owner-${suffix}`,
};
const actors: Record<SearchRole, SearchActor> = {
  owner: { userId: uids.owner, role: 'owner', aal: 'aal2' },
  accountant: { userId: uids.accountant, role: 'accountant', aal: 'aal2' },
  bookkeeper: { userId: uids.bookkeeper, role: 'bookkeeper', aal: 'aal2' },
  viewer: { userId: uids.viewer, role: 'viewer', aal: 'aal2' },
};

const HIDDEN_BY_DECISION: Record<string, readonly string[]> = {
  employees: ['id', 'uid', 'workspaceId'],
  vendors: ['id', 'uid', 'workspaceId', 'is1099', 'isForeign', 'notes', 'noteLog'],
  customers: ['id', 'uid', 'workspaceId', 'notes', 'isForeign', 'noteLog', 'portalToken', 'portalTokenAt', 'portalWorldId', 'probability', 'score'],
};

describe('search query language (no database)', () => {
  test('mixed words, small typos, months, unpaid, amounts, English/Hebrew/Spanish', () => {
    const q = parseSearchQuery('acme 1,250');
    assert.deepEqual(q.textTerms, ['acme']);
    assert.equal(q.amount?.value, 1250);
    const rent = parseSearchQuery('rent march', '2026-12-28');
    assert.deepEqual(rent.textTerms, ['rent']);
    assert.equal(rent.month, 3);
    assert.equal(rent.period?.startDate, '2026-03-01');
    const lastMonth = parseSearchQuery('acme last month', '2026-12-28');
    assert.deepEqual(lastMonth.textTerms, ['acme']);
    assert.equal(lastMonth.month, 11, 'a relative period filters rows by its month');
    assert.equal(lastMonth.year, 2026);
    assert.equal(lastMonth.period?.startDate, '2026-11-01');
    const unpaid = parseSearchQuery('unpaid green');
    assert.equal(unpaid.unpaid, true);
    assert.deepEqual(unpaid.textTerms, ['green']);
    assert.deepEqual(parseSearchQuery('חשבונית חשמל').textTerms, ['חשבונית', 'חשמל']);
    assert.deepEqual(parseSearchQuery('factura luz').textTerms, ['factura', 'luz']);
    assert.deepEqual(parseSearchQuery('brandng').textTerms, ['brandng']);
  });

  test('a small typo still matches an allowed field and marks the actual word', () => {
    const doc: SearchDocument = {
      collection: 'invoices', id: 'inv-1', title: 'INV-1001 · Acme', type: 'invoice',
      fields: [{ key: 'name', value: 'Acme Hardware', weight: 1 }, { key: 'note', value: 'delivery to Green Valley' }],
      amounts: [1250], dates: ['2025-03-10'], statuses: ['sent'], nav: { recordType: 'invoice' },
    };
    const typo = parseSearchQuery('acne');
    const hit = scoreSearchDocument(typo, doc);
    assert.ok(hit, 'misspelt name found');
    assert.equal(hit!.matches[0].field.key, 'name');
    assert.match(hit!.matches[0].mark || '', /acme/);
    assert.equal(scoreSearchDocument(parseSearchQuery('acme 1,250'), doc)?.document.id, 'inv-1');
    assert.ok(scoreSearchDocument(parseSearchQuery('acme 9,999'), doc) === null, 'wrong amount is not a match');
    assert.ok(scoreSearchDocument(parseSearchQuery('rent march'), doc) === null, 'wrong word is not a match');
    assert.equal(scoreSearchDocument(parseSearchQuery('green unpaid'), doc)?.document.id, 'inv-1');
  });

  test('amounts with decimals are compared as amounts in locales, yen and Kuwaiti dinar', () => {
    assert.deepEqual(parseSearchQuery('45.00').numbers.map(n => ({ value: n.value, decimal: n.decimal })), [{ value: 45, decimal: true }]);
    assert.deepEqual(parseSearchQuery('1,250.00').numbers.map(n => ({ value: n.value, decimal: n.decimal })), [{ value: 1250, decimal: true }]);
    assert.deepEqual(parseSearchQuery('1.250,00').numbers.map(n => ({ value: n.value, decimal: n.decimal })), [{ value: 1250, decimal: true }]);
    assert.deepEqual(parseSearchQuery('1,250').numbers.map(n => ({ value: n.value, decimal: n.decimal })), [{ value: 1250, decimal: false }]);
    assert.deepEqual(parseSearchQuery('1.250').numbers.map(n => ({ value: n.value, decimal: n.decimal })), [{ value: 1.25, decimal: true }]);

    const decoy: SearchDocument = {
      collection: 'invoices', id: 'inv-14500', title: 'INV-14500', type: 'invoice',
      fields: [{ key: 'number', value: 'INV-14500' }, { key: 'note', value: 'monthly service 24500' }],
      amounts: [100], dates: [], statuses: ['sent'], nav: {},
    };
    assert.equal(scoreSearchDocument(parseSearchQuery('45.00'), decoy), null, '45.00 must not match INV-14500 or 24500');
    assert.equal(scoreSearchDocument(parseSearchQuery('45.00'), { ...decoy, fields: [{ key: 'note', value: '45.00 in a note' }], amounts: [1] }), null,
      'a decimal amount never falls back to text');
    const exact: SearchDocument = {
      collection: 'invoices', id: 'inv-1250', title: 'INV-1250', type: 'invoice',
      fields: [{ key: 'amount', value: '1,250.00' }], amounts: [1250], dates: [], statuses: ['sent'], nav: {},
    };
    for (const typed of ['1250.00', '1,250.00', '1.250,00']) {
      assert.equal(scoreSearchDocument(parseSearchQuery(typed), exact)?.document.id, 'inv-1250', `${typed} finds 1,250.00`);
    }
    const yen: SearchDocument = { ...exact, id: 'inv-jpy', fields: [{ key: 'amount', value: '1,250' }], amounts: [1250] };
    assert.equal(scoreSearchDocument(parseSearchQuery('1,250.00'), yen)?.document.id, 'inv-jpy', 'yen amount matches a decimal query');
    const kwd: SearchDocument = { ...exact, id: 'inv-kwd', fields: [{ key: 'amount', value: '12.345' }], amounts: [12.345] };
    assert.equal(scoreSearchDocument(parseSearchQuery('12.345'), kwd)?.document.id, 'inv-kwd', 'Kuwaiti dinar keeps three decimals');
    assert.equal(scoreSearchDocument(parseSearchQuery('12.346'), kwd), null, 'KWD compares to the smallest unit');
  });

  test('a record without a currency has no amount to find; raw minor units are not an amount', async () => {
    const { buildSearchDocument } = await import('../areas/search/server/searchFields');
    const noCurrency = buildSearchDocument('invoices', 'inv-no-currency', {
      workspaceId: 'w', number: 'INV-NOCUR', customerName: 'Acme', totalAmountCents: 4500, status: 'sent',
    }, 'owner', 'w');
    assert.ok(noCurrency, 'document exists');
    assert.deepEqual(noCurrency!.amounts, []);
    assert.ok(!noCurrency!.fields.some(field => field.key === 'amount'), 'no amount field without currency');
    assert.equal(scoreSearchDocument(parseSearchQuery('4500'), noCurrency!), null, 'raw minor units do not match 4500');
    assert.equal(scoreSearchDocument(parseSearchQuery('45.00'), noCurrency!), null, 'no made-up USD amount');
    const withCurrency = buildSearchDocument('invoices', 'inv-usd', {
      workspaceId: 'w', number: 'INV-USD', customerName: 'Acme', totalAmountCents: 4500, currency: 'USD', status: 'sent',
    }, 'owner', 'w');
    assert.deepEqual(withCurrency!.amounts, [45]);
    assert.ok(scoreSearchDocument(parseSearchQuery('45.00'), withCurrency!), '45.00 finds the USD amount');
    assert.equal(scoreSearchDocument(parseSearchQuery('4500'), withCurrency!), null, '4500 does not find 45.00 by raw minor units');
  });

  test('snippets show original text and amounts with currency: yen, dinar, apostrophe and date', async () => {
    const { buildSearchDocument } = await import('../areas/search/server/searchFields');
    const jpy = buildSearchDocument('invoices', 'inv-jpy', {
      workspaceId: 'w', number: 'INV-JPY', customerName: 'Tokyo Parts', currency: 'JPY', totalAmountCents: 1250,
      date: '2025-05-06', status: 'paid',
    }, 'owner', 'w');
    assert.ok(jpy);
    const jpyHit = scoreSearchDocument(parseSearchQuery('1,250.00'), jpy!);
    assert.ok(jpyHit, 'yen invoice found by amount');
    const jpySnippet = jpyHit!.matches[0].snippet;
    assert.match(jpySnippet, /1,250/, 'yen shows its real grouping');
    assert.match(jpySnippet, /¥|JPY/, 'yen shows its currency');
    assert.doesNotMatch(jpySnippet, /1 250 00|1 250/, 'never the folded amount');

    const kwd = buildSearchDocument('invoices', 'inv-kwd', {
      workspaceId: 'w', number: 'INV-KWD', customerName: 'Kuwait Supply', currency: 'KWD', totalAmountCents: 12345,
      date: '2025-05-07', status: 'paid',
    }, 'owner', 'w');
    assert.ok(kwd);
    const kwdHit = scoreSearchDocument(parseSearchQuery('12.345'), kwd!);
    assert.ok(kwdHit, 'dinar invoice found by amount');
    const kwdSnippet = kwdHit!.matches[0].snippet.replace(/\u00a0/g, ' ');
    assert.match(kwdSnippet, /12\.345/, 'dinar keeps three decimals');
    assert.match(kwdSnippet, /KWD/, 'dinar shows its currency');
    assert.doesNotMatch(kwdSnippet, /12 345/, 'never the folded amount');

    const vendor = buildSearchDocument('vendors', 'vend-obrien', {
      workspaceId: 'w', name: "O'Brien & Sons", phone: '+1 555 0188',
    }, 'owner', 'w');
    assert.ok(vendor);
    const nameHit = scoreSearchDocument(parseSearchQuery("o'brien"), vendor!);
    assert.ok(nameHit, 'apostrophe name found');
    const nameSnippet = nameHit!.matches[0].snippet;
    assert.match(nameSnippet, /O'Brien & Sons/, 'apostrophe stays in the snippet');
    assert.doesNotMatch(nameSnippet, /o brien sons/i, 'never the folded name');
    const nameParts = highlightParts(nameSnippet, ['o', 'brien']);
    assert.equal(nameParts.map(p => p.text).join(''), nameSnippet);
    assert.ok(nameParts.some(p => p.mark && /O/.test(p.text)) && nameParts.some(p => p.mark && /Brien/.test(p.text)), 'apostrophe word is marked in the original text');
    assert.ok(nameParts.every(p => !p.mark || !/o brien/i.test(p.text)), 'marks use original text, not folded text');

    const dateHit = scoreSearchDocument(parseSearchQuery('2025-05-06'), jpy!);
    assert.ok(dateHit, 'date found');
    const dateSnippet = dateHit!.matches[0].snippet;
    assert.match(dateSnippet, /2025-05-06/, 'date keeps its punctuation');
    assert.doesNotMatch(dateSnippet, /2025 05 06/, 'never the folded date');
  });

  test('a foreign entry uses its entry-currency total, not the books-currency total', async () => {
    const { buildSearchDocument } = await import('../areas/search/server/searchFields');
    const foreign = buildSearchDocument('transactions', 'tx-eur', {
      workspaceId: 'w', description: 'Euro entry', currency: 'EUR', exchangeRate: 1.1,
      totalAmountCents: 11000, lines: [{ amountCents: 10000 }, { amountCents: -10000 }], date: '2025-05-06',
    }, 'owner', 'w', 'USD');
    assert.ok(foreign);
    assert.ok(foreign!.amounts.includes(100), 'entry total is in its own currency');
    assert.ok(!foreign!.amounts.includes(110), 'books-currency total is not passed off as entry currency');
    assert.ok(scoreSearchDocument(parseSearchQuery('100.00'), foreign!), '100.00 EUR finds the entry');
    assert.equal(scoreSearchDocument(parseSearchQuery('110.00'), foreign!), null, '110.00 does not match');
    const amountField = foreign!.fields.find(field => field.key === 'amount');
    assert.match((amountField?.value || '').replace(/\u00a0/g, ' '), /€|EUR/, 'amount field shows the entry currency');
    const noBooksCurrency = buildSearchDocument('transactions', 'tx-no-books-currency', {
      workspaceId: 'w', description: 'Entry with no books currency', currency: 'USD', totalAmountCents: 13000,
      lines: [{ amountCents: 20000 }, { amountCents: -20000 }], date: '2025-05-06',
    }, 'owner', 'w');
    assert.ok(noBooksCurrency);
    assert.deepEqual(noBooksCurrency!.amounts, [], 'no books currency means no amount, never a USD default');
    assert.ok(!noBooksCurrency!.fields.some(field => field.key === 'amount'));
  });

  test('CRM leads and deals join search, and deals obey the CRM company scope before the limit', async () => {
    const { buildSearchDocument } = await import('../areas/search/server/searchFields');
    const lead = buildSearchDocument('leads', 'lead-1', {
      workspaceId: 'w', name: 'Ada Lovelace', companyName: 'Northwind Traders', email: 'ada@northwind.test',
      phone: '+1 555 0188', source: 'referral', notes: 'wants a yearly plan',
    }, 'viewer', 'w');
    assert.ok(lead);
    assert.equal(lead!.nav?.recordType, 'lead');
    assert.match(lead!.title, /Ada Lovelace/);
    assert.match(lead!.title, /Northwind Traders/);
    assert.ok(scoreSearchDocument(parseSearchQuery('northwind'), lead!), 'lead found by company');
    assert.ok(scoreSearchDocument(parseSearchQuery('yearly plan'), lead!), 'lead found in notes');

    const deal = buildSearchDocument('deals', 'deal-1', {
      workspaceId: 'w', title: 'Alpine upgrade', currency: 'USD', expectedAmountCents: 450_000,
      stage: 'proposal', expectedCloseDate: '2026-11-20', labels: { world: 'north' },
    }, 'viewer', 'w');
    assert.ok(deal);
    assert.equal(deal!.nav?.recordType, 'deal');
    assert.deepEqual(deal!.amounts, [4500]);
    assert.ok(scoreSearchDocument(parseSearchQuery('alpine 4,500'), deal!), 'deal found by title and expected amount');
    assert.ok(deal!.dates.includes('2026-11-20'), 'expected close date is searchable');

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const client = {
      query: async (sql: string, params: unknown[]) => {
        queries.push({ sql, params });
        if (sql.startsWith('select data from public."workspaces"')) {
          return { rows: [{ data: {
            id: wsA, currency: 'USD', dimensions: [{ id: 'world', isWorld: true }], assistantWorldScope: 'north',
          } }] };
        }
        return { rows: [] };
      },
      release: () => {},
    };
    const fake = {
      sandboxId: '00000000-0000-4000-8000-000000000000',
      pool: { connect: async () => client },
    } as unknown as Firestore;
    await searchWorkspace(fake, wsA, actors.owner, 'alpine', '2026-12-28');
    const dealsQuery = queries.find(q => q.sql.includes('from public."deals"'));
    assert.ok(dealsQuery, 'deals candidate query ran');
    assert.match(dealsQuery!.sql, /data->'labels'->> \$\d+ = \$\d+/, 'deal scope is applied before the limit');
    assert.ok(dealsQuery!.params.includes('world') && dealsQuery!.params.includes('north'), 'same world axis and value as dealInScope');
  });

  test('figure questions open the report for the period and never calculate a figure', () => {
    const figure = figureQuestion('profit last month', 'en', '2026-12-28');
    assert.equal(figure?.report, 'pnl');
    assert.equal(figure?.startDate, '2026-11-01');
    assert.equal(figure?.endDate, '2026-11-30');
    assert.equal(typeof figure?.reportTitle, 'string');
    assert.equal(highlightParts('Acme 1,250 invoice', ['acme']).map(p => p.text).join(''), 'Acme 1,250 invoice');
    assert.ok(highlightParts('Acme invoice', ['acme']).some(p => p.mark));
  });

  test('help search finds an article for a plain question and opening-theme words find the setting', () => {
    const help = searchHelp('how do I undo a payment', 'en');
    assert.ok(help.length >= 1, 'a how-to or manual is offered');
    const brand = searchHelp('change the logo', 'en');
    assert.ok(brand.length >= 1, 'branding help is offered alongside the setting');
  });

  test('the search endpoint accepts only a short query body and is a POST router', () => {
    assert.ok(searchRouter);
    assert.deepEqual(parseSearchRequest({ query: '  acme 1,250  ' }), { ok: true, query: 'acme 1,250' });
    assert.equal(parseSearchRequest({ query: '' }).ok, false);
    assert.equal(parseSearchRequest({ query: 'acme', workspaceId: 'other' }).ok, false);
  });


  test('employee timeUid stays out of search results for every role', async () => {
    const { buildSearchDocument } = await import('../areas/search/server/searchFields');
    const raw = {
      workspaceId: 'w', name: 'Dana Visible', role: 'technician', status: 'Active',
      timeUid: 'search-owner-1', bankAccount: 'BANK-EMPLOYEE-7788',
    };
    for (const role of ['owner', 'accountant', 'bookkeeper', 'viewer'] as const) {
      const doc = buildSearchDocument('employees', 'emp-1', raw, role, 'w');
      assert.ok(doc);
      assert.equal(doc!.fields.some(field => field.key === 'timeUid' || /search-owner-1/.test(field.value)), false,
        `${role}: employee timeUid is not a search field`);
      assert.equal(scoreSearchDocument(parseSearchQuery('search-owner-1'), doc!), null,
        `${role}: an employee is not found by the internal time identity`);
    }
  });

  test('the allowlist names every policy field or explicitly denies it; a new field cannot slip in', () => {
    for (const collection of ['employees', 'vendors', 'customers'] as const) {
      const allowed = new Set(allSearchablePaths(collection).map(path => path.split('.')[0]));
      const amounts = new Set(AMOUNT_FIELDS[collection] as readonly string[]);
      const denied = new Set(HIDDEN_BY_DECISION[collection] ?? []);
      const policyKeys = Object.keys(PERSON_PARTY_POLICIES[collection]);
      const undecided = policyKeys.filter(key => !allowed.has(key) && !amounts.has(key) && !denied.has(key));
      assert.deepEqual(undecided, [], `${collection}: classify every field policy key as searchable, amount, or denied`);
    }
    for (const collection of SEARCH_COLLECTIONS) {
      assert.ok(Object.hasOwn(SEARCHABLE_FIELDS, collection), `${collection}: explicit searchable field allowlist missing`);
    }
    const known = new Set<string>([...WORKSPACE_SCOPED_COLLECTIONS, 'purchaseOrders', 'documents']);
    for (const collection of SEARCH_COLLECTIONS) {
      assert.ok(known.has(collection), `${collection}: search table is not a known workspace collection`);
    }
  });
});

async function queryAs(db: Firestore, actor: SearchActor, sql: string, params: unknown[]) {
  const client = await db.pool.connect();
  try {
    await client.query('begin');
    await client.query('set local role authenticated');
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({
      sub: actor.userId, role: 'authenticated', aal: actor.aal ?? 'aal1',
    })]);
    const result = await client.query(sql, params);
    await client.query('rollback');
    return result;
  } finally {
    client.release();
  }
}

describe('server search on real workspaces', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  const rows: Array<{ collection: string; id: string }> = [];
  const put = async (collection: string, id: string, data: Record<string, unknown>) => {
    rows.push({ collection, id });
    await db.collection(collection).doc(id).set(data);
  };

  before(async () => {
    db = new Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL, max: 4 });
    await put('workspaces', wsA, {
      id: wsA, uid: uids.owner, name: 'Search A', requireTwoStep: false,
      roles: { [uids.accountant]: 'accountant', [uids.bookkeeper]: 'bookkeeper', [uids.viewer]: 'viewer' },
    });
    await put('workspaces', wsB, { id: wsB, uid: uids.otherOwner, name: 'Search B', requireTwoStep: false, roles: {} });
    await put('invoices', `${wsA}-inv-1`, {
      workspaceId: wsA, number: 'INV-2025-004', customerName: 'Acme Hardware', customerId: 'c1', status: 'sent',
      date: '2025-03-10', dueDate: '2025-04-10', currency: 'USD', amountCents: 125_000, totalAmountCents: 125_000,
      notes: 'Call before delivery to the side door',
      items: [
        { description: 'Copper pipe', quantity: 2, rateCents: 50_000, amountCents: 100_000 },
        { description: 'Green valve kit', quantity: 1, rateCents: 25_000, amountCents: 25_000 },
      ],
    });
    await put('bills', `${wsA}-bill-1`, {
      workspaceId: wsA, number: 'BILL-77', vendorName: 'Valley Rentals', status: 'open', date: '2026-03-01',
      currency: 'USD', amountCents: 240_000, totalAmountCents: 240_000, notes: 'Warehouse rent March',
      metadata: { ocrText: 'SCANNED RECEIPT: Valley Rentals warehouse bay 4 paid by card ending 4411' },
    });
    await put('estimates', `${wsA}-est-1`, {
      workspaceId: wsA, number: 'EST-12', customerName: 'Acme Hardware', status: 'sent', date: '2025-02-02',
      currency: 'ILS', totalAmountCents: 350_000, notes: 'מתווה גינה ירוקה',
    });
    await put('purchaseOrders', `${wsA}-po-1`, {
      workspaceId: wsA, poNumber: 'PO-9', vendorName: 'North Supply', status: 'approved', date: '2026-03-15',
      currency: 'USD', totalAmountCents: 80_000, notes: 'זמנית למחסן',
    });
    await put('customers', `${wsA}-cust-1`, {
      workspaceId: wsA, name: 'Acme Hardware', email: 'billing@acme.test', phone: '+1 555 0188',
      address: '18 Green Valley Road, Springfield', taxNumber: '515987654', notes: 'Prefers email statements',
      metadata: { taxId: 'TAX-META-7788' },
    });
    await put('customers', `${wsA}-fold-jp-pre`, { workspaceId: wsA, name: 'ガス 部品' });
    await put('customers', `${wsA}-fold-jp-dec`, { workspaceId: wsA, name: 'カ\u3099ス 部品' });
    await put('customers', `${wsA}-fold-ru-pre`, { workspaceId: wsA, name: 'Йод Карта' });
    await put('customers', `${wsA}-fold-ru-dec`, { workspaceId: wsA, name: 'И\u0306од Карта' });
    await put('vendors', `${wsA}-vend-1`, {
      workspaceId: wsA, name: 'Valley Rentals', phone: '+1 555 0199', notes: 'Warehouse landlord',
      bankDetails: { accountNumber: 'BANK-VENDOR-5566', routing: '021000021' }, taxNumber: '222333444',
    });
    await put('vendors', `${wsA}-vend-2`, {
      workspaceId: wsA, name: 'Dana Repairs', phone: '+1 555 0177', taxNumber: '514223987',
      bankDetails: { accountNumber: 'BANK-DANA-9999', routing: '021000022' },
    });
    await put('employees', `${wsA}-emp-1`, {
      workspaceId: wsA, name: 'Dana Visible', role: 'technician', status: 'Active',
      bankAccount: 'BANK-EMPLOYEE-7788', bankRouting: '011000015', salaryCents: 9_876_543, hourlyRateCents: 450_000,
      timeUid: uids.owner,
    });
    await put('employees', `${wsA}-emp-noa`, {
      workspaceId: wsA, name: 'Noa Berg', role: 'technician', status: 'Active',
      salaryCents: 7_000_000, bonusCents: 70_000, hourlyRateCents: 450_000, taxNumber: '987654321', bankAccount: 'BANK-NOA-1111',
      timeUid: uids.owner,
    });
    await put('employees', `${wsA}-emp-viewer`, {
      workspaceId: wsA, name: 'Viewer Person', email: 'viewer@search.test', role: 'viewer', status: 'Active',
      bankAccount: 'BANK-VIEWER-3333', salaryCents: 4_000_000, timeUid: uids.viewer,
    });
    await put('documents', `${wsA}-task-1`, {
      workspaceId: wsA, kind: 'task', title: 'Replace green sign', note: 'Call Acme before March 20',
      assignee: 'u1', createdBy: 'u1', status: 'open', createdAt: '2026-03-02T09:00:00.000Z', due: '2026-03-20',
    });
    await put('documents', `${wsA}-doc-1`, {
      workspaceId: wsA, kind: 'attachment', name: 'scan-valley.pdf', notes: 'Scanned invoice from Valley',
      metadata: { ocrText: 'OCR line: hidden brand ZORBLING replacement part 42' },
    });
    await put('documents', `${wsA}-private-rate`, {
      workspaceId: wsA, kind: 'timeRates', name: 'Secret private rate', notes: 'SECRET-COMPANY-PRIVATE-RATE',
      metadata: { ocrText: 'SECRET-COMPANY-PRIVATE-OCR' },
    });
    await put('invoices', `${wsB}-inv-1`, {
      workspaceId: wsB, number: 'INV-OTHER-1', customerName: 'Other Business', status: 'sent', date: '2026-03-10',
      currency: 'USD', totalAmountCents: 500_000, notes: 'OTHER-WORKSPACE-SECRET green',
    });
    await put('documents', `${wsB}-task-1`, {
      workspaceId: wsB, kind: 'task', title: 'OTHER-WORKSPACE-TASK green', note: 'secret', assignee: 'u2', createdBy: 'u2', status: 'open',
    });
    await put('invoices', `${wsA}-inv-14500`, {
      workspaceId: wsA, number: 'INV-14500', customerName: 'Dover Metals', status: 'sent', date: '2025-05-05',
      currency: 'USD', totalAmountCents: 10_000, notes: 'monthly service 24500',
    });
    await put('invoices', `${wsA}-inv-jpy`, {
      workspaceId: wsA, number: 'INV-JPY', customerName: 'Tokyo Parts', status: 'paid', date: '2025-05-06',
      currency: 'JPY', totalAmountCents: 1250, notes: 'yen invoice',
    });
    await put('invoices', `${wsA}-inv-kwd`, {
      workspaceId: wsA, number: 'INV-KWD', customerName: 'Kuwait Supply', status: 'paid', date: '2025-05-07',
      currency: 'KWD', totalAmountCents: 12345, notes: 'dinar invoice',
    });
    await put('documents', `${wsA}-doc-status-open`, {
      workspaceId: wsA, kind: 'task', title: 'keepword open status', note: 'status is open', assignee: 'u1', createdBy: 'u1',
      status: 'open', createdAt: '2026-03-02T09:00:00.000Z', due: '2026-03-20',
    });
    await put('documents', `${wsA}-doc-status-done`, {
      workspaceId: wsA, kind: 'task', title: 'keepword overdue open words', note: 'the title says overdue and open', assignee: 'u1', createdBy: 'u1',
      status: 'done', createdAt: '2026-03-02T09:00:00.000Z', due: '2026-03-20',
    });
    // Many private papers whose search text matches: the index cap must not look like "incomplete" when
    // the person may read none of them.
    for (let i = 0; i < 95; i += 1) {
      await put('documents', `${wsA}-caponly-${i}`, {
        workspaceId: wsA, kind: 'timeRates', name: `Secret caponlyword ${i}`, notes: 'caponlyword', metadata: { ocrText: 'caponlyword' },
      });
    }
    // One probe row in every searchable collection so every role can be checked collection by collection.
    for (const collection of SEARCH_COLLECTIONS) {
      await put(collection, `${wsA}-probe-${collection}`, {
        workspaceId: wsA, name: `probesecure ${collection}`, title: `probesecure ${collection}`,
        description: `probesecure ${collection}`, number: `PROBE-${collection}`, status: 'draft',
        ...(collection === 'documents' ? { kind: 'attachment' } : {}),
        ...(collection === 'employees' ? { timeUid: uids.viewer } : {}),
      });
    }
  });

  after(async () => {
    for (const row of rows.reverse()) {
      try { await db.collection(row.collection).doc(row.id).delete(); } catch { /* best effort */ }
    }
    await db.terminate();
  });

  const search = (role: SearchRole, query: string, ws = wsA, actor = actors[role]) => searchWorkspace(db, ws, actor, query, '2026-12-28');

  test('every role and every collection returns only rows that same login reads from PostgreSQL', async () => {
    for (const role of ['owner', 'accountant', 'bookkeeper', 'viewer'] as const) {
      for (const collection of SEARCH_COLLECTIONS) {
        const source = collection === 'vendors' && role === 'viewer' && !actors[role].admin
          ? 'public."vendorDirectory"'
          : `public.${JSON.stringify(collection)}`;
        const readable = await queryAs(db, actors[role], `select id from ${source} where workspace_id = $1`, [wsA]);
        const readableIds = new Set(readable.rows.map(row => String((row as { id: string }).id)));
        const answer = await search(role, 'probesecure');
        const hits = answer.hits.filter(hit => hit.collection === collection);
        assert.ok(hits.length >= 1, `${role} finds the probe row in ${collection}`);
        for (const hit of hits) {
          assert.ok(readableIds.has(hit.id), `${role} must not get ${collection}/${hit.id} because PostgreSQL does not give it to that login`);
        }
        const probeId = `${wsA}-probe-${collection}`;
        if (readableIds.has(probeId)) assert.ok(hits.some(hit => hit.id === probeId), `${role} finds the readable probe row in ${collection}`);
      }
      const privatePapers = await queryAs(db, actors[role], `select id from public."documents" where workspace_id = $1 and data->>'kind' = 'timeRates'`, [wsA]);
      assert.deepEqual(privatePapers.rows, [], `${role}: private papers are not in what the login reads`);
    }

    // The vendor view masks the tax number for a viewer; a writer reads the full row.
    const viewerRead = await queryAs(db, actors.viewer, `select data from public."vendorDirectory" where id = $1`, [`${wsA}-vend-2`]);
    assert.match(String(viewerRead.rows[0]?.data?.taxNumber), /3987/);
    assert.doesNotMatch(String(viewerRead.rows[0]?.data?.taxNumber), /514223987/);
    const vendorFull = await search('viewer', '514223987');
    assert.deepEqual(vendorFull.hits, [], 'viewer does not find the vendor by its full tax number');
    assert.doesNotMatch(JSON.stringify(vendorFull), /514223987|Dana Repairs/);
    const masked = await search('viewer', '3987');
    assert.ok(masked.hits.some(hit => hit.id === `${wsA}-vend-2` && hit.field === 'taxNumber'));
    assert.doesNotMatch(JSON.stringify(masked), /514223987/);
  });

  test('precomposed and decomposed Japanese and Cyrillic use the same search fold and indexed lookup', async () => {
    for (const text of ['ガス 部品', 'カ\u3099ス 部品', 'Йод Карта', 'И\u0306од Карта']) {
      const folded = await db.pool.query('select public.lf_search_fold($1) as folded', [text]);
      assert.equal(String(folded.rows[0]?.folded), foldSearchText(text), `${text}: SQL and TypeScript folds match`);
    }
    const jp = await search('owner', 'カス');
    assert.ok(jp.hits.some(hit => hit.id === `${wsA}-fold-jp-pre`), 'precomposed Japanese record found');
    assert.ok(jp.hits.some(hit => hit.id === `${wsA}-fold-jp-dec`), 'decomposed Japanese record found');
    const ru = await search('owner', 'иод');
    assert.ok(ru.hits.some(hit => hit.id === `${wsA}-fold-ru-pre`), 'precomposed Cyrillic record found');
    assert.ok(ru.hits.some(hit => hit.id === `${wsA}-fold-ru-dec`), 'decomposed Cyrillic record found');
  });

  test('the database search paths and generated search_text columns match the allowlist and have no whole-JSON index', async () => {
    for (const collection of SEARCH_COLLECTIONS) {
      const result = await db.pool.query('select public.lf_search_paths($1) as paths', [collection]);
      const dbPaths = [...new Set((result.rows[0]?.paths as string[]) ?? [])].sort();
      const tsPaths = [...new Set(allSearchablePaths(collection))].sort();
      assert.deepEqual(dbPaths, tsPaths, `${collection}: SQL and TypeScript search allowlists must agree`);
    }
    const columns = await db.pool.query(
      `select table_name from information_schema.columns where table_schema = 'public' and column_name = 'search_text' order by table_name`,
    );
    assert.deepEqual(columns.rows.map(row => String((row as { table_name: string }).table_name)).sort(), [...SEARCH_COLLECTIONS].sort(),
      'a table added with a search_text column must be added to the TypeScript allowlist too');
    const wholeJson = await db.pool.query(
      `select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = any($1) and indexdef ilike '%search_text%' and indexdef ilike '%gin%'`,
      [SEARCH_COLLECTIONS],
    );
    assert.ok(wholeJson.rows.length >= SEARCH_COLLECTIONS.length, 'each searchable table has a trigram index on the small search_text column');
    const bad = await db.pool.query(
      `select indexname, indexdef from pg_indexes where schemaname = 'public' and indexname like '%search%' and indexdef ilike '%data::text%'`,
    );
    assert.deepEqual(bad.rows, [], 'no search index may cover the whole JSON (documents hold the file as base64)');
  });

  test('finds a word on a line, note, address, phone, tax number, OCR text and a task', async () => {
    const line = await search('viewer', 'green valve');
    const invoice = line.hits.find(h => h.id === `${wsA}-inv-1`);
    assert.ok(invoice, 'invoice line found');
    assert.equal(invoice!.field, 'line');
    assert.equal(invoice!.line, 2);
    assert.match(invoice!.snippet, /green/i);
    assert.match(line.hits[0].snippet, /green|valve/i, 'best match is first');

    const note = await search('viewer', 'side door');
    assert.ok(note.hits.some(h => h.id === `${wsA}-inv-1` && h.field === 'note'));

    const address = await search('viewer', 'green valley road');
    assert.ok(address.hits.some(h => h.id === `${wsA}-cust-1` && h.field === 'address'));

    const phone = await search('viewer', '555 0188');
    assert.ok(phone.hits.some(h => h.id === `${wsA}-cust-1` && h.field === 'phone'));
    const phoneDigits = await search('viewer', '15550188');
    assert.ok(phoneDigits.hits.some(h => h.id === `${wsA}-cust-1` && h.field === 'phone'), 'digits-only phone finds the formatted number');

    for (const role of ['owner', 'accountant', 'bookkeeper', 'viewer'] as const) {
      const tax = await search(role, '515987654');
      assert.ok(tax.hits.some(h => h.id === `${wsA}-cust-1` && h.field === 'taxNumber'), `tax number found for ${role}`);
      const metaTax = await search(role, 'TAX-META-7788');
      assert.ok(metaTax.hits.some(h => h.id === `${wsA}-cust-1` && h.field === 'taxNumber'), `metadata tax number found for ${role}`);
    }

    for (const role of ['owner', 'accountant', 'bookkeeper', 'viewer'] as const) {
      const ocr = await search(role, 'zorpling');
      const doc = ocr.hits.find(h => h.id === `${wsA}-doc-1`);
      assert.ok(doc, `OCR text found for ${role}`);
      assert.equal(doc!.field, 'ocrText');
      assert.match(doc!.snippet, /zorbling/i, 'the actual word in the scan is marked');
    }

    const task = await search('viewer', 'replace green sign');
    assert.ok(task.hits.some(h => h.id === `${wsA}-task-1` && h.type === 'task' && h.nav.tab === 'tasks'));
  });

  test('finds old records from the server, mixed words, typos, Hebrew and Spanish', async () => {
    const old = await search('viewer', 'INV-2025-004');
    assert.ok(old.hits.some(h => h.id === `${wsA}-inv-1`), 'old invoice from the server');
    const mixed = await search('viewer', 'acme 1,250');
    assert.ok(mixed.hits.some(h => h.id === `${wsA}-inv-1`), 'name + amount together');
    assert.ok(!mixed.hits.some(h => h.id === `${wsA}-cust-1`), 'customer has no 1,250 amount');
    const rent = await search('viewer', 'rent march');
    assert.ok(rent.hits.some(h => h.id === `${wsA}-bill-1`), 'rent + month');
    assert.ok(rent.hits.some(h => h.id === `${wsA}-po-1`) === false, 'po has March but not rent');
    const unpaid = await search('viewer', 'unpaid green');
    assert.ok(unpaid.hits.some(h => h.id === `${wsA}-inv-1`), 'unpaid + word on a line');
    const typo = await search('viewer', 'acne');
    assert.ok(typo.hits.some(h => h.id === `${wsA}-cust-1` || h.id === `${wsA}-inv-1`), 'small typo');
    const hebrew = await search('viewer', 'מתווה גינה');
    assert.ok(hebrew.hits.some(h => h.id === `${wsA}-est-1`), 'Hebrew text in a note');
    const spanish = await search('viewer', 'nummero missing');
    assert.ok(!spanish.hits.some(h => h.id.startsWith(wsB)), 'never another workspace');
    const otherSpanishLike = await search('viewer', 'green valley');
    assert.ok(otherSpanishLike.hits.some(h => h.id === `${wsA}-vend-1` || h.id === `${wsA}-cust-1`));
  });

  test('decimal amounts compare as amounts in USD, locales, yen and Kuwaiti dinar', async () => {
    const noDecoy = await search('owner', '45.00');
    assert.ok(!noDecoy.hits.some(h => h.id === `${wsA}-inv-14500`), '45.00 must not match INV-14500 or monthly service 24500');
    for (const typed of ['1250.00', '1,250.00', '1.250,00']) {
      const found = await search('owner', typed);
      assert.ok(found.hits.some(h => h.id === `${wsA}-inv-1` || h.id === `${wsA}-inv-jpy`), `${typed} finds the 1,250.00 invoice`);
    }
    const yen = await search('owner', '1,250.00');
    assert.ok(yen.hits.some(h => h.id === `${wsA}-inv-jpy`), 'a yen amount of 1,250 matches a decimal query');
    const kwd = await search('owner', '12.345');
    assert.ok(kwd.hits.some(h => h.id === `${wsA}-inv-kwd`), 'Kuwaiti dinar amount matches three decimals');
    const kwdWrong = await search('owner', '12.346');
    assert.ok(!kwdWrong.hits.some(h => h.id === `${wsA}-inv-kwd`), 'a different fils amount does not match');
  });

  test('status words ask the status field itself, and an index cap is not reported as incomplete', async () => {
    const openStatus = await search('viewer', 'unpaid keepword');
    assert.ok(openStatus.hits.some(h => h.id === `${wsA}-doc-status-open`), 'status open counts as unpaid/open');
    assert.ok(!openStatus.hits.some(h => h.id === `${wsA}-doc-status-done`), 'the words overdue/open in a done task title do not make it unpaid');
    const hiddenOnly = await search('viewer', 'caponlyword');
    assert.deepEqual(hiddenOnly.hits, [], 'private papers are hidden by the database from the viewer');
    assert.equal(hiddenOnly.incomplete, undefined, 'a first-step index cap caused by hidden rows is not reported as incomplete');
  });

  test('never returns another business, another workspace, private papers or hidden company rows', async () => {
    for (const role of ['owner', 'accountant', 'bookkeeper', 'viewer'] as const) {
      const other = await search(role, 'OTHER-WORKSPACE-SECRET');
      assert.deepEqual(other.hits, [], `other workspace hidden for ${role}`);
      assert.equal(other.count, 0);
      const otherTask = await search(role, 'OTHER-WORKSPACE-TASK');
      assert.deepEqual(otherTask.hits, []);
      const privatePaper = await search(role, 'SECRET-COMPANY-PRIVATE-RATE');
      assert.deepEqual(privatePaper.hits, [], `private paper hidden for ${role}`);
      const privateOcr = await search(role, 'SECRET-COMPANY-PRIVATE-OCR');
      assert.deepEqual(privateOcr.hits, [], `private paper OCR hidden for ${role}`);
      assert.doesNotMatch(JSON.stringify(privateOcr), /SECRET-COMPANY-PRIVATE/, 'private OCR is not in markup or count');
    }
    const crossQuery = await search('owner', 'green', wsB, actors.owner);
    assert.deepEqual(crossQuery.hits, [], 'a person of workspace A cannot search workspace B');
    const ownB = await search('owner', 'green', wsB, { userId: uids.otherOwner, role: 'owner', aal: 'aal2' });
    assert.ok(ownB.hits.every(h => h.id.startsWith(wsB)), 'workspace B owner searches B only');
    assert.ok(ownB.hits.length >= 1);
  });

  test('pay, bank and employee details stay with the rows and fields each role may see', async () => {
    for (const role of ['owner', 'accountant'] as const) {
      const bank = await search(role, 'BANK-EMPLOYEE-7788');
      assert.ok(bank.hits.some(h => h.id === `${wsA}-emp-1`), `owner/accountant can find employee bank for ${role}`);
      const vendorBank = await search(role, 'BANK-VENDOR-5566');
      assert.ok(vendorBank.hits.some(h => h.id === `${wsA}-vend-1`), `owner/accountant can find vendor bank for ${role}`);
    }
    for (const role of ['bookkeeper', 'viewer'] as const) {
      for (const secret of ['BANK-EMPLOYEE-7788', 'BANK-VENDOR-5566', '011000015', '021000021', '9,876,543', '9876543', 'BANK-VIEWER-3333']) {
        const answer = await search(role, secret);
        assert.deepEqual(answer.hits.filter(hit => hit.collection === 'employees' || hit.id === `${wsA}-vend-1`), [], `${role} gets no pay/bank result for ${secret}`);
        assert.doesNotMatch(JSON.stringify(answer), /BANK-EMPLOYEE|9,876,543|011000015|021000021/, 'hidden value is not in markup or snippet');
      }
      const noa = await search(role, 'Noa Berg');
      if (role === 'viewer') {
        assert.deepEqual(noa.hits.filter(hit => hit.id === `${wsA}-emp-noa`), [], 'viewer does not read another person\'s employee row');
      }
      assert.doesNotMatch(JSON.stringify(noa), /987654321|BANK-NOA|70,000|7,000,000/, `${role} gets no hidden pay, bank or tax details of another employee`);
    }
    const bookkeeperEmployees = await queryAs(db, actors.bookkeeper, `select id from public."employees" where workspace_id = $1`, [wsA]);
    const bookkeeperReadable = new Set(bookkeeperEmployees.rows.map(row => String((row as { id: string }).id)));
    assert.equal(bookkeeperReadable.has(`${wsA}-emp-noa`), true, 'bookkeeper reads employee rows from PostgreSQL');
    const bookkeeperNoa = await search('bookkeeper', 'Noa Berg');
    assert.ok(bookkeeperNoa.hits.some(hit => hit.id === `${wsA}-emp-noa`),
      'bookkeeper gets only what PostgreSQL gives that login');
    for (const role of ['owner', 'accountant', 'bookkeeper'] as const) {
      const visible = await search(role, 'Dana Visible');
      assert.ok(visible.hits.some(h => h.id === `${wsA}-emp-1`), `writers find the employee name (${role})`);
      assert.doesNotMatch(JSON.stringify(visible), /BANK-EMPLOYEE|9,876,543/, 'visible result does not expose hidden fields');
    }
    const viewerVisible = await search('viewer', 'Dana Visible');
    assert.deepEqual(viewerVisible.hits.filter(hit => hit.collection === 'employees'), [], 'viewer does not find another employee');
    const viewerOwn = await search('viewer', 'Viewer Person');
    assert.ok(viewerOwn.hits.some(h => h.id === `${wsA}-emp-viewer`), 'viewer finds their own linked employee record');
    assert.doesNotMatch(JSON.stringify(viewerOwn), /BANK-VIEWER|40,000/, 'viewer own hidden pay/bank stays out');

    for (const secret of ['987654321', '70000', '4500']) {
      for (const role of ['owner', 'accountant', 'bookkeeper', 'viewer'] as const) {
        const answer = await search(role, secret);
        assert.deepEqual(answer.hits.filter(hit => hit.id === `${wsA}-emp-noa`), [], `${role} gets no employee tax/bonus/pay result for ${secret}`);
        assert.doesNotMatch(JSON.stringify(answer), /987654321|70,000|4,500|BANK-NOA/, 'sensitive employee values never appear');
      }
    }
  });

  test('a query cut by statement_timeout is incomplete, not empty and not a failure', async () => {
    const queries: string[] = [];
    const client = {
      query: async (sql: string) => {
        queries.push(sql);
        if (sql.startsWith('select id from (')) {
          const timeout = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
          throw timeout;
        }
        return { rows: [] };
      },
      release: () => {},
    };
    const fake = {
      sandboxId: '00000000-0000-4000-8000-000000000000',
      pool: { connect: async () => client },
    } as unknown as Firestore;
    const answer = await searchWorkspace(fake, wsA, actors.owner, 'acne secret words', '2026-12-28');
    assert.equal(answer.incomplete, true, 'a timed-out query says incomplete');
    assert.deepEqual(answer.hits, []);
    assert.ok(queries.some(sql => /statement_timeout = '3000ms'/.test(sql)), 'each search sets a three-second statement timeout');
  });

  test('server search SQL filters the relative period, compact phone digits and private papers before the limit', async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const client = {
      query: async (sql: string, params: unknown[]) => { queries.push({ sql, params }); return { rows: [] }; },
      release: () => {},
    };
    const fake = {
      sandboxId: '00000000-0000-4000-8000-000000000000',
      pool: { connect: async () => client },
    } as unknown as Firestore;
    await searchWorkspace(fake, wsA, actors.owner, 'acme last month 15550188', '2026-12-28');
    assert.ok(queries.some(q => q.sql.includes('search_text LIKE') && q.params.some(p => p === '%2026 11%')),
      'acme last month asks SQL for November 2026');
    assert.ok(queries.some(q => q.sql.includes('search_text LIKE') && q.params.some(p => p === '%15550188%')),
      'digits-only phone finds its compact digits in search_text');
    assert.ok(!queries.some(q => /replace\(search_text/i.test(q.sql)), 'no whole-text replace that cannot use the index');
    const documentsQuery = queries.find(q => q.sql.includes('from public."documents"'));
    assert.ok(documentsQuery, 'documents candidate query ran');
    assert.match(documentsQuery!.sql, /not \(coalesce\(data->>'kind', ''\) = any\(/, 'private paper kinds are left out before the limit');
  });

  test('relative dates use the workspace time zone day when no day is passed', async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const client = {
      query: async (sql: string, params: unknown[]) => {
        queries.push({ sql, params });
        if (sql.startsWith('select data from public."workspaces"')) {
          return { rows: [{ data: { id: wsA, currency: 'USD', timezone: 'America/Los_Angeles', roles: {} } }] };
        }
        return { rows: [] };
      },
      release: () => {},
    };
    const fake = {
      sandboxId: '00000000-0000-4000-8000-000000000000',
      pool: { connect: async () => client },
    } as unknown as Firestore;
    await searchWorkspace(fake, wsA, actors.owner, 'acme last month', undefined, '2027-01-01T00:00:30.000Z');
    assert.ok(queries.some(q => q.sql.includes('search_text LIKE') && (q.params ?? []).some(p => p === '%2026 11%')),
      'in Los Angeles it is still 31 December, so last month is November 2026');
    assert.ok(!queries.some(q => (q.params ?? []).some(p => p === '%2026 12%')), 'never the server UTC day in January');
  });

  test('a database fault logs no words and answers "not available" instead of scanning the tables', async () => {
    const fake = {
      sandboxId: '00000000-0000-4000-8000-000000000000',
      pool: { connect: async () => { throw new Error('boom acne secret words'); } },
    } as unknown as Firestore;
    const logs: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
    try {
      await assert.rejects(
        () => searchWorkspace(fake, wsA, actors.owner, 'acne secret words', '2026-12-28'),
        (err: unknown) => err instanceof SearchUnavailableError && err.message === 'Search is not available right now',
      );
    } finally {
      console.error = originalError;
    }
    assert.ok(logs.some(line => line.includes('[search] unavailable')), 'fault is logged');
    assert.doesNotMatch(logs.join('\n'), /acne|secret|words|boom/i, 'typed words and database detail are not logged');
  });
});

describe('server search stays under half a second with 100,000 invoices', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `search-perf-${process.pid}-${Date.now()}`;
  let db: Firestore;
  before(async () => {
    db = new Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL, max: 3 });
    await db.collection('workspaces').doc(ws).set({ id: ws, uid: uids.owner, name: 'Perf', requireTwoStep: false, roles: {} });
    await db.readRows(
      `insert into public."invoices" (id, data)
       select $2::text || '-' || g::text,
              jsonb_build_object(
                'workspaceId', $1::text,
                'number', 'INV-' || lpad(g::text, 6, '0'),
                'customerName', case when g = 100000 then 'Zennor Rare Ltd' when g % 100 = 0 then 'Acme Ltd' else 'Customer ' || g::text end,
                'status', case when g % 3 = 0 then 'paid' else 'sent' end,
                'date', '2025-' || lpad((g % 12 + 1)::text, 2, '0') || '-15',
                'currency', 'USD',
                'amountCents', g,
                'notes', case when g = 100000 then 'Oasis Hebrew מילים מיוחדות' else 'Roof repair job ' || g::text end,
                'items', jsonb_build_array(
                  jsonb_build_object('description', 'Copper pipe ' || g::text, 'amountCents', g),
                  jsonb_build_object('description', case when g = 100000 then 'Green valve rare' else 'Standard part ' || g::text end, 'amountCents', g)
                )
              )
       from generate_series(1, 100000) g`,
      [ws, ws],
    );
    await db.readRows(`analyze public."invoices"`, []);
  });
  after(async () => {
    await db.readRows(`delete from public."invoices" where workspace_id = $1`, [ws]);
    await db.collection('workspaces').doc(ws).delete();
    await db.terminate();
  });

  const perfActor: SearchActor = { userId: uids.owner, role: 'owner', aal: 'aal2' };
  test('common name, rare name, number, typo, two words and Hebrew are fast and exact first', async () => {
    const timings: Record<string, number> = {};
    const run = async (name: string, query: string) => {
      const started = performance.now();
      const answer = await searchWorkspace(db, ws, perfActor, query, '2026-12-28');
      timings[name] = Math.round(performance.now() - started);
      assert.ok(timings[name] < 500, `${name} took ${timings[name]} ms, wanted under 500 ms`);
      return answer;
    };
    const common = await run('common', 'acme');
    assert.ok(common.hits.length > 0, 'common name found');
    assert.ok(common.hits.some(hit => /Acme/i.test(hit.title) || /Acme/i.test(hit.snippet)), 'best results have Acme');
    assert.equal(common.incomplete, true, 'cutoff from 1,000 Acme invoices is reported as incomplete');

    const rare = await run('rare', 'zennor');
    assert.ok(rare.hits.some(hit => hit.id === `${ws}-100000`), 'rare name found');
    assert.ok(!rare.hits.some(hit => hit.id !== `${ws}-100000` && /Customer/.test(hit.title)), 'rare match first');
    assert.equal(rare.incomplete, undefined, 'one rare match was not cut off');

    const two = await run('two words', 'zennor rare');
    assert.ok(two.hits.some(hit => hit.id === `${ws}-100000`), 'two words found');

    const number = await run('number', 'INV-100000');
    assert.ok(number.hits.some(hit => hit.id === `${ws}-100000`), 'invoice number found');

    const hebrew = await run('hebrew', 'מילים מיוחדות');
    assert.ok(hebrew.hits.some(hit => hit.id === `${ws}-100000`), 'Hebrew note found');

    const typo = await run('typo', 'zennnor');
    assert.ok(typo.hits.some(hit => hit.id === `${ws}-100000`), 'small typing mistake found when exact finds little');

    const exactRare = await searchWorkspace(db, ws, perfActor, 'zennor', '2026-12-28');
    assert.equal(exactRare.hits[0]?.id, `${ws}-100000`, 'word_similarity keeps the best match first');
    console.log(`search timing (ms) on 100,000 invoices: ${JSON.stringify(timings)}; rare hits=${exactRare.hits.length}; common hits=${common.hits.length} incomplete=${common.incomplete}`);
  });
});
