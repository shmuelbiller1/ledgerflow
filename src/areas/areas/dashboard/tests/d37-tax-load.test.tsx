/**
 * D-37: load test of the tax screens — a workspace with 50,000 invoice lines. Each line's tax is resolved
 * (`resolveLineTax`, as the invoice form does), the Israeli VAT return is worked out for both registrations
 * (`israelVatReturn`, as the VAT report screen does), and the VAT report screen opens on all of it, each within
 * the budget in perf/budgets.json (tax). The numbers measured are in docs/perf.md.
 *
 * Every expected amount is worked out by hand, in agorot (₪1 = 100 agorot), so a fast but wrong answer fails too:
 *   10,000 invoices of 5 lines, each line ₪200.00 net (20,000 agorot): 50,000 lines, ₪1,000.00 net an invoice.
 *   - 5,000 from Tel Aviv to Haifa, 18%: VAT a line 20,000 × 0.18 = 3,600; an invoice 18,000 (₪180.00)
 *       taxable sales 5,000 × 100,000 = 500,000,000 (₪5,000,000.00); output VAT 5,000 × 18,000 = 90,000,000 (₪900,000.00)
 *   - 2,500 from Tel Aviv into Eilat: zero-rated, 2,500 × 100,000 = 250,000,000 (₪2,500,000.00), VAT 0
 *   - 2,500 by the Eilat dealer in Eilat: exempt, 250,000,000 (₪2,500,000.00), on the Eilat registration
 *   Tel Aviv to pay: ₪900,000.00 (no purchases). Eilat: exempt sales ₪2,500,000.00, nothing to pay.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { resolveSellerProfile, type TaxProfiles, type TaxRegistration } from '../areas/tax/domain/tax/profile';
import { resolveLineTax } from '../areas/tax/domain/tax/resolveLineTax';
import { israelVatReturn, type IlVatDocument } from '../areas/tax/domain/tax/ilVatReturn';
import IsraelVatReportView from '../components/reporting/IsraelVatReportView';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { moneyMatcher } from './helpers/currencyExpectations';
import { getSupabase } from '../lib/db/client';
import type { Workspace } from '../model/workspace';

const budgets = JSON.parse(fs.readFileSync('perf/budgets.json', 'utf8')).budgets.tax as {
  lineTax: { lines: number; p50Ms: number }; vatReturn: { lines: number; p50Ms: number }; vatReportScreen: { lines: number; firstRenderMs: number };
};
// a shared CI runner is slower than a laptop: three times the budget there, as R-5 does for the report screens
const SLACK = process.env.CI ? 3 : 1;

const TEL_AVIV = 'vat:IL:514000001';
const EILAT = 'vat:IL:514000002';
const telAvivVat: TaxRegistration = { kind: 'vat', number: '514000001', place: { country: 'IL' }, validFrom: '2020-01-01' };
const eilatVat: TaxRegistration = { kind: 'vat', number: '514000002', place: { country: 'IL' }, validFrom: '2020-01-01' };
const profiles: TaxProfiles = {
  books: { name: 'Tel Aviv Ltd', place: { country: 'IL', city: 'Tel Aviv' }, registrations: [telAvivVat] },
  labels: { 'world:eilat': { name: 'Eilat Ltd', place: { country: 'IL', city: 'Eilat' }, registrations: [eilatVat] } },
};
const telAviv = resolveSellerProfile(profiles, {}, ['world']);
const eilat = resolveSellerProfile(profiles, { world: 'eilat' }, ['world']);

const INVOICES = 10_000;
const LINES_PER_INVOICE = 5;
const LINE_NET = 20_000; // ₪200.00
const PERIOD = { startDate: '2026-03-01', endDate: '2026-03-31' };

interface Line { seller: typeof telAviv; buyer: { country: string; city: string }; date: string; world?: string }
/** invoice i: 0 and 1 of every 4 to Haifa, 2 into Eilat, 3 by the Eilat dealer in Eilat; dates spread over March */
const invoiceLines = (i: number): Line[] => {
  const date = `2026-03-${String((i % 28) + 1).padStart(2, '0')}`;
  const kind = i % 4;
  const line: Line = kind === 3
    ? { seller: eilat, buyer: { country: 'IL', city: 'Eilat' }, date, world: 'eilat' }
    : { seller: telAviv, buyer: { country: 'IL', city: kind === 2 ? 'Eilat' : 'Haifa' }, date };
  return Array.from({ length: LINES_PER_INVOICE }, () => line);
};
const allLines = Array.from({ length: INVOICES }, (_, i) => invoiceLines(i));

/** The invoice form: each line's tax from the resolver, then the saved totals (taxVersion 2: total and tax explicit). */
function buildInvoices(): { invoices: IlVatDocument[]; reasons: Record<string, number> } {
  const reasons: Record<string, number> = {};
  const invoices = allLines.map((lines, i) => {
    let vat = 0;
    let treatment: IlVatDocument['taxTreatment'] = 'standard';
    for (const line of lines) {
      const tax = resolveLineTax({ seller: line.seller, buyer: line.buyer, date: line.date });
      reasons[tax.reason] = (reasons[tax.reason] || 0) + 1;
      vat += Math.round(LINE_NET * tax.rate);
      treatment = (tax.treatment as IlVatDocument['taxTreatment']) || 'standard';
    }
    const net = LINE_NET * lines.length;
    return {
      id: `INV-${i + 1}`, date: lines[0].date, status: 'sent', taxVersion: 2, currency: 'ILS',
      amountCents: net + vat, taxAmountCents: vat, taxTreatment: treatment,
      ...(lines[0].world ? { dimensions: { world: lines[0].world } } : {}),
    } as IlVatDocument;
  });
  return { invoices, reasons };
}
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const timed = <T,>(run: () => T, times: number): { result: T; p50: number; runs: number[] } => {
  let result!: T;
  const runs: number[] = [];
  for (let k = 0; k < times; k++) {
    const start = performance.now();
    result = run();
    runs.push(performance.now() - start);
  }
  return { result, p50: median(runs), runs };
};
const report = (what: string, ms: number, budget: number) => console.log(`D-37 ${what}: ${ms.toFixed(1)} ms (budget ${budget} ms${SLACK > 1 ? ` × ${SLACK} on CI` : ''})`);

describe('D-37 tax screens on 50,000 invoice lines', () => {
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('the budgets describe this workspace', () => {
    assert.equal(INVOICES * LINES_PER_INVOICE, 50_000);
    for (const budget of Object.values(budgets)) assert.equal(budget.lines, 50_000);
  });

  test('line tax: all 50,000 lines resolved within the budget, each with the hand-worked answer', () => {
    const { result, p50 } = timed(buildInvoices, 3);
    report('line tax, 50,000 lines (p50 of 3)', p50, budgets.lineTax.p50Ms);
    // 25,000 lines to Haifa taxed at 18%; 12,500 into Eilat zero-rated; 12,500 in Eilat exempt
    assert.deepEqual(result.reasons, { taxed: 25_000, 'zero-area': 12_500, 'exempt-area': 12_500 });
    assert.deepEqual([result.invoices[0].amountCents, result.invoices[0].taxAmountCents], [118_000, 18_000], 'Haifa: ₪1,000.00 + ₪180.00');
    assert.deepEqual([result.invoices[2].amountCents, result.invoices[2].taxAmountCents, result.invoices[2].taxTreatment], [100_000, 0, 'zero_rated']);
    assert.deepEqual([result.invoices[3].amountCents, result.invoices[3].taxAmountCents, result.invoices[3].taxTreatment], [100_000, 0, 'exempt']);
    assert.ok(p50 < budgets.lineTax.p50Ms * SLACK, `line tax took ${p50.toFixed(0)} ms, over ${budgets.lineTax.p50Ms * SLACK} ms`);
  });

  test('VAT return: both registrations within the budget, with the hand-worked boxes', () => {
    const { invoices } = buildInvoices();
    const base = { profiles, order: ['world'], invoices, bills: [], ...PERIOD, baseCurrency: 'ILS' };
    const { result, p50 } = timed(() => [israelVatReturn({ ...base, registration: TEL_AVIV }), israelVatReturn({ ...base, registration: EILAT })], 5);
    report('VAT return, both registrations (p50 of 5)', p50, budgets.vatReturn.p50Ms);
    const [ta, el] = result;
    assert.deepEqual(
      [ta.taxableSalesCents, ta.outputVatCents, ta.zeroRatedSalesCents, ta.exemptSalesCents, ta.toPayCents],
      [500_000_000, 90_000_000, 250_000_000, 0, 90_000_000],
    );
    assert.deepEqual(
      [el.taxableSalesCents, el.outputVatCents, el.zeroRatedSalesCents, el.exemptSalesCents, el.toPayCents],
      [0, 0, 0, 250_000_000, 0],
    );
    assert.ok(p50 < budgets.vatReturn.p50Ms * SLACK, `the return took ${p50.toFixed(0)} ms, over ${budgets.vatReturn.p50Ms * SLACK} ms`);
  });

  test('the VAT report screen opens on the 10,000 invoices within the budget and shows the hand-worked figures', () => {
    const { invoices } = buildInvoices();
    const workspace: Workspace = {
      id: 'ws-d37', name: 'Tel Aviv Ltd', currency: 'ILS', uid: 'owner-1', businessType: 'custom', createdAt: '2026-01-01',
      roles: { 'owner-1': 'owner' }, dimensions: [{ id: 'world', isWorld: true, name: 'Entity' }], taxProfiles: profiles,
    } as Workspace;
    useAuthStore.setState({ workspaces: [workspace], currentWorkspaceId: workspace.id, user: { uid: 'owner-1', email: 'owner@example.com' } as never });
    useLedgerStore.setState({ accounts: [], invoices: invoices as never, bills: [], creditNotes: [], vendorCredits: [], truncatedCollections: {} });
    useDataNeedsStore.setState({ asked: [], loaded: {}, loadedWorkspaceId: null, failed: {}, trouble: {} });
    const start = performance.now();
    render(<IsraelVatReportView startDate={PERIOD.startDate} endDate={PERIOD.endDate} />);
    const ms = performance.now() - start;
    report('VAT report screen, first render', ms, budgets.vatReportScreen.firstRenderMs);
    // written out by hand, not by the app's formatter (AGENTS.md: display expectations stay independent of it)
    for (const shown of ['₪5,000,000.00', '₪900,000.00', '₪2,500,000.00']) {
      assert.ok(screen.getAllByText(moneyMatcher(shown)).length > 0, shown);
    }
    assert.ok(ms < budgets.vatReportScreen.firstRenderMs * SLACK, `the screen took ${ms.toFixed(0)} ms, over ${budgets.vatReportScreen.firstRenderMs * SLACK} ms`);
  });
});
