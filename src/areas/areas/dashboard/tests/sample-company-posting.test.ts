/**
 * The sample company's documents, each put through the app's own posting code: the entry the engine would write must
 * move the same amounts on the same accounts as the entry the sample carries. Stock costing is posted separately by
 * the app, so the sample's cost-of-goods and stock legs are left out of the comparison of a sale.
 */
import './helpers/dom';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { buildSampleBusinessYear } from '../lib/sampleBusinessYear';
import { postInvoiceLedger } from '../services/ledgerPost/invoicePosting';
import { postBillLedger } from '../services/ledgerPost/billPosting';
import { postCreditNoteLedger, postVendorCreditLedger } from '../services/ledgerPost/creditPosting';
import type { LedgerPostContext } from '../services/ledgerPost/postingKit';
import { getSupabase } from '../lib/db/client';
import { findPostingMismatches } from '../lib/postingCheck';
import { findTaxDifferences } from '../areas/tax/domain/taxRecompute';
import { documentTotals, taxCodeFromRate } from '../areas/tax/domain/taxCodes';

after(async () => { getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

type Line = { accountId: string; amountCents: number };
const byAccount = (lines: Line[], skip: Set<string> = new Set()) => {
  const out: Record<string, number> = {};
  for (const l of lines) if (!skip.has(l.accountId)) out[l.accountId] = (out[l.accountId] || 0) + l.amountCents;
  for (const key of Object.keys(out)) if (out[key] === 0) delete out[key];
  return out;
};

test('every sample invoice, bill and credit posts the same amounts through the engine', async () => {
  const sample = buildSampleBusinessYear({ year: 2026 });
  // the engine's entries are collected, not sent (L-94)
  const capture: NonNullable<LedgerPostContext['capture']> = [];
  const context: LedgerPostContext = {
    accounts: sample.accounts, lockDate: null, transactions: [], inventory: [], uid: 'owner-sample',
    workspaces: [sample.workspace], capture,
  };
  const ws = sample.workspace.id;
  const carried = (key: 'invoiceId' | 'billId' | 'creditNoteId' | 'vendorCreditId', id: string) => {
    if (key === 'invoiceId') return sample.transactions.find(t => t.id === (sample.invoices.find(i => i.id === id) as { ledgerTransactionId?: string }).ledgerTransactionId)!;
    if (key === 'billId') return sample.transactions.find(t => t.id === (sample.bills.find(b => b.id === id) as { ledgerTransactionId?: string }).ledgerTransactionId)!;
    return sample.transactions.find(t => t.metadata?.[key] === id)!;
  };
  const cases = [
    ...sample.invoices.map(d => ({ key: 'invoiceId' as const, d, post: () => postInvoiceLedger(d.id, d, ws, 'owner-sample', undefined, context), skip: new Set(['acc-cogs', 'acc-inventory']) })),
    ...sample.bills.map(d => ({ key: 'billId' as const, d, post: () => postBillLedger(d.id, { ...d, status: 'approved' }, ws, 'owner-sample', undefined, context), skip: new Set<string>() })),
    ...sample.creditNotes.map(d => ({ key: 'creditNoteId' as const, d, post: () => postCreditNoteLedger(d.id, { ...d, status: 'open' }, ws, 'owner-sample', undefined, context), skip: new Set<string>() })),
    ...sample.vendorCredits.map(d => ({ key: 'vendorCreditId' as const, d, post: () => postVendorCreditLedger(d.id, { ...d, status: 'open' }, ws, 'owner-sample', undefined, context), skip: new Set<string>() })),
  ];
  const different: string[] = [];
  for (const { key, d, post, skip } of cases) {
    capture.length = 0;
    await post();
    const engine = byAccount(capture.flatMap(c => c.txs.flatMap(t => t.lines as Line[])), skip);
    const mine = byAccount(carried(key, d.id).lines as Line[], skip);
    if (JSON.stringify(Object.entries(engine).sort()) !== JSON.stringify(Object.entries(mine).sort())) {
      different.push(`${key} ${d.id}: engine ${JSON.stringify(engine)} sample ${JSON.stringify(mine)}`);
    }
  }
  assert.ok(cases.length > 500, `${cases.length} documents`);
  // every document has its one entry, linked as the app links it: saving one again replaces it, and none reads as missing
  assert.deepEqual(findPostingMismatches({ invoices: sample.invoices, bills: sample.bills, creditNotes: sample.creditNotes, vendorCredits: sample.vendorCredits, transactions: sample.transactions, baseCurrency: sample.workspace.currency! }).map(m => `${m.kind} ${m.number} ${m.issue}`).slice(0, 5), []);
  assert.deepEqual(findTaxDifferences({ invoices: sample.invoices, bills: sample.bills, transactions: sample.transactions, baseCurrency: sample.workspace.currency }).map(d => d.number).slice(0, 5), []);
  // the bill editor works the tax out from the bill's tax code: saving unchanged keeps the same tax
  const codes = sample.taxRates.map(taxCodeFromRate);
  const changed = sample.bills.filter(b => documentTotals(b.amountCents, 0, codes.find(c => c.id === b.taxCodeId) || null, b.pricesIncludeTax ?? true).taxCents !== (b.taxAmountCents || 0));
  assert.deepEqual(changed.map(b => b.number).slice(0, 5), [], 'bills whose tax would change on saving');
  assert.equal(different.length, 0, `${different.length} of ${cases.length} differ, e.g.\n${different.filter((_, i) => i % Math.ceil(different.length / 6) === 0).join('\n')}`);
});
