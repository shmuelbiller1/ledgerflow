/**
 * A-123: Sales-rep commission rates by item group (`SalesRep.groupRates`).
 *
 * Hand-worked figures:
 *  - USD (2 decimals): Invoice INV-USD-1 total $1,100.00 (110_000c), tax $100.00 (10_000c), net $1,000.00 (100_000c):
 *      Hardware $600.00 (60_000c, 8%)   -> 4_800c ($48.00)
 *      Software $300.00 (30_000c, 12%)  -> 3_600c ($36.00)
 *      Consulting $100.00 (10_000c, 5%) ->   500c ($5.00)
 *      Full payment $1,100.00 -> commission = 8_900c ($89.00)
 *      50% partial payment $550.00 (55_000c, net 50_000c) -> 2_400 + 1_800 + 250 = 4_450c ($44.50)
 *  - JPY (0 decimals): Invoice INV-JPY-1 total ¥220,000, tax ¥20,000, net ¥200,000:
 *      Hardware ¥150,000 (8%)     -> ¥12,000 (12_000 yen)
 *      Accessories ¥50,000 (0%)   -> ¥0 (verifies 0% group override does not fall back to default 5%)
 *      Total commission           -> ¥12,000 (12_000 yen)
 *  - KWD (3 decimals): Invoice INV-KWD-1 total KWD 105.000 (105_000 fils), tax KWD 5.000 (5_000 fils), net KWD 100.000 (100_000 fils):
 *      Software KWD 40.000 (40_000 fils, 12%) -> 4_800 fils (KWD 4.800)
 *      Hardware KWD 60.000 (60_000 fils, 8%)  -> 4_800 fils (KWD 4.800)
 *      Total commission                       -> 9_600 fils (KWD 9.600)
 */
import './helpers/dom';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Firestore } from '../server/db/firestore';
import { commissionLines, salesRepsProblem, type CommissionCatalogueItem, type SalesRep } from '../lib/salesReps';
import { SalesRepError, setSalesReps } from '../server/services/salesRepService';
import SalesRepsSettings from '../components/platform/settings/SalesRepsSettings';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import { stubFetchWithBodies } from './helpers/dom';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { MemoryDb } from './helpers/commandTestUtils';
import { makeCustomer, makeInvoice, makePayment } from './fixtures';

const catalogue: CommissionCatalogueItem[] = [
  { id: 'item-hw', category: 'Hardware' },
  { id: 'item-sw', category: 'Software' },
  { id: 'item-acc', category: 'Accessories' },
  { id: 'item-svc', category: 'Consulting' },
];

describe('A-123: Sales-rep groupRates validation and server persistence', () => {
  it('validates groupRates bounds, decimals, and case-insensitive duplicate group keys', () => {
    const valid: SalesRep = {
      id: 'sr_aaaaaaaa',
      name: 'Dana',
      commissionPercent: 5,
      customerIds: ['c1'],
      groupRates: { Hardware: 8, Software: 12.5, Accessories: 0 },
    };
    assert.equal(salesRepsProblem([valid]), null);
    assert.match(
      String(salesRepsProblem([{ ...valid, groupRates: { Hardware: 8, ' hardware ': 12 } }])),
      /twice/i,
    );
    assert.match(
      String(salesRepsProblem([{ ...valid, groupRates: { Hardware: -1 } }])),
      /between 0 and 100/,
    );
    assert.match(
      String(salesRepsProblem([{ ...valid, groupRates: { Hardware: 8.125 } }])),
      /two decimals/,
    );
  });

  it('setSalesReps persists trimmed groupRates, preserves known rep ids, enforces roles, and writes audit log', async () => {
    const db = new MemoryDb();
    db.seed('workspaces/ws_a123', {
      id: 'ws_a123',
      name: 'A-123 Books',
      uid: 'owner-1',
      members: ['owner-1', 'acct-1', 'book-1'],
      roles: { 'owner-1': 'owner', 'acct-1': 'accountant', 'book-1': 'bookkeeper' },
    });

    // Bookkeeper refused (403)
    await assert.rejects(
      () => setSalesReps(db as unknown as Firestore, {
        workspaceId: 'ws_a123',
        uid: 'book-1',
        reps: [{ name: 'Dana', commissionPercent: 5, groupRates: { Hardware: 8 } }],
      }),
      (err: unknown) => err instanceof SalesRepError && err.status === 403,
    );

    // Owner saves rep with trimmed groupRates
    const created = await setSalesReps(db as unknown as Firestore, {
      workspaceId: 'ws_a123',
      uid: 'owner-1',
      email: 'owner@a123.test',
      reps: [{
        name: 'Dana Levi',
        commissionPercent: 5,
        customerIds: ['c1', 'c2'],
        groupRates: { ' Hardware ': 8, Software: 12, Accessories: 0 },
      }],
    });
    assert.equal(created.reps.length, 1);
    assert.match(created.reps[0].id, /^sr_[0-9a-f]{12}$/);
    assert.deepEqual(created.reps[0].groupRates, { Hardware: 8, Software: 12, Accessories: 0 });
    assert.deepEqual(created.reps[0].customerIds, ['c1', 'c2']);

    const storedWs = db.read('workspaces/ws_a123') as { salesReps: SalesRep[] };
    assert.deepEqual(storedWs.salesReps[0].groupRates, { Hardware: 8, Software: 12, Accessories: 0 });

    // Accountant updates commissionPercent while preserving id and updating groupRates
    const updated = await setSalesReps(db as unknown as Firestore, {
      workspaceId: 'ws_a123',
      uid: 'acct-1',
      email: 'acct@a123.test',
      reps: [{
        id: created.reps[0].id,
        name: 'Dana Levi',
        commissionPercent: 6,
        customerIds: ['c1'],
        groupRates: { Hardware: 9.5, Software: 12 },
      }],
    });
    assert.equal(updated.reps[0].id, created.reps[0].id);
    assert.deepEqual(updated.reps[0].groupRates, { Hardware: 9.5, Software: 12 });
    assert.equal(db.entries('auditLogs').length, 2);
  });
});

describe('A-123: Hand-worked multi-currency groupRates commissions (USD, JPY, KWD)', () => {
  const dana: SalesRep = {
    id: 'sr_dana0001',
    name: 'Dana',
    commissionPercent: 5,
    customerIds: ['c1'],
    groupRates: { Hardware: 8, Software: 12, Accessories: 0 },
  };

  it('computes exact whole-minor-unit commissions in USD (2 dec), JPY (0 dec), and KWD (3 dec)', () => {
    // 1. USD (2 decimals): full ($1,100 -> $89.00) and 50% partial ($550 -> $44.50)
    const invUsd = makeInvoice({
      id: 'inv-usd-1',
      number: 'INV-USD-1',
      customerId: 'c1',
      customerName: 'Acme Corp',
      amountCents: 110_000,
      taxAmountCents: 10_000,
      items: [
        { id: 'l1', description: 'Server rack', quantity: 1, rateCents: 60_000, amountCents: 60_000, accountId: 'acc-rev', itemId: 'item-hw' },
        { id: 'l2', description: 'Annual license', quantity: 1, rateCents: 30_000, amountCents: 30_000, accountId: 'acc-rev', itemId: 'item-sw' },
        { id: 'l3', description: 'Onboarding', quantity: 1, rateCents: 10_000, amountCents: 10_000, accountId: 'acc-rev', itemId: 'item-svc' },
      ],
    });
    const usdPayments = [
      makePayment({
        id: 'p-usd-full',
        date: '2026-11-05',
        currency: 'USD',
        allocations: [{ documentId: 'inv-usd-1', documentType: 'invoice', amountCents: 110_000 }] as never,
      }),
      makePayment({
        id: 'p-usd-half',
        date: '2026-11-10',
        currency: 'USD',
        allocations: [{ documentId: 'inv-usd-1', documentType: 'invoice', amountCents: 55_000 }] as never,
      }),
    ];
    const usdLines = commissionLines([dana], [invUsd], usdPayments, '2026-11-01', '2026-11-30', catalogue, 'USD');
    assert.deepEqual(
      usdLines.map(l => [l.paymentId, l.paidCents, l.netCents, l.commissionCents]),
      [
        ['p-usd-full', 110_000, 100_000, 8_900], // 4_800 + 3_600 + 500 = 8_900c ($89.00)
        ['p-usd-half', 55_000, 50_000, 4_450],   // 2_400 + 1_800 + 250 = 4_450c ($44.50)
      ],
    );

    // 2. JPY (0 decimals): ¥220,000 gross, ¥20,000 tax, ¥200,000 net -> ¥150,000 @ 8% (¥12,000) + ¥50,000 @ 0% (¥0) = ¥12,000
    const invJpy = makeInvoice({
      id: 'inv-jpy-1',
      number: 'INV-JPY-1',
      customerId: 'c1',
      customerName: 'Tokyo Retail KK',
      amountCents: 220_000,
      taxAmountCents: 20_000,
      items: [
        { id: 'lj1', description: 'POS Terminal', quantity: 1, rateCents: 150_000, amountCents: 150_000, accountId: 'acc-rev', itemId: 'item-hw' },
        { id: 'lj2', description: 'Cable kit', quantity: 1, rateCents: 50_000, amountCents: 50_000, accountId: 'acc-rev', itemId: 'item-acc' },
      ],
    });
    const jpyLines = commissionLines(
      [dana],
      [invJpy],
      [makePayment({
        id: 'p-jpy-1',
        date: '2026-11-12',
        currency: 'JPY',
        allocations: [{ documentId: 'inv-jpy-1', documentType: 'invoice', amountCents: 220_000 }] as never,
      })],
      '2026-11-01',
      '2026-11-30',
      catalogue,
      'JPY',
    );
    assert.deepEqual(
      jpyLines.map(l => [l.paidCents, l.netCents, l.commissionCents]),
      [[220_000, 200_000, 12_000]],
    );

    // 3. KWD (3 decimals): KWD 105.000 gross, KWD 5.000 tax, KWD 100.000 net -> 40_000 @ 12% (4_800) + 60_000 @ 8% (4_800) = 9_600 fils
    const invKwd = makeInvoice({
      id: 'inv-kwd-1',
      number: 'INV-KWD-1',
      customerId: 'c1',
      customerName: 'Kuwait Trading Co',
      amountCents: 105_000,
      taxAmountCents: 5_000,
      items: [
        { id: 'lk1', description: 'ERP Module', quantity: 1, rateCents: 40_000, amountCents: 40_000, accountId: 'acc-rev', itemId: 'item-sw' },
        { id: 'lk2', description: 'Scanner Unit', quantity: 1, rateCents: 60_000, amountCents: 60_000, accountId: 'acc-rev', itemId: 'item-hw' },
      ],
    });
    const kwdLines = commissionLines(
      [dana],
      [invKwd],
      [makePayment({
        id: 'p-kwd-1',
        date: '2026-11-15',
        currency: 'KWD',
        allocations: [{ documentId: 'inv-kwd-1', documentType: 'invoice', amountCents: 105_000 }] as never,
      })],
      '2026-11-01',
      '2026-11-30',
      catalogue,
      'KWD',
    );
    assert.deepEqual(
      kwdLines.map(l => [l.paidCents, l.netCents, l.commissionCents]),
      [[105_000, 100_000, 9_600]],
    );
  });
});

describe('A-123: Settings → Sales reps preserves and edits groupRates', () => {
  afterEach(async () => {
    cleanup();
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  it('preserves existing groupRates on edit and sends new item-group overrides on save', async () => {
    const existing: SalesRep = {
      id: 'sr_aaaaaaaa',
      name: 'Dana',
      commissionPercent: 5,
      customerIds: ['c1'],
      groupRates: { Hardware: 8 },
    };
    const ws = setComponentWorkspace('owner');
    useAuthStore.setState({ workspaces: [{ ...ws, currency: 'USD', salesReps: [existing] }] });
    useLedgerStore.setState({ customers: [makeCustomer({ id: 'c1', name: 'Acme Ltd' })] });
    const calls = stubFetchWithBodies(200, {
      status: 'success',
      reps: [{ ...existing, groupRates: { Hardware: 8, Software: 12 } }],
    });

    render(<SalesRepsSettings />);
    assert.ok(screen.getByText(/Hardware: 8%/));

    fireEvent.click(screen.getByRole('button', { name: /Change Dana/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Add item-group rate' }));
    const groupInputs = screen.getAllByLabelText('Item group');
    const rateInputs = screen.getAllByLabelText('Group rate, %');
    fireEvent.change(groupInputs[1], { target: { value: 'Software' } });
    fireEvent.change(rateInputs[1], { target: { value: '12' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save sales rep' }));
    await waitFor(() => assert.equal(calls.length, 1));
    const sent = calls[0].body as { reps: SalesRep[] };
    assert.deepEqual(sent.reps[0].groupRates, { Hardware: 8, Software: 12 });
  });
});
