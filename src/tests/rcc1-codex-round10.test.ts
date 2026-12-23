/**
 * Codex round on #1349 at b898c1a8d (P2 4916842108, 4916842117, 4916842124). Worked figures by hand:
 *
 * 1. A void cancels part by part. A 5-unit settlement split 50/50 between projects A and B is [3, 2]. Its voided
 *    copy (−5) is now [−3, −2], so after a full void A and B are 0 and 0. Before, the floor-based split gave −5 as
 *    [−2, −3], leaving A +1 and B −1 of fictitious income.
 * 2. A labelled cash flow ignores entries with no cash line. A March P1 receipt of 4,000 stands next to an unpaid
 *    invoice whose revenue line stores "Twin", the alias of both P1 and P2. The invoice moves no cash, so P1's net
 *    cash change is 4,000 and nothing is refused. A cash entry storing "Twin" is still refused.
 * 3. Ask the books: a label value named with an exclusion word ("House without garage") is one name. "House without
 *    garage and Roof job" is both, not "Roof job left out".
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { lineAllocationParts, lineLabelShares } from '../lib/labelShares';
import { LabelExpressionError, parseLabelExpression, resolveLabelExpression, scopeTransactionsToExpression } from '../lib/labelExpression';
import { computeCashFlow, scopeCashFlowToLabels } from '../server/reports/computeReports';
import { readQuestion } from '../lib/askBooks';
import { makeChartAccount } from './fixtures';
import type { DimensionDefinition, DimensionNode, Transaction, TransactionLine } from '../types';

const CURRENCIES = [['USD', 1], ['JPY', 1], ['KWD', 1]] as const;

describe('Codex on #1349 at b898c1a8d', () => {
  for (const [currency] of CURRENCIES) {
    test(`a voided settlement cancels each label's part exactly (${currency}, 5 minor units split 50/50)`, () => {
      const split = (cents: number): TransactionLine => ({ accountId: 'sales', amountCents: cents, baseAmountCents: cents,
        splitAllocations: [{ weight: 1, dimensions: { project: 'A' } }, { weight: 1, dimensions: { project: 'B' } }] } as unknown as TransactionLine);
      const paid = lineAllocationParts(split(-5), ['project']).map(p => p.amountCents);
      const voided = lineAllocationParts(split(5), ['project']).map(p => p.amountCents);
      assert.deepEqual(voided, paid.map(v => 0 - v), 'the reversal is the exact negation, part by part');
      assert.deepEqual(paid, [-3, -2]);
      assert.deepEqual(lineLabelShares(split(5), undefined, 'project', 'USD').map(s => s.line.amountCents), [3, 2]);
      assert.deepEqual(lineLabelShares(split(-5), undefined, 'project', 'USD').map(s => s.line.amountCents), [-3, -2]);
      const books = { dimensions: [{ id: 'project', name: 'Project' }], nodes: [] as DimensionNode[] };
      const entry = (id: string, cents: number) => ({ id, workspaceId: 'w', date: '2026-03-02', status: 'completed', type: 'actual', currency,
        lines: [{ accountId: 'bank', amountCents: -cents, baseAmountCents: -cents }, split(cents)] }) as unknown as Transaction;
      const entries = [entry('settled', -5), entry('voided', 5)];
      const income = (text: string) => 0 - scopeTransactionsToExpression(entries, resolveLabelExpression(parseLabelExpression(text), books))
        .flatMap(t => t.lines || []).filter(l => l.accountId === 'sales').reduce((sum, l) => sum + (l.baseAmountCents as number), 0);
      assert.equal(income('project=A'), 0, 'A after a full void (was +1)');
      assert.equal(income('project=B'), 0, 'B after a full void (was −1)');
    });

    test(`a labelled cash flow reads only entries that move cash; an unpaid invoice storing a shared name refuses nothing (${currency})`, () => {
      const accounts = [
        makeChartAccount({ id: 'bank', name: 'Bank', type: 'asset', category: 'Cash', code: '1000' }),
        makeChartAccount({ id: 'ar', name: 'Receivables', type: 'asset', category: 'Accounts Receivable', code: '1200' }),
        makeChartAccount({ id: 'sales', name: 'Sales', type: 'income', category: 'Revenue', code: '4000' }),
      ];
      const nodes = [
        { id: 'P1', dimensionId: 'property', description: 'House 1', aliases: ['Twin'] },
        { id: 'P2', dimensionId: 'property', description: 'House 2', aliases: ['Twin'] },
      ] as DimensionNode[];
      const expr = resolveLabelExpression(parseLabelExpression('property=P1'), { dimensions: [{ id: 'property', name: 'Property' }], nodes, homeCurrency: currency });
      const tx = (id: string, debit: string, property: string, cents: number) => ({ id, workspaceId: 'w', date: '2026-03-05', status: 'completed', type: 'actual', currency,
        lines: [{ accountId: debit, amountCents: cents, baseAmountCents: cents, dimensions: { property } }, { accountId: 'sales', amountCents: -cents, baseAmountCents: -cents, dimensions: { property } }] }) as unknown as Transaction;
      const receipt = tx('receipt', 'bank', 'P1', 4_000);
      const unpaid = tx('unpaid-invoice', 'ar', 'Twin', 900);
      const period = { startDate: '2026-03-01', endDate: '2026-03-31' };
      const scoped = scopeCashFlowToLabels(accounts, [receipt, unpaid], expr, currency, period);
      assert.deepEqual(scoped.map(t => t.id), ['receipt'], 'was LABEL_AMBIGUOUS for the invoice');
      assert.equal(computeCashFlow(accounts, scoped, period.startDate, period.endDate, currency).netChange, 4_000);
      assert.throws(() => scopeCashFlowToLabels(accounts, [receipt, tx('cash-twin', 'bank', 'Twin', 900)], expr, currency, period),
        (e: unknown) => e instanceof LabelExpressionError && e.code === 'LABEL_AMBIGUOUS', 'cash storing a shared name is still refused');
    });
  }

  test('Ask the books: a value named with "without" is one name, not an exclusion of what follows', () => {
    const accounts = [makeChartAccount({ id: 'sales', name: 'Sales', type: 'income' })];
    const dimensions: DimensionDefinition[] = [{ id: 'property', name: 'Property' }, { id: 'project', name: 'Project' }];
    const nodes: DimensionNode[] = [
      { id: 'HOUSE', dimensionId: 'property', description: 'House without garage' }, { id: 'P2', dimensionId: 'property', description: 'House 2' },
      { id: 'ROOF', dimensionId: 'project', description: 'Roof job' },
    ];
    const ctx = { accounts, dimensions, nodes, today: '2026-12-04' };
    const both = readQuestion('income for House without garage and Roof job in 2026', ctx);
    assert.equal(both.problem, null);
    assert.equal(both.filter?.labels, 'property=HOUSE;project=ROOF', 'was property=HOUSE;project!=ROOF');
    assert.equal(readQuestion('income for Roof job excluding House 2 in 2026', ctx).filter?.labels, 'project=ROOF;property!=P2', 'a real cut still excludes');
    assert.equal(readQuestion('income for Roof job excluding House without garage in 2026', ctx).filter?.labels, 'project=ROOF;property!=HOUSE', 'and can leave that value out');
  });
});
