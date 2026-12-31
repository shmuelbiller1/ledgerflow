/**
 * T-10 EC Sales List and T-11 Intrastat, with worked figures (all in euro cents, books in DE).
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEcSalesList, buildIntrastat, euReportPeriod, splitMinorUnits, itemTradeFacts, ecSalesListCsvRows, intrastatCsvRows,
  type EuSaleDocument, type EuSaleCredit, type EuPurchaseDocument, type EuReportItem, type EuReportParty,
} from '../areas/tax/domain/tax/euTradeReports';

const Q = { startDate: '2026-07-01', endDate: '2026-09-30' };

const customers: EuReportParty[] = [
  { id: 'fr', name: 'Atelier Lyon', metadata: { taxPlace: { country: 'FR' }, vatNumber: 'fr 40 303265045' } },
  { id: 'nl', name: 'Delft BV', metadata: { taxPlace: { country: 'NL' } } },
  { id: 'gr', name: 'Athens SA', metadata: { taxPlace: { country: 'GR' }, vatNumber: '12345' } },
  { id: 'de', name: 'Berlin GmbH', metadata: { taxPlace: { country: 'DE' }, vatNumber: '123456789' } },
  { id: 'us', name: 'Boston Inc', metadata: { taxPlace: { country: 'US' } } },
];
const items: EuReportItem[] = [
  { id: 'laptop', name: 'Laptop', metadata: { trade: { commodityCode: '8471 3000', netMassGrams: 1500 } } },
  { id: 'cable', name: 'Cable', itemType: 'stock' },
  { id: 'setup', name: 'Setup', itemType: 'service' },
];

const inv = (id: string, customerId: string, over: Partial<EuSaleDocument>): EuSaleDocument => ({
  id, customerId, number: id, status: 'sent', date: '2026-08-10', currency: 'EUR', taxTreatment: 'reverse_charge', ...over,
});

describe('T-10 EC Sales List', () => {
  const invoices: EuSaleDocument[] = [
    // 60.00 goods + 40.00 services
    inv('i1', 'fr', { amountCents: 10000, items: [{ itemId: 'laptop', amountCents: 6000, quantity: 1 }, { itemId: 'setup', amountCents: 4000 }] }),
    // USD 10.01 at 0.9 = 9.009 -> 9.01, a line with no item: unclassified
    inv('i2', 'fr', { amountCents: 1001, currency: 'USD', exchangeRate: 0.9, items: [{ description: 'Misc', amountCents: 1001 }] }),
    // ¥1,000 at 0.0062 EUR per yen = 6.20 (yen has no minor unit)
    inv('i3', 'fr', { amountCents: 1000, currency: 'JPY', exchangeRate: 0.0062, items: [{ itemId: 'cable', amountCents: 1000 }] }),
    // triangular, zero-rated, 30.00 less a 0.01 discount = 29.99
    inv('i4', 'fr', { amountCents: 3000, discountCents: 1, taxTreatment: 'zero_rated', tags: ['Triangular'], items: [{ itemId: 'laptop', amountCents: 3000 }] }),
    // left out: VAT charged, a draft, outside the quarter
    inv('i5', 'fr', { amountCents: 7700, taxTreatment: 'standard' }),
    inv('i6', 'fr', { amountCents: 7700, status: 'draft' }),
    inv('i7', 'fr', { amountCents: 7700, date: '2026-10-01' }),
    // a customer with no VAT number and one whose number is malformed (GR is Greece, EL)
    inv('i8', 'nl', { amountCents: 5000 }),
    inv('i9', 'gr', { amountCents: 2500 }),
    // the books' own country and a non-EU country are never on the list
    inv('i10', 'de', { amountCents: 9900 }),
    inv('i11', 'us', { amountCents: 9900 }),
  ];
  // 10.00 back on i1: split 60/40 like the invoice
  const creditNotes: EuSaleCredit[] = [{ id: 'c1', customerId: 'fr', invoiceId: 'i1', amountCents: 1000, status: 'open', date: '2026-09-01', currency: 'EUR' }];

  test('worked figures per customer, credits split like their invoice', () => {
    const r = buildEcSalesList({ ...Q, booksCountry: 'DE', booksCurrency: 'EUR', invoices, creditNotes, customers, items });
    assert.equal(r.status, 'ok');
    if (r.status !== 'ok') return;
    assert.deepEqual(r.rows, [{
      customerIds: ['fr'], customerName: 'Atelier Lyon', country: 'FR', vatNumber: 'FR40303265045',
      goodsCents: 6000 - 600 + 620, servicesCents: 4000 - 400, triangularCents: 2999, unclassifiedCents: 901,
      totalCents: 13520,
    }]);
    assert.deepEqual(r.totals, { goodsCents: 6020, servicesCents: 3600, triangularCents: 2999, unclassifiedCents: 901, totalCents: 13520 });
    assert.deepEqual(ecSalesListCsvRows(r), [
      ['FR', 'FR40303265045', 'goods', 60.2, 'EUR'], ['FR', 'FR40303265045', 'triangular', 29.99, 'EUR'],
      ['FR', 'FR40303265045', 'services', 36, 'EUR'], ['FR', 'FR40303265045', 'not classified', 9.01, 'EUR'],
    ]);
    assert.deepEqual(r.missingVatNumber, [
      { customerId: 'gr', customerName: 'Athens SA', country: 'EL', problem: 'format', totalCents: 2500 },
      { customerId: 'nl', customerName: 'Delft BV', country: 'NL', problem: 'empty', totalCents: 5000 },
    ]);
  });

  test('a credit with no invoice is taken off as unclassified', () => {
    const r = buildEcSalesList({
      ...Q, booksCountry: 'DE', booksCurrency: 'EUR', customers, items,
      invoices: [inv('a', 'fr', { amountCents: 500, items: [{ itemId: 'setup', amountCents: 500 }] })],
      creditNotes: [{ id: 'c', customerId: 'fr', amountCents: 500, status: 'open', date: '2026-08-11', taxTreatment: 'reverse_charge' }],
    });
    assert.equal(r.status, 'ok');
    if (r.status === 'ok') assert.deepEqual(r.rows.map(x => [x.servicesCents, x.unclassifiedCents]), [[500, -500]]);
  });

  test('two cards with one VAT number are one row, and a French key that reads FR keeps the prefix', () => {
    const cards: EuReportParty[] = [
      { id: 'a', name: 'Lyon SA', metadata: { taxPlace: { country: 'FR' }, vatNumber: 'FR 40 303265045' } },
      { id: 'b', name: 'Lyon SA (Paris shop)', metadata: { taxPlace: { country: 'FR' }, vatNumber: '40303265045' } },
      { id: 'k', name: 'Key FR', metadata: { taxPlace: { country: 'FR' }, vatNumber: 'FR123456789' } },
    ];
    const r = buildEcSalesList({
      ...Q, booksCountry: 'DE', booksCurrency: 'EUR', customers: cards, items,
      invoices: [inv('x', 'a', { amountCents: 1000 }), inv('y', 'b', { amountCents: 500 }), inv('z', 'k', { amountCents: 700 })],
      creditNotes: [{ id: 'c', customerId: 'b', amountCents: 200, status: 'open', date: '2026-08-12', taxTreatment: 'reverse_charge' }],
    });
    assert.equal(r.status, 'ok');
    if (r.status === 'ok') assert.deepEqual(r.rows.map(x => [x.vatNumber, x.customerIds, x.customerName, x.totalCents]), [
      ['FR40303265045', ['a', 'b'], 'Lyon SA, Lyon SA (Paris shop)', 1300],
      ['FRFR123456789', ['k'], 'Key FR', 700],
    ]);
  });

  test('books outside the EU, or with no country, are refused', () => {
    const base = { ...Q, booksCurrency: 'EUR', invoices, customers, items };
    assert.deepEqual(buildEcSalesList({ ...base, booksCountry: 'US' }), { status: 'refused', problem: 'books-not-in-eu' });
    assert.deepEqual(buildEcSalesList({ ...base, booksCountry: '' }), { status: 'refused', problem: 'no-books-country' });
  });

  test('OPEN-019: foreign-currency invoice and credit note without a valid exchange rate are listed, never counted at 1:1', () => {
    // EUR books + USD invoice with no rate (and JPY books + EUR credit with rate 0)
    const eurRes = buildEcSalesList({
      ...Q, booksCountry: 'DE', booksCurrency: 'EUR', customers, items,
      invoices: [
        inv('ok', 'fr', { amountCents: 10000, currency: 'EUR', items: [{ itemId: 'laptop', quantity: 1, amountCents: 10000 }] }),
        inv('no-rate', 'fr', { amountCents: 50000, currency: 'USD', exchangeRate: undefined, items: [{ itemId: 'laptop', quantity: 1, amountCents: 50000 }] }),
        inv('zero-rate', 'fr', { amountCents: 20000, currency: 'USD', exchangeRate: 0, items: [{ itemId: 'laptop', quantity: 1, amountCents: 20000 }] }),
      ],
      creditNotes: [
        { id: 'cn-no-rate', customerId: 'fr', status: 'open', date: '2026-08-05', currency: 'USD', amountCents: 5000, taxTreatment: 'reverse_charge' },
      ],
    });
    assert.equal(eurRes.status, 'ok');
    if (eurRes.status === 'ok') {
      assert.equal(eurRes.totals.totalCents, 10000);
      assert.deepEqual(eurRes.missingExchangeRate.map(m => [m.documentType, m.documentId, m.currency, m.amountCents]), [
        ['invoice', 'no-rate', 'USD', 50000],
        ['invoice', 'zero-rate', 'USD', 20000],
        ['creditNote', 'cn-no-rate', 'USD', 5000],
      ]);
    }
    const jpyRes = buildEcSalesList({
      ...Q, booksCountry: 'DE', booksCurrency: 'JPY', customers, items,
      invoices: [
        inv('jpy-ok', 'fr', { amountCents: 1000, currency: 'JPY', items: [{ itemId: 'laptop', quantity: 1, amountCents: 1000 }] }),
        inv('jpy-eur-norate', 'fr', { amountCents: 10000, currency: 'EUR', exchangeRate: -1, items: [{ itemId: 'laptop', quantity: 1, amountCents: 10000 }] }),
      ],
    });
    assert.equal(jpyRes.status, 'ok');
    if (jpyRes.status === 'ok') {
      assert.equal(jpyRes.totals.totalCents, 1000);
      assert.deepEqual(jpyRes.missingExchangeRate.map(m => m.documentId), ['jpy-eur-norate']);
    }
  });

  test('OPEN-133: customer without taxPlace.country uses EU VAT number prefix; explicit non-EU taxPlace stays excluded', () => {
    const extraCustomers: EuReportParty[] = [
      { id: 'fr-novatplace', name: 'Paris Sans Place', metadata: { vatNumber: 'FR 40 303265045' } },
      { id: 'be-bad', name: 'Brussels Bad VAT', metadata: { vatNumber: 'BE123' } },
      { id: 'us-explicit', name: 'US Co With EU VAT', metadata: { taxPlace: { country: 'US' }, vatNumber: 'FR40303265045' } },
    ];
    const r = buildEcSalesList({
      ...Q, booksCountry: 'DE', booksCurrency: 'EUR', items, customers: extraCustomers,
      invoices: [
        inv('i-fr', 'fr-novatplace', { amountCents: 12000, items: [{ itemId: 'laptop', quantity: 1, amountCents: 12000 }] }),
        inv('i-be', 'be-bad', { amountCents: 5000, items: [{ itemId: 'laptop', quantity: 1, amountCents: 5000 }] }),
        inv('i-us', 'us-explicit', { amountCents: 9000, items: [{ itemId: 'laptop', quantity: 1, amountCents: 9000 }] }),
      ],
    });
    assert.equal(r.status, 'ok');
    if (r.status === 'ok') {
      assert.deepEqual(r.rows.map(row => [row.country, row.vatNumber, row.goodsCents]), [['FR', 'FR40303265045', 12000]]);
      assert.deepEqual(r.missingVatNumber.map(m => [m.customerId, m.country, m.problem, m.totalCents]), [['be-bad', 'BE', 'format', 5000]]);
    }
  });
});

describe('T-11 Intrastat', () => {
  const vendors: EuReportParty[] = [
    { id: 'it', name: 'Milano Srl', metadata: { taxPlace: { country: 'IT' } } },
    { id: 'de', name: 'Hamburg AG', metadata: { taxPlace: { country: 'DE' } } },
  ];
  const invoices: EuSaleDocument[] = [
    // 2 laptops 60.00 + setup 40.00 + a cable 10.00 (no commodity code)
    inv('s1', 'fr', { amountCents: 11000, taxTreatment: 'standard', items: [
      { itemId: 'laptop', quantity: 2, amountCents: 6000 }, { itemId: 'setup', amountCents: 4000 }, { itemId: 'cable', quantity: 1, amountCents: 1000 },
    ] }),
    // 1 laptop 30.00 less 0.01 discount
    inv('s2', 'fr', { amountCents: 3000, discountCents: 1, items: [{ itemId: 'laptop', quantity: 1, amountCents: 3000 }] }),
    inv('s3', 'us', { amountCents: 3000, items: [{ itemId: 'laptop', quantity: 1, amountCents: 3000 }] }),
    inv('s4', 'fr', { amountCents: 3000, date: '2026-06-30', items: [{ itemId: 'laptop', quantity: 1, amountCents: 3000 }] }),
  ];
  const bills: EuPurchaseDocument[] = [
    { id: 'b1', vendorId: 'it', number: 'B-1', status: 'unpaid', date: '2026-08-02', currency: 'EUR', amountCents: 10000, splits: [
      { itemId: 'laptop', quantity: 4, amountCents: 8000 }, { description: 'Freight', amountCents: 2000 },
    ] },
    { id: 'b2', vendorId: 'de', number: 'B-2', status: 'unpaid', date: '2026-08-02', amountCents: 5000, splits: [{ itemId: 'laptop', quantity: 2, amountCents: 5000 }] },
  ];

  test('worked figures by flow, commodity code and partner country', () => {
    const r = buildIntrastat({ ...Q, booksCountry: 'DE', booksCurrency: 'EUR', invoices, bills, customers, vendors, items });
    assert.equal(r.status, 'ok');
    if (r.status !== 'ok') return;
    assert.deepEqual(r.rows, [
      { flow: 'arrival', commodityCode: '84713000', partnerCountry: 'IT', valueCents: 8000, netMassGrams: 6000, quantity: 4 },
      { flow: 'dispatch', commodityCode: '84713000', partnerCountry: 'FR', valueCents: 6000 + 2999, netMassGrams: 4500, quantity: 3 },
    ]);
    assert.deepEqual(r.totals, { dispatch: { valueCents: 8999, netMassGrams: 4500 }, arrival: { valueCents: 8000, netMassGrams: 6000 } });
    assert.deepEqual(intrastatCsvRows(r)[1], ['dispatch', '84713000', 'FR', 89.99, 'EUR', 4.5, 3]);
    assert.deepEqual(r.incomplete.map(l => [l.flow, l.documentNumber, l.problem, l.itemName, l.valueCents]), [
      ['dispatch', 's1', 'no-commodity-code', 'Cable', 1000],
      ['arrival', 'B-1', 'no-item', 'Freight', 2000],
    ]);
  });

  test('item trade facts are read, never guessed', () => {
    assert.deepEqual(itemTradeFacts(items[0]), { commodityCode: '84713000', netMassGrams: 1500 });
    assert.deepEqual(itemTradeFacts({ id: 'x', metadata: { trade: { commodityCode: '8471', netMassGrams: -3 } } }), { commodityCode: null, netMassGrams: null });
  });
});

describe('shared helpers', () => {
  test('periods', () => {
    assert.deepEqual(euReportPeriod('2026-Q3'), { startDate: '2026-07-01', endDate: '2026-09-30' });
    assert.deepEqual(euReportPeriod('2028-02'), { startDate: '2028-02-01', endDate: '2028-02-29' });
    assert.equal(euReportPeriod('2026-Q5'), null);
    assert.equal(euReportPeriod('2026-13'), null);
  });
  test('splits add up exactly', () => {
    assert.deepEqual(splitMinorUnits(100, [1, 1, 1]), [34, 33, 33]);
    assert.deepEqual(splitMinorUnits(-100, [1, 1, 1]), [-34, -33, -33]);
    assert.deepEqual(splitMinorUnits(100, [0, -5]), [0, 0]);
  });
});

describe('item trade form fields', async () => {
  const { itemTradeFromForm, itemTradeOf } = await import('../lib/itemTrade');
  test('kilograms in, grams stored; blanks and bad codes are left out', () => {
    assert.deepEqual(itemTradeFromForm('8471 3000', '1,5'), { commodityCode: '84713000', netMassGrams: 1500 });
    assert.deepEqual(itemTradeFromForm('', '0.0125'), { netMassGrams: 12.5 });
    assert.equal(itemTradeFromForm('123', ''), null);
    assert.deepEqual(itemTradeOf({ metadata: { trade: { commodityCode: '84713000', netMassGrams: 1500 } } }), { commodityCode: '84713000', netMassKg: '1.5' });
  });
});

const url = process.env.LF_TEST_DATABASE_URL;

describe('T-10 / T-11 from the database', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_eutrade_${Math.random().toString(16).slice(2, 10)}`;
  let db: import('../server/db/pgFirestore').Firestore;
  let svc: typeof import('../server/services/euTradeReportService');
  const tables = ['invoices', 'bills', 'customers', 'vendors', 'inventory', 'workspaces'];

  before(async () => {
    process.env.DATABASE_URL = url;
    svc = await import('../server/services/euTradeReportService');
    db = (await import('../server/db/firestore')).getDb();
    await db.collection('workspaces').doc(ws).set({ uid: 'o', name: 'Berlin Trade', currency: 'EUR', members: ['o'], taxProfiles: { books: { place: { country: 'DE' } } } });
    const put = (table: string, id: string, fields: Record<string, unknown>) => db.collection(table).doc(`${ws}_${id}`).set({ workspaceId: ws, ...fields });
    await put('customers', 'fr', { name: 'Atelier Lyon', metadata: { taxPlace: { country: 'FR' }, vatNumber: 'FR40303265045' } });
    await put('vendors', 'it', { name: 'Milano Srl', metadata: { taxPlace: { country: 'IT' } } });
    await put('inventory', 'laptop', { name: 'Laptop', metadata: { trade: { commodityCode: '84713000', netMassGrams: 1500 } } });
    // 2 laptops for 120.00, reverse charge, in August
    await put('invoices', 'i1', { customerId: `${ws}_fr`, status: 'sent', date: '2026-08-10', dueDate: '2026-09-10', currency: 'EUR', taxTreatment: 'reverse_charge', amountCents: 12000,
      items: [{ id: 'l1', itemId: `${ws}_laptop`, quantity: 2, amountCents: 12000 }] });
    await put('bills', 'b1', { vendorId: `${ws}_it`, status: 'unpaid', date: '2026-08-03', dueDate: '2026-09-03', currency: 'EUR', amountCents: 8000,
      splits: [{ itemId: `${ws}_laptop`, quantity: 4, amountCents: 8000 }] });
  });

  after(async () => {
    for (const table of tables) await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    await db.terminate();
  });

  test('the EC Sales List for the quarter and Intrastat for the month, from saved records', async () => {
    const esl = await svc.ecSalesListFor(db, ws, '2026-Q3');
    assert.equal(esl.status, 'ok');
    if (esl.status === 'ok') assert.deepEqual(esl.rows.map(r => [r.vatNumber, r.goodsCents, r.totalCents]), [['FR40303265045', 12000, 12000]]);
    const intrastat = await svc.intrastatFor(db, ws, '2026-08');
    assert.equal(intrastat.status, 'ok');
    if (intrastat.status === 'ok') assert.deepEqual(intrastat.rows.map(r => [r.flow, r.partnerCountry, r.valueCents, r.netMassGrams]), [['arrival', 'IT', 8000, 6000], ['dispatch', 'FR', 12000, 3000]]);
  });

  test('a malformed period is refused, and a quarter is not an Intrastat month', async () => {
    await assert.rejects(svc.ecSalesListFor(db, ws, '2026-Q9'), /Choose a quarter/);
    await assert.rejects(svc.intrastatFor(db, ws, '2026-Q3'), /Choose a month/);
  });
});
