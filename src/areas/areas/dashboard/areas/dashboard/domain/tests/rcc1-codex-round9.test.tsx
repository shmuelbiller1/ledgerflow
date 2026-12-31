/**
 * Codex round on #1349 at 9d489d346 (P1 4916423729, P2 4916423749, 4916423763, 4916423783). Worked figures by hand:
 *
 * 1. A path whose root is a shared name. P1 and P2 are both named "Twin"; their units are P1/Unit and P2/Unit. P1's
 *    unit earned 2,000 and a line stores "Twin/Unit" 5,000. That line could be either unit, so `property=P1/Unit`
 *    is refused. Before, the path fallback took the first Twin, and P1's unit showed 7,000.
 * 2. A real value whose id is "Unassigned". The Roof job earned 2,000 and the project "Unassigned" (a real value)
 *    4,000; 1,000 has no project. `project=Unassigned` is 4,000 and `project!=Unassigned` is 3,000, adding to the
 *    whole 7,000. Before, they were 0 and 7,000, because its lines were read as having no project.
 * 3. The General ledger screen checks only the entries up to its end date. A later entry storing a shared name cannot
 *    change the ledger, so it does not refuse March. The same entry inside March still refuses.
 * 4. Ask the books: "House 1 or Roof job" joins two labels with "or", meaning either one. A label filter can only
 *    say both, so the question is asked back, never answered as "and".
 */
import { stubFetch } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import GeneralLedgerView from '../components/ledger/GeneralLedgerView';
import { LabelExpressionError, parseLabelExpression, resolveLabelExpression, scopeTransactionsToExpression } from '../lib/labelExpression';
import { readQuestion } from '../lib/askBooks';
import { getSupabase } from '../lib/db/client';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { makeChartAccount, makeTransaction } from './fixtures';
import type { DimensionDefinition, DimensionNode, Transaction } from '../types';

const entry = (id: string, currency: string, major: number, minor: number, labels: Record<string, string>) => ({
  id, workspaceId: 'w', date: '2026-03-02', description: id, status: 'completed', type: 'actual', currency,
  lines: [{ accountId: 'bank', amountCents: major * minor }, { accountId: 'sales', amountCents: -major * minor, dimensions: labels }],
}) as unknown as Transaction;
const income = (entries: Transaction[], text: string, books: { dimensions: DimensionDefinition[]; nodes: DimensionNode[] }) =>
  -scopeTransactionsToExpression(entries, resolveLabelExpression(parseLabelExpression(text), books))
    .flatMap(t => t.lines || []).filter(l => l.accountId === 'sales').reduce((sum, l) => sum + l.amountCents, 0);

describe('Codex on #1349 at 9d489d346', () => {
  for (const [currency, minor] of [['USD', 100], ['JPY', 1]] as const) {
    test(`P1: a stored path whose root two values share is refused, never counted as the first one's (${currency})`, () => {
      const books = {
        dimensions: [{ id: 'property', name: 'Property' }],
        nodes: [
          { id: 'P1', dimensionId: 'property', description: 'Twin' }, { id: 'P2', dimensionId: 'property', description: 'Twin' },
          { id: 'P1/Unit', dimensionId: 'property', description: 'Unit', parentId: 'P1' }, { id: 'P2/Unit', dimensionId: 'property', description: 'Unit', parentId: 'P2' },
        ] as DimensionNode[],
      };
      const p1Unit = entry('p1-unit', currency, 2_000, minor, { property: 'P1/Unit' });
      assert.equal(income([p1Unit], 'property=P1/Unit', books), 2_000 * minor, "P1's unit by its id");
      const twinUnit = entry('twin-unit', currency, 5_000, minor, { property: 'Twin/Unit' });
      assert.throws(() => income([p1Unit, twinUnit], 'property=P1/Unit', books),
        (e: unknown) => e instanceof LabelExpressionError && e.code === 'LABEL_AMBIGUOUS' && /"Twin\/Unit"/.test(e.message) && /\[P1\].*\[P2\]/.test(e.message),
        'was 7,000: the Twin/Unit line taken as P1/Unit');
      assert.throws(() => income([twinUnit], 'property=Twin/Unit', books), (e: unknown) => e instanceof LabelExpressionError && e.code === 'LABEL_AMBIGUOUS',
        'typed as a filter, the same path is refused too');
    });

    test(`P2: a real value whose id is "Unassigned" keeps its lines; lines with no value stay apart (${currency})`, () => {
      const books = {
        dimensions: [{ id: 'project', name: 'Project' }],
        nodes: [{ id: 'Unassigned', dimensionId: 'project', description: 'Unassigned project' }, { id: 'ROOF', dimensionId: 'project', description: 'Roof job' }] as DimensionNode[],
      };
      const entries = [
        entry('roof', currency, 2_000, minor, { project: 'ROOF' }),
        entry('real-unassigned', currency, 4_000, minor, { project: 'Unassigned' }),
        entry('none', currency, 1_000, minor, {}),
      ];
      assert.equal(income(entries, 'project=Unassigned', books), 4_000 * minor, 'the real value (was 0)');
      assert.equal(income(entries, 'project!=Unassigned', books), 3_000 * minor, 'the Roof job and the line with no project (was 7,000)');
      assert.equal(income(entries, 'project=Unassigned', books) + income(entries, 'project!=Unassigned', books), 7_000 * minor, 'a filter and its exclusion add to the whole');
    });
  }

  test('P2: Ask the books asks back when two labels are joined with "or"; "and" stays an intersection', () => {
    const accounts = [makeChartAccount({ id: 'sales', name: 'Sales', type: 'income' })];
    const dimensions: DimensionDefinition[] = [{ id: 'property', name: 'Property' }, { id: 'project', name: 'Project' }];
    const nodes: DimensionNode[] = [
      { id: 'P1', dimensionId: 'property', description: 'House 1' }, { id: 'P2', dimensionId: 'property', description: 'House 2' },
      { id: 'ROOF', dimensionId: 'project', description: 'Roof job' },
    ];
    const ctx = { accounts, dimensions, nodes, today: '2026-12-04' };
    for (const q of ['income for House 1 or Roof job in 2026', 'income for either House 1, or the Roof job in 2026', 'הכנסות House 1 או Roof job 2026']) {
      const r = readQuestion(q, ctx);
      assert.equal(r.filter, null, `${q}: no total for a narrower question (was property=P1;project=ROOF)`);
      assert.match(String(r.problem), /House 1 or Roof job, which are different labels \(Property and Project\)\. Do you mean only entries that are both, or everything for either one\?/, q);
    }
    assert.equal(readQuestion('income for House 1 and Roof job in 2026', ctx).filter?.labels, 'property=P1;project=ROOF', '"and" is both');
    assert.match(String(readQuestion('income for House 1 or House 2 in 2026', ctx).problem), /add them together, or give each on its own\?/, 'one label: asked as before');
  });
});

describe('Codex P2 4916423749: the General ledger screen and an entry after its end date', () => {
  const chart = [
    makeChartAccount({ id: 'cash', code: '1000', name: 'Cash', type: 'asset', category: 'Cash' }),
    makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'income', category: 'Revenue' }),
  ];
  const sale = (id: string, date: string, location: string, cents: number) => makeTransaction({ id, date, status: 'completed', posted: true, description: id,
    lines: [{ accountId: 'cash', amountCents: cents, dimensions: { location } }, { accountId: 'sales', amountCents: -cents, dimensions: { location } }] });
  // Haifa's alias and Jerusalem's alias are both "Twin": a line storing "Twin" cannot be said to be either
  const nodes = [
    { id: 'TLV', dimensionId: 'location', description: 'Tel Aviv' },
    { id: 'HFA', dimensionId: 'location', description: 'Haifa', aliases: ['Twin'] },
    { id: 'JLM', dimensionId: 'location', description: 'Jerusalem', aliases: ['Twin'] },
  ] as DimensionNode[];
  beforeEach(() => { stubFetch(404); useAuthStore.setState({ user: null, currentWorkspaceId: null, workspaces: [] }); });
  afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

  const filtered = async (transactions: Transaction[]) => {
    useLedgerStore.setState({ transactions, accounts: chart, dimensionNodes: nodes as never, journalEntries: [], isDataTruncated: false, truncatedCollections: {} });
    const view = render(<GeneralLedgerView startDate="2026-03-01" endDate="2026-03-31" />);
    await waitFor(() => assert.ok(view.queryAllByText('march-tlv').length > 0));
    fireEvent.change(view.getByLabelText('Label kind'), { target: { value: 'location' } });
    fireEvent.change(view.getByLabelText('Label value'), { target: { value: 'TLV' } });
    return view;
  };

  test('an April entry storing a shared name does not refuse the March ledger', async () => {
    const view = await filtered([sale('march-tlv', '2026-03-05', 'TLV', 4_000), sale('april-twin', '2026-04-02', 'Twin', 900)]);
    await waitFor(() => assert.ok(view.getByText(/Only location = TLV/)));
    assert.equal(view.queryByText(/names more than one value/), null, 'was refused: "A line carries location "Twin"…"');
    assert.ok(view.queryAllByText('march-tlv').length > 0);
  });

  test('the same entry inside March still refuses (it could be part of this ledger)', async () => {
    const view = await filtered([sale('march-tlv', '2026-03-05', 'TLV', 4_000), sale('march-twin', '2026-03-20', 'Twin', 900)]);
    await waitFor(() => assert.ok(view.getByText(/A line carries location "Twin", which names more than one value/)));
    assert.equal(view.queryAllByText('march-tlv').length, 0, 'no ledger beside the refusal');
  });
});
