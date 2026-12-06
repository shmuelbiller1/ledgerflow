/**
 * A-32 (tracker M-13, CG-02): units of measure on items (each, pack, kg, l, m, day, hour) with
 * package counts and same-kind conversions shown on invoice, bill, and quote lines.
 *
 * Hand-worked figures across USD (2 decimals), JPY (0 decimals), and KWD (3 decimals):
 * - USD invoice line: 2 packs (12/pack = 24 each) @ $18.50 = $37.00 (3,700 cents); note "2 packs (24 each)".
 * - JPY invoice line: 5 kg @ ¥1,240 = ¥6,200 (6,200 minor units); note "5 kg · 11.023 lb" (5000 g / 453.59237 = 11.023113... → 11.023).
 * - KWD quote line: 2.5 days @ KWD 40.200 = KWD 100.500 (100,500 fils); note "2.5 days · 60 hours" (2.5 × 24 = 60).
 * - Plain 'each' item without multi-unit package shows no extra note; line amounts and quantities never change.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { lineUnitSummary } from '../lib/units';
import DocumentLineEditor, { type BillEditorLine, type InvoiceEditorLine } from '../components/common/DocumentLineEditor';
import { EstimateLinesEditor } from '../components/sales/EstimateLinesEditor';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { makeChartAccount } from './fixtures';
import type { InventoryItem } from '../types';

const items: InventoryItem[] = [
  { id: 'itm-pack', uid: 'u', workspaceId: 'component-workspace', name: 'Sparkling Water Case', sku: 'SW-12', quantityAtHand: 20, unitCostCents: 900, unitPriceCents: 1850, reorderPoint: 0, createdAt: '2026-01-01', measurementUnit: 'pack', unitsPerPackage: 12 },
  { id: 'itm-kg', uid: 'u', workspaceId: 'component-workspace', name: 'Matcha Powder', sku: 'MP-KG', quantityAtHand: 50, unitCostCents: 800, unitPriceCents: 1240, reorderPoint: 0, createdAt: '2026-01-01', measurementUnit: 'kg' },
  { id: 'itm-day', uid: 'u', workspaceId: 'component-workspace', name: 'Advisory Retainer', sku: 'ADV-DAY', itemType: 'service', quantityAtHand: 0, unitCostCents: 0, unitPriceCents: 40_200, reorderPoint: 0, createdAt: '2026-01-01', measurementUnit: 'day' },
  { id: 'itm-each', uid: 'u', workspaceId: 'component-workspace', name: 'Desk Lamp', sku: 'DL-1', quantityAtHand: 8, unitCostCents: 1500, unitPriceCents: 3200, reorderPoint: 0, createdAt: '2026-01-01', measurementUnit: 'each' },
];

const salesAccount = makeChartAccount({ id: 'acc-sales', code: '4000', name: 'Sales', type: 'revenue' });
const expenseAccount = makeChartAccount({ id: 'acc-cogs', code: '5000', name: 'Purchases', type: 'expense' });

describe('A-32 / M-13: lineUnitSummary pure conversions', () => {
  test('shows package singles, same-kind weight/volume/length/time conversions, and stays silent for plain each', () => {
    assert.equal(lineUnitSummary(2, 'pack', 12), '2 packs (24 each)');
    assert.equal(lineUnitSummary(5, 'kg'), '5 kg · 11.023 lb');
    assert.equal(lineUnitSummary(10, 'l'), '10 litres · 2.642 gallons');
    assert.equal(lineUnitSummary(3, 'm'), '3 metres · 9.843 feet');
    assert.equal(lineUnitSummary(2.5, 'day'), '2.5 days · 60 hours');
    assert.equal(lineUnitSummary(4, 'hour'), '4 hours');
    assert.equal(lineUnitSummary(2, 'קופסה Box', 24), '2 קופסה Box (48 each)');
    assert.equal(lineUnitSummary(3, 'each'), '');
    assert.equal(lineUnitSummary(1, 'each', 6), '1 each (6 each)');
    assert.equal(lineUnitSummary(0, 'kg'), '');
    assert.equal(lineUnitSummary(0.4, 'g'), '0.4 g', 'omits companion when positive quantity rounds to 0 kg');
    assert.equal(lineUnitSummary(2, 'constructor'), '2 constructor', 'ignores Object.prototype keys');
    assert.equal(lineUnitSummary(2, '__proto__'), '2 __proto__', 'ignores __proto__ without throwing');
    assert.equal(lineUnitSummary(2, undefined), '');
  });
});

describe('A-32 / M-13: invoice, bill, and quote line unit notes across USD, JPY, and KWD', () => {
  afterEach(() => cleanup());

  test('USD and JPY invoice lines show package singles and kg↔lb conversion without changing line amounts', () => {
    setComponentWorkspace('owner');
    const captured: InvoiceEditorLine[][] = [];
    function Harness({ currency, initial }: { currency: string; initial: InvoiceEditorLine[] }) {
      const [lines, setLines] = useState(initial);
      return (
        <DocumentLineEditor
          side="invoice"
          lines={lines}
          onChange={next => setLines(prev => {
            const updated = typeof next === 'function' ? next(prev) : next;
            captured.push(updated);
            return updated;
          })}
          createLine={() => ({ id: 'l-new', description: '', quantity: 1, rateCents: 0, amountCents: 0, accountId: salesAccount.id })}
          accounts={[salesAccount]}
          currency={currency}
          date="2026-12-04"
          inventoryItems={items}
        />
      );
    }

    // 1. USD: 2 packs (12 each = 24 each) @ $18.50 = $37.00 (3,700 cents), plus plain 'each' line (no clutter)
    render(
      <Harness
        currency="USD"
        initial={[
          { id: 'l1', itemId: 'itm-pack', description: 'Sparkling Water Case', quantity: 2, rateCents: 1850, amountCents: 3700, accountId: salesAccount.id },
          { id: 'l2', itemId: 'itm-each', description: 'Desk Lamp', quantity: 3, rateCents: 3200, amountCents: 9600, accountId: salesAccount.id },
        ]}
      />,
    );
    const usdNotes = screen.getAllByTestId('line-unit-note');
    assert.equal(usdNotes.length, 1, 'plain each line renders no unit note');
    assert.equal(usdNotes[0].textContent, '2 packs (24 each)');

    cleanup();

    // 2. JPY (0 decimals): 5 kg @ ¥1,240 = ¥6,200 (6,200 minor units), then change qty to 2.5 kg → ¥3,100
    render(
      <Harness
        currency="JPY"
        initial={[
          { id: 'l-jpy', itemId: 'itm-kg', description: 'Matcha Powder', quantity: 5, rateCents: 1240, amountCents: 6200, accountId: salesAccount.id },
        ]}
      />,
    );
    assert.equal(screen.getByTestId('line-unit-note').textContent, '5 kg · 11.023 lb');
    const qtyInputs = screen.getAllByRole('spinbutton');
    fireEvent.change(qtyInputs[0], { target: { value: '2.5' } });
    assert.equal(screen.getByTestId('line-unit-note').textContent, '2.5 kg · 5.512 lb');
    assert.equal(captured.at(-1)?.[0]?.quantity, 2.5, 'stored line quantity stays 2.5 kg, never converted to lb');
    assert.equal(captured.at(-1)?.[0]?.amountCents, 3100, '2.5 × ¥1,240 = ¥3,100');
  });

  test('bill stock line and KWD (3-decimal) quote line display unit conversions while keeping minor-unit amounts exact', () => {
    setComponentWorkspace('owner');
    useLedgerStore.setState({ inventory: items } as never);
    markComponentCollectionsLoaded('inventory');

    // Bill stock line: 3 packs (36 each)
    const billLines: BillEditorLine[] = [
      { id: 'b1', description: 'Restock cases', accountId: expenseAccount.id, amountCents: 2700, itemId: 'itm-pack', quantity: 3 },
    ];
    render(
      <DocumentLineEditor
        side="bill"
        lines={billLines}
        onChange={() => {}}
        createLine={() => ({ id: 'b2', description: '', accountId: expenseAccount.id, amountCents: 0 })}
        accounts={[expenseAccount]}
        currency="USD"
        date="2026-12-04"
        inventoryItems={items}
      />,
    );
    assert.equal(screen.getByTestId('line-unit-note').textContent, '3 packs (36 each)');
    cleanup();

    // KWD quote line (3 decimals): service item "Advisory Retainer" (unlinked itemId, matched by description), 2.5 days @ KWD 40.200 = KWD 100.500 (100,500 fils)
    function QuoteHarness() {
      const [lines, setLines] = useState([
        { id: 'q1', description: 'Advisory Retainer', quantity: 2.5, quantityText: '2.5', rateCents: 40_200, priceText: '40.200', amountCents: 100_500, accountId: 'acc-sales' },
      ]);
      return <EstimateLinesEditor lines={lines} onChange={setLines} currency="KWD" />;
    }
    render(<QuoteHarness />);
    assert.equal(screen.getByTestId('line-unit-note').textContent, '2.5 days · 60 hours');
    fireEvent.change(screen.getByLabelText('Quantity, line 1'), { target: { value: '4' } });
    assert.equal(screen.getByTestId('line-unit-note').textContent, '4 days · 96 hours');
    assert.match(document.body.textContent || '', /160\.800/, '4 × KWD 40.200 = KWD 160.800');
  });
});
