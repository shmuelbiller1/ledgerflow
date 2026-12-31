/**
 * Usage (Strategy 7 + L-15): value-aligned meters (companies/entities, accounting-firm clients,
 * monthly payment volume, people with access, document storage) while confirming
 * ledger entries are unlimited on standard plans.
 */
import { aiCreditBalance } from '../lib/aiCredits';
import './helpers/dom';
import test, { after, afterEach, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import React from 'react';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import UsagePanel from '../components/platform/settings/UsagePanel';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetchWithBodies } from './helpers/dom';
import { getSupabase } from '../lib/db/client';
import { quotaMeterId } from '../server/quotaMeter';

import { BRAND_NAME } from '../config/brand';
describe('Against the database', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_usage_${crypto.randomBytes(4).toString('hex')}`;
  const owner = `owner_usage_${crypto.randomBytes(4).toString('hex')}`;
  let server: Server;
  let base = '';
  let db: import('../server/db/pgFirestore').Firestore;

  before(async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    const express = (await import('express')).default;
    const { workspaceRouter } = await import('../server/routes/workspaceRoutes');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ currency: 'USD', uid: owner, name: 'Usage', plan: 'growth', members: [owner, 'view-1'], roles: { 'view-1': 'viewer' }, currentStorageMb: 12 });
    for (let i = 0; i < 3; i++) await db.collection('transactions').doc(`${ws}_t${i}`).set({ workspaceId: ws, date: '2026-01-01', status: i === 2 ? 'draft' : 'completed', lines: i === 2 ? [] : [{ accountId: 'usage-debit', amountCents: 1 }, { accountId: 'usage-credit', amountCents: -1 }] });
    const app = express();
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid')) }; next(); });
    app.use('/api/v1/workspaces', workspaceRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    for (const table of ['transactions', 'quotaMeters', 'projects', 'payments', 'agentGrants', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1 or id like $1 || '_%'`, [ws]);
    await db.terminate();
  });

  test('value-aligned meters and uncapped entries; a viewer reads it, an outsider does not', async () => {
    const get = (uid: string) => fetch(`${base}/api/v1/workspaces/${ws}/usage`, { headers: { 'x-test-uid': uid } });
    const res = await get('view-1');
    const body = await res.json() as { usage: Record<string, unknown> };
    const { markup: _markup, ...publicCredits } = aiCreditBalance({ plan: 'growth' }, 0);
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(body.usage, {
      plan: 'growth',
      planSource: 'plan_override',
      grantExpiresAt: null,
      tester: false,
      hasSubscription: false,
      paymentStatus: null,
      unlimited: false,
      // QT1: only the month's manually written entries count (none of the three seeded rows is one; the
      // quota middleware counts the same way, so the screen and the refusal agree)
      entries: { used: 0, limit: null },
      entities: { used: 1, limit: 10 },
      firmClients: { used: 0, limit: 5 },
      paymentVolumeCents: { used: 0, limit: 5_000_000, currency: 'USD', uncounted: 0, platformFeeBps: 35, reliable: true },
      seats: { used: 2, limit: 5 },
      storageMb: { used: 12, limit: 5000 },
      // SBX-2 Part 7: this month's assistant use against the growth plan's allowance
      assistant: { month: new Date().toISOString().slice(0, 7), turns: 0, modelTurns: 0, inputTokens: 0, outputTokens: 0, unpricedTurns: 0, failedToday: 0, limits: { modelTurns: null },
        credits: publicCredits },
      connectedApps: { apps: 0, requests: 0, proposals: 0 },
    });
    assert.equal((await get('stranger')).status, 403);
  });

  test('D14: what connected apps did today is counted apart from the assistant’s own cost', async () => {
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    const grant = (id: string, status: string, usage: object, workspaceId = ws) => db.collection('agentGrants').doc(`${ws}_${id}`).set({ workspaceId, status, usage });
    await grant('a', 'active', { day: day(0), requests: 40, evidence: 0, proposals: 3 });
    await grant('b', 'revoked', { day: day(0), requests: 2, evidence: 0, proposals: 1 });
    await grant('c', 'active', { day: day(1), requests: 900, evidence: 0, proposals: 20 });
    await grant('d', 'active', { day: day(0), requests: 7, evidence: 0, proposals: 7 }, `${ws}_other`);
    const usage = (await (await fetch(`${base}/api/v1/workspaces/${ws}/usage`, { headers: { 'x-test-uid': 'view-1' } })).json() as { usage: { connectedApps: object; assistant: Record<string, unknown> } }).usage;
    assert.deepEqual(usage.connectedApps, { apps: 2, requests: 42, proposals: 4 }, 'today, these books, also the connection revoked today');
    assert.deepEqual([usage.assistant.modelTurns, 'costCents' in usage.assistant, 'providerCostCents' in usage.assistant], [0, false, false], 'none of it is Flo’s cost, and no cost fields are shown');
  });

  test('payments recorded by hand are not online payments, and unlike currencies are never added up', async () => {
    const month = new Date().toISOString().slice(0, 7);
    for (const [currency, amountCents] of [['JPY', 10_000], ['KWD', 10_000]] as const) {
      await db.collection('payments').doc(`${ws}_${currency}`).set({ workspaceId: ws, currency, amountCents, status: 'posted', paymentDate: `${month}-01` });
    }
    const read = async () => (await (await fetch(`${base}/api/v1/workspaces/${ws}/usage`, { headers: { 'x-test-uid': 'view-1' } })).json() as { usage: { paymentVolumeCents: { used: number; uncounted: number } } }).usage.paymentVolumeCents;
    assert.deepEqual([(await read()).used, (await read()).uncounted], [0, 0]);
    for (const currency of ['JPY', 'KWD']) await db.collection('payments').doc(`${ws}_${currency}`).update({ metadata: { stripeSessionId: `cs_${currency}` }, ...(currency === 'KWD' ? { exchangeRate: 3 } : {}) });
    // 10.000 dinar at 3 dollars = $30.00; the yen payment has no rate, so it is named and not guessed
    assert.deepEqual([(await read()).used, (await read()).uncounted], [3_000, 1]);
  });

  test('legacy rental cap is ignored without changing stored workspace data', async () => {
    const legacy = { maxRentalUnits: 1, extraRentalUnits: 2, rentalUnits: ['a', 'b', 'c'] };
    await db.collection('workspaces').doc(ws).update(legacy);
    const response = await fetch(`${base}/api/v1/workspaces/${ws}/usage`, { headers: { 'x-test-uid': 'view-1' } });
    assert.equal(response.status, 200);
    assert.ok(!('rentalUnits' in ((await response.json()) as { usage: object }).usage));
    const stored = (await db.collection('workspaces').doc(ws).get()).data()!;
    assert.equal(stored.maxRentalUnits, legacy.maxRentalUnits);
    assert.equal(stored.extraRentalUnits, legacy.extraRentalUnits);
    assert.deepEqual(stored.rentalUnits, legacy.rentalUnits);
  });

  test('old malformed project rent data cannot break the usage response', async () => {
    await db.collection('workspaces').doc(ws).update({ rentalUnits: [] });
    const projects = [
      { id: `${ws}_bad-rent`, workspaceId: ws, monthlyRentCents: 'not a number' },
      { id: `${ws}_fractional-rent`, workspaceId: ws, monthlyRentCents: 125.5 },
      { id: `${ws}_large-rent`, workspaceId: ws, monthlyRentCents: '9'.repeat(200) },
      { id: `${ws}_unit`, workspaceId: ws, unitType: 'rental_unit' },
    ];
    for (const project of projects) await db.collection('projects').doc(project.id).set(project);
    const response = await fetch(`${base}/api/v1/workspaces/${ws}/usage`, { headers: { 'x-test-uid': 'view-1' } });
    assert.equal(response.status, 200);
    assert.ok(!('rentalUnits' in ((await response.json()) as { usage: object }).usage), 'rent on a project is not a plan meter');
  });

  // QT1: the screen reads the counter the quota gate refuses from — not a count of ledger rows. A workspace with
  // a quota sees this month's metered entries; seeding ledger rows changes nothing, so the two cannot disagree.
  test('entries is this month\'s counter, with the cap the gate would refuse at, and ledger rows do not move it', async () => {
    // the counter's own id, as the gate writes it, so the screen and the refusal read the same row
    const month = new Date().toISOString().slice(0, 7);
    const meterId = quotaMeterId(ws, month);
    await db.collection('workspaces').doc(ws).update({ apiQuotaMonthlyLimitCents: 25_000 });
    await db.collection('quotaMeters').doc(meterId).set({ workspaceId: ws, month, count: 7, cutoverFrom: month });
    const read = async () => ((await (await fetch(`${base}/api/v1/workspaces/${ws}/usage`, { headers: { 'x-test-uid': 'view-1' } })).json()) as { usage: { entries: { used: number; limit: number | null } } }).usage.entries;
    assert.deepEqual(await read(), { used: 7, limit: 250 }, '7 of 250: one entry per dollar of the 25,000-cent quota');
    // more ledger rows than the quota allows: the screen still shows the counter, because that is what gates
    for (let i = 0; i < 3; i++) await db.collection('transactions').doc(`${ws}_qt1_${i}`).set({ workspaceId: ws, date: '2026-02-01', status: 'completed', metadata: { entryClass: 'manual' }, createdAt: new Date().toISOString(),
      lines: [{ accountId: 'usage-debit', amountCents: 1 }, { accountId: 'usage-credit', amountCents: -1 }] });
    assert.deepEqual(await read(), { used: 7, limit: 250 }, 'rows written outside the gate do not move the meter');
    await db.collection('quotaMeters').doc(meterId).set({ workspaceId: ws, month, count: 250, cutoverFrom: month });
    assert.deepEqual(await read(), { used: 250, limit: 250 }, 'at the cap the screen says so, as the gate refuses');
    await db.collection('workspaces').doc(ws).update({ apiQuotaMonthlyLimitCents: 0 });
    assert.deepEqual(await read(), { used: 250, limit: null }, 'no quota configured: unlimited entries, the counter still shown');
  });
});

describe('Settings → Billing: usage', () => {
  afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('shows unlimited entries and warns that legacy resource indicators do not prove enforcement', async () => {
    setComponentWorkspace('owner');
    const calls = stubFetchWithBodies(200, {
      status: 'success',
      usage: {
        plan: 'free',
        unlimited: false,
        entries: { used: 420, limit: null },
        entities: { used: 1, limit: 1 },
        firmClients: { used: 0, limit: 1 },
        paymentVolumeCents: { used: 200_000, limit: 1_000_000, currency: 'USD', uncounted: 0, platformFeeBps: 50 },
        seats: { used: 1, limit: 1 },
        storageMb: { used: 410, limit: 500 },
        connectedApps: { apps: 2, requests: 1042, proposals: 4 },
      },
    });
    render(<UsagePanel />);
    await waitFor(() => assert.ok(screen.getByText('Usage on the Free plan')));
    assert.equal(calls[0].url, '/api/v1/workspaces/component-workspace/usage');
    assert.ok(screen.getByText(/420 journal entries this month · Unlimited entries/));
    assert.match(screen.getByText('People with access').closest('li')?.textContent || '', /1 of 1/, 'Free usage shows 1 of 1 seats');
    assert.equal(screen.queryByText('Rental units'), null, 'legacy rental caps never show as enforced');
    assert.ok(screen.getByText('$2,000.00 of $10,000.00'), 'online payments this month');
    assert.equal(screen.queryByText(/Your payments keep working/), null);
    assert.ok(screen.getByText(/Legacy resource figures are informational/));
    assert.equal(screen.queryByText(/new companies are refused/), null);
    assert.equal(screen.queryByText(/new people with access are refused/), null);
    assert.ok(screen.getByText('Near the displayed reference value.'), 'storage at 82%');
    assert.ok(screen.getByText(/Connected apps today: apps 2, requests 1,042, drafts 4\..*none of your AI credits/));
  });

  test('passing the plan amount for online payments is a calm notice, in the books\' own currency', async () => {
    setComponentWorkspace('owner');
    const usage = (volume: object) => ({ status: 'success', usage: { plan: 'free', unlimited: false, seats: { used: 0, limit: 1 }, storageMb: { used: 0, limit: 500 }, paymentVolumeCents: volume } });
    stubFetchWithBodies(200, usage({ used: 1_600_000, limit: 1_500_000, currency: 'JPY', uncounted: 0 }));
    const first = render(<UsagePanel />);
    await waitFor(() => assert.ok(screen.getByText('¥1,600,000 of ¥1,500,000')));
    assert.equal(screen.getByText('More than your plan includes. Your payments keep working.').getAttribute('role'), 'status');
    assert.equal(screen.queryByRole('alert'), null);
    first.unmount();
    stubFetchWithBodies(200, usage({ used: 5_000, limit: null, currency: 'KWD', uncounted: 2 }));
    render(<UsagePanel />);
    await waitFor(() => assert.ok(screen.getByText(/There is no exchange rate right now to compare it with your plan/)));
    assert.match(document.body.textContent || '', /5\.000/);
    assert.ok(screen.getByText(/no exchange rate: 2 online payments\./));
  });

  test('assistant AI use is shown against the plan; at the limit it says book answers still work', async () => {
    setComponentWorkspace('owner');
    stubFetchWithBodies(200, { status: 'success', usage: { plan: 'free', unlimited: false, seats: { used: 1, limit: 1 }, storageMb: { used: 0, limit: 500 },
      assistant: { month: '2026-11', turns: 80, modelTurns: 50, limits: { modelTurns: 50 },
        credits: { included: 250, granted: 0, used: 250, left: 0, resetsOn: '2026-12-01', unlimited: false } } } });
    render(<UsagePanel />);
    await waitFor(() => assert.ok(screen.getByText('Assistant answers using AI (this month)')));
    assert.ok(screen.getByText('50 of 50'));
    assert.ok(screen.getByText('AI credits (this month, reset Dec 01, 2026)'));
    assert.ok(screen.getByText('250 credits of 250 credits'));
    assert.ok(screen.getByText('AI credits left this month: 0'));
    assert.equal(screen.queryByText('Assistant AI cost (this month)'), null);
    const alerts = screen.getAllByRole('alert').map(a => a.textContent || '');
    assert.ok(alerts.some(text => /Answers read straight from your books still work/.test(text)));
  });

  test('does not show an incomplete cost estimate to the customer', async () => {
    setComponentWorkspace('owner');
    stubFetchWithBodies(200, { status: 'success', usage: { plan: 'growth', unlimited: false, seats: { used: 1, limit: 5 }, storageMb: { used: 0, limit: 500 },
      assistant: { month: '2026-11', turns: 5, modelTurns: 3, unpricedTurns: 2, limits: { modelTurns: 1000 },
        credits: { included: 5000, granted: 0, used: 5, left: 4995, resetsOn: '2026-12-01', unlimited: false } } } });
    render(<UsagePanel />);
    await waitFor(() => assert.ok(screen.getByText('AI credits (this month, reset Dec 01, 2026)')));
    assert.equal(screen.queryByText(/incomplete cost/i), null);
    assert.equal(screen.queryByText(/estimate/i), null);
  });

  test('AI credits replace the raw cost row: used of plan + granted, with the reset date and credits left', async () => {
    setComponentWorkspace('owner');
    stubFetchWithBodies(200, { status: 'success', usage: { plan: 'growth', unlimited: false, seats: { used: 1, limit: 5 }, storageMb: { used: 0, limit: 500 },
      assistant: { month: '2026-11', turns: 10, modelTurns: 5, limits: { modelTurns: 1000 },
        credits: { included: 5000, granted: 1000, used: 1200, left: 4800, resetsOn: '2026-12-01', unlimited: false } } } });
    render(<UsagePanel />);
    await waitFor(() => assert.ok(screen.getByText('AI credits (this month, reset Dec 01, 2026)')));
    assert.ok(screen.getByText('1,200 credits of 6,000 credits'));
    assert.ok(screen.getByText('AI credits left this month: 4,800'));
    assert.equal(screen.queryByText('Assistant AI cost (this month)'), null);
  });

  test('customers see credits only, with no provider cost, estimated cost, markup or 20%, for old and new answers', async () => {
    setComponentWorkspace('owner');
    const oldAnswer = { status: 'success', usage: { plan: 'growth', unlimited: false, seats: { used: 1, limit: 5 }, storageMb: { used: 0, limit: 500 },
      assistant: { month: '2026-11', turns: 4, modelTurns: 3, costCents: 12, providerCostCents: 11, limits: { modelTurns: 1000, costCents: 500 },
        credits: { included: 5000, granted: 0, used: 60, left: 4940, resetsOn: '2026-12-01', unlimited: false, markup: 0.2 } } } };
    const newAnswer = { status: 'success', usage: { plan: 'growth', unlimited: false, seats: { used: 1, limit: 5 }, storageMb: { used: 0, limit: 500 },
      assistant: { month: '2026-11', turns: 4, modelTurns: 3, limits: { modelTurns: 1000 },
        credits: { included: 5000, granted: 0, used: 60, left: 4940, resetsOn: '2026-12-01', unlimited: false } } } };
    for (const answer of [oldAnswer, newAnswer]) {
      stubFetchWithBodies(200, answer);
      const view = render(<UsagePanel />);
      await waitFor(() => assert.ok(screen.getByText('AI credits (this month, reset Dec 01, 2026)')));
      assert.ok(screen.getByText('60 credits of 5,000 credits'));
      assert.ok(screen.getByText('AI credits left this month: 4,940'));
      const text = document.body.textContent || '';
      for (const forbidden of ['Provider cost', 'US cents', 'Credits charged this month', '20%', 'markup', 'AI cost and credits']) {
        assert.equal(text.includes(forbidden), false, forbidden);
      }
      assert.equal(screen.queryByRole('alert'), null);
      view.unmount();
    }
  });

  test('AI credits just under the limit are not shown as reached (compared unrounded, like the server)', async () => {
    setComponentWorkspace('owner');
    stubFetchWithBodies(200, { status: 'success', usage: { plan: 'growth', unlimited: false, seats: { used: 1, limit: 5 }, storageMb: { used: 0, limit: 500 },
      assistant: { month: '2026-11', turns: 10, modelTurns: 5, limits: { modelTurns: 1000 },
        credits: { included: 5000, granted: 0, used: 4999.6, left: 0, resetsOn: '2026-12-01', unlimited: false } } } });
    render(<UsagePanel />);
    await waitFor(() => assert.ok(screen.getByText('AI credits (this month, reset Dec 01, 2026)')));
    assert.ok(!screen.queryAllByRole('alert').some(a => /AI limit for this month is reached/.test(a.textContent || '')));
  });

  test('shows the effective grant source, expiry, and separate Stripe billing status', async () => {
    setComponentWorkspace('owner');
    stubFetchWithBodies(200, { status: 'success', usage: { plan: 'pro', planSource: 'platform_grant', grantExpiresAt: '2027-06-30T00:00:00.000Z',
      tester: true, hasSubscription: true, paymentStatus: 'active', unlimited: true, seats: { used: 1, limit: 10 }, storageMb: { used: 0, limit: 500 },
      assistant: { month: '2026-11', turns: 10, modelTurns: 20, limits: { modelTurns: 50 } } } });
    render(<UsagePanel />);
    await waitFor(() => assert.ok(screen.getByText(/Access policy: platform grant \(tester access\).*through Jun 30, 2027/)));
    assert.ok(screen.getByRole('note').textContent?.includes('do not cancel it or stop its charges'));
    assert.ok(screen.getByText('Assistant answers using AI (this month)'));
    assert.ok(screen.queryByText(/no limits apply to this workspace/i) === null, 'tester AI safety limits are not hidden by the complimentary access notice');
  });

  test('no limits: said in one line', async () => {
    setComponentWorkspace('owner');
    stubFetchWithBodies(200, { status: 'success', usage: { plan: 'pro', unlimited: true, entries: { used: 1, limit: null }, seats: { used: 1, limit: 25 }, storageMb: { used: 0, limit: 25000 } } });
    render(<UsagePanel />);
    await waitFor(() => assert.ok(screen.getByText(`Free access (given by ${BRAND_NAME}): workspace plan capacity limits are waived.`)));
  });
});
