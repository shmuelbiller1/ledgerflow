import './helpers/dom';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { computeBillRetentionReport } from '../lib/billRetention';
import BillRetentionReportView from '../components/reporting/BillRetentionReportView';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';

describe('A-127 retention (holdback) tracking on milestone bills', () => {
  afterEach(() => {
    cleanup();
    useLedgerStore.setState({ bills: [], projects: [] });
  });

  test('computes past-due, upcoming and released holdbacks strictly per currency without modifying bill amounts', () => {
    const bills = [
      {
        id: 'b1', uid: 'u1', workspaceId: 'ws1', vendorId: 'v1', vendorName: 'BuildCo',
        number: 'B-101', date: '2026-08-01', dueDate: '2026-09-01', amountCents: 500_000, currency: 'USD',
        status: 'unpaid' as const, splits: [], createdAt: '2026-08-01',
        metadata: { retention: { heldCents: 50_000, releaseDate: '2026-10-01', project: 'Tower North' } },
      },
      {
        id: 'b2', uid: 'u1', workspaceId: 'ws1', vendorId: 'v2', vendorName: 'Electra Ltd',
        number: 'B-102', date: '2026-09-01', dueDate: '2026-10-01', amountCents: 200_000, currency: 'ILS',
        status: 'paid' as const, splits: [], createdAt: '2026-09-01',
        metadata: { retention: { heldCents: 20_000, releaseDate: '2026-12-01', project: 'Tel Aviv Campus' } },
      },
    ];

    const res = computeBillRetentionReport(bills, '2026-10-23', 'USD');
    assert.equal(res.rows.length, 2);
    assert.equal(res.rows[0].state, 'past-due');
    assert.equal(res.rows[0].netPayableBeforeReleaseCents, 450_000);
    assert.deepEqual(res.totalsByCurrency, [
      { currency: 'ILS', grossCents: 200_000, heldOpenCents: 20_000, pastDueCents: 0, releasedCents: 0 },
      { currency: 'USD', grossCents: 500_000, heldOpenCents: 50_000, pastDueCents: 50_000, releasedCents: 0 },
    ]);

    useAuthStore.setState({ isGuest: true, user: null, currentWorkspaceId: null } as never);
    useLedgerStore.setState({ bills, projects: [] });
    render(<BillRetentionReportView />);
    assert.ok(screen.getByText('Retention (Holdbacks) on Milestone Bills'));
    // the screen opens on today's date; the same fixed day as above, or B-102 (released 1 Dec) is due too from
    // 1 Dec 2026 on (first seen in the Pacific/Auckland run, a day ahead of UTC)
    const asOf = screen.getByLabelText('As of date (release due check)');
    fireEvent.change(asOf, { target: { value: '2026-10-23' } });
    assert.equal(screen.getAllByText('Due for release').length, 1, 'only B-101 on 23 Oct');
    fireEvent.change(asOf, { target: { value: '2026-12-01' } });
    assert.equal(screen.getAllByText('Due for release').length, 2, 'B-102 as well on its release day');
  });

  test('a bill for two jobs: each job keeps its own share, and a holdback paid out later was still held before', () => {
    // 700.00 for the Barn, 300.00 for the Boathouse, 100.01 held: 70.01 and 30.00
    const bill = {
      id: 'b1', uid: 'u1', workspaceId: 'ws1', vendorId: 'v1', vendorName: 'Alder Timber', number: 'B-1', date: '2026-03-10', dueDate: '2026-04-10',
      amountCents: 100_000, currency: 'EUR', status: 'unpaid' as const, createdAt: '2026-03-10',
      splits: [{ accountId: 'costs', amountCents: 70_000, dimensions: { project: 'p1' } }, { accountId: 'costs', amountCents: 30_000, dimensions: { project: 'Boathouse' } }],
      metadata: { retention: { heldCents: 10_001, releaseDate: '2026-06-01', releasedAt: '2026-07-01' } },
    };
    const on = (day: string) => computeBillRetentionReport([bill] as never, day, 'EUR', [], [{ id: 'p1', name: 'Barn' }]);
    assert.deepEqual(on('2026-05-01').rows.map(r => [r.project, r.jobs, r.state]), [['Barn, Boathouse', [{ project: 'Barn', heldCents: 7_001 }, { project: 'Boathouse', heldCents: 3_000 }], 'upcoming']]);
    assert.deepEqual(['2026-06-15', '2026-07-01'].map(day => on(day).rows[0].state), ['past-due', 'released']);
    assert.equal(on('2026-06-15').totalsByCurrency[0].heldOpenCents, 10_001);
    assert.deepEqual(on('2026-03-09').rows, [], 'no bill yet');
  });
});
