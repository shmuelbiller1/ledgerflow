import './helpers/dom';
import React from 'react';
import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render } from '@testing-library/react';
import { generateDocumentPdf, type PdfDocumentType, type PdfLine } from '../server/services/pdfService';
import ProfitAndLossView from '../components/ledger/ProfitAndLossView';
import BalanceSheetView from '../components/ledger/BalanceSheetView';
import TrialBalanceView from '../components/ledger/TrialBalanceView';
import GeneralLedgerView from '../components/ledger/GeneralLedgerView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { formatCurrency } from '../lib/utils';
import { makeChartAccount, makeTransaction } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';

const originalFetch = globalThis.fetch;
const BUDGET_MS = 3_000;

function build200PdfLines(): PdfLine[] {
  return Array.from({ length: 200 }, (_, i) => ({
    description: `Line item #${i + 1} — recurring cloud & advisory service`,
    quantity: 1,
    amountCents: 1_250,
    balanceCents: (i + 1) * 1_250,
  }));
}

function pdfPageCount(pdf: Buffer): number {
  const counts = [...pdf.toString('latin1').matchAll(/\/Count\s+(\d+)/g)].map((m) => Number(m[1]));
  const direct = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  return counts.length ? Math.max(...counts) : direct;
}

const PDF_TYPES: readonly PdfDocumentType[] = [
  'invoice',
  'estimate',
  'creditNote',
  'purchaseOrder',
  'statement',
  'payment',
  'bill',
  'vendorCredit',
];

describe('F-18 Print stability: every 200-line PDF and print view renders under 3 seconds', () => {
  beforeEach(() => {
    setComponentWorkspace();
    useUIStore.setState({ language: 'en', focusRecord: null });
    stubFetch(404);
  });

  afterEach(async () => {
    cleanup();
    globalThis.fetch = originalFetch;
    await getSupabase().auth.dispose();
  });

  for (const docType of PDF_TYPES) {
    test(`generateDocumentPdf('${docType}') renders 200 lines to multi-page PDF under ${BUDGET_MS} ms`, async () => {
      const items = build200PdfLines();
      const t0 = performance.now();
      const pdf = await generateDocumentPdf(
        docType,
        {
          id: `doc_${docType}_200`,
          number: `DOC-${docType.toUpperCase()}-200`,
          date: '2026-07-15',
          dueDate: '2026-08-14',
          customerName: 'Northwind Holdings Ltd',
          vendorName: 'Cloud Infra Corp',
          contactName: 'Northwind Holdings Ltd',
          currency: 'USD',
          items,
          lines: items,
          transactions: items,
          amountCents: 250_000,
        },
        { name: 'LedgerFlow Test Co', currency: 'USD', timezone: 'UTC' },
      );
      const elapsedMs = performance.now() - t0;

      assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
      assert.ok(pdfPageCount(pdf) >= 2, `200-line ${docType} PDF must paginate cleanly across >= 2 pages`);
      assert.ok(
        elapsedMs < BUDGET_MS,
        `generateDocumentPdf('${docType}') with 200 lines took ${Math.round(elapsedMs)} ms (budget ${BUDGET_MS} ms)`,
      );
    });
  }

  test(`GeneralLedgerView, ProfitAndLossView, BalanceSheetView, and TrialBalanceView render 200 posted entries under ${BUDGET_MS} ms each`, () => {
    const accounts = [
      makeChartAccount({ id: 'acc-bank', code: '1010', name: 'Operating Checking', type: 'asset', balanceCents: 250_000 }),
      makeChartAccount({ id: 'acc-rev', code: '4000', name: 'Consulting Revenue', type: 'revenue', balanceCents: -250_000 }),
      makeChartAccount({ id: 'acc-exp', code: '6100', name: 'Hosting Expense', type: 'expense', balanceCents: 50_000 }),
      makeChartAccount({ id: 'acc-eq', code: '3000', name: 'Owner Capital', type: 'equity', balanceCents: -50_000 }),
    ];

    const transactions = Array.from({ length: 200 }, (_, i) => {
      const day = String((i % 28) + 1).padStart(2, '0');
      const cents = 1_000 + (i % 10) * 250;
      return makeTransaction({
        id: `tx-print-${i + 1}`,
        workspaceId: 'component-workspace',
        date: `2026-07-${day}`,
        description: `Posted print fixture entry #${i + 1}`,
        status: 'completed',
        totalAmountCents: cents,
        lines: [
          { accountId: 'acc-bank', amountCents: cents },
          { accountId: 'acc-rev', amountCents: -cents },
        ],
      });
    });

    markComponentCollectionsLoaded('accounts', 'transactions', 'invoices', 'bills', 'budgets');
    useLedgerStore.setState({ accounts, transactions, truncatedCollections: {} });

    const views: Array<{ name: string; el: React.ReactElement }> = [
      { name: 'GeneralLedgerView', el: <GeneralLedgerView startDate="2026-07-01" endDate="2026-07-31" /> },
      { name: 'ProfitAndLossView', el: <ProfitAndLossView /> },
      {
        name: 'BalanceSheetView',
        el: <BalanceSheetView accounts={accounts} formatCurrency={formatCurrency} />,
      },
      {
        name: 'TrialBalanceView',
        el: <TrialBalanceView accounts={accounts} formatCurrency={formatCurrency} onDrillDown={() => {}} />,
      },
    ];

    for (const view of views) {
      const t0 = performance.now();
      const { container } = render(view.el);
      const elapsedMs = performance.now() - t0;
      assert.ok((container.textContent || '').trim().length > 40, `${view.name} must render visible report content`);
      assert.ok(
        elapsedMs < BUDGET_MS,
        `${view.name} with 200 posted entries took ${Math.round(elapsedMs)} ms (budget ${BUDGET_MS} ms)`,
      );
      cleanup();
    }
  });
});
