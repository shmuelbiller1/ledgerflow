import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { computeJournalSheet, computeSalesByItem, NO_ITEM_KEY } from '../server/reports/itemReports';
import { makeChartAccount, makeInvoice, makeTransaction } from './fixtures';
import type { Invoice, Transaction } from '../types';

const accounts = [
  makeChartAccount({ id: 'cash', name: 'Checking', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'ar', name: 'Accounts Receivable', type: 'asset', category: 'Receivables' }),
  makeChartAccount({ id: 'inv', name: 'Inventory', type: 'asset', category: 'Inventory' }),
  makeChartAccount({ id: 'sales', name: 'Sales', type: 'revenue', category: 'Revenue' }),
  makeChartAccount({ id: 'cogs', name: 'Cost of Goods Sold', type: 'expense', category: 'COGS' }),
  makeChartAccount({ id: 'rent', name: 'Rent', type: 'expense', category: 'Rent' }),
];
const items = [
  { id: 'item-w', name: 'Widget', sku: 'W-1', unitCostCents: 400 },
  { id: 'item-g', name: 'Gadget', sku: 'G-1', unitCostCents: 300 },
];
type Line = NonNullable<Invoice['items']>[number];
const line = (over: Partial<Line> & Pick<Line, 'id'>): Line => ({
  description: '', quantity: 1, rateCents: 0, amountCents: 0, accountId: 'sales', ...over,
});

const invoices: Invoice[] = [
  makeInvoice({ id: 'A', date: '2026-03-10', status: 'sent', items: [
    line({ id: 'a1', itemId: 'item-w', description: 'Widget', quantity: 3, rateCents: 1250, amountCents: 3750, unitCostCents: 400 }),
    line({ id: 'a2', description: 'Consulting', quantity: 2, rateCents: 5000, amountCents: 10000 }),
  ] }),
  // EUR invoice at 1.1: sales are converted to the base currency.
  makeInvoice({ id: 'B', date: '2026-04-05', status: 'paid', exchangeRate: 1.1, items: [
    line({ id: 'b1', itemId: 'item-g', description: 'Gadget', quantity: 2, rateCents: 1000, amountCents: 2000, unitCostCents: 300 }),
    line({ id: 'b2', itemId: 'item-w', description: 'Widget', quantity: 1, rateCents: 1300, amountCents: 1300, unitCostCents: 400 }),
    line({ id: 'b3', itemId: 'item-g', description: 'Gadget sample', quantity: 0, rateCents: 1000, amountCents: 0 }),
  ] }),
  makeInvoice({ id: 'D', date: '2026-05-01', status: 'draft', items: [
    line({ id: 'd1', itemId: 'item-w', quantity: 100, amountCents: 125000 }),
  ] }),
  makeInvoice({ id: 'V', date: '2026-05-02', status: 'void', items: [
    line({ id: 'v1', itemId: 'item-g', quantity: 50, amountCents: 50000 }),
  ] }),
  makeInvoice({ id: 'OLD', date: '2025-12-31', status: 'paid', items: [
    line({ id: 'o1', itemId: 'item-w', quantity: 7, amountCents: 8750 }),
  ] }),
];

const cogsTx = (id: string, invoiceId: string, lineId: string, cents: number, extra: Partial<Transaction> = {}): Transaction =>
  makeTransaction({
    id, date: '2026-04-05', type: 'journal', status: 'approved', totalAmountCents: cents,
    metadata: { cogsForInvoiceId: invoiceId, cogsForLineId: lineId },
    lines: [{ accountId: 'cogs', amountCents: cents }, { accountId: 'inv', amountCents: -cents }],
    ...extra,
  });

const transactions: Transaction[] = [
  cogsTx('c-a1', 'A', 'a1', 1200),
  cogsTx('c-b2', 'B', 'b2', 410),
  // Posted then reversed: neither counts.
  cogsTx('c-b1-old', 'B', 'b1', 999),
  makeTransaction({ id: 'c-b1-rev', type: 'reversal', status: 'approved', metadata: { reversesTxId: 'c-b1-old' },
    lines: [{ accountId: 'cogs', amountCents: -999 }, { accountId: 'inv', amountCents: 999 }] }),
  // Cost posted for the draft invoice: the invoice is ignored, so is this.
  cogsTx('c-d1', 'D', 'd1', 40000),
];

describe('Sales by Item', () => {
  const report = computeSalesByItem({ baseCurrency: 'USD', invoices, items, transactions, accounts, startDate: '2026-01-01', endDate: '2026-12-31' });
  const row = (key: string) => report.rows.find(r => r.key === key)!;

  test('rows: items by sales, "No item" last', () => {
    assert.deepEqual(report.rows.map(r => r.key), ['item-w', 'item-g', NO_ITEM_KEY]);
  });

  test('widget: posted cost of goods sold, EUR sale converted', () => {
    const w = row('item-w');
    assert.equal(w.name, 'Widget');
    assert.equal(w.sku, 'W-1');
    assert.equal(w.quantity, 4);          // 3 + 1 (draft 100 and the 2025 sale left out)
    assert.equal(w.salesCents, 5180);     // 3750 + 1300 × 1.1
    assert.equal(w.costCents, 1610);      // 1200 + 410, as posted
    assert.equal(w.marginCents, 3570);
    assert.equal(w.costIsEstimate, false);
    assert.ok(Math.abs((w.marginPct ?? 0) - 68.9189) < 0.001);
  });

  test('gadget: no cost posted (the reversed one does not count), so it is estimated', () => {
    const g = row('item-g');
    assert.equal(g.quantity, 2);          // 2 + 0: a zero quantity stays zero
    assert.equal(g.salesCents, 2200);     // 2000 × 1.1
    assert.equal(g.costCents, 600);       // 2 × 300, estimated
    assert.equal(g.marginCents, 1600);
    assert.equal(g.costIsEstimate, true);
  });

  test('lines without an item are one "No item" row with no cost', () => {
    const n = row(NO_ITEM_KEY);
    assert.equal(n.name, 'No item');
    assert.equal(n.quantity, 2);
    assert.equal(n.salesCents, 10000);
    assert.equal(n.costCents, 0);
    assert.equal(n.marginPct, 100);
  });

  test('totals add up the rows', () => {
    assert.equal(report.totals.quantity, 8);
    assert.equal(report.totals.salesCents, 17380);
    assert.equal(report.totals.costCents, 2210);
    assert.equal(report.totals.marginCents, 15170);
    assert.equal(report.totals.costIsEstimate, true);
    assert.ok(Math.abs((report.totals.marginPct ?? 0) - 87.2842) < 0.001);
  });

  test('no range includes every issued invoice', () => {
    const all = computeSalesByItem({ baseCurrency: 'USD', invoices, items, transactions, accounts });
    assert.equal(all.rows.find(r => r.key === 'item-w')?.quantity, 11);
  });
});

describe('Journal Sheet', () => {
  const txs: Transaction[] = [
    makeTransaction({ id: 't1', date: '2026-02-01', description: 'Cash sale', lines: [
      { id: 'l1', accountId: 'cash', amountCents: 5000 }, { id: 'l2', accountId: 'sales', amountCents: -5000 },
    ] }),
    makeTransaction({ id: 't2', date: '2026-01-15T10:00:00.000Z', description: 'Rent (typo)', lines: [
      { accountId: 'rent', amountCents: 1000 }, { accountId: 'cash', amountCents: -900 },
    ] }),
    makeTransaction({ id: 't3', date: '2026-01-20', status: 'draft', lines: [
      { accountId: 'rent', amountCents: 777 }, { accountId: 'cash', amountCents: -777 },
    ] }),
    makeTransaction({ id: 't4', date: '2026-03-01', description: 'EUR invoice', currency: 'EUR', exchangeRate: 1.1, lines: [
      { accountId: 'ar', amountCents: 1000 }, { accountId: 'gone', accountName: 'Old account', amountCents: -1000 },
    ] }),
    makeTransaction({ id: 't5', date: '2026-03-02', status: 'void', lines: [{ accountId: 'rent', amountCents: 5 }] }),
    makeTransaction({ id: 't6', date: '2025-12-31', lines: [{ accountId: 'rent', amountCents: 5 }] }),
  ];
  // dollar books with a euro entry (pinned, as the figures below are dollars); the server passes the books' currency
  const sheet = computeJournalSheet(txs, accounts, '2026-01-01', '2026-12-31', 'USD');

  test('only posted transactions in the range, oldest first', () => {
    assert.deepEqual(sheet.entries.map(e => e.id), ['t2', 't1', 't4']);
  });

  test('debits and credits in the base currency, with account names', () => {
    const eur = sheet.entries.find(e => e.id === 't4')!;
    assert.deepEqual(eur.lines.map(l => [l.accountName, l.debitCents, l.creditCents]),
      [['Accounts Receivable', 1100, 0], ['Old account', 0, 1100]]);
    assert.equal(eur.isBalanced, true);
    assert.equal(sheet.entries.find(e => e.id === 't1')?.lines[0].key, 'l1');
  });

  test('totals and the unbalanced list', () => {
    assert.deepEqual(sheet.totals, { debitCents: 7100, creditCents: 7000 });
    assert.deepEqual(sheet.unbalanced.map(e => [e.id, e.imbalanceCents]), [['t2', 100]]);
  });
});

describe('Inventory Valuation (J-09)', () => {
  const item = (id: string, quantityAtHand: number, unitCostCents: number, extra: Record<string, unknown> = {}) =>
    ({ id, name: id, sku: `SKU-${id}`, unitCostCents, quantityAtHand, reorderPoint: 0, category: 'Parts', ...extra });

  test('stock at cost per item, share of the total, and the difference with the Inventory account', async () => {
    const { computeInventoryValuation } = await import('../server/reports/itemReports');
    const accounts = [
      makeChartAccount({ id: 'inv', name: 'Inventory', type: 'asset', category: 'Inventory', openingBalanceCents: 5000 }),
      makeChartAccount({ id: 'bank', name: 'Bank', type: 'asset', category: 'Cash' }),
      makeChartAccount({ id: 'cogs', name: 'Cost of Goods Sold', type: 'cost_of_goods', category: 'COGS' }),
    ];
    const tx = (id: string, date: string, invCents: number, extra: Record<string, unknown> = {}) => makeTransaction({
      id, date, lines: [{ accountId: 'inv', amountCents: invCents }, { accountId: invCents > 0 ? 'bank' : 'cogs', amountCents: -invCents }], ...extra,
    });
    const transactions = [
      tx('buy', '2026-02-01', 40000),
      tx('sale-cost', '2026-03-01', -12000),
      tx('eur', '2026-03-05', 1000, { currency: 'EUR', exchangeRate: 1.2 }), // 12.00 in the books
      tx('draft', '2026-03-06', 99900, { status: 'draft' }),
      tx('later', '2026-05-01', 7000),
    ];
    const report = computeInventoryValuation(
      [item('bolts', 100, 150), item('nuts', 2.5, 1000, { reorderPoint: 5 }), item('gone', -3, 500)],
      accounts, transactions, '2026-03-31', undefined, 'USD');
    assert.deepEqual(report.rows.map(r => [r.itemId, r.valueCents, r.sharePct, r.belowReorder]), [
      ['bolts', 15000, 85.7, false],   // 100 × 1.50
      ['nuts', 2500, 14.3, true],      // 2.5 × 10.00, at or below its reorder point
      ['gone', 0, 0, false],           // negative stock is listed but has no value
    ]);
    assert.equal(report.totalValueCents, 17500);
    assert.equal(report.ledgerValueCents, 5000 + 40000 - 12000 + 1200); // opening + posted to the date
    assert.equal(report.differenceCents, 17500 - 34200);
    assert.equal(report.negativeStockItems, 1);
  });
});

describe('OPEN-071: computeSalesByItem subtracts issued credit notes and returned COGS (USD & JPY)', () => {
  test('subtracts returned goods, proportional price credits, tax-inclusive credits, and standalone credits; ignores drafts/voids', () => {
    const usdInvoices: Invoice[] = [
      makeInvoice({
        id: 'inv-1', date: '2026-03-01', status: 'sent', currency: 'USD',
        items: [
          line({ id: 'l1', itemId: 'item-w', quantity: 2, rateCents: 1000, amountCents: 2000 }),
          line({ id: 'l2', itemId: 'item-g', quantity: 1, rateCents: 1000, amountCents: 1000 }),
        ],
      }),
    ];
    const txs: Transaction[] = [
      makeTransaction({
        id: 'cogs-1', date: '2026-03-01',
        metadata: { type: 'invoice-cogs-auto', cogsForInvoiceId: 'inv-1', cogsForLineId: 'l1' },
        lines: [{ accountId: 'cogs', amountCents: 800 }, { accountId: 'inv', amountCents: -800 }],
      }),
      makeTransaction({
        id: 'cogs-2', date: '2026-03-01',
        metadata: { type: 'invoice-cogs-auto', cogsForInvoiceId: 'inv-1', cogsForLineId: 'l2' },
        lines: [{ accountId: 'cogs', amountCents: 500 }, { accountId: 'inv', amountCents: -500 }],
      }),
      // Returned goods COGS reversal for cn-ret / l1 (DR Inventory 400, CR COGS 400)
      makeTransaction({
        id: 'ret-1', date: '2026-03-10',
        metadata: { type: 'credit-return-auto', creditNoteId: 'cn-ret', invoiceId: 'inv-1', returnForLineId: 'l1' },
        lines: [{ accountId: 'inv', amountCents: 400 }, { accountId: 'cogs', amountCents: -400 }],
      }),
    ];
    const creditNotes = [
      // Returned 1 Widget: net 1000 (taxVersion 2, 1000 + 100 tax = 1100 gross)
      { id: 'cn-ret', uid: 'u', workspaceId: 'w', customerId: 'c1', invoiceId: 'inv-1', amountCents: 1100, taxAmountCents: 100, taxVersion: 2, remainingCents: 1100, date: '2026-03-10', status: 'open' as const, currency: 'USD', createdAt: '2026-03-10', returnedGoods: [{ invoiceLineId: 'l1', itemId: 'item-w', quantity: 1 }] },
      // Price concession on inv-1: 300 net split 2:1 -> -200 Widget, -100 Gadget
      { id: 'cn-price', uid: 'u', workspaceId: 'w', customerId: 'c1', invoiceId: 'inv-1', amountCents: 300, taxVersion: 2, taxAmountCents: 0, remainingCents: 0, date: '2026-03-12', status: 'applied' as const, currency: 'USD', createdAt: '2026-03-12' },
      // Standalone credit note: -500 under NO_ITEM_KEY
      { id: 'cn-free', uid: 'u', workspaceId: 'w', customerId: 'c1', amountCents: 500, remainingCents: 500, date: '2026-03-15', status: 'partially_applied' as const, currency: 'USD', createdAt: '2026-03-15' },
      // Ignored: draft & void
      { id: 'cn-draft', uid: 'u', workspaceId: 'w', customerId: 'c1', amountCents: 9999, remainingCents: 9999, date: '2026-03-15', status: 'draft' as const, currency: 'USD', createdAt: '2026-03-15' },
      { id: 'cn-void', uid: 'u', workspaceId: 'w', customerId: 'c1', amountCents: 9999, remainingCents: 0, date: '2026-03-15', status: 'void' as const, currency: 'USD', createdAt: '2026-03-15' },
    ];
    const report = computeSalesByItem({ invoices: usdInvoices, creditNotes, items, transactions: txs, accounts, baseCurrency: 'USD', startDate: '2026-03-01', endDate: '2026-03-31' });
    const byKey = new Map(report.rows.map(r => [r.key, r]));
    assert.deepEqual([byKey.get('item-g')!.quantity, byKey.get('item-g')!.salesCents, byKey.get('item-g')!.costCents, byKey.get('item-g')!.marginCents], [1, 900, 500, 400]);
    assert.deepEqual([byKey.get('item-w')!.quantity, byKey.get('item-w')!.salesCents, byKey.get('item-w')!.costCents, byKey.get('item-w')!.marginCents], [1, 800, 400, 400]);
    assert.deepEqual([byKey.get(NO_ITEM_KEY)!.quantity, byKey.get(NO_ITEM_KEY)!.salesCents], [0, -500]);
    assert.deepEqual([report.totals.quantity, report.totals.salesCents, report.totals.costCents, report.totals.marginCents], [2, 1200, 900, 300]);
  });

  test('converts foreign JPY credit note (0 decimals) to USD books accurately', () => {
    const report = computeSalesByItem({
      invoices: [makeInvoice({ id: 'inv-usd', date: '2026-03-01', status: 'sent', currency: 'USD', items: [line({ id: 'l1', itemId: 'item-w', quantity: 1, rateCents: 2000, amountCents: 2000 })] })],
      creditNotes: [{ id: 'cn-jpy', uid: 'u', workspaceId: 'w', customerId: 'c1', invoiceId: 'inv-usd', amountCents: 1100, taxAmountCents: 100, taxVersion: 2, remainingCents: 1100, date: '2026-03-05', status: 'open', currency: 'JPY', exchangeRate: 0.007, createdAt: '2026-03-05' }],
      items, transactions: [], accounts, baseCurrency: 'USD', startDate: '2026-03-01', endDate: '2026-03-31',
    });
    // Net 1000 JPY * 0.007 USD/JPY = $7.00 = 700 cents; 2000 - 700 = 1300 cents
    assert.equal(report.totals.salesCents, 1300);
  });

  test('subtracts aggregated returned COGS only once when a credit note repeats the same invoice line', () => {
    const inv = makeInvoice({
      id: 'inv-dup', date: '2026-03-01', status: 'sent', currency: 'USD',
      items: [line({ id: 'l1', itemId: 'item-w', quantity: 2, rateCents: 1000, amountCents: 2000 })],
    });
    const txs: Transaction[] = [
      makeTransaction({
        id: 'cogs-dup', date: '2026-03-01',
        metadata: { type: 'invoice-cogs-auto', cogsForInvoiceId: 'inv-dup', cogsForLineId: 'l1' },
        lines: [{ accountId: 'cogs', amountCents: 800 }, { accountId: 'inv', amountCents: -800 }],
      }),
      makeTransaction({
        id: 'ret-dup-1', date: '2026-03-10',
        metadata: { type: 'credit-return-auto', creditNoteId: 'cn-dup', invoiceId: 'inv-dup', returnForLineId: 'l1' },
        lines: [{ accountId: 'inv', amountCents: 400 }, { accountId: 'cogs', amountCents: -400 }],
      }),
      makeTransaction({
        id: 'ret-dup-2', date: '2026-03-10',
        metadata: { type: 'credit-return-auto', creditNoteId: 'cn-dup', invoiceId: 'inv-dup', returnForLineId: 'l1' },
        lines: [{ accountId: 'inv', amountCents: 400 }, { accountId: 'cogs', amountCents: -400 }],
      }),
    ];
    const cn = {
      id: 'cn-dup', uid: 'u', workspaceId: 'w', customerId: 'c1', invoiceId: 'inv-dup',
      amountCents: 2000, taxAmountCents: 0, taxVersion: 2, remainingCents: 2000,
      date: '2026-03-10', status: 'open' as const, currency: 'USD', createdAt: '2026-03-10',
      returnedGoods: [
        { invoiceLineId: 'l1', itemId: 'item-w', quantity: 1 },
        { invoiceLineId: 'l1', itemId: 'item-w', quantity: 1 },
      ],
    };
    const report = computeSalesByItem({ invoices: [inv], creditNotes: [cn], items, transactions: txs, accounts, baseCurrency: 'USD', startDate: '2026-03-01', endDate: '2026-03-31' });
    const widget = report.rows.find(r => r.key === 'item-w')!;
    assert.deepEqual([widget.quantity, widget.salesCents, widget.costCents, widget.marginCents], [0, 0, 0, 0]);
  });

  test('includes live repost-cogs-adjust corrections for returned COGS and ignores reversed ones', () => {
    const txs: Transaction[] = [
      makeTransaction({
        id: 'ret-orig', date: '2026-03-10',
        metadata: { type: 'credit-return-auto', creditNoteId: 'cn-ret-corr', invoiceId: 'inv-feb', returnForLineId: 'l1' },
        lines: [{ accountId: 'inv', amountCents: 400 }, { accountId: 'cogs', amountCents: -400 }],
      }),
      makeTransaction({
        id: 'repost-live', date: '2026-03-12',
        metadata: { type: 'repost-cogs-adjust', correctsTxId: 'ret-orig', correctsKind: 'return', creditNoteId: 'cn-ret-corr' },
        lines: [{ accountId: 'inv', amountCents: 100 }, { accountId: 'cogs', amountCents: -100 }],
      }),
      makeTransaction({
        id: 'repost-rev-target', date: '2026-03-13',
        metadata: { type: 'repost-cogs-adjust', correctsTxId: 'ret-orig', correctsKind: 'return', creditNoteId: 'cn-ret-corr' },
        lines: [{ accountId: 'inv', amountCents: 250 }, { accountId: 'cogs', amountCents: -250 }],
      }),
      makeTransaction({
        id: 'repost-rev', date: '2026-03-14',
        metadata: { reversesTxId: 'repost-rev-target' },
        lines: [{ accountId: 'inv', amountCents: -250 }, { accountId: 'cogs', amountCents: 250 }],
      }),
    ];
    const cn = {
      id: 'cn-ret-corr', uid: 'u', workspaceId: 'w', customerId: 'c1', invoiceId: 'inv-feb',
      amountCents: 1000, taxAmountCents: 0, taxVersion: 2, remainingCents: 1000,
      date: '2026-03-10', status: 'open' as const, currency: 'USD', createdAt: '2026-03-10',
      returnedGoods: [{ invoiceLineId: 'l1', itemId: 'item-w', quantity: 1 }],
    };
    const report = computeSalesByItem({ invoices: [], creditNotes: [cn], items, transactions: txs, accounts, baseCurrency: 'USD', startDate: '2026-03-01', endDate: '2026-03-31' });
    const widget = report.rows.find(r => r.key === 'item-w')!;
    assert.deepEqual([widget.quantity, widget.salesCents, widget.costCents, widget.marginCents], [-1, -1000, -500, -500]);
  });
});
