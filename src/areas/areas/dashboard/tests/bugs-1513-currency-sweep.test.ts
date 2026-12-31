/**
 * #1513 LB-13/LB-14: amounts typed, imported or worded in yen and dinar books use that currency's decimals.
 * Worked figures: "1500" is 1,500 minor units in JPY, 150,000 in USD; "1.234" is 1,234 fils in KWD.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMoneyCents as priceCents, readPriceListCsv } from '../lib/priceListImport';
import { parseMoneyCents as recordCents, prepareImport } from '../lib/recordImport';
import { approvalLimitUnits, parseApprovalLimit } from '../lib/invoiceApproval';
import { evaluateRuleCondition } from '../lib/rulesEngine';
import { quoteChangeList } from '../lib/quoteVersions';
import { money } from '../areas/stock/commands/inventoryStock';
import { deletionSentence } from '../server/services/deletionRecord';
import type { AutoRule, Transaction } from '../types';

test('a price list reads each price in its own currency', () => {
  assert.deepEqual([priceCents('1500', 'JPY'), priceCents('1.234', 'KWD'), priceCents('12,50', 'USD'), priceCents('12.5', 'JPY')], [1500, 1234, 1250, null]);
  const items = [{ id: 'i1', sku: 'A' }];
  assert.equal(readPriceListCsv('item,list,price\nA,Trade,1500', items, 'JPY').rows[0].priceCents, 1500);
  assert.equal(readPriceListCsv('item,list,price,currency\nA,Trade,2.5,KWD', items, 'JPY').rows[0].priceCents, 2500);
});

test('imported item prices and costs use the books currency', () => {
  assert.deepEqual([recordCents('1,500', 'JPY'), recordCents('1.2345', 'KWD'), recordCents('12.345', 'USD'), recordCents('12.50')], [1500, 1235, 1235, 1250]);
  const { records } = prepareImport('items', [{ name: 'Widget', unitPriceCents: '1500', unitCostCents: '900' }], 2, 'JPY');
  assert.deepEqual([records[0].data.unitPriceCents, records[0].data.unitCostCents], [1500, 900]);
});

test('an approval limit and a rule limit typed as 1000 mean one thousand in yen books', () => {
  assert.equal(parseApprovalLimit('1,000', 'JPY'), 1000);
  assert.equal(parseApprovalLimit('1000', 'KWD'), 1_000_000);
  assert.equal(approvalLimitUnits(1000, 'JPY'), '1000');
  const rule = { id: 'r', isActive: true, condition: { amountThreshold: 1000 }, action: {} } as unknown as AutoRule;
  const entry = (totalAmountCents: number) => ({ id: 't', description: 'x', date: '2026-01-05', totalAmountCents, lines: [] }) as unknown as Transaction;
  assert.equal(evaluateRuleCondition(rule, entry(1000), 'JPY'), true);
  assert.equal(evaluateRuleCondition(rule, entry(999), 'JPY'), false);
  assert.equal(evaluateRuleCondition(rule, entry(999_999), 'KWD'), false);
  const exact = { ...rule, condition: { exactAmount: 1 } } as AutoRule;
  assert.deepEqual([1000, 1008].map(fils => evaluateRuleCondition(exact, entry(fils), 'KWD')), [true, false]);
});

test('worded amounts keep the currency decimals', () => {
  assert.equal(money(1500, 'JPY'), '1,500');
  assert.equal(money(1_234_567, 'KWD'), '1,234.567');
  assert.match(deletionSentence('invoices', 'i1', { number: 'INV-1', amountCents: 1500 }, 'JPY'), /1500\)/);
  const [change] = quoteChangeList(null, { amountCents: 1500, status: 'draft', lines: [] }, 'JPY');
  assert.equal(change.detail, 'first version: 1500');
});
