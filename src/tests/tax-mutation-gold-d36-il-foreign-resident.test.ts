/**
 * D-36 (il-tax): Israel's §30(a)(5) zero-rating on services to a foreign resident (`ilForeignResidentServices.ts`),
 * worked by hand. VAT 17% to 2024-12-31 and 18% from 2025-01-01:
 *   ₪1,000.00 (100,000 agorot) at 18% → 18,000 VAT, 118,000 gross;  100,001 agorot at 17% → 17,000.17 → 17,000;
 *   ¥12,345 at 18% → 2,222.1 → 2,222;  KWD 1,234.567 (1,234,567 fils) at 18% → 222,222.06 → 222,222 fils.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FOREIGN_RESIDENT_SERVICES_CSV_HEADERS,
  customerCountryOf,
  evaluateIlForeignResidentService,
  foreignResidentInvoicesCsvRows,
  foreignResidentInvoicesReview,
  ilForeignResidentServicesPack,
  type ForeignResidentInvoice,
} from '../areas/tax/domain/tax/ilForeignResidentServices';

const SOURCE = { authority: 'Israel Tax Authority — VAT Law 5736-1975 §30(a)(5), §30(c) & VAT Reg. §12A', url: 'https://www.gov.il/he/departments/israel_tax_authority', retrieved: '2026-12-04' };
const effect = (ordinaryRate: number) => ({
  kind: 'il-foreign-resident-service',
  zeroRate: 0,
  ordinaryRate,
  basis: 'VAT Law 5736-1975 §30(a)(5) & §30(c); VAT Regulations 5736-1976 §12A',
  exclusions: [
    '§30(a)(5) proviso (סייג נהנה ישראלי): disqualified if the service is actually rendered, in addition to the foreign resident, to an Israeli resident in Israel',
    '§30(a)(5) asset exclusion: disqualified if the service is rendered in respect of an asset situated in Israel',
    '§30(c) corporate residence test: a body corporate whose business is controlled and managed in Israel, or registered/operating through a permanent Israeli activity, is not a foreign resident for §30(a)(5)',
    '§30(a)(8) carve-out: hospitality, car hire, and other inbound tourism services follow §30(a)(8) rather than §30(a)(5)',
  ],
  reg12ADocuments: [
    'Reg. §12A(a): written agreement or order naming the foreign resident, their foreign address, and the nature of the service',
    'Reg. §12A(a)-(b): payment documentation and foreign-resident declaration showing no disqualifying Israeli beneficiary or Israeli asset',
  ],
  note: 'calculation only: 0% applies solely when no Israeli co-beneficiary in Israel exists, no asset in Israel is involved, and Reg. §12A records are held; otherwise standard Israeli VAT applies',
});
const WHEN = [
  { attribute: 'country', op: 'in', values: ['IL'] },
  { attribute: 'buyerCountry', op: 'exists' },
  { attribute: 'buyerCountry', op: 'notIn', values: ['IL'] },
  { attribute: 'supplyKind', op: 'in', values: ['services'] },
];

test('D-36 il-foreign-resident: the rule pack, one rule per VAT rate', () => {
  assert.deepEqual(ilForeignResidentServicesPack(), {
    id: 'il-foreign-resident-services',
    name: 'Israel VAT §30(a)(5) services to foreign residents',
    unmapped: [],
    rules: [
      { id: 'il-foreign-resident-services-2015-10-01', name: 'Israel: §30(a)(5) zero-rating on services to a foreign resident (fallback 17%)', scope: 'line', when: WHEN, combine: 'accumulate', requiresVerified: ['buyerCountry'], effect: effect(0.17), validFrom: '2015-10-01', validTo: '2024-12-31', source: SOURCE, status: 'calculation' },
      { id: 'il-foreign-resident-services-2025-01-01', name: 'Israel: §30(a)(5) zero-rating on services to a foreign resident (fallback 18%)', scope: 'line', when: WHEN, combine: 'accumulate', requiresVerified: ['buyerCountry'], effect: effect(0.18), validFrom: '2025-01-01', source: SOURCE, status: 'calculation' },
    ],
  });
  assert.equal('validTo' in ilForeignResidentServicesPack().rules[1], false);
});

const REASONS = {
  noCountry: 'Buyer country is not recorded; §30(a)(5) requires a verified foreign resident (§30(c)).',
  israel: 'Buyer country is Israel (IL); §30(a)(5) applies only to a foreign resident (תושב חוץ).',
  managed: '§30(c): recipient’s business or activity is managed in Israel, so it is not treated as a foreign resident.',
  beneficiary: '§30(a)(5) proviso (סייג נהנה ישראלי): an Israeli resident in Israel also benefits from the service.',
  asset: '§30(a)(5) asset exclusion: the service is rendered in respect of an asset situated in Israel.',
  tourism: '§30(a)(8) carve-out: inbound tourism services are governed by §30(a)(8), not §30(a)(5).',
  agreement: 'Reg. §12A(a): written agreement or order naming the foreign resident and foreign address.',
  payment: 'Reg. §12A(a)-(b): foreign-resident declaration and payment documentation.',
};
const CITATIONS = ['VAT Law 5736-1975 §30(a)(5)', 'VAT Law 5736-1975 §30(c)', 'VAT Regulations 5736-1976 §12A'];

test('D-36 il-foreign-resident: each supply, zero-rated or standard, with every reason', () => {
  assert.deepEqual(evaluateIlForeignResidentService({ date: '2025-03-01', netAmountMinor: 100000, buyerCountry: ' us ', hasWrittenAgreement: true, hasForeignPaymentDocs: true, isManagedOutsideIsrael: true }), {
    status: 'calculation', eligibleForZeroRate: true, treatment: 'zero_rated', appliedRate: 0, ordinaryRate: 0.18, currency: 'ILS',
    netAmountMinor: 100000, vatMinor: 0, grossMinor: 100000, disqualifyingReasons: [], missingReg12ADocs: [], citations: CITATIONS, sourceUrl: 'https://www.gov.il/he/departments/israel_tax_authority',
  });
  const everything = evaluateIlForeignResidentService({
    date: '2025-03-01', netAmountMinor: 100000, currency: ' ils ', buyerCountry: 'il', isManagedOutsideIsrael: false, hasIsraeliBeneficiary: true,
    tiesToAssetInIsrael: true, isTourismSection30a8: true, hasWrittenAgreement: false, hasForeignPaymentDocs: false,
  });
  assert.deepEqual(everything, {
    status: 'calculation', eligibleForZeroRate: false, treatment: 'standard', appliedRate: 0.18, ordinaryRate: 0.18, currency: 'ILS',
    netAmountMinor: 100000, vatMinor: 18000, grossMinor: 118000,
    disqualifyingReasons: [REASONS.israel, REASONS.managed, REASONS.beneficiary, REASONS.asset, REASONS.tourism],
    missingReg12ADocs: [REASONS.agreement, REASONS.payment], citations: CITATIONS, sourceUrl: 'https://www.gov.il/he/departments/israel_tax_authority',
  });
  const one = (input: Partial<Parameters<typeof evaluateIlForeignResidentService>[0]>) => {
    const r = evaluateIlForeignResidentService({ date: '2025-03-01', netAmountMinor: 100000, buyerCountry: 'US', ...input });
    return [r.treatment, r.vatMinor, r.grossMinor, [...r.disqualifyingReasons, ...r.missingReg12ADocs]];
  };
  assert.deepEqual(one({ buyerCountry: null }), ['standard', 18000, 118000, [REASONS.noCountry]]);
  assert.deepEqual(one({ buyerCountry: '  ' }), ['standard', 18000, 118000, [REASONS.noCountry]]);
  assert.deepEqual(one({ hasIsraeliBeneficiary: true }), ['standard', 18000, 118000, [REASONS.beneficiary]]);
  assert.deepEqual(one({ tiesToAssetInIsrael: true }), ['standard', 18000, 118000, [REASONS.asset]]);
  assert.deepEqual(one({ isTourismSection30a8: true }), ['standard', 18000, 118000, [REASONS.tourism]]);
  assert.deepEqual(one({ isManagedOutsideIsrael: false }), ['standard', 18000, 118000, [REASONS.managed]]);
  assert.deepEqual(one({ hasWrittenAgreement: false }), ['standard', 18000, 118000, [REASONS.agreement]]);
  assert.deepEqual(one({ hasForeignPaymentDocs: false }), ['standard', 18000, 118000, [REASONS.payment]]);
  // flags left unsaid do not disqualify
  assert.deepEqual(one({}), ['zero_rated', 0, 100000, []]);
  assert.deepEqual(one({ hasIsraeliBeneficiary: false, tiesToAssetInIsrael: false, isTourismSection30a8: false }), ['zero_rated', 0, 100000, []]);
  // the rate in force on the day, in each currency's own minor units
  const vat = (input: Partial<Parameters<typeof evaluateIlForeignResidentService>[0]>) => {
    const r = evaluateIlForeignResidentService({ date: '2025-03-01', netAmountMinor: 100000, buyerCountry: 'IL', ...input });
    return [r.currency, r.ordinaryRate, r.appliedRate, r.netAmountMinor, r.vatMinor, r.grossMinor];
  };
  assert.deepEqual(vat({ date: '2024-12-31', netAmountMinor: 100001 }), ['ILS', 0.17, 0.17, 100001, 17000, 117001]);
  assert.deepEqual(vat({ date: '2025-01-01', currency: 'jpy', netAmountMinor: 12345 }), ['JPY', 0.18, 0.18, 12345, 2222, 14567]);
  assert.deepEqual(vat({ currency: 'KWD', netAmountMinor: 1234567 }), ['KWD', 0.18, 0.18, 1234567, 222222, 1456789]);
  assert.deepEqual(vat({ netAmountMinor: 100.5, currency: '   ' }), ['ILS', 0.18, 0.18, 101, 18, 119]);
  // no rate on the day (before the table or no real date): never zero-rated, and no VAT invented
  assert.deepEqual(vat({ date: '2015-09-30' }), ['ILS', undefined, 0, 100000, 0, 100000]);
  assert.deepEqual(vat({ date: '2025-3-1' }), ['ILS', undefined, 0, 100000, 0, 100000]);
  assert.deepEqual(vat({ date: 'x2025-03-01' }), ['ILS', undefined, 0, 100000, 0, 100000]);
  assert.deepEqual(vat({ date: '2025-03-01x' }), ['ILS', undefined, 0, 100000, 0, 100000]);
  const before = evaluateIlForeignResidentService({ date: '2015-09-30', netAmountMinor: 100000, buyerCountry: 'US' });
  assert.deepEqual([before.eligibleForZeroRate, before.treatment, before.disqualifyingReasons], [false, 'standard', []]);
});

const customers = [
  { id: 'us', name: 'Acme Inc', metadata: { taxPlace: { country: ' us ' } } },
  { id: 'jp', name: 'Tokyo KK', metadata: { taxPlace: { country: 'JP' } } },
  { id: 'kw', metadata: { taxPlace: { country: 'KW' } } },
  { id: 'il', name: 'Local Ltd', metadata: { taxPlace: { country: 'IL' } } },
  { id: 'none', name: 'No place' },
  { id: 'other-ws', name: 'Elsewhere', workspaceId: 'ws-2', metadata: { taxPlace: { country: 'DE' } } },
] as Parameters<typeof foreignResidentInvoicesReview>[0]['customers'];
const invoice = (id: string, fields: Partial<ForeignResidentInvoice> = {}): ForeignResidentInvoice => ({ id, invoiceNumber: id, customerId: 'us', date: '2025-03-01', status: 'sent', amountCents: 100000, ...fields });

test('D-36 il-foreign-resident: the outbound invoice review and its CSV', () => {
  assert.equal(customerCountryOf(customers[0]), 'US');
  assert.equal(customerCountryOf(customers[4]), null);
  assert.equal(customerCountryOf({ id: 'blank', metadata: { taxPlace: { country: '  ' } as never } }), null);
  assert.equal(customerCountryOf(null), null);
  assert.equal(customerCountryOf(undefined), null);
  const rows = foreignResidentInvoicesReview({
    customers, from: '2025-01-01', to: '2025-12-31', workspaceId: 'ws-1',
    invoices: [
      invoice('B-ZERO', { metadata: { ilSection30a5: { hasWrittenAgreement: true, hasForeignPaymentDocs: true } } }),
      invoice('A-BENEFIT', { subtotalCents: 100000, taxAmountCents: 0, amountCents: 100000, metadata: { ilSection30a5: { hasIsraeliBeneficiary: true, hasWrittenAgreement: false } } }),
      invoice('C-TAXED', { amountCents: 118000, taxAmountCents: 18000, date: '2025-02-01T10:00:00Z', invoiceNumber: undefined }),
      invoice('D-YEN', { customerId: 'jp', currency: 'jpy', amountCents: 12345, date: '2025-04-01' }),
      invoice('E-DINAR', { customerId: 'kw', currency: 'KWD', subtotalCents: 1234567.4, taxAmountCents: -5, amountCents: 1, customerName: 'Kuwait Co', date: '2025-04-02' }),
      invoice('NEG', { amountCents: 100, taxAmountCents: 500, date: '2025-04-03' }),
      invoice('LOCAL', { customerId: 'il' }),
      invoice('NO-PLACE', { customerId: 'none' }),
      invoice('NO-CUSTOMER', { customerId: undefined }),
      invoice('OTHER-CUSTOMER', { customerId: 'other-ws' }),
      invoice('OTHER-WS', { workspaceId: 'ws-2' }),
      invoice('DRAFT', { status: 'draft' }),
      invoice('VOID', { status: 'void' }),
      invoice('CANCELLED', { status: 'cancelled' }),
      invoice('EARLY', { date: '2024-12-31' }),
      invoice('LATE', { date: '2026-01-01' }),
      invoice('BAD-DATE', { date: '2025-3-1' }),
      invoice('NO-DATE', { date: undefined as never }),
    ],
  });
  const zeroNote = 'Calculation: meets §30(a)(5) conditions; verify Reg. §12A agreement and payment documentation before zero-rated filing.';
  assert.deepEqual(rows, [
    { invoiceId: 'C-TAXED', invoiceNumber: 'C-TAXED', date: '2025-02-01', customerName: 'Acme Inc', buyerCountry: 'US', currency: 'ILS', netAmountMinor: 100000, chargedVatMinor: 18000, eligibleForZeroRate: true, ordinaryRate: 0.18, fallbackVatMinor: 18000, note: zeroNote },
    { invoiceId: 'A-BENEFIT', invoiceNumber: 'A-BENEFIT', date: '2025-03-01', customerName: 'Acme Inc', buyerCountry: 'US', currency: 'ILS', netAmountMinor: 100000, chargedVatMinor: 0, eligibleForZeroRate: false, ordinaryRate: 0.18, fallbackVatMinor: 18000, note: `${REASONS.beneficiary} ${REASONS.agreement}` },
    { invoiceId: 'B-ZERO', invoiceNumber: 'B-ZERO', date: '2025-03-01', customerName: 'Acme Inc', buyerCountry: 'US', currency: 'ILS', netAmountMinor: 100000, chargedVatMinor: 0, eligibleForZeroRate: true, ordinaryRate: 0.18, fallbackVatMinor: 18000, note: zeroNote },
    { invoiceId: 'D-YEN', invoiceNumber: 'D-YEN', date: '2025-04-01', customerName: 'Tokyo KK', buyerCountry: 'JP', currency: 'JPY', netAmountMinor: 12345, chargedVatMinor: 0, eligibleForZeroRate: true, ordinaryRate: 0.18, fallbackVatMinor: 2222, note: zeroNote },
    { invoiceId: 'E-DINAR', invoiceNumber: 'E-DINAR', date: '2025-04-02', customerName: 'Kuwait Co', buyerCountry: 'KW', currency: 'KWD', netAmountMinor: 1234567, chargedVatMinor: 0, eligibleForZeroRate: true, ordinaryRate: 0.18, fallbackVatMinor: 222222, note: zeroNote },
    { invoiceId: 'NEG', invoiceNumber: 'NEG', date: '2025-04-03', customerName: 'Acme Inc', buyerCountry: 'US', currency: 'ILS', netAmountMinor: 0, chargedVatMinor: 500, eligibleForZeroRate: true, ordinaryRate: 0.18, fallbackVatMinor: 0, note: zeroNote },
  ]);
  assert.deepEqual([...FOREIGN_RESIDENT_SERVICES_CSV_HEADERS], ['Date', 'Invoice', 'Customer', 'Country', 'Currency', 'Net amount', 'Charged VAT', 'Eligible §30(a)(5)', 'Ordinary IL rate', 'Fallback VAT if disqualified', 'Note']);
  assert.deepEqual(foreignResidentInvoicesCsvRows(rows.slice(1, 5)), [
    ['2025-03-01', 'A-BENEFIT', 'Acme Inc', 'US', 'ILS', 1000, 0, 'no', 0.18, 180, `${REASONS.beneficiary} ${REASONS.agreement}`],
    ['2025-03-01', 'B-ZERO', 'Acme Inc', 'US', 'ILS', 1000, 0, 'yes', 0.18, 180, zeroNote],
    ['2025-04-01', 'D-YEN', 'Tokyo KK', 'JP', 'JPY', 12345, 0, 'yes', 0.18, 2222, zeroNote],
    ['2025-04-02', 'E-DINAR', 'Kuwait Co', 'KW', 'KWD', 1234.567, 0, 'yes', 0.18, 222.222, zeroNote],
  ]);
  // with no rate on the day the rate cell is empty and there is no fallback VAT; without a workspace every row counts
  const old = foreignResidentInvoicesReview({ customers, from: '2015-01-01', to: '2015-12-31', invoices: [invoice('OLD', { date: '2015-09-30', customerId: 'other-ws', invoiceNumber: '', customerName: 'Typed' })] });
  assert.deepEqual(old.map(r => [r.invoiceNumber, r.customerName, r.buyerCountry, r.ordinaryRate, r.fallbackVatMinor, r.eligibleForZeroRate, r.note]), [['OLD', 'Elsewhere', 'DE', undefined, 0, false, 'Ordinary IL VAT rate is unknown for this date; zero-rate eligibility and fallback VAT cannot be established.']]);
  assert.deepEqual(foreignResidentInvoicesCsvRows(old)[0].slice(8, 10), ['', 0]);
  const nameless = foreignResidentInvoicesReview({ customers, from: '2025-01-01', to: '2025-12-31', invoices: [invoice('K', { customerId: 'kw' })] });
  assert.equal(nameless[0].customerName, '');
});

test('#1294: an unknown-rate review preserves other refusal reasons and exports the warning', () => {
  const [row] = foreignResidentInvoicesReview({
    customers, from: '2015-09-30', to: '2015-09-30',
    invoices: [invoice('UNKNOWN-BENEFICIARY', {
      date: '2015-09-30', subtotalCents: 10000,
      metadata: { ilSection30a5: { hasIsraeliBeneficiary: true, hasWrittenAgreement: false } },
    })],
  });
  assert.equal(row.eligibleForZeroRate, false);
  assert.equal(row.ordinaryRate, undefined);
  assert.equal(row.fallbackVatMinor, 0);
  assert.equal(row.note, `${REASONS.beneficiary} ${REASONS.agreement} Ordinary IL VAT rate is unknown for this date; zero-rate eligibility and fallback VAT cannot be established.`);
  assert.doesNotMatch(row.note, /meets .* conditions/);
  assert.equal(foreignResidentInvoicesCsvRows([row])[0][10], row.note);
});
