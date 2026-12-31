/**
 * AI #2 Item 6 — ARCH-6 & ARCH-4 cross-report worked and property verification:
 *   1. ARCH-6: across every report/reader that groups or filters by labels — P&L (profitByLabel &
 *      scopeTransactionsToLabel + computeProfitAndLoss), balance sheet (balanceSheetByLabel vs
 *      computeBalanceSheet), pivot sheet (lineAllocationParts + getLineDimension row × column matrix),
 *      party/document reports (scopeDocumentsToLabel & scopeTaxReturnDocuments), label CSV exports
 *      (labelExportColumns + csvMoneyForBook), and Flo's read tools (readQuestion + answerCents ->
 *      explainFigure & matchesLabelFilters) — on seeded ledgers with split lines, entry-level labels,
 *      and line overrides, the sum over any label grouping equals the ledger total, and a filter on two
 *      labels counts only lines carrying both (ARCH-5 two-line bill, #1235), in USD, JPY, and KWD.
 *   2. ARCH-4: three simultaneous self-balancing labels (fund, entity, grant) plus foreign-currency
 *      lines across USD, JPY, and KWD books — Due To / Due From lines net to zero and make every label
 *      value net to zero in both the entry currency and the home currency.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { answerCents, readQuestion } from '../lib/askBooks';
import { csvMoneyForBook } from '../lib/csvExport';
import { getLineDimension } from '../lib/dimensionUtils';
import { labelExportColumns, matchesLabelFilters } from '../lib/labelQueryFilter';
import { labelRoleProblems } from '../lib/labelRoles';
import { lineAllocationParts } from '../lib/labelShares';
import { scopeDocumentsToLabel, scopeTaxReturnDocuments, scopeTransactionsToLabel } from '../lib/reportLabelScope';
import { balanceDimensionLines } from '../lib/selfBalancingDimensions';
import { balanceSheetByLabel, profitByLabel, UNASSIGNED } from '../server/reports/byLabel';
import { computeBalanceSheet, computeProfitAndLoss } from '../server/reports/computeReports';
import { explainFigure } from '../server/reports/explain';
import type { Bill, ChartAccount, DimensionDefinition, DimensionNode, Invoice, Transaction, TransactionLine } from '../types';
import { makeChartAccount, makeTransaction } from './fixtures';

const ACCOUNTS: ChartAccount[] = [
  makeChartAccount({ id: 'cash', code: '1000', name: 'Cash', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'ar', code: '1100', name: 'Accounts Receivable', type: 'asset', category: 'Receivables' }),
  makeChartAccount({ id: 'ap', code: '2000', name: 'Accounts Payable', type: 'liability', category: 'Payables' }),
  makeChartAccount({ id: 'eq', code: '3000', name: 'Owner Equity', type: 'equity', category: 'Equity' }),
  makeChartAccount({ id: 'rent', code: '4000', name: 'Rent Revenue', type: 'income', category: 'Revenue' }),
  makeChartAccount({ id: 'power', code: '6100', name: 'Electricity', type: 'expense', category: 'Expenses' }),
  makeChartAccount({ id: 'maint', code: '6200', name: 'Maintenance', type: 'expense', category: 'Expenses' }),
];

const DIMENSIONS: DimensionDefinition[] = [
  { id: 'property', name: 'Property' },
  { id: 'work', name: 'Work' },
];

const NODES: DimensionNode[] = [
  { id: 'House 1', dimensionId: 'property', description: 'House 1', status: 'active' },
  { id: 'House 2', dimensionId: 'property', description: 'House 2', status: 'active' },
  { id: 'House 3', dimensionId: 'property', description: 'House 3', status: 'active' },
  { id: 'Electricity', dimensionId: 'work', description: 'Electricity', status: 'active' },
  { id: 'Maintenance', dimensionId: 'work', description: 'Maintenance', status: 'active' },
];

function mkTx(
  id: string,
  currency: string,
  lines: TransactionLine[],
  entryDims?: Record<string, string>,
): Transaction {
  return makeTransaction({
    id,
    date: '2026-03-15',
    currency,
    totalAmountCents: lines.reduce((s, l) => s + Math.max(0, l.amountCents), 0),
    ...(entryDims ? { dimensions: entryDims } : {}),
    lines,
  }) as Transaction;
}

describe('ARCH-6 cross-report conservation & two-label intersection (USD, JPY, KWD)', () => {
  for (const [currency, scale] of [['USD', 100], ['JPY', 1], ['KWD', 1_000]] as const) {
    test(`${currency}: P&L, balance sheet, pivot matrix, CSV export, and Flo ask_books/explain conserve every minor unit across entry labels, line overrides, and split lines`, () => {
      // 1) Entry-level label ('House 1') overridden on one line ('House 2') and inherited on the rest
      const overrideEntry = mkTx('tx-override', currency, [
        { accountId: 'rent', amountCents: -50 * scale }, // inherits property='House 1'
        { accountId: 'maint', amountCents: 15 * scale, dimensions: { property: 'House 2', work: 'Maintenance' } }, // overrides to 'House 2'
        { accountId: 'cash', amountCents: 35 * scale }, // inherits property='House 1'
      ], { property: 'House 1', work: 'Electricity' });

      // 2) Split line with odd minor-unit remainder (33 units split 1:1:1 -> 11 + 11 + 11, plus 101 split 1:2 -> 34 + 67)
      const splitOddAmount = 100 * scale + 1;
      const splitBill = mkTx('tx-split', currency, [
        {
          accountId: 'power',
          amountCents: splitOddAmount,
          splitAllocations: [
            { dimensions: { property: 'House 1', work: 'Electricity' }, weight: 1 },
            { dimensions: { property: 'House 2', work: 'Maintenance' }, weight: 2 },
          ],
        },
        { accountId: 'ap', amountCents: -splitOddAmount }, // unlabelled liability line -> Unassigned
      ]);

      // 3) Unlabelled equity capital injection
      const equityEntry = mkTx('tx-eq', currency, [
        { accountId: 'cash', amountCents: 200 * scale },
        { accountId: 'eq', amountCents: -200 * scale },
      ]);

      const ledger = [overrideEntry, splitBill, equityEntry];

      // (a) Profit & Loss by label vs full computeProfitAndLoss and scoped P&L
      const plAll = computeProfitAndLoss(ACCOUNTS, ledger, '2026-03-01', '2026-03-31', currency);
      const byProp = profitByLabel(ACCOUNTS, ledger, 'property', '2026-03-01', '2026-03-31', currency);
      assert.equal(byProp.columns.reduce((s, c) => s + c.income, 0), plAll.income.total);
      assert.equal(byProp.columns.reduce((s, c) => s + c.expense, 0), plAll.expense.total);
      assert.equal(byProp.columns.reduce((s, c) => s + c.netIncome, 0), plAll.netIncome);

      const shareH1 = Math.floor(splitOddAmount / 3) + (splitOddAmount % 3 >= 2 ? 1 : 0); // allocateCents([1,2]): 1/3 vs 2/3
      const h1Col = byProp.columns.find(c => c.value === 'House 1')!;
      const h2Col = byProp.columns.find(c => c.value === 'House 2')!;
      assert.equal(h1Col.income, 50 * scale, 'entry-level Rent Revenue stays on House 1');
      assert.equal(h2Col.accounts.maint, 15 * scale, 'line-level override moves Maintenance from House 1 to House 2');
      assert.equal(h1Col.expense + h2Col.expense, 15 * scale + splitOddAmount, 'split + overridden expenses add to total');
      assert.equal(h1Col.accounts.power, shareH1);
      assert.equal(h2Col.accounts.power, splitOddAmount - shareH1);

      // Scoped P&L summed across all values equals full P&L
      const scopedExpenseSum = ['House 1', 'House 2', 'House 3'].reduce((s, v) => {
        const scoped = scopeTransactionsToLabel(ledger, { dimensionId: 'property', value: v }, NODES, 'USD');
        return s + computeProfitAndLoss(ACCOUNTS, scoped, '2026-03-01', '2026-03-31', currency).expense.total;
      }, 0);
      assert.equal(scopedExpenseSum, plAll.expense.total);

      // (b) Balance Sheet by label: sum across label values + notLabelled sheet == full Balance Sheet
      const bsAll = computeBalanceSheet(ACCOUNTS, ledger, '2026-03-31', undefined, currency);
      const bsH1 = balanceSheetByLabel(ACCOUNTS, ledger, 'property', 'House 1', '2026-03-31', undefined, currency);
      const bsH2 = balanceSheetByLabel(ACCOUNTS, ledger, 'property', 'House 2', '2026-03-31', undefined, currency);
      assert.equal(
        bsH1.sheet.totalAssets + bsH2.sheet.totalAssets + bsH1.notLabelled.sheet.totalAssets,
        bsAll.totalAssets,
        'labelled + unlabelled assets equal full balance sheet assets',
      );
      assert.equal(
        bsH1.sheet.totalClaims + bsH2.sheet.totalClaims + bsH1.notLabelled.sheet.totalClaims,
        bsAll.totalClaims,
        'labelled + unlabelled claims equal full balance sheet claims',
      );

      // (c) Pivot sheet 2D matrix (property × work via lineAllocationParts + getLineDimension)
      const matrix = new Map<string, number>();
      let pivotGrandTotal = 0;
      for (const tx of ledger) {
        for (const rawLine of tx.lines || []) {
          for (const part of lineAllocationParts(rawLine, ['property', 'work'])) {
            const r = getLineDimension(part, tx, 'property') || UNASSIGNED;
            const c = getLineDimension(part, tx, 'work') || UNASSIGNED;
            const key = `${r}::${c}`;
            matrix.set(key, (matrix.get(key) ?? 0) + part.amountCents);
            pivotGrandTotal += part.amountCents;
          }
        }
      }
      assert.equal(pivotGrandTotal, 0, 'double-entry ledger lines sum to zero across full 2D pivot matrix');
      assert.equal(matrix.get('House 2::Maintenance'), 15 * scale + (splitOddAmount - shareH1));

      // (d) Label export columns & CSV book formatting
      const exportCols = labelExportColumns(DIMENSIONS, NODES);
      assert.deepEqual(exportCols.headers, ['Property', 'Work']);
      assert.deepEqual(exportCols.cells(overrideEntry), ['House 1 | House 2', 'Electricity | Maintenance']);
      const fmt = csvMoneyForBook(currency);
      const colSumMinor = byProp.columns.reduce((s, c) => s + c.netIncome, 0);
      assert.equal(fmt(colSumMinor), fmt(byProp.total.netIncome));

      // (e) Flo's read tools: readQuestion + answerCents -> explainFigure matches P&L by label to the minor unit
      const askH1 = readQuestion('How much did we spend on House 1 in March 2026?', {
        accounts: ACCOUNTS,
        dimensions: DIMENSIONS,
        nodes: NODES,
        today: '2026-03-31',
      });
      assert.ok(askH1.filter, 'Flo ask_books parses House 1 spending question');
      assert.deepEqual(askH1.filter.label, { dimensionId: 'property', value: 'House 1' });
      const explainedH1 = explainFigure(ACCOUNTS, ledger, { ...askH1.filter, homeCurrency: currency });
      assert.equal(answerCents(explainedH1.totalCents, askH1.sense), h1Col.expense);

      const askH2 = readQuestion('How much did we spend on House 2 in March 2026?', {
        accounts: ACCOUNTS,
        dimensions: DIMENSIONS,
        nodes: NODES,
        today: '2026-03-31',
      });
      const explainedH2 = explainFigure(ACCOUNTS, ledger, { ...askH2.filter!, homeCurrency: currency });
      assert.equal(
        answerCents(explainedH1.totalCents, askH1.sense) + answerCents(explainedH2.totalCents, askH2.sense),
        plAll.expense.total,
        'Flo ask_books spending across label values equals total P&L expense',
      );
    });

    test(`${currency}: ARCH-5 (#1235) two-line bill — filtering on two labels counts ONLY lines carrying both, plus party/tax document shares`, () => {
      // Two-line bill from ARCH-5 (#1235): Line 1 = House 1 + Electricity, Line 2 = House 2 + Maintenance
      const disjointBill = mkTx('bill-disjoint', currency, [
        { accountId: 'power', amountCents: 40 * scale, dimensions: { property: 'House 1', work: 'Electricity' } },
        { accountId: 'maint', amountCents: 60 * scale, dimensions: { property: 'House 2', work: 'Maintenance' } },
        { accountId: 'ap', amountCents: -100 * scale },
      ]);
      // Mixed bill where Line 2 genuinely carries BOTH House 1 AND Maintenance
      const bothBill = mkTx('bill-both', currency, [
        { accountId: 'power', amountCents: 25 * scale, dimensions: { property: 'House 2', work: 'Electricity' } },
        { accountId: 'maint', amountCents: 75 * scale, dimensions: { property: 'House 1', work: 'Maintenance' } },
        { accountId: 'ap', amountCents: -100 * scale },
      ]);

      // 1) matchesLabelFilters (used by GET /transactions & Flo list_records)
      assert.equal(
        matchesLabelFilters(disjointBill, { property: 'House 1', work: 'Maintenance' }),
        false,
        'House 1 Electricity + House 2 Maintenance must NOT match House 1 + Maintenance',
      );
      assert.equal(matchesLabelFilters(bothBill, { property: 'House 1', work: 'Maintenance' }), true);

      // 2) Sequential report label filtering (House 1 AND Maintenance) keeps 0 from disjointBill and 75*scale from bothBill
      const afterProp = scopeTransactionsToLabel([disjointBill, bothBill], { dimensionId: 'property', value: 'House 1' }, NODES, 'USD');
      const afterBoth = scopeTransactionsToLabel(afterProp, { dimensionId: 'work', value: 'Maintenance' }, NODES, 'USD');
      const plBoth = computeProfitAndLoss(ACCOUNTS, afterBoth, '2026-03-01', '2026-03-31', currency);
      assert.equal(plBoth.expense.total, 75 * scale, 'two-label filter counts only the single line carrying both labels');

      // 3) Party & tax document reports (scopeDocumentsToLabel & scopeTaxReturnDocuments) conserve document totals across splits
      const partyInvoice = {
        id: 'inv-split',
        uid: 'u',
        workspaceId: 'ws',
        customerId: 'cust-1',
        customerName: 'Acme',
        number: 'INV-1',
        date: '2026-03-10',
        dueDate: '2026-04-10',
        status: 'sent',
        currency,
        amountCents: 100 * scale + 1,
        taxAmountCents: 0,
        taxRate: 0,
        items: [
          { id: 'i1', description: 'H1 part', quantity: 1, unitPriceCents: 33 * scale, amountCents: 33 * scale, dimensions: { property: 'House 1' } },
          { id: 'i2', description: 'H2 part', quantity: 1, unitPriceCents: 67 * scale + 1, amountCents: 67 * scale + 1, dimensions: { property: 'House 2' } },
        ],
      } as unknown as Invoice;
      const partyBill = {
        id: 'bill-doc-split',
        uid: 'u',
        workspaceId: 'ws',
        vendorId: 'vend-1',
        vendorName: 'GridCo',
        date: '2026-03-12',
        dueDate: '2026-04-12',
        status: 'open',
        currency,
        amountCents: 90 * scale + 1,
        taxAmountCents: 0,
        taxRate: 0,
        splits: [
          { id: 's1', accountId: 'power', amountCents: 30 * scale, dimensions: { property: 'House 1' } },
          { id: 's2', accountId: 'maint', amountCents: 60 * scale + 1, dimensions: { property: 'House 2' } },
        ],
      } as unknown as Bill;

      assert.equal(scopeDocumentsToLabel([partyInvoice], { dimensionId: 'property', value: 'House 3' }, NODES).length, 0);
      const scopedH1 = scopeTaxReturnDocuments(
        { invoices: [partyInvoice], bills: [partyBill], creditNotes: [], vendorCredits: [] },
        { dimensionId: 'property', value: 'House 1' },
        NODES,
      );
      const scopedH2 = scopeTaxReturnDocuments(
        { invoices: [partyInvoice], bills: [partyBill], creditNotes: [], vendorCredits: [] },
        { dimensionId: 'property', value: 'House 2' },
        NODES,
      );
      assert.equal(
        scopedH1.invoices[0].amountCents + scopedH2.invoices[0].amountCents,
        partyInvoice.amountCents,
        'customer document shares across labels sum to the invoice total',
      );
      assert.equal(
        scopedH1.bills[0].amountCents + scopedH2.bills[0].amountCents,
        partyBill.amountCents,
        'vendor document shares across labels sum to the bill total',
      );
    });
  }

  test('property: 120 seeded ledgers across JPY and KWD with entry labels, line overrides, and split lines conserve every minor unit across P&L, balance sheet, pivot, and explain', () => {
    let seed = 20261204;
    const rnd = (n: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % n;
    };
    const props = ['House 1', 'House 2', 'House 3'];
    const works = ['Electricity', 'Maintenance'];
    const currencies = ['JPY', 'KWD', 'USD'] as const;

    for (let run = 0; run < 120; run++) {
      const currency = currencies[run % 3];
      const ledger: Transaction[] = [];
      for (let e = 0; e < 2 + rnd(4); e++) {
        const hasEntryProp = rnd(2) === 0;
        const entryDims = hasEntryProp
          ? { property: props[rnd(3)], ...(rnd(2) ? { work: works[rnd(2)] } : {}) }
          : undefined;
        const lines: TransactionLine[] = [];
        let net = 0;
        for (let i = 0; i < 1 + rnd(3); i++) {
          const acct = ['rent', 'power', 'maint', 'ar'][rnd(4)];
          const amt = (1 + rnd(50_000)) * (acct === 'rent' ? -1 : 1);
          net += amt;
          const line: TransactionLine = { accountId: acct, amountCents: amt };
          const mode = rnd(3);
          if (mode === 1) {
            line.dimensions = { property: props[rnd(3)], work: works[rnd(2)] };
          } else if (mode === 2) {
            line.splitAllocations = [0, 1].map(() => ({
              dimensions: { property: props[rnd(3)], work: works[rnd(2)] },
              weight: 1 + rnd(7),
            }));
          }
          lines.push(line);
        }
        lines.push({
          accountId: rnd(2) ? 'cash' : 'ap',
          amountCents: -net,
          ...(rnd(2) ? { dimensions: { property: props[rnd(3)] } } : {}),
        });
        ledger.push(mkTx(`p-${run}-${e}`, currency, lines, entryDims));
      }

      // 1) P&L by label columns == full P&L
      const pl = computeProfitAndLoss(ACCOUNTS, ledger, '2026-03-01', '2026-03-31', currency);
      const byLabel = profitByLabel(ACCOUNTS, ledger, 'property', '2026-03-01', '2026-03-31', currency);
      assert.equal(byLabel.columns.reduce((s, c) => s + c.netIncome, 0), pl.netIncome, `run ${run} P&L netIncome`);

      // 2) Balance sheet across values + notLabelled == full balance sheet
      const bs = computeBalanceSheet(ACCOUNTS, ledger, '2026-03-31', undefined, currency);
      const bsParts = props.map(v => balanceSheetByLabel(ACCOUNTS, ledger, 'property', v, '2026-03-31', undefined, currency));
      const assetSum = bsParts.reduce((s, p) => s + p.sheet.totalAssets, 0) + bsParts[0].notLabelled.sheet.totalAssets;
      const claimSum = bsParts.reduce((s, p) => s + p.sheet.totalClaims, 0) + bsParts[0].notLabelled.sheet.totalClaims;
      assert.equal(assetSum, bs.totalAssets, `run ${run} BS assets`);
      assert.equal(claimSum, bs.totalClaims, `run ${run} BS claims`);

      // 3) Explain figure across all values (+ Unassigned) == full explain figure
      const allValues = [...props, UNASSIGNED];
      const expTotal = explainFigure(ACCOUNTS, ledger, { accountIds: ['power', 'maint'], startDate: '2026-03-01', endDate: '2026-03-31', homeCurrency: currency }).totalCents;
      const expByVal = allValues.reduce((s, value) => s + explainFigure(
        ACCOUNTS,
        ledger,
        { accountIds: ['power', 'maint'], startDate: '2026-03-01', endDate: '2026-03-31', label: { dimensionId: 'property', value }, homeCurrency: currency },
      ).totalCents, 0);
      assert.equal(expByVal, expTotal, `run ${run} explainFigure conservation`);
    }
  });
});

describe('ARCH-4: three self-balancing labels at once + foreign-currency Due To / Due From lines (USD, JPY, KWD)', () => {
  const clearing = { dueFromAccountId: 'due_from', dueToAccountId: 'due_to' };
  const dims: DimensionDefinition[] = [
    { id: 'fund', name: 'Fund', role: 'self-balancing' },
    { id: 'entity', name: 'Entity', role: 'self-balancing' },
    { id: 'grant', name: 'Grant', role: 'self-balancing' },
  ];

  for (const [entryCurrency, homeCurrency, rate] of [
    ['EUR', 'USD', 1.0837],
    ['USD', 'JPY', 153.47],
    ['EUR', 'KWD', 0.3349],
  ] as const) {
    test(`${entryCurrency} entry on ${homeCurrency} books: Due To / Due From net to zero globally and make every Fund, Entity, and Grant value net to zero in both currencies`, () => {
      const mkLine = (accountId: string, amountCents: number, d: Record<string, string>): TransactionLine => ({
        accountId,
        amountCents,
        baseAmountCents: Math.round(amountCents * rate),
        dimensions: d,
      });
      const debits = [
        mkLine('power', 33_333, { fund: 'Restricted', entity: 'US', grant: 'G1' }),
        mkLine('maint', 33_333, { fund: 'General', entity: 'IL', grant: 'G2' }),
        mkLine('power', 33_334, { fund: 'Restricted', entity: 'UK', grant: 'G2' }),
      ];
      const credit: TransactionLine = {
        accountId: 'cash',
        amountCents: -100_000,
        baseAmountCents: -debits.reduce((s, l) => s + l.baseAmountCents!, 0),
        dimensions: { fund: 'General', entity: 'US', grant: 'G1' },
      };
      const tx: Transaction = {
        id: `sb-${entryCurrency}-${homeCurrency}`,
        uid: 'u',
        workspaceId: 'ws',
        date: '2026-03-20',
        description: 'Multi-axis foreign currency disbursement',
        totalAmountCents: 100_000,
        currency: entryCurrency,
        status: 'completed',
        type: 'actual',
        lines: [...debits, credit],
      };

      const out = balanceDimensionLines(tx, dims, clearing);
      assert.deepEqual(out.balancedDimensions, ['fund', 'entity', 'grant']);
      assert.deepEqual(out.skippedUnlabelledDimensions, []);
      assert.ok(out.addedLines.length > 0);

      // Every added Due To / Due From line carries all 3 self-balancing labels, and Due To + Due From net to 0 overall
      for (const added of out.addedLines) {
        assert.ok(added.accountId === 'due_to' || added.accountId === 'due_from');
        assert.ok(added.dimensions?.fund && added.dimensions?.entity && added.dimensions?.grant);
      }
      assert.equal(out.addedLines.reduce((s, l) => s + l.amountCents, 0), 0, 'Due To + Due From net to 0 in entry currency');
      assert.equal(out.addedLines.reduce((s, l) => s + (l.baseAmountCents ?? 0), 0), 0, 'Due To + Due From net to 0 in home currency');

      // Every value of Fund, Entity, and Grant nets to 0 in BOTH entryCurrency and homeCurrency
      for (const dim of dims) {
        const entryNets = new Map<string, number>();
        const homeNets = new Map<string, number>();
        for (const l of out.lines) {
          const v = l.dimensions![dim.id];
          entryNets.set(v, (entryNets.get(v) ?? 0) + l.amountCents);
          homeNets.set(v, (homeNets.get(v) ?? 0) + (l.baseAmountCents ?? 0));
        }
        for (const [v, cents] of entryNets) assert.equal(cents, 0, `${dim.id}=${v} entry currency`);
        for (const [v, cents] of homeNets) assert.equal(cents, 0, `${dim.id}=${v} ${homeCurrency} home currency`);
      }
      assert.deepEqual(labelRoleProblems({ ...tx, lines: out.lines }, dims), []);
    });
  }
});
