/**
 * D-36 (il-books): `buildUniformBooksInput` and `ilDealerNumber` against one hand-built set of
 * books, with the whole assembled input written out by hand: journal order and debit/credit
 * split, chart de-duplication and fallbacks, every document shape (items, splits, line-less),
 * every status/currency/year refusal, payment-method codes, receipts (UF1), D110 restatement
 * (UF2) and opening balances carried from earlier years (UF3).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Bill, ChartAccount, CreditNote, Invoice, Payment, Transaction, VendorCredit } from '../types';
import type { TaxProfiles } from '../areas/tax/domain/tax/profile';
import { buildUniformBooksInput, ilDealerNumber, uniformDate8, type UniformBooksSource } from '../areas/tax/domain/tax/uniformBooksInput';

const chart = (id: string, fields: Record<string, unknown>): ChartAccount =>
  ({ id, archived: false, ...fields }) as unknown as ChartAccount;
const tx = (id: string, date: string, lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}): Transaction =>
  ({ id, workspaceId: 'ws', date, type: 'journal', totalAmountCents: 0, currency: 'ILS', status: 'posted', lines, ...extra }) as unknown as Transaction;
const doc = <T>(fields: Record<string, unknown>): T => fields as unknown as T;
const payment = (id: string, fields: Record<string, unknown>): Payment =>
  ({ id, number: `R-${id}`, direction: 'received', status: 'posted', unappliedCents: 0, date: '2025-06-01', ...fields }) as unknown as Payment;

function books(overrides: Partial<UniformBooksSource> = {}): UniformBooksSource {
  return {
    business: { name: 'Test Co', taxId: '512345678', addressLine: 'Herzl 12\r\nTel Aviv' },
    taxYear: '2025',
    baseCurrency: ' ils ',
    withholdingFileNo: '937000123',
    accounts: [
      chart('a1', { code: '1000', name: 'Cash', type: 'asset', category: 'current', openingBalanceCents: 50000 }),
      chart('a2', { code: '4000', name: 'Sales', type: 'revenue' }),
      chart('a3', { name: 'VAT', type: '', category: '' }),
      chart('a4', { code: '1000', name: 'Cash duplicate', type: 'asset' }),
    ],
    transactions: [
      tx('t2', '2025-02-01', [
        { id: 'l1', accountId: 'a1', amountCents: 11700, description: 'Cash sale' },
        { id: 'l2', accountId: 'a2', amountCents: -10000 },
        { id: 'l3', accountId: 'a3', amountCents: -1700 },
        { id: 'l0', accountId: 'a2', amountCents: 0 },
      ], { description: 'Sale 7' }),
      tx('t1', '2025-02-01', [
        { id: 'l4', accountId: 'ghost', amountCents: 2500 },
        { id: 'l5', accountId: 'a1', amountCents: -2500 },
      ]),
      tx('t0', '2025-01-15', [
        { id: 'l6', accountId: 'a1', amountCents: 300, baseAmountCents: 1100 },
        { id: 'l7', accountId: 'a2', amountCents: -300, baseAmountCents: -1100, description: 'Fee' },
      ]),
      tx('tdraft', '2025-03-01', [{ id: 'l8', accountId: 'a1', amountCents: 999 }], { status: 'draft' }),
      tx('told', '2024-12-31', [{ id: 'l9', accountId: 'a1', amountCents: 999 }]),
    ],
    invoices: [
      doc<Invoice>({
        id: 'inv1', number: '1001', customerName: 'Acme', amountCents: 23400, taxAmountCents: 3400, status: 'sent', date: '2025-03-01', currency: 'ILS',
        items: [
          { description: 'Design', quantity: 2, rateCents: 5000, taxRate: 17 },
          { description: 'Print', quantity: 1, rateCents: 10000, taxRate: 17 },
        ],
      }),
      doc<Invoice>({ id: 'inv0', number: '0999', customerName: 'Beta', amountCents: 1000, salesTaxCents: 100, status: 'paid', date: '2025-03-01', items: [] }),
      doc<Invoice>({ id: 'invd', number: '1002', amountCents: 500, status: 'draft', date: '2025-03-02' }),
      doc<Invoice>({ id: 'invx', number: '1003', amountCents: 500, status: 'void', date: '2024-03-02' }),
      doc<Invoice>({ id: 'invusd', number: '1004', amountCents: 500, status: 'sent', date: '2025-04-01', currency: 'usd' }),
    ],
    bills: [
      doc<Bill>({
        id: 'b1', number: 'B-7', vendorName: 'Paper Ltd', amountCents: 11700, taxCents: 1700, status: 'unpaid', date: '2025-02-10', taxRate: 17,
        splits: [
          { description: 'Paper', amountCents: 6001, quantity: 2 },
          { amountCents: 4000, quantity: 0, taxRate: 0 },
        ],
      }),
    ],
    creditNotes: [
      doc<CreditNote>({ id: 'cn1', number: 'CN-1', customerName: 'Acme', amountCents: 2340, taxAmountCents: 340, status: 'open', date: '2025-03-05', taxRate: 17 }),
    ],
    vendorCredits: [
      doc<VendorCredit>({ id: 'vc1', number: 'VC-1', vendorName: 'Paper Ltd', amountCents: 100, taxAmountCents: 250, status: 'applied', date: '2025-02-10' }),
    ],
    payments: [
      payment('p1', { method: 'cash', amountCents: 20500, allocations: [{ documentId: 'inv1', amountCents: 20000 }, { documentId: 'invd', amountCents: 500 }, { documentId: 'inv0', amountCents: 0 }] }),
      payment('p2', { method: 'check', direction: 'made', amountCents: 11700, date: '2025-06-02', allocations: [{ documentId: 'b1', amountCents: 11700 }] }),
      payment('p3', { method: 'card', amountCents: 2340, allocations: [{ documentId: 'cn1', amountCents: 2340 }] }),
      payment('p4', { method: 'bank_transfer', amountCents: 1000, allocations: [{ documentId: 'inv0', amountCents: 1000 }] }),
      payment('p5', { method: 'other', direction: 'made', amountCents: 100, allocations: [{ documentId: 'vc1', amountCents: 100 }] }),
      payment('p6', { method: 'crypto', amountCents: 3400, allocations: [{ documentId: 'inv1', amountCents: 3400 }] }),
      payment('p7', { method: 'cash', amountCents: 500, allocations: [{ documentId: 'invusd', amountCents: 500 }] }),
      payment('p8', { method: 'cash', amountCents: 50, contactName: 'Walk-in' }),
      payment('p9', { method: 'cash', amountCents: 1, status: 'draft', allocations: [{ documentId: 'inv1', amountCents: 1 }] }),
      payment('p10', { method: 'cash', amountCents: 1, date: '2026-01-01', allocations: [{ documentId: 'inv1', amountCents: 1 }] }),
      payment('p11', { method: 'cash', amountCents: 7, currency: 'USD', allocations: [{ documentId: 'inv1', amountCents: 7 }] }),
    ],
    inventoryItemCount: 3,
    ...overrides,
  };
}

test('D-36 il-books: the assembled input, written out by hand', () => {
  const result = buildUniformBooksInput(books());
  assert.deepEqual(result.input.business, {
    taxId: '512345678', name: 'Test Co', street: 'Herzl 12', taxYear: '2025', startDate: '20250101', endDate: '20251231',
  });
  // t0 (15 Jan) first; t1 before t2 on the same day (by id); drafts, last year and zero lines out.
  // t0 carries stored home amounts (baseAmountCents 1100), not its 300 line amount.
  assert.deepEqual(result.input.journalEntries, [
    { transactionNo: '1', date: '20250115', valueDate: '20250115', accountKey: '1000', debitCredit: '1', amountCents: 1100, details: '' },
    { transactionNo: '1', date: '20250115', valueDate: '20250115', accountKey: '4000', debitCredit: '2', amountCents: 1100, details: 'Fee' },
    { transactionNo: '2', date: '20250201', valueDate: '20250201', accountKey: 'ghost', debitCredit: '1', amountCents: 2500, details: '' },
    { transactionNo: '2', date: '20250201', valueDate: '20250201', accountKey: '1000', debitCredit: '2', amountCents: 2500, details: '' },
    { transactionNo: '3', date: '20250201', valueDate: '20250201', accountKey: '1000', debitCredit: '1', amountCents: 11700, details: 'Cash sale' },
    { transactionNo: '3', date: '20250201', valueDate: '20250201', accountKey: '4000', debitCredit: '2', amountCents: 10000, details: 'Sale 7' },
    { transactionNo: '3', date: '20250201', valueDate: '20250201', accountKey: 'a3', debitCredit: '2', amountCents: 1700, details: 'Sale 7' },
  ]);
  // Cash: debits 1100 + 11700 = 12800, credits 2500. Sales: credits 1100 + 10000 = 11100.
  // UF3: Cash opens at its stored 500.00 plus the 9.99 posted on 31 Dec 2024 (the draft never counts).
  assert.deepEqual(result.input.accounts, [
    { accountKey: '1000', accountName: 'Cash', trialBalanceCode: '1000', trialBalanceCodeDescription: 'current', openingBalanceCents: 50999, totalDebitsCents: 12800, totalCreditsCents: 2500 },
    { accountKey: '4000', accountName: 'Sales', trialBalanceCode: '4000', trialBalanceCodeDescription: 'revenue', openingBalanceCents: 0, totalDebitsCents: 0, totalCreditsCents: 11100 },
    { accountKey: 'a3', accountName: 'VAT', trialBalanceCode: 'a3', trialBalanceCodeDescription: 'VAT', openingBalanceCents: 0, totalDebitsCents: 0, totalCreditsCents: 1700 },
    { accountKey: 'ghost', accountName: 'ghost', trialBalanceCode: 'ghost', trialBalanceCodeDescription: 'Not in the chart of accounts', totalDebitsCents: 2500, totalCreditsCents: 0 },
  ]);
  const receipt = (documentNo: string, paymentMethod: string, amountCents: number, customerName?: string) => ({
    documentType: '400', documentNo, issueDate: '20250601', customerName,
    amountAfterDiscountExclVatCents: amountCents, vatAmountCents: 0, amountInclVatCents: amountCents, lines: [],
    payments: [{ paymentMethod, amountCents, date: '20250601' }],
  });
  assert.deepEqual(result.input.documents, [
    {
      // bill (700, UF1): 117.00 incl. 17.00 tax; splits 60.01 + 40.00 = 100.01 against a net of
      // 100.00, so the lines are restated to add up to it (UF2): 60.00 (30.00 × 2) and 40.00
      documentType: '700', documentNo: 'B-7', issueDate: '20250210', customerName: 'Paper Ltd',
      amountAfterDiscountExclVatCents: 10000, vatAmountCents: 1700, amountInclVatCents: 11700,
      lines: [
        { description: 'Paper', quantity: 2, unitPriceExclVatCents: 3000, lineDiscountCents: undefined, lineTotalCents: 6000, vatRatePercent: 17 },
        { description: 'B-7', quantity: 1, unitPriceExclVatCents: 4000, lineDiscountCents: undefined, lineTotalCents: 4000, vatRatePercent: 0 },
      ],
      payments: [],
    },
    {
      // vendor credit (710) whose tax (2.50) exceeds its total (1.00): line floor 0, net −1.50
      documentType: '710', documentNo: 'VC-1', issueDate: '20250210', customerName: 'Paper Ltd',
      amountAfterDiscountExclVatCents: -150, vatAmountCents: 250, amountInclVatCents: 100,
      lines: [{ description: 'VC-1', quantity: 1, unitPriceExclVatCents: 0, vatRatePercent: undefined }],
      payments: [],
    },
    {
      // line-less invoice: 10.00 incl. 1.00 sales tax → one line of 9.00
      documentType: '305', documentNo: '0999', issueDate: '20250301', customerName: 'Beta',
      amountAfterDiscountExclVatCents: 900, vatAmountCents: 100, amountInclVatCents: 1000,
      lines: [{ description: '0999', quantity: 1, unitPriceExclVatCents: 900, vatRatePercent: undefined }],
      payments: [],
    },
    {
      // items with no recorded line amount are kept as recorded, never scaled from a guess
      documentType: '305', documentNo: '1001', issueDate: '20250301', customerName: 'Acme',
      amountAfterDiscountExclVatCents: 20000, vatAmountCents: 3400, amountInclVatCents: 23400,
      lines: [
        { description: 'Design', quantity: 2, unitPriceExclVatCents: 5000, vatRatePercent: 17 },
        { description: 'Print', quantity: 1, unitPriceExclVatCents: 10000, vatRatePercent: 17 },
      ],
      payments: [],
    },
    {
      // credit note 23.40 incl. 3.40: one line of 20.00 at 17%
      documentType: '330', documentNo: 'CN-1', issueDate: '20250305', customerName: 'Acme',
      amountAfterDiscountExclVatCents: 2000, vatAmountCents: 340, amountInclVatCents: 2340,
      lines: [{ description: 'CN-1', quantity: 1, unitPriceExclVatCents: 2000, vatRatePercent: 17 }],
      payments: [],
    },
    // UF1: every posted customer payment of 2025 in ILS is its own receipt, applied or not; the
    // two payments made to vendors (p2, p5), the draft, the 2026 one and the USD one are not
    receipt('R-p1', '1', 20500),
    receipt('R-p3', '3', 2340),
    receipt('R-p4', '4', 1000),
    receipt('R-p6', '9', 3400),
    receipt('R-p7', '1', 500),
    receipt('R-p8', '1', 50, 'Walk-in'),
  ]);
  assert.deepEqual(result.input.inventory, []);
  assert.deepEqual(result.problems, [
    'Document 1004 is in usd; the Uniform Structure file needs  ils  amounts, so it cannot be written.',
    'A posted payment on 20250601 is in USD; the Uniform Structure file needs  ils  amounts, so it cannot be written.',
  ]);
  assert.deepEqual(result.skipped, { documents: 1, receiptsWithoutNumber: 0, vendorPayments: 2 });
  assert.deepEqual(result.notes, [
    'Journal account ghost is not in the chart of accounts; the writer will report the missing B110 record.',
    '1 draft or void document(s) in 2025 are not written to the file.',
    '2 posted payment(s) to vendors in 2025 are not receipts and are not written as documents.',
    '3 inventory item(s) exist, but M100 stock records are not written by this version: opening/in/out totals are not carried by the item records and are not invented.',
  ]);
  assert.equal(result.baseCurrency, ' ils ');
  assert.equal(result.withholdingFileNo, '937000123');
});

test('D-36 il-books: quiet books carry no notes; an empty base currency means ILS', () => {
  const result = buildUniformBooksInput(books({
    business: { name: 'Quiet', addressLine: '  \nsecond line' },
    baseCurrency: '',
    transactions: [],
    invoices: [doc<Invoice>({ id: 'q1', number: 'Q1', amountCents: 100, status: 'sent', date: '2025-05-05', currency: 'ILS' })],
    bills: [],
    creditNotes: [],
    vendorCredits: [],
    payments: [payment('q', { method: 'cash', amountCents: 100, allocations: [{ documentId: 'q1', amountCents: 100 }], currency: ' ils ' })],
    inventoryItemCount: 0,
  }));
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.notes, []);
  assert.deepEqual(result.skipped, { documents: 0, receiptsWithoutNumber: 0, vendorPayments: 0 });
  assert.equal(result.input.business.taxId, '');
  assert.equal(result.input.business.street, undefined);
  assert.deepEqual(result.input.documents.map(entry => entry.payments), [[], [{ paymentMethod: '1', amountCents: 100, date: '20250601' }]]);
  assert.equal(buildUniformBooksInput(books({ business: { name: 'X' } })).input.business.street, undefined);
});

test('D-36 il-books: uniformDate8 needs a whole ISO day at the start', () => {
  assert.equal(uniformDate8('2025-03-05T23:59:59Z'), '20250305');
  assert.equal(uniformDate8('x2025-03-05'), '');
  assert.equal(uniformDate8('2025-3-05'), '');
  assert.equal(uniformDate8(''), '');
});

test('D-36 il-books: the dealer number is the first IL VAT registration with nine digits', () => {
  const profiles = (registrations: unknown[]): TaxProfiles => ({ books: { registrations } }) as unknown as TaxProfiles;
  assert.equal(ilDealerNumber(null), '');
  assert.equal(ilDealerNumber(undefined), '');
  assert.equal(ilDealerNumber({} as TaxProfiles), '');
  assert.equal(ilDealerNumber({ books: {} } as unknown as TaxProfiles), '');
  assert.equal(ilDealerNumber(profiles([
    { kind: 'withholding', number: '111111111', place: { country: 'IL' } },
    { kind: 'vat', number: '222222222', place: { country: 'US' } },
    { kind: 'vat', number: '333333333' },
    { kind: 'vat', place: { country: 'IL' } },
    { kind: 'vat', number: '44444444', place: { country: 'IL' } },
    { kind: 'vat', number: '5555555555', place: { country: 'IL' } },
    { kind: 'vat', number: 'x666666666', place: { country: 'IL' } },
    { kind: 'vat', number: '777777777x', place: { country: 'IL' } },
    { kind: 'vat', number: ' 512345678 ', place: { country: ' il ' } },
    { kind: 'vat', number: '999999999', place: { country: 'IL' } },
  ])), '512345678');
  assert.equal(ilDealerNumber(profiles([{ kind: 'vat', number: 'abcdefghi', place: { country: 'IL' } }])), '');
});

test('D-36 il-books: every counted status is exported, and lines and allocations at zero or below', () => {
  const invoices = ['pending', 'sent', 'paid', 'partially_paid', 'overdue', 'approved', 'invoiced'].map((status, i) =>
    doc<Invoice>({ id: `i-${status}`, number: `I${i}`, amountCents: 100, status, date: '2025-05-01' }));
  const bills = ['pending', 'approved', 'paid', 'partially_paid', 'overdue', 'unpaid'].map((status, i) =>
    doc<Bill>({ id: `b-${status}`, number: `B${i}`, amountCents: 100, status, date: '2025-05-01' }));
  const credits = ['open', 'applied', 'partially_applied'].map((status, i) =>
    doc<CreditNote>({ id: `c-${status}`, number: `C${i}`, amountCents: 100, status, date: '2025-05-01' }));
  const result = buildUniformBooksInput(books({
    accounts: [chart('a1', { code: '1000', name: 'Cash', type: 'asset' })],
    transactions: [tx('t', '2025-05-01', [{ id: 'z', accountId: 'a1', amountCents: 0 }, { id: 'p', accountId: 'a1', amountCents: 1 }, { id: 'n', accountId: 'a1', amountCents: -1 }])],
    invoices: [...invoices, doc<Invoice>({ id: 'i-draft', number: 'ID', amountCents: 100, status: 'draft', date: '2025-05-01' })],
    bills: [...bills, doc<Bill>({ id: 'b-split', number: 'BS', amountCents: 300, status: 'paid', date: '2025-05-02', splits: [{ amountCents: 300, quantity: -2 }] })],
    creditNotes: credits,
    vendorCredits: credits.map(c => ({ ...c, id: `v${c.id}`, number: `V${c.number}` }) as unknown as VendorCredit),
    payments: [payment('p', { method: 'card', amountCents: 40, date: '2025-05-03', allocations: [{ documentId: 'i-draft', amountCents: 0 }, { documentId: 'gone', amountCents: -5 }, { documentId: 'i-sent', amountCents: 40 }] })],
  }));
  const types = result.input.documents.map(d => `${d.documentType}:${d.documentNo}`);
  assert.deepEqual(types.filter(t => t.startsWith('305')), ['305:I0', '305:I1', '305:I2', '305:I3', '305:I4', '305:I5', '305:I6']);
  assert.deepEqual(types.filter(t => t.startsWith('700')), ['700:B0', '700:B1', '700:B2', '700:B3', '700:B4', '700:B5', '700:BS']);
  assert.deepEqual(types.filter(t => t.startsWith('330')), ['330:C0', '330:C1', '330:C2']);
  assert.deepEqual(types.filter(t => t.startsWith('710')), ['710:VC0', '710:VC1', '710:VC2']);
  assert.equal(result.skipped.documents, 1);
  // a zero line is left out; one agora each way is a debit and a credit
  assert.deepEqual(result.input.journalEntries.map(e => [e.debitCredit, e.amountCents]), [['1', 1], ['2', 1]]);
  assert.deepEqual(result.input.accounts.map(a => [a.totalDebitsCents, a.totalCreditsCents]), [[1, 1]]);
  // a split quantity below one counts as one: the whole 3.00 on one line
  assert.deepEqual(result.input.documents.find(d => d.documentNo === 'BS')?.lines.map(l => [l.quantity, l.unitPriceExclVatCents]), [[1, 300]]);
  // the card payment is its own receipt, whatever its allocations look like; the invoice carries no D120
  assert.deepEqual(result.input.documents.find(d => d.documentNo === 'I1')?.payments, []);
  assert.deepEqual(result.input.documents.find(d => d.documentNo === 'R-p')?.payments, [{ paymentMethod: '3', amountCents: 40, date: '20250503' }]);
});
