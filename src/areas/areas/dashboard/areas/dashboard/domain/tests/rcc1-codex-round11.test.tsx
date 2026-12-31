/**
 * Codex round on #1349 at 0bcd1b49a (P2 4917444486). Worked figures by hand:
 *
 * The P&L screen with the server out of reach works out its own figures, and refuses a label filter that a stored
 * name could make wrong. Haifa and Jerusalem share the alias "Twin". A January sale stores "Twin" (900); Tel Aviv
 * earned 4,000 in March. Filtered to Tel Aviv, March's P&L is 4,000 of income: the January entry is not in March and
 * cannot change it. Before, the check read every entry ever, so the March statement was refused and its export
 * disabled. The same "Twin" sale inside March still refuses, and so does January when a comparison shows it.
 */
import { stubFetch } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import ProfitAndLossView from '../components/ledger/ProfitAndLossView';
import { plLabelLink } from '../lib/labelBreakdown';
import { sharedLabelRefusal } from '../lib/reportLabelScope';
import { getSupabase } from '../lib/db/client';
import { useAuthStore } from '../stores/useAuthStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { makeChartAccount, makeTransaction } from './fixtures';
import type { DimensionNode, Transaction } from '../types';

const chart = [
  makeChartAccount({ id: 'cash', code: '1000', name: 'Cash', type: 'asset', category: 'Cash' }),
  makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'income', category: 'Revenue' }),
];
const nodes = [
  { id: 'TLV', dimensionId: 'location', description: 'Tel Aviv' },
  { id: 'HFA', dimensionId: 'location', description: 'Haifa', aliases: ['Twin'] },
  { id: 'JLM', dimensionId: 'location', description: 'Jerusalem', aliases: ['Twin'] },
] as DimensionNode[];
const sale = (id: string, date: string, location: string, cents: number, currency: string) => makeTransaction({ id, date, status: 'completed', posted: true, description: id, currency,
  lines: [{ accountId: 'cash', amountCents: cents, dimensions: { location } }, { accountId: 'sales', amountCents: -cents, dimensions: { location } }] }) as Transaction;
const TLV = { dimensionId: 'location', value: 'TLV' };
const MARCH = { start: '2026-03-01', end: '2026-03-31' };

describe('Codex P2 4917444486: the P&L screen offline checks only the periods it shows', () => {
  // in the smallest unit: Tel Aviv's March 4,000 (40.00 dollars, 4,000 yen); with Haifa's 2,500 the whole of March is 6,500
  for (const [currency, march, whole] of [['USD', '$40.00', '$65.00'], ['JPY', '¥4,000', '¥6,500']] as const) {
    describe(currency, () => {
      beforeEach(() => {
        stubFetch(404); // the server's P&L is out of reach: the screen's own figures are the fallback
        const workspace = setComponentWorkspace('owner', currency);
        useAuthStore.setState({ workspaces: [{ ...workspace, dimensions: [{ id: 'location', name: 'Location' }] }] } as never);
      });
      afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

      const marchPl = (transactions: Transaction[]) => {
        useLedgerStore.setState({ transactions, accounts: chart, dimensionNodes: nodes as never, journalEntries: [], isDataTruncated: false, truncatedCollections: {} });
        window.history.replaceState(null, '', `/${plLabelLink(TLV, MARCH.start, MARCH.end)}`);
        return render(<ProfitAndLossView startDate={MARCH.start} endDate={MARCH.end} />);
      };

      test('a January entry storing a shared name does not refuse March', async () => {
        const view = marchPl([sale('jan-twin', '2026-01-10', 'Twin', 900, currency), sale('march-tlv', '2026-03-05', 'TLV', 4_000, currency),
          sale('march-hfa', '2026-03-12', 'HFA', 2_500, currency)]);
        await waitFor(() => assert.ok((document.body.textContent || '').includes(march), `Tel Aviv's March income ${march}`), { timeout: 10_000 });
        assert.ok(!(document.body.textContent || '').includes(whole), `the filter is on: not the whole of March (${whole})`);
        assert.equal(view.queryByTestId('pl-label-refusal'), null, 'was refused: "A line carries location "Twin"…"');
      });

      test('the same entry inside March still refuses, with no figure', async () => {
        const view = marchPl([sale('march-twin', '2026-03-20', 'Twin', 900, currency), sale('march-tlv', '2026-03-05', 'TLV', 4_000, currency)]);
        const alert = await waitFor(() => view.getByTestId('pl-label-refusal'), { timeout: 10_000 });
        assert.match(alert.textContent || '', /"Twin"/);
        assert.ok(!(document.body.textContent || '').includes(march), 'no figure beside the refusal');
      });
    });
  }

  test('the check reads the periods given: the comparison counts, the rest of history does not', () => {
    const entries = [sale('jan-twin', '2026-01-10', 'Twin', 900, 'USD'), sale('march-tlv', '2026-03-05', 'TLV', 4_000, 'USD')];
    assert.equal(sharedLabelRefusal(entries, TLV, nodes, [MARCH]), null, 'March alone');
    assert.match(String(sharedLabelRefusal(entries, TLV, nodes, [MARCH, { start: '2026-01-01', end: '2026-01-31' }])), /"Twin"/, 'with January as the comparison');
    assert.match(String(sharedLabelRefusal(entries, TLV, nodes)), /"Twin"/, 'no periods: every entry, as before');
  });
});
