/**
 * #1319 ANY-10: when the tax a supplier charged is claimed back and when it is part of the cost, and that receipts,
 * asset costs and reverse charge follow the same rule.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { claimableTaxCents, purchaseTaxClaimable, type PurchaseTaxBooks } from '../lib/tax/purchaseTax';
import { buildTaxReturn, taxByRate, type TaxableDocument } from '../lib/taxReturnDocs';
import { mapReceiptToCoordinates, type ParsedReceiptData } from '../lib/receiptIngestion';
import { assetCandidates } from '../areas/assets/domain/assetFromBill';
import type { Bill, ChartAccount } from '../types';

const us = { place: { country: 'US', state: 'OH' } };
const vatAbroad = { kind: 'vat', number: 'IE1', place: { country: 'IE' }, validFrom: '2026-07-01' };

describe('whether purchase tax is claimed back', () => {
  const cases: Array<[string, PurchaseTaxBooks | null, Parameters<typeof purchaseTaxClaimable>[1], boolean]> = [
    ['books in the United States', { taxProfiles: { books: us } }, {}, false],
    ['only a state sales tax permit says where', { taxProfiles: { books: { registrations: [{ kind: 'sales_tax', number: '1', place: { country: 'US', state: 'OH' } }] } } }, {}, false],
    ['no tax profile, dollars and a United States clock', { currency: 'USD', timezone: 'America/Detroit' }, {}, false],
    ['no tax profile, dollars elsewhere', { currency: 'USD', timezone: 'America/Panama' }, {}, true],
    ['no tax profile, another currency on a United States clock', { currency: 'EUR', timezone: 'America/New_York' }, {}, true],
    ['nothing known', null, {}, true],
    ['Canada', { currency: 'CAD', timezone: 'America/Toronto', taxProfiles: { books: { place: { country: 'CA' } } } }, {}, true],
    ['a branch abroad', { taxProfiles: { books: us, labels: { 'world:dublin': { place: { country: 'IE' } } } } }, { splits: [{ dimensions: { world: 'dublin' } }] }, true],
    ['a branch in the United States', { taxProfiles: { books: { place: { country: 'IE' } }, labels: { 'world:ohio': us } } }, { splits: [{ dimensions: { world: 'ohio' } }] }, false],
    ['also registered for VAT abroad', { taxProfiles: { books: { ...us, registrations: [vatAbroad] } } }, { date: '2026-08-01' }, true],
    ['before that registration', { taxProfiles: { books: { ...us, registrations: [vatAbroad] } } }, { date: '2026-06-30' }, false],
    ['registered abroad, but the bill says sales tax', { taxProfiles: { books: { ...us, registrations: [vatAbroad] } } }, { date: '2026-08-01', taxBreakdown: [{ name: 'Ohio', rate: 5.75, level: 'state' }] }, false],
  ];
  for (const [what, books, doc, expected] of cases) test(what, () => assert.equal(purchaseTaxClaimable(books, doc), expected));

  test('the amount is the bill\'s own tax or nothing', () => {
    const bill = { amountCents: 5_400, taxAmountCents: 400, taxVersion: 2 as const };
    assert.equal(claimableTaxCents({ taxProfiles: { books: { place: { country: 'IE' } } } }, bill), 400);
    assert.equal(claimableTaxCents({ taxProfiles: { books: us } }, bill), 0);
  });
});

describe('what follows from it', () => {
  const claimable = () => false;
  const period = { startDate: '2026-10-01', endDate: '2026-10-31', baseCurrency: 'USD' };
  const box = (boxes: Array<{ key: string; cents: number }>, key: string) => boxes.find(b => b.key === key)?.cents;

  test('tax the buyer owes itself is still owed, and not taken off again', () => {
    const bill = { id: 'b', status: 'pending', date: '2026-10-05', currency: 'USD', amountCents: 10_000, taxAmountCents: 0, taxVersion: 2, taxTreatment: 'reverse_charge', selfAssessedTaxCents: 600 } as unknown as TaxableDocument;
    const mine = buildTaxReturn({ invoices: [], bills: [bill], claimable, ...period }).boxes;
    assert.deepEqual(['2', '4', '5'].map(key => box(mine, key)), [600, 0, 600]);
    const vat = buildTaxReturn({ invoices: [], bills: [bill], claimable: () => true, ...period }).boxes;
    assert.deepEqual(['2', '4', '5'].map(key => box(vat, key)), [600, 600, 0]);
  });

  test('the table by rate counts purchase tax even when it stays in the cost, and only claimable tax lowers the return', () => {
    const bill = { id: 'b', status: 'pending', date: '2026-10-05', currency: 'USD', amountCents: 5_400, taxAmountCents: 400, taxVersion: 2 } as unknown as TaxableDocument;
    const usRows = taxByRate({ invoices: [], bills: [bill], claimable, ...period });
    assert.deepEqual(usRows.map(r => [r.purchasesTaxCents, r.purchasesTaxInCostCents, r.netTaxCents]), [[400, 400, 0]]);
    assert.equal(taxByRate({ invoices: [], bills: [bill], claimable: () => true, ...period })[0].purchasesTaxCents, 400);
  });

  const chart = [
    { id: 'cash', name: 'Bank', type: 'asset', category: 'Cash' }, { id: 'paper', name: 'Office Supplies', type: 'expense' },
    { id: 'food', name: 'Staff Meals', type: 'expense' }, { id: 'tax', name: 'Sales Tax Payable', type: 'liability' },
    { id: 'gear', name: 'Equipment', type: 'asset' },
  ] as unknown as ChartAccount[];

  test('a receipt\'s tax goes where most of the receipt goes', () => {
    const receipt = { vendorName: 'Corner Store', totalAmountCents: 5_400, taxAmountCents: 400, lineItems: [
      { description: 'Sandwich', amountCents: 1_000, category: 'Staff Meals' }, { description: 'Paper', amountCents: 4_000, category: 'Office Supplies' },
    ] } as unknown as ParsedReceiptData;
    const taxLine = (isCost: boolean) => mapReceiptToCoordinates(receipt, chart, undefined, undefined, isCost).find(line => line.tags?.includes('tax'));
    assert.deepEqual([taxLine(true)?.accountId, taxLine(true)?.amountCents], ['paper', 400]);
    assert.equal(taxLine(false)?.accountId, 'tax');
    // CE-01: an asset for claimable tax takes it, also when the person said what kind of asset it is; a loan named after tax does not
    const own = (subtype?: string) => mapReceiptToCoordinates(receipt, [...chart.filter(a => a.id !== 'tax'), { id: 'loan', name: 'Tax loan', type: 'liability', subtype: 'loan' }, { id: 'input', name: 'Input Tax', type: 'asset', subtype }] as unknown as ChartAccount[]).find(line => line.tags?.includes('tax'))?.accountId;
    assert.deepEqual([own(), own('other_asset'), own('prepaid')], ['input', 'input', 'input']);
  });

  test('a machine bought in the United States cost what was paid, tax included', () => {
    const bill = { id: 'b', status: 'pending', date: '2026-10-05', currency: 'USD', amountCents: 108_000, taxAmountCents: 8_000, taxVersion: 2, splits: [{ accountId: 'gear', amountCents: 100_000, description: 'Oven' }] } as unknown as Bill;
    assert.equal(assetCandidates([bill], chart, [], 'USD', { taxProfiles: { books: us } })[0].costCents, 108_000);
    assert.equal(assetCandidates([bill], chart, [], 'EUR', { taxProfiles: { books: { place: { country: 'IE' } } } })[0].costCents, 100_000);
  });
});
