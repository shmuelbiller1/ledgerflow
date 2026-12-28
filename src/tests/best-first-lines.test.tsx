/**
 * KBD-2, the rest: the lines of invoices, quotes, bills and purchase orders offer what this customer or
 * vendor had before first, and a transaction's payee is guessed from its description.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import DocumentLineEditor, { type BillEditorLine, type InvoiceEditorLine } from '../components/common/DocumentLineEditor';
import { EstimateLinesEditor } from '../components/sales/EstimateLinesEditor';
import { blankEstimateLine } from '../lib/estimateLines';
import { suggestCategory, suggestPayee } from '../lib/entrySuggestions';
import { pastLines, rankItems, rankLineTexts } from '../lib/suggestionRanking';
import { useLedgerStore } from '../stores/useLedgerStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import type { ChartAccount, Transaction } from '../types';

const TODAY = '2026-12-20';
const items = [
  { id: 'i-apron', name: 'Apron', sku: 'AP', unitPriceCents: 1500, quantityAtHand: 3 },
  { id: 'i-bowl', name: 'Bowl', sku: 'BO', unitPriceCents: 900, quantityAtHand: 3 },
  { id: 'i-class', name: 'Clay class', sku: '', unitPriceCents: 4000, quantityAtHand: 0 },
  { id: 'i-mug', name: 'Mug', sku: 'MU', unitPriceCents: 700, quantityAtHand: 3 },
];
const invoice = (id: string, customerId: string, date: string, lines: Array<{ itemId?: string; description: string }>, extra = {}) =>
  ({ id, workspaceId: 'ws1', customerId, date, dueDate: date, status: 'sent', items: lines, ...extra });
const invoices = [
  invoice('1', 'c-lake', '2026-12-01', [{ itemId: 'i-mug', description: 'Mug' }]),
  // a service fills in name and price without linking the line
  invoice('2', 'c-lake', '2026-12-02', [{ description: 'Clay class' }, { itemId: 'i-mug', description: 'Mug' }]),
  ...['3', '4', '5'].map(id => invoice(id, 'c-hill', '2026-12-03', [{ itemId: 'i-bowl', description: 'Bowl' }])),
  invoice('6', 'c-lake', '2026-12-10', [{ itemId: 'i-apron', description: 'Apron' }], { status: 'draft' }),
  invoice('7', 'c-lake', '2026-12-10', [{ itemId: 'i-apron', description: 'Apron' }], { status: 'void' }),
];
const options = (listId: string) => [...document.querySelectorAll<HTMLOptionElement>(`#${listId} option`)];

describe('best first on document lines', () => {
  beforeEach(() => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ inventory: items, invoices, estimates: [], transactions: [], bills: [
      { id: 'b1', vendorId: 'v-clay', date: '2026-12-01', status: 'pending', splits: [{ description: 'Stoneware clay', amountCents: 1, accountId: 'x' }] },
      { id: 'b2', vendorId: 'v-other', date: '2026-12-02', status: 'paid', splits: [{ description: 'Kiln repair', amountCents: 1, accountId: 'x' }, { description: 'Kiln repair', amountCents: 1, accountId: 'x' }] },
      { id: 'b3', vendorId: 'v-clay', date: '2026-12-02', status: 'void', splits: [{ description: 'Entered by mistake', amountCents: 1, accountId: 'x' }] },
    ], truncatedCollections: {} } as never);
  });
  afterEach(cleanup);

  test("this customer's items first, then the most used, then by name; drafts and voided ones don't count", () => {
    const lines = pastLines(invoices, d => d.customerId, d => d.items);
    assert.deepEqual(rankItems(items, lines, 'c-lake', TODAY).items.map(i => i.id), ['i-mug', 'i-class', 'i-bowl', 'i-apron']);
    assert.deepEqual(rankItems(items, lines, 'c-lake', TODAY).ownIds, ['i-mug', 'i-class']);
    assert.deepEqual(rankItems(items, lines, 'c-new', TODAY).items.map(i => i.id), ['i-bowl', 'i-mug', 'i-class', 'i-apron']);
    assert.deepEqual(rankItems(items, lines, undefined, TODAY).ownIds, []);
  });

  test('line texts: one entry whatever the capitals, own ones first, the unused last', () => {
    const lines = [{ text: 'Glaze', partyId: 'a', date: TODAY }, { text: 'Sand', partyId: 'b', date: TODAY }, { text: 'sand ', partyId: 'b', date: TODAY }, { text: '', partyId: 'a', date: TODAY }];
    assert.deepEqual(rankLineTexts(lines, 'a', TODAY, ['Wire', 'glaze']).map(x => x.toLowerCase()), ['glaze', 'sand', 'wire']);
  });

  function InvoiceLines({ customerId, first = '' }: { customerId?: string; first?: string }) {
    const line = (description: string): InvoiceEditorLine => ({ id: crypto.randomUUID(), description, quantity: 1, rateCents: 0, amountCents: 0, accountId: '' });
    const [lines, setLines] = useState<InvoiceEditorLine[]>(() => [line(first), line('')]);
    return <DocumentLineEditor side="invoice" lines={lines} onChange={setLines} createLine={() => line('')} accounts={[]} currency="USD" date={TODAY} inventoryItems={items as never} customerId={customerId} />;
  }

  test('an invoice marks what this customer usually buys, and moves on once it is on the invoice', () => {
    const { unmount } = render(<InvoiceLines customerId="c-lake" />);
    assert.equal(options('invoice-inventory-list-0')[0].value, 'Mug');
    assert.deepEqual(options('invoice-inventory-list-0').filter(o => o.dataset.suggested).map(o => o.value), ['Mug']);
    unmount();
    render(<InvoiceLines customerId="c-lake" first="Mug" />);
    assert.deepEqual(options('invoice-inventory-list-1').filter(o => o.dataset.suggested).map(o => o.value), ['Clay class']);
  });

  test('without a customer, or for a new one, nothing is marked as suggested', () => {
    render(<InvoiceLines customerId="c-new" />);
    assert.equal(options('invoice-inventory-list-0').length, 4);
    assert.equal(options('invoice-inventory-list-0').filter(o => o.dataset.suggested).length, 0);
  });

  test('a quote offers the same order', () => {
    render(<EstimateLinesEditor lines={[blankEstimateLine()]} onChange={() => undefined} currency="USD" customerId="c-lake" />);
    assert.deepEqual(options('estimate-line-items').map(o => o.value), ['Mug', 'Clay class', 'Bowl', 'Apron']);
    assert.equal(options('estimate-line-items')[0].dataset.suggested, 'true');
  });

  test("a bill line offers this vendor's earlier texts first, never those of a voided bill", () => {
    function BillLines() {
      const [lines, setLines] = useState<BillEditorLine[]>([{ id: 'l1', amountCents: 0, accountId: '', description: '' }]);
      return <DocumentLineEditor side="bill" lines={lines} onChange={setLines} createLine={() => lines[0]} accounts={[]} currency="USD" date={TODAY} vendorId="v-clay" />;
    }
    render(<BillLines />);
    assert.deepEqual(options('bill-line-texts').map(o => o.value), ['Stoneware clay', 'Kiln repair']);
    assert.ok(screen.getAllByRole('combobox').length + screen.getAllByRole('textbox').length > 0);
    assert.equal(document.querySelector('#bill-split-desc-0')?.getAttribute('list'), 'bill-line-texts');
  });
});

describe('who an entry went to, guessed from its description', () => {
  const tx = (id: string, date: string, description: string, payee?: string, extra = {}) =>
    ({ id, date, description, payee, status: 'completed', lines: [{ accountId: 'bank', amountCents: -5 }, { accountId: 'power', amountCents: 5 }], ...extra }) as unknown as Transaction;
  const history = [
    tx('1', '2026-10-01', 'POWER BILL 1001', 'Northwind Energy'), tx('2', '2026-11-01', 'Power bill 1002', 'Northwind Energy'),
    tx('3', '2026-12-01', 'Power bill 1003', 'Someone else'), tx('4', '2026-12-02', 'Power tools', 'Tool shed'),
    ...['5', '6', '7'].map(id => tx(id, '2026-12-03', 'Power bill', 'Deleted one', { deletedAt: '2026-12-04' })),
  ];

  test('the one most often paid for the same thing; a similar first word when there is no match; else nothing', () => {
    assert.equal(suggestPayee('power bill 1004', history), 'Northwind Energy');
    assert.equal(suggestPayee('Power drill', history), 'Northwind Energy');
    assert.equal(suggestPayee('Flowers', history), null);
    assert.equal(suggestPayee('', history), null);
  });

  test('the account guess no longer counts deleted entries', () => {
    const accounts = [{ id: 'bank', name: 'Bank', type: 'asset', category: 'Bank' }, { id: 'power', name: 'Power', type: 'expense' }, { id: 'gone', name: 'Gone', type: 'expense' }] as unknown as ChartAccount[];
    const deleted = ['8', '9', '10'].map(id => tx(id, '2026-12-05', 'Power bill', undefined, { deletedAt: '2026-12-06', lines: [{ accountId: 'bank', amountCents: -5 }, { accountId: 'gone', amountCents: 5 }] }));
    assert.equal(suggestCategory('Power bill', [...history, ...deleted], accounts)?.id, 'power');
  });
});
