/**
 * D-36 (intl): the EC Sales List (`buildEcSalesList`) worked by hand. The books are kept in Germany, in euro cents,
 * for Q3 2026. All amounts are net, and VAT is never charged (reverse charge).
 *
 * Atelier Lyon (fr1), a second "Atelier Lyon" (fr3) and Lyon Atelier SARL (fr2) share one French VAT number, so they
 * make one row. A name is listed once when it repeats the name just before it (the names are joined as they come):
 *   fr1 i1: a laptop at €100.00 is goods 10000.
 *   fr2 i2: setup at €50.00 is services 5000, and a cable at €5.00 is goods 500.
 *   fr3 i3 is tagged " Triangular ". The laptop at €20.00 counts as triangular 2000 (the tag makes goods triangular,
 *     never services). Setup is services 1000, and a line with no item is unclassified 100.
 *   fr3 c6 credits €3.00 on i3, split like the invoice over 1000 : 2000 : 100 (sum 3100). That gives 96.77, 193.55
 *     and 9.68, so 96, 193 and 9, with 2 cents left. The largest fractions take them (.77, then .68), so services
 *     97, triangular 193 and unclassified 10.
 *   fr1 c3 is dated 1 October, so it is out of the quarter.
 *   The row is goods 10500, services 5903, triangular 1807 and unclassified 90, a total of 18300.
 * Paris SA (fr4) has another French number, so it is its own row. It sorts before the first by VAT number.
 * Milano Srl (it): goods 4000 on 1 July (the first day counts), with tag "export" (not triangular). c4 credits
 *   €10.00 on it, so goods are 3000.
 * Wien GmbH (at): services 3000 on 30 September at 15:00 (the last day counts). i9 is a laptop at 6.00 plus an
 *   untyped line at 4.00. i8 is a €0 invoice credited €2.00 by c5: the invoice gives no split, so the credit is
 *   unclassified. The total is goods 600, services 3000 and unclassified 400 − 200 = 200.
 * Stockholm AB (se) is services only (700). Helsinki Oy (fi) is triangular only (800). Brussels NV (be) nets to
 *   zero, so it has no row.
 * Missing VAT numbers: Madrid SL (es) has no number, with unclassified 800 from a no-item invoice. Krakow Sp (pl)
 *   has a malformed number, with goods 900. Delft BV (nl) has no number and is fully credited, so it is not listed.
 * Berlin GmbH (de) is in the books' own country, so its credit c2 counts for nothing.
 *
 * Mutants left on purpose: vatNumberFormat's `value === ''` test (the blank-string test after it catches '' too), and
 * `local.length > 4` → `>=`, since no country's number is four characters or fewer.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEcSalesList, buildIntrastat, ecSalesListCsvRows, intrastatCsvRows, itemTradeFacts,
  type EuPurchaseDocument, type EuReportItem, type EuReportParty, type EuSaleCredit, type EuSaleDocument,
} from '../areas/tax/domain/tax/euTradeReports';
import { checkVatNumber, vatFormatWarning } from '../areas/tax/domain/tax/vatNumberFormat';

const party = (id: string, name: string, country: string, vatNumber?: string): EuReportParty =>
  ({ id, name, metadata: { taxPlace: { country }, ...(vatNumber === undefined ? {} : { vatNumber }) } });
const customers: EuReportParty[] = [
  party('fr1', 'Atelier Lyon', 'FR', 'FR40303265045'),
  party('fr2', 'Lyon Atelier SARL', 'FR', 'fr 40 303265045'),
  party('fr3', 'Atelier Lyon', 'FR', 'FR40303265045'),
  party('fr4', 'Paris SA', 'FR', 'FR12345678901'),
  party('it', 'Milano Srl', 'IT', 'IT12345678901'),
  party('at', 'Wien GmbH', 'AT', 'ATU12345678'),
  party('se', 'Stockholm AB', 'SE', 'SE123456789001'),
  party('fi', 'Helsinki Oy', 'FI', 'FI12345678'),
  party('be', 'Brussels NV', 'BE', 'BE0123456789'),
  party('es', 'Madrid SL', 'ES'),
  party('pl', 'Krakow Sp', 'PL', '123'),
  party('nl', 'Delft BV', 'NL'),
  party('de', 'Berlin GmbH', 'DE', 'DE123456789'),
];
const items: EuReportItem[] = [
  { id: 'laptop', name: 'Laptop', itemType: 'stock' },
  { id: 'cable', name: 'Cable', itemType: 'stock' },
  { id: 'setup', name: 'Setup', itemType: 'service' },
];
const inv = (id: string, customerId: string, lines: Array<[string | null, number]>, over: Partial<EuSaleDocument> = {}): EuSaleDocument => ({
  id, customerId, number: id, status: 'sent', date: '2026-08-10', currency: 'EUR', taxTreatment: 'reverse_charge',
  amountCents: lines.reduce((sum, [, cents]) => sum + cents, 0),
  items: lines.map(([itemId, amountCents]) => (itemId ? { itemId, amountCents } : { description: 'Misc', amountCents })),
  ...over,
});
const credit = (id: string, customerId: string, invoiceId: string | undefined, amountCents: number, over: Partial<EuSaleCredit> = {}): EuSaleCredit =>
  ({ id, customerId, invoiceId, amountCents, status: 'open', date: '2026-09-01', currency: 'EUR', ...over });

const invoices: EuSaleDocument[] = [
  inv('i0', 'se', [['setup', 700]]),
  inv('i1', 'fr1', [['laptop', 10000]]),
  inv('i3', 'fr3', [['laptop', 2000], ['setup', 1000], [null, 100]], { tags: [' Triangular '] }),
  inv('i2', 'fr2', [['setup', 5000], ['cable', 500]]),
  inv('i11', 'fr4', [['cable', 100]]),
  inv('i4', 'it', [['laptop', 4000]], { date: '2026-07-01', tags: ['export'] }),
  inv('i5', 'at', [['setup', 3000]], { date: '2026-09-30T15:00:00Z' }),
  inv('i9', 'at', [['laptop', 600], [null, 400]]),
  inv('i8', 'at', [], { amountCents: 0 }),
  inv('i12', 'fi', [['laptop', 800]], { tags: ['triangular'] }),
  inv('i10', 'be', [['laptop', 700]]),
  inv('i7', 'es', [], { amountCents: 800 }),
  inv('i13', 'pl', [['cable', 900]]),
  inv('i6', 'nl', [['laptop', 1500]]),
];
const creditNotes: EuSaleCredit[] = [
  credit('c6', 'fr3', 'i3', 300),
  credit('c3', 'fr1', 'i1', 700, { date: '2026-10-01' }),
  credit('c4', 'it', 'i4', 1000),
  credit('c5', 'at', 'i8', 200),
  credit('c7', 'be', 'i10', 700),
  // no treatment of its own: it takes the reverse charge of the invoice it credits
  credit('c1', 'nl', 'i6', 1500),
  credit('c2', 'de', undefined, 100, { taxTreatment: 'reverse_charge' }),
];
const row = (customerIds: string[], customerName: string, country: string, vatNumber: string, cents: [number, number, number, number]) => ({
  customerIds, customerName, country, vatNumber,
  goodsCents: cents[0], servicesCents: cents[1], triangularCents: cents[2], unclassifiedCents: cents[3], totalCents: cents[0] + cents[1] + cents[2] + cents[3],
});

test('D-36 intl: the EC Sales List, every row and total worked by hand', () => {
  const r = buildEcSalesList({ startDate: '2026-07-01', endDate: '2026-09-30', booksCountry: 'DE', booksCurrency: 'EUR', invoices, creditNotes, customers, items });
  assert.equal(r.status, 'ok');
  if (r.status !== 'ok') return;
  assert.deepEqual(r.rows, [
    row(['at'], 'Wien GmbH', 'AT', 'ATU12345678', [600, 3000, 0, 200]),
    row(['fi'], 'Helsinki Oy', 'FI', 'FI12345678', [0, 0, 800, 0]),
    row(['fr4'], 'Paris SA', 'FR', 'FR12345678901', [100, 0, 0, 0]),
    row(['fr1', 'fr3', 'fr2'], 'Atelier Lyon, Lyon Atelier SARL', 'FR', 'FR40303265045', [10500, 5903, 1807, 90]),
    row(['it'], 'Milano Srl', 'IT', 'IT12345678901', [3000, 0, 0, 0]),
    row(['se'], 'Stockholm AB', 'SE', 'SE123456789001', [0, 700, 0, 0]),
  ]);
  assert.equal(r.rows[3].totalCents, 18300);
  // 600 + 100 + 10500 + 3000 goods; 3000 + 5903 + 700 services; 800 + 1807 triangular; 200 + 90 unclassified
  assert.deepEqual(r.totals, { goodsCents: 14200, servicesCents: 9603, triangularCents: 2607, unclassifiedCents: 290, totalCents: 26700 });
  assert.deepEqual(r.missingVatNumber, [
    { customerId: 'pl', customerName: 'Krakow Sp', country: 'PL', problem: 'format', totalCents: 900 },
    { customerId: 'es', customerName: 'Madrid SL', country: 'ES', problem: 'empty', totalCents: 800 },
  ]);
});

test('D-36 intl: the EC Sales List as CSV — one line per non-zero kind, in major units', () => {
  const r = buildEcSalesList({ startDate: '2026-07-01', endDate: '2026-09-30', booksCountry: 'DE', booksCurrency: 'EUR', invoices, creditNotes, customers, items });
  if (r.status !== 'ok') throw new Error('refused');
  assert.deepEqual(ecSalesListCsvRows(r).slice(0, 4), [
    ['AT', 'ATU12345678', 'goods', 6, 'EUR'], ['AT', 'ATU12345678', 'services', 30, 'EUR'], ['AT', 'ATU12345678', 'not classified', 2, 'EUR'],
    ['FI', 'FI12345678', 'triangular', 8, 'EUR'],
  ]);
});

/**
 * Intrastat, books in Germany, Q3 2026, euro cents. Laptops are 8471 30 00 at 1,500 g each; phones are 8517 13 00 at
 * 200 g each.
 * d1 to France: 2 laptops €30.00 (3,000 g), 3 phones €6.00 (600 g), and setup €4.00 (a service, not goods).
 * d2 to France: four lines that cannot be placed — no item, an item with no code, an item with no mass, and an item
 *   id that is not in the list.
 * Austria: 0 laptops for €0 (a row of nothing, dropped), and 1 phone for €0 (200 g, kept for its mass).
 * From Italy: a bill for 0 laptops at €5.00 (kept for its value). A draft bill and an invoice to the books' own
 * country count for nothing; documents with no lines give nothing either.
 */
test('D-36 intl: Intrastat, every row, total and incomplete line worked by hand', () => {
  const trade = (commodityCode?: string, netMassGrams?: number) => ({ trade: { commodityCode, netMassGrams } });
  const tItems: EuReportItem[] = [
    { id: 'laptop', name: 'Laptop', itemType: 'stock', metadata: trade('8471 3000', 1500) },
    { id: 'phone', name: 'Phone', itemType: 'stock', metadata: trade('85171300', 200) },
    { id: 'nocode', name: 'Widget', itemType: 'stock', metadata: trade(undefined, 100) },
    { id: 'nomass', name: 'Gadget', itemType: 'stock', metadata: trade('12345678') },
    { id: 'setup', name: 'Setup', itemType: 'service' },
  ];
  const line = (itemId: string | null, amountCents: number, quantity?: number) => ({ ...(itemId ? { itemId } : { description: 'Loose part' }), amountCents, quantity });
  const doc = (id: string, partner: string, lines: ReturnType<typeof line>[], over: Record<string, unknown> = {}) =>
    ({ id, customerId: partner, vendorId: partner, status: 'sent', date: '2026-08-10', currency: 'EUR', amountCents: lines.reduce((s, l) => s + l.amountCents, 0), ...over });
  const d1Lines = [line('laptop', 3000, 2), line('phone', 600, 3), line('setup', 400)];
  const parties = [party('fr', 'Lyon', 'FR'), party('at', 'Wien', 'AT'), party('de', 'Berlin', 'DE'), party('it', 'Milano', 'IT')];
  const r = buildIntrastat({
    startDate: '2026-07-01', endDate: '2026-09-30', booksCountry: 'DE', booksCurrency: 'EUR', customers: parties, vendors: parties, items: tItems,
    invoices: [
      { ...doc('d1', 'fr', d1Lines), number: 'INV-1', items: d1Lines },
      { ...doc('d2', 'fr', []), amountCents: 650, items: [line(null, 100), line('nocode', 200, 1), line('nomass', 300, 1), line('ghost', 50, 1)] },
      { ...doc('d4', 'at', []), items: [line('laptop', 0, 0)] },
      { ...doc('d5', 'at', []), items: [line('phone', 0, 1)] },
      { ...doc('d7', 'de', []), amountCents: 900, items: [line('laptop', 900, 1)] },
      { ...doc('d8', 'fr', []), amountCents: 700 },
    ] as EuSaleDocument[],
    bills: [
      { ...doc('a1', 'it', [], { status: 'approved' }), amountCents: 500, splits: [line('laptop', 500, 0)] },
      { ...doc('a2', 'it', [], { status: 'draft' }), amountCents: 400, splits: [line('phone', 400, 2)] },
      { ...doc('a3', 'it', [], { status: 'approved' }), amountCents: 300 },
    ] as EuPurchaseDocument[],
  });
  assert.equal(r.status, 'ok');
  if (r.status !== 'ok') return;
  assert.deepEqual(r.rows, [
    { flow: 'arrival', commodityCode: '84713000', partnerCountry: 'IT', valueCents: 500, netMassGrams: 0, quantity: 0 },
    { flow: 'dispatch', commodityCode: '84713000', partnerCountry: 'FR', valueCents: 3000, netMassGrams: 3000, quantity: 2 },
    { flow: 'dispatch', commodityCode: '85171300', partnerCountry: 'AT', valueCents: 0, netMassGrams: 200, quantity: 1 },
    { flow: 'dispatch', commodityCode: '85171300', partnerCountry: 'FR', valueCents: 600, netMassGrams: 600, quantity: 3 },
  ]);
  assert.deepEqual(r.totals, { dispatch: { valueCents: 3600, netMassGrams: 3800 }, arrival: { valueCents: 500, netMassGrams: 0 } });
  const part = (itemId: string | null, itemName: string, problem: string, valueCents: number) =>
    ({ flow: 'dispatch', documentId: 'd2', documentNumber: 'd2', partnerCountry: 'FR', itemId, itemName, problem, valueCents });
  assert.deepEqual(r.incomplete, [
    part(null, 'Loose part', 'no-item', 100), part('nocode', 'Widget', 'no-commodity-code', 200), part('nomass', 'Gadget', 'no-net-mass', 300), part('ghost', '', 'no-item', 50),
  ]);
  assert.deepEqual(intrastatCsvRows(r)[1], ['dispatch', '84713000', 'FR', 30, 'EUR', 3, 2]);
  const refused = (booksCountry: unknown) => buildIntrastat({ startDate: '2026-07-01', endDate: '2026-09-30', booksCountry, booksCurrency: 'EUR', customers: [], vendors: [], items: [], invoices: [], bills: [] });
  assert.deepEqual(refused('US'), { status: 'refused', problem: 'books-not-in-eu' });
  assert.deepEqual(refused(' '), { status: 'refused', problem: 'no-books-country' });
  assert.deepEqual(refused(7), { status: 'refused', problem: 'no-books-country' });
});

test('D-36 intl: an item\'s trade facts — an eight-digit code with the spaces taken out, a positive mass', () => {
  const facts = (commodityCode: unknown, netMassGrams: unknown) => itemTradeFacts({ id: 'x', name: 'X', metadata: { trade: { commodityCode, netMassGrams } } } as EuReportItem);
  assert.deepEqual(facts(' 8471 30 00 ', '1500'), { commodityCode: '84713000', netMassGrams: 1500 });
  assert.deepEqual(facts('x84713000', 0), { commodityCode: null, netMassGrams: null });
  assert.deepEqual(facts('847130001', -5), { commodityCode: null, netMassGrams: null });
  assert.deepEqual(facts(84713000, 'heavy'), { commodityCode: null, netMassGrams: null });
  assert.deepEqual(itemTradeFacts(undefined), { commodityCode: null, netMassGrams: null });
});

test('D-36 intl: a VAT number\'s format check — each warning, its message, and the masked form', () => {
  const check = (value: unknown, country: unknown) => {
    const r = checkVatNumber(value, country);
    return [r.status, r.country, r.problem, r.masked, vatFormatWarning(r)];
  };
  const warning = (country: string | null, problem: string, message: string) => ['warning', country, problem, null, message];
  // a country written with spaces is still Germany; only the last four characters are shown
  assert.deepEqual(check('DE 123.456-789', ' de '), ['valid-format', 'DE', null, 'DE••••6789', null]);
  assert.deepEqual(check('GD123', 'uk'), ['valid-format', 'GB', null, 'GB••••D123', null]);
  assert.deepEqual(check('DE123456789', 'US'), warning(null, 'unsupported-country', 'Choose a supported EU country or the UK before checking the VAT number.'));
  const characters = warning('DE', 'characters', 'Use letters, digits, and ordinary spaces, dots or hyphens only.');
  assert.deepEqual(check('DE12345678_', 'DE'), characters);
  assert.deepEqual(check(123456789, 'DE'), characters);
  // a tab around the number is trimmed before the characters are checked, but it is not part of a German number
  assert.deepEqual(check('\tDE123456789', 'DE'), warning('DE', 'format', 'The VAT number does not match the selected country’s expected format.'));
  // 45 characters may still be checked; 46 are too many
  assert.deepEqual(check(`DE${'1'.repeat(43)}`, 'DE')[2], 'format');
  assert.deepEqual(check(`DE${'1'.repeat(44)}`, 'DE'), characters);
  assert.deepEqual(check('DE000000000', 'DE'), warning('DE', 'placeholder', 'An all-zero placeholder is not a usable VAT number.'));
  assert.deepEqual(check('IT12345678901', 'DE'), warning('DE', 'country-mismatch', 'The VAT number prefix does not match the selected country.'));
  // its own prefix with too few digits is a format problem, not a mismatch
  assert.deepEqual(check('DE12', 'DE')[2], 'format');
  assert.deepEqual(check('  ', 'DE'), ['empty', 'DE', null, null, null]);
});
