/**
 * RCC-1: the same question gets the same answer from every consumer, on real PostgreSQL.
 *
 * One set of books (helpers/rcc1Books.ts) where every property, project and department carries a different amount,
 * read through the real routers: the report routes on both mounts (/api/v1/reports and /api/reports), the registered
 * report in JSON, CSV and XLSX, Flo's read tools (run_report, explain_number, ask_books) through the sandbox door, and
 * the P&L screen with its Excel export. Every figure is hand-worked in the fixture's header, so a filter that is
 * dropped (the whole company), broadened or read as another value fails. Filters a report cannot honour are refused
 * with a reason, never ignored. Run in USD (2 decimals) and JPY (no decimals).
 */
import './helpers/dom';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import test, { after, afterEach, before, describe } from 'node:test';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type express from 'express';
import type { Firestore } from '../server/db/firestore';
import { seedSandbox } from './helpers/sandbox';
import { RCC1_ACCOUNTS, RCC1_EXPECTED, RCC1_NODES, RCC1_P1_CASH, RCC1_PERIOD as P, removeRcc1Books, seedRcc1Books } from './helpers/rcc1Books';
import { setComponentWorkspace } from './helpers/componentFixtures';
import ProfitAndLossView from '../components/ledger/ProfitAndLossView';
import CashFlowView from '../components/ledger/CashFlowView';
import GeneralLedgerView from '../components/ledger/GeneralLedgerView';
import { StatementColumns } from '../components/ledger/StatementColumns';
import { plLabelLink } from '../lib/labelBreakdown';
import { createWorkbook } from '../lib/excelExport';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { getSupabase } from '../lib/db/client';
import type { ChartAccount, DimensionNode, Transaction } from '../types';

const url = process.env.LF_TEST_DATABASE_URL;
const nodeFetch = globalThis.fetch;
const OWNER = 'rcc1-owner';
const VIEWER = 'rcc1-viewer';

type Figures = { income: number; cogs: number; expense: number; net: number };
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The questions every consumer is asked, with the canonical form the server must say it applied. */
const CASES: Array<{ labels: string; canonical: string; expected: Figures }> = [
  { labels: 'property=P1', canonical: 'property=P1', expected: RCC1_EXPECTED.p1 },
  { labels: 'property=P1|P2', canonical: 'property=P1|P2', expected: RCC1_EXPECTED.p1OrP2 },
  { labels: 'property=P1;project=ROOF', canonical: 'property=P1;project=ROOF', expected: RCC1_EXPECTED.p1AndRoof },
  { labels: 'project=ROOF;property!=P2', canonical: 'project=ROOF;property!=P2', expected: RCC1_EXPECTED.roofNotP2 },
  { labels: 'property=NORTH*', canonical: 'property=NORTH*', expected: RCC1_EXPECTED.p1OrP2 },
  { labels: 'department=FRONT', canonical: 'department=FRONT', expected: RCC1_EXPECTED.front },
  { labels: 'department=BACK', canonical: 'department=BACK', expected: RCC1_EXPECTED.back },
];

for (const currency of ['USD', 'JPY'] as const) {
  const digits = currency === 'JPY' ? 0 : 2;
  /** a money cell of a CSV or XLSX file (major units) back to minor units */
  const minor = (major: unknown) => Math.round(Number(major) * 10 ** digits);

  describe(`RCC-1 report-consumer contract on PostgreSQL (${currency})`, { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
    const ws = `ws_rcc1_${currency.toLowerCase()}_${crypto.randomBytes(4).toString('hex')}`;
    const otherWs = `${ws}_other`;
    let db: Firestore;
    let server: Server;
    let base = '';
    let sandboxId = '';
    let id: (key: string) => string = k => k;
    const plAccounts = () => ['sales', 'cogs', 'repairs', 'fees'].map(k => id(k));

    before(async () => {
      process.env.DATABASE_URL = url;
      const express = (await import('express')).default;
      db = (await import('../server/db/firestore')).getDb();
      ({ id } = await seedRcc1Books(db, ws, currency, { owner: OWNER, viewer: VIEWER }));
      // books the owner is not a member of
      await db.collection('workspaces').doc(otherWs).set({ uid: 'someone-else', members: ['someone-else'], name: 'Other', currency });
      sandboxId = await seedSandbox(db, ws, OWNER);
      const { createReportRouter } = await import('../server/routes/reportRoutes');
      const { createBalanceRouter } = await import('../server/routes/balanceRoutes');
      const { createSandboxPersonRouter } = await import('../server/routes/sandboxRoutes');
      const { apiAuthenticate } = await import('../server/auth/apiAuthenticate');
      const { authenticate } = await import('../server/http/serverKit');
      const app = express();
      app.use(express.json());
      // test-only identity from a header; without one, the mount's real sign-in check answers (as server.ts mounts them)
      const signIn = (real: express.RequestHandler): express.RequestHandler => (req, res, next) => {
        const uid = req.header('x-test-uid');
        if (!uid) return real(req, res, next);
        Object.assign(req, { user: { uid, aal: 'aal2' } });
        next();
      };
      const reports = createReportRouter(db);
      app.use('/api/v1/reports', signIn(apiAuthenticate), reports);
      app.use('/api/reports', signIn(authenticate), reports);
      app.use('/api/v1/balances', signIn(apiAuthenticate), createBalanceRouter(db));
      app.use('/api/v1/workspaces/:workspaceId/sandboxes', signIn(authenticate), createSandboxPersonRouter(db, { turnRateLimit: (_req, _res, next) => next() }));
      server = app.listen(0, '127.0.0.1');
      await new Promise<void>(resolve => server.once('listening', resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    after(async () => {
      server?.close();
      await db.pool.query('delete from sandbox.sandboxes where id = $1', [sandboxId]).catch(() => {});
      await removeRcc1Books(db, ws);
      await removeRcc1Books(db, otherWs);
      getSupabase().realtime.disconnect();
      await getSupabase().auth.dispose();
      await db.terminate();
    });

    const send = async (path: string, init: RequestInit & { uid?: string | null } = {}) => {
      const { uid = OWNER, ...rest } = init;
      const headers = new Headers(rest.headers);
      if (uid) headers.set('x-test-uid', uid);
      const res = await nodeFetch(`${base}${path}`, { ...rest, headers });
      const text = await res.text();
      let body: Json | string = text;
      try { body = JSON.parse(text) as Json; } catch { /* CSV */ }
      return { status: res.status, body, res };
    };
    const report = (path: string, params: Record<string, string>, opts: { uid?: string | null; mount?: string; workspaceId?: string } = {}) =>
      send(`${opts.mount ?? '/api/v1/reports'}/${path}?${new URLSearchParams({ workspaceId: opts.workspaceId ?? ws, ...params })}`, { uid: opts.uid });
    const ok = async (path: string, params: Record<string, string>, mount?: string) => {
      const r = await report(path, params, { mount });
      assert.equal(r.status, 200, `${path} ${JSON.stringify(params)}: ${JSON.stringify(r.body)}`);
      return r.body as Json;
    };
    const tool = (name: string, body: Record<string, unknown>, uid = OWNER) =>
      send(`/api/v1/workspaces/${ws}/sandboxes/${sandboxId}/tools/${name}`, { method: 'POST', uid, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const figures = (pl: Json): Figures => ({ income: pl.income.total, cogs: pl.cogs.total, expense: pl.expense.total, net: pl.netIncome });
    /** a figure of a registered report by its row name (the net is the report's `totals` row) */
    const registryRow = (body: Json, account: string) => [...(body.rows as Json[]), { cells: body.totals }].find(row => row.cells?.account === account)?.cells?.amountCents;

    test('the same question, every consumer: report routes on both mounts, registered report JSON/CSV/XLSX, Flo', async () => {
      const whole = await ok('profit-and-loss', { ...P });
      assert.deepEqual(figures(whole), RCC1_EXPECTED.whole, 'the whole company: drafts and the year before left out, the EUR sale at its home amount');
      assert.equal(whole.labelScope, undefined);
      for (const { labels, canonical, expected } of CASES) {
        const why = `${labels} (${currency})`;
        for (const mount of ['/api/v1/reports', '/api/reports']) {
          const pl = await ok('profit-and-loss', { ...P, labels }, mount);
          assert.deepEqual(figures(pl), expected, `${mount}/profit-and-loss ${why}`);
          assert.equal(pl.labelScope?.expression, canonical, why);
          assert.equal(pl.labelScope?.completeness, 'activity', why);
        }
        assert.notEqual(expected.net, RCC1_EXPECTED.whole.net, 'each case differs from the whole company, so a dropped filter cannot pass');

        const reg = await ok('registry/profit-and-loss', { ...P, labels });
        assert.equal(registryRow(reg, 'Total Income'), expected.income, `registry income ${why}`);
        assert.equal(registryRow(reg, 'Net Income'), expected.net, `registry net ${why}`);
        assert.equal(reg.scope?.labelFilter?.expression, canonical, why);

        const csv = await report('registry/profit-and-loss', { ...P, labels, format: 'csv' });
        assert.equal(csv.status, 200, String(csv.body));
        const lines = String(csv.body).split(/\r?\n/);
        const net = lines.find(line => line.startsWith('Total,Net Income,'));
        assert.equal(minor(net?.split(',').pop()), expected.net, `CSV net ${why}`);
        assert.ok(lines.some(line => line.startsWith('Label filter,') && line.includes(`[${canonical}]`)), `the CSV says its filter: ${why}`);

        const xlsx = await nodeFetch(`${base}/api/v1/reports/registry/profit-and-loss?${new URLSearchParams({ workspaceId: ws, ...P, labels, format: 'xlsx' })}`, { headers: { 'x-test-uid': OWNER } });
        assert.equal(xlsx.status, 200);
        const book = await createWorkbook();
        await book.xlsx.load(await xlsx.arrayBuffer());
        const cells: unknown[][] = [];
        book.worksheets[0].eachRow(row => { cells.push((row.values as unknown[]).slice(1)); });
        const netRow = cells.find(row => row.includes('Net Income'));
        assert.equal(minor(netRow?.[netRow.length - 1]), expected.net, `XLSX net ${why}`);
        const everyCell: unknown[] = [];
        for (const sheet of book.worksheets) sheet.eachRow(row => { everyCell.push(...(row.values as unknown[])); });
        assert.ok(everyCell.some(cell => typeof cell === 'string' && cell.includes(`[${canonical}]`)), `the XLSX says its filter: ${why}`);

        const run = await tool('run_report', { report: 'profit-and-loss', params: { ...P, labels } });
        assert.equal(run.status, 200, JSON.stringify(run.body));
        assert.deepEqual(figures(run.body as Json), expected, `Flo run_report ${why}`);
        const runRegistry = await tool('run_report', { report: 'registry/profit-and-loss', params: { ...P, labels } });
        assert.equal(registryRow(runRegistry.body as Json, 'Net Income'), expected.net, `Flo run_report registry ${why}`);

        const explained = await tool('explain_number', { accountIds: plAccounts(), ...P, labels });
        assert.equal(explained.status, 200, JSON.stringify(explained.body));
        assert.equal((explained.body as Json).totalCents, -expected.net, `Flo explain_number: the P&L accounts' lines, debit positive ${why}`);
        assert.equal((explained.body as Json).completeness, 'activity');
      }
    });

    test('a label and its complement add back to the whole; the older one-label pair is the same filter', async () => {
      const front = figures(await ok('profit-and-loss', { ...P, labels: 'department=FRONT' }));
      const notFront = figures(await ok('profit-and-loss', { ...P, labels: 'department!=FRONT' }));
      // BACK 3,500 and the unlabelled bank fee −300
      assert.equal(notFront.net, RCC1_EXPECTED.back.net - 300);
      assert.equal(front.net + notFront.net, RCC1_EXPECTED.whole.net);
      // the Profit by label "Unassigned" column (no department: the bank fee T11) is a filter too, and its drill-down
      // (labelDimension + labelValue, as LabelProfitReportView sends it) explains it (Codex on #1349)
      assert.equal(figures(await ok('profit-and-loss', { ...P, labels: 'department=Unassigned' })).net, -300);
      const unassigned = await ok('explain', { ...P, accountIds: plAccounts().join(','), labelDimension: 'department', labelValue: 'Unassigned' });
      assert.equal(unassigned.totalCents, 300);
      assert.deepEqual((unassigned.lines as Json[]).map(l => l.description), ['T11']);
      const pair = figures(await ok('profit-and-loss', { ...P, labelDimension: 'property', labelValue: 'P1' }));
      assert.deepEqual(pair, RCC1_EXPECTED.p1);
      // a value may be named by its name too (stableLabelValue)
      assert.deepEqual(figures(await ok('profit-and-loss', { ...P, labels: 'property=House 1' })), RCC1_EXPECTED.p1);
      // cash basis takes the same filter (no receivables or payables here, so the same figures)
      const cash = await ok('profit-and-loss', { ...P, basis: 'cash', labels: 'property=P1' });
      assert.deepEqual(figures(cash), RCC1_EXPECTED.p1);
      assert.equal(cash.basis, 'cash');
    });

    test('what cannot be honoured is refused with a reason, on the routes and through Flo — never a wider total', async () => {
      const refused = async (path: string, params: Record<string, string>, code: string) => {
        const r = await report(path, params);
        assert.equal(r.status, 400, `${path} ${JSON.stringify(params)} gave ${r.status}: ${JSON.stringify(r.body)}`);
        assert.equal((r.body as Json).code, code, `${path} ${JSON.stringify(params)}: ${JSON.stringify(r.body)}`);
        return r.body as Json;
      };
      await refused('profit-and-loss', { ...P, labels: 'property=P1;property=P2' }, 'LABEL_AMBIGUOUS');
      await refused('profit-and-loss', { ...P, labels: 'property=P9' }, 'LABEL_UNKNOWN');
      await refused('profit-and-loss', { ...P, labels: 'property=P1', labelDimension: 'property', labelValue: 'P1' }, 'INVALID_INPUT');
      await refused('profit-and-loss', { ...P, labelDimension: 'property' }, 'INVALID_INPUT');
      await refused('profit-and-loss', { ...P, currency: 'EUR' }, 'UNSUPPORTED_PARAMETER');
      await refused('profit-and-loss', { ...P, property: 'P1' }, 'UNSUPPORTED_PARAMETER');
      assert.equal((await report('profit-and-loss', { ...P, basis: 'modified-cash' })).status, 400, 'an unknown basis is not read as accrual');
      const aging = await refused('aging', { type: 'ar', property: 'P1' }, 'LABEL_UNSUPPORTED');
      assert.match(String(aging.message), /refused rather than ignored/);
      // Codex P2 on #1349: Express routes ignore case, so /AGING reaches the aging handler; the contract must catch it too,
      // on both mounts, rather than let the handler drop the filter and answer for the whole company
      for (const mount of ['/api/v1/reports', '/api/reports']) {
        for (const path of ['AGING', 'Aging/', 'PROFIT-AND-LOSS']) {
          const params: Record<string, string> = path.startsWith('PROFIT') ? { ...P, currency: 'EUR' } : { type: 'ar', labels: 'property=P1' };
          const cased = await send(`${mount}/${path}?${new URLSearchParams({ workspaceId: ws, ...params })}`);
          assert.equal(cased.status, 400, `${mount}/${path}: ${JSON.stringify(cased.body)}`);
          assert.equal((cased.body as Json).code, path.startsWith('PROFIT') ? 'UNSUPPORTED_PARAMETER' : 'LABEL_UNSUPPORTED', `${mount}/${path}`);
        }
      }
      await refused('budget-vs-actual', { month: '2026-03', labels: 'property=P1' }, 'LABEL_UNSUPPORTED');
      await refused('balance-sheet', { endDate: P.endDate, basis: 'cash', labels: 'property=P1' }, 'LABEL_UNSUPPORTED');
      assert.equal((await report('registry/inventory-valuation', { asOfDate: P.endDate })).status, 200);
      assert.equal((await report('registry/inventory-valuation', { asOfDate: P.endDate, labels: 'property=P1' })).status, 400, 'a registered report without labels refuses them');
      // repeated parameters are refused, not read as the first one
      const twice = await send(`/api/v1/reports/profit-and-loss?workspaceId=${ws}&startDate=${P.startDate}&endDate=${P.endDate}&labels=property=P1&labels=property=P2`);
      assert.equal(twice.status, 400);
      const balances = await send(`/api/v1/balances/activity?${new URLSearchParams({ workspaceId: ws, from: P.startDate, to: P.endDate, labelDimension: 'property' })}`);
      assert.equal((balances.body as Json).code, 'LABEL_UNSUPPORTED');
      // Flo gets the same refusal, so it asks instead of answering with the whole company
      const flo = await tool('run_report', { report: 'aging', params: { type: 'ar', property: 'P1' } });
      assert.equal(flo.status, 400);
      assert.equal((flo.body as Json).code, 'LABEL_UNSUPPORTED');
      const floAmbiguous = await tool('explain_number', { accountIds: plAccounts(), ...P, labels: 'property=P1;property=P2' });
      assert.equal(floAmbiguous.status, 400);
    });

    test('balances under a label: labelled entries since the beginning, the accounts’ own openings left out and said', async () => {
      const opening = RCC1_ACCOUNTS.find(a => a.key === 'cash')!.openingBalanceCents!;
      // the whole company's cash: its opening 10,000 + T8 + the 2026 income − stock cost − expenses
      const wholeCash = opening + 50_000 + RCC1_EXPECTED.whole.income - RCC1_EXPECTED.whole.cogs - RCC1_EXPECTED.whole.expense;
      const wholeSheet = await ok('balance-sheet', { endDate: P.endDate });
      assert.equal(wholeSheet.assets[id('cash')], wholeCash);
      assert.equal(wholeSheet.labelScope, undefined);

      const sheet = await ok('balance-sheet', { asOfDate: P.endDate, labels: 'property=P1' });
      assert.equal(sheet.assets[id('cash')], RCC1_P1_CASH, '150,000 in less 6,600 out; not the 10,000 opening');
      assert.equal(sheet.labelScope.completeness, 'labelled-history');
      assert.equal(sheet.labelScope.accountOpeningsExcluded, 2, 'Cash and Owner’s equity have openings with no label');
      assert.match(sheet.labelScope.note, /not the accounts' complete balances/);
      assert.equal((await report('balance-sheet', { endDate: P.endDate, asOfDate: '2026-06-30' })).status, 400, 'two different dates are refused');

      const tb = await ok('trial-balance', { asOfDate: P.endDate, labels: 'property=P1' });
      const tbCash = (tb.accounts as Json[]).find(a => a.id === id('cash'));
      assert.equal(tbCash?.netSigned, RCC1_P1_CASH);
      assert.equal((tb.accounts as Json[]).find(a => a.id === id('sales'))?.netSigned, 150_000, 'T8 + T1');
      assert.equal(tb.labelScope.completeness, 'labelled-history');
      const regTb = await ok('registry/trial-balance', { asOfDate: P.endDate, labels: 'property=P1' });
      assert.equal(regTb.scope?.labelFilter?.completeness, 'labelled-history');

      const cf = await ok('cash-flow', { ...P, labels: 'property=P1' });
      assert.equal(cf.openingCashCents, 50_000, 'P1’s labelled cash before 2026 (T8), not the account opening');
      assert.equal(cf.closingCashCents, RCC1_P1_CASH);
      assert.equal(cf.netChange, RCC1_P1_CASH - 50_000);

      const gl = await ok('general-ledger', { ...P, accountId: id('cash'), labels: 'property=P1' });
      const glCash = (gl.accounts as Json[])[0];
      assert.equal(glCash.openingBalanceCents, 50_000);
      assert.equal(glCash.endingBalanceCents, RCC1_P1_CASH);
      assert.deepEqual((glCash.entries as Json[]).map(e => e.description), ['T1', 'T4', 'T5', 'T7']);

      // explain: a balance with a label is labelled entries only; without one it starts from the opening
      const labelled = await tool('explain_number', { accountIds: [id('cash')], endDate: P.endDate, labels: 'property=P1' });
      assert.equal((labelled.body as Json).totalCents, RCC1_P1_CASH);
      assert.equal((labelled.body as Json).completeness, 'labelled-balance');
      const complete = await tool('explain_number', { accountIds: [id('cash')], endDate: P.endDate });
      assert.equal((complete.body as Json).totalCents, wholeCash);
    });

    test('a receipt split between two properties on one unlabelled bank line: the rest is shown and the cash is on its own named line', async () => {
      // TB-9: 10,000 in, 6,000 of it House 1's sale and 4,000 House 2's, the bank line unlabelled. Nothing says how
      // much of the cash is House 1's (or "not House 1"'s): the report is shown, with that 10,000 on its own line.
      await db.collection('transactions').doc(id('T12')).set({
        workspaceId: ws, date: '2026-11-01', description: 'T12', status: 'completed', type: 'actual', currency, dimensions: {},
        lines: [{ accountId: id('cash'), amountCents: 10_000 }, { accountId: id('sales'), amountCents: -6_000, dimensions: { property: 'P1' } }, { accountId: id('sales'), amountCents: -4_000, dimensions: { property: 'P2' } }],
      });
      try {
        for (const labels of ['property=P1', 'property!=P1']) {
          const legacy = await ok('cash-flow', { ...P, labels, _read: `t12-${labels}` });
          assert.equal(legacy.unexplained?.name, 'Unexplained cash', labels);
          assert.equal(legacy.unexplained?.total, 10_000, labels);
          assert.equal(legacy.unexplainedCash?.count, 1, labels);
          assert.match(String(legacy.labelScope?.note), /Cash of 1 entry could not be attributed/, labels);
          const registry = await report('registry/cash-flow-statement', { ...P, labels, _read: `t12-${labels}` });
          assert.equal(registry.status, 200, `registry ${labels}: ${JSON.stringify(registry.body)}`);
          const row = (registry.body as Json).rows instanceof Array ? ((registry.body as Json).rows as Json[]).find(r => r.cells?.section === 'Unexplained cash') : undefined;
          assert.equal(row?.cells?.netCents, 10_000, `registry ${labels} names the line`);
        }
        const flo = await tool('run_report', { report: 'cash-flow', params: { ...P, labels: 'property=P1' } });
        assert.equal(flo.status, 200, JSON.stringify(flo.body));
        assert.equal((flo.body as Json).unexplained?.total, 10_000);
        // the P&L has no such question: each sale line is House 1's or House 2's
        // (_read: T12 was written straight to the database, past the report cache's invalidation)
        assert.equal((await ok('profit-and-loss', { ...P, labels: 'property=P1', _read: 't12' })).income.total, RCC1_EXPECTED.p1.income + 6_000);
        // and the whole company's cash flow is unaffected by labels
        assert.equal((await ok('cash-flow', { ...P })).netChange > 0, true);
      } finally {
        await db.pool.query('delete from public."transactions" where id = $1', [id('T12')]);
      }
      assert.equal((await ok('cash-flow', { ...P, labels: 'property=P1' })).closingCashCents, RCC1_P1_CASH, 'answered again once the entry is gone');
    });

    test('three entries with mixed labels count as 3 entries in the message and on the Unexplained cash line', async () => {
      const ids = ['T12A', 'T12B', 'T12C'];
      for (const [i, key] of ids.entries()) {
        await db.collection('transactions').doc(id(key)).set({
          workspaceId: ws, date: `2026-11-0${i + 1}`, description: key, status: 'completed', type: 'actual', currency, dimensions: {},
          lines: [{ accountId: id('cash'), amountCents: 10_000 }, { accountId: id('sales'), amountCents: -6_000, dimensions: { property: 'P1' } }, { accountId: id('sales'), amountCents: -4_000, dimensions: { property: 'P2' } }],
        });
      }
      try {
        const legacy = await ok('cash-flow', { ...P, labels: 'property=P1', _read: 'tb9-three' });
        assert.equal(legacy.unexplainedCash.count, 3, 'three entries had the pattern, not 1');
        assert.equal(legacy.unexplained.total, 30_000);
        assert.match(String(legacy.labelScope?.note), /Cash of 3 entries could not be attributed/, 'the message counts all 3 entries');
        const registry = await ok('registry/cash-flow-statement', { ...P, labels: 'property=P1', _read: 'tb9-three-reg' });
        assert.equal(registry.metadata.unexplainedCashCount, 3);
        assert.equal(registry.metadata.unexplainedCashCents, 30_000);
        assert.match(String(registry.scope?.labelFilter?.note), /Cash of 3 entries could not be attributed/);
      } finally {
        for (const key of ids) await db.pool.query('delete from public."transactions" where id = $1', [id(key)]);
      }
    });

    test('cash moved between two properties’ bank lines: shown on its own line in the period, part of the opening cash before it', async () => {
      // TB-9: T13 moves 10,000 of cash from House 1's bank line to House 2's. Scoped to House 1 only its −10,000 leg is
      // left: it is shown on the Unexplained cash line so closing cash still equals opening + net change.
      const transfer = (date: string) => db.collection('transactions').doc(id('T13')).set({
        workspaceId: ws, date, description: 'T13', status: 'completed', type: 'actual', currency, dimensions: {},
        lines: [{ accountId: id('cash'), amountCents: 10_000, dimensions: { property: 'P2' } }, { accountId: id('cash'), amountCents: -10_000, dimensions: { property: 'P1' } }],
      });
      const wholeBefore = await ok('cash-flow', { ...P });
      try {
        await transfer('2026-11-02');
        for (const [labels, amount] of [['property=P1', -10_000], ['property=P2', 10_000], ['property!=P1', 10_000]] as const) {
          const legacy = await ok('cash-flow', { ...P, labels, _read: `t13-${labels}` });
          assert.equal(legacy.unexplained?.name, 'Unexplained cash', labels);
          assert.equal(legacy.unexplained?.total, amount, labels);
          assert.equal(legacy.unexplainedCash?.count, 1, labels);
          assert.match(String(legacy.labelScope?.note), /Cash of 1 entry could not be attributed/, labels);
          const registry = await report('registry/cash-flow-statement', { ...P, labels, _read: `t13-${labels}` });
          assert.equal(registry.status, 200, `registry ${labels}: ${JSON.stringify(registry.body)}`);
          const row = (registry.body as Json).rows instanceof Array ? ((registry.body as Json).rows as Json[]).find(r => r.cells?.section === 'Unexplained cash') : undefined;
          assert.equal(row?.cells?.netCents, amount, `registry ${labels} names the line`);
        }
        const flo = await tool('run_report', { report: 'cash-flow', params: { ...P, labels: 'property=P1' } });
        assert.equal(flo.status, 200, JSON.stringify(flo.body));
        assert.equal((flo.body as Json).unexplained?.total, -10_000);
        // the whole company's cash did not move, and a filter on another label (no T13 line in it) is still answered
        const whole = await ok('cash-flow', { ...P, _read: 't13-whole' });
        assert.deepEqual([whole.netChange, whole.closingCashCents], [wholeBefore.netChange, wholeBefore.closingCashCents]);
        assert.equal((await report('cash-flow', { ...P, labels: 'project=ROOF', _read: 't13-roof' })).status, 200);

        // the same transfer in 2025: House 1's 2026 statement is answered, the transfer in its opening cash, and adds up
        await transfer('2025-12-20');
        const p1 = await ok('cash-flow', { ...P, labels: 'property=P1', _read: 't13-2025-p1' });
        assert.deepEqual([p1.openingCashCents, p1.netChange, p1.closingCashCents], [50_000 - 10_000, RCC1_P1_CASH - 50_000, RCC1_P1_CASH - 10_000]);
        const sheet = await ok('balance-sheet', { endDate: P.endDate, labels: 'property=P1', _read: 't13-2025-bs' });
        assert.equal(sheet.assets[id('cash')], p1.closingCashCents, 'the cash flow ends where the labelled balance sheet does');
        const p2 = await ok('cash-flow', { ...P, labels: 'property=P2', _read: 't13-2025-p2' });
        assert.equal(p2.closingCashCents, p2.openingCashCents + p2.netChange);
        assert.equal(p2.openingCashCents, 10_000, 'House 2 had no cash before 2026 but the transfer');
      } finally {
        await db.pool.query('delete from public."transactions" where id = $1', [id('T13')]);
      }
    });

    test('a foreign transfer inside one property: PostgreSQL stores balanced home amounts, so its cash nets and is answered', async () => {
      // owner review on #1349. EUR between House 1's bank lines. Read at the rate alone these would leave a rounding
      // unit on cash — JPY books at 161.37: 101 + 110 − 211 → 163 + 178 − 340 = +1 yen; USD books at 1.0837: 101 + 101 −
      // 202 → 109 + 109 − 219 = −1 cent — but the posting trigger stores home amounts that sum to zero (the difference on
      // the last line), and a stored amount is what every report counts. (Entries with no stored home amounts are
      // rounded in the books' minor unit: rcc1-label-identity-and-fx.test.ts, in JPY and KWD.)
      const [rate, cents, stored] = currency === 'JPY' ? [161.37, [101, 110, -211], [163, 178, -341]] : [1.0837, [101, 101, -202], [109, 109, -218]];
      await db.collection('transactions').doc(id('T16')).set({
        workspaceId: ws, date: '2026-11-05', description: 'T16', status: 'completed', type: 'actual', currency: 'EUR', exchangeRate: rate, dimensions: {},
        lines: cents.map(amountCents => ({ accountId: id('cash'), amountCents, dimensions: { property: 'P1' } })),
      });
      const labels = 'property=P1';
      try {
        const lines = ((await db.collection('transactions').doc(id('T16')).get()).data() as Json).lines as Json[];
        assert.deepEqual(lines.map(l => l.baseAmountCents), stored, 'the home amounts PostgreSQL settled');
        const flow = await ok('cash-flow', { ...P, labels, _read: 'fx-t16' });
        assert.deepEqual([flow.netChange, flow.closingCashCents], [RCC1_P1_CASH - 50_000, RCC1_P1_CASH], 'nothing moved in the books');
        assert.equal(((await ok('registry/cash-flow-statement', { ...P, labels, _read: 'fx-t16-reg' })).metadata as Json).netChangeCents, RCC1_P1_CASH - 50_000);
        assert.equal((await ok('balance-sheet', { endDate: P.endDate, labels, _read: 'fx-t16-bs' })).assets[id('cash')], flow.closingCashCents, 'the cash flow ends where the labelled balance sheet does');
      } finally {
        await db.pool.query('delete from public."transactions" where id = $1', [id('T16')]);
      }
    });

    test('a value’s code wins over another value’s alias; a name two values share is refused, never merged', async () => {
      // Codex P2 on #1349: House 1 given the alias "P2" made property=P2 resolve to House 1 and take House 2's lines
      // as well (124,134 instead of House 2's 30,734: T2 30,000 + T10 1,234 − T6 500)
      const node = (key: string, extra: Record<string, unknown>) => {
        const n = RCC1_NODES.find(x => x.id === key)!;
        return db.collection('dimensionNodes').doc(`${ws}_${n.dimensionId}_${n.id}`).set({ ...n, ...extra, workspaceId: ws });
      };
      const net = async (labels: string, tag: string) => (await ok('profit-and-loss', { ...P, labels, _read: tag })).netIncome;
      try {
        await node('P1', { aliases: ['P2'] });
        assert.equal(await net('property=P2', 'alias-p2'), 30_734, 'P2 is House 2’s code, whatever House 1 is also called');
        assert.equal(await net('property=P1', 'alias-p1'), RCC1_EXPECTED.p1.net);
        assert.equal(registryRow(await ok('registry/profit-and-loss', { ...P, labels: 'property=P2', _read: 'alias-reg' }), 'Net Income'), 30_734, 'the registry too');

        // a name two values carry (and neither has as its code): asked for by that name, refused with both named
        await node('P3', { aliases: ['House 1'] });
        for (const path of ['profit-and-loss', 'registry/profit-and-loss']) {
          const r = await report(path, { ...P, labels: 'property=House 1', _read: `shared-${path}` });
          assert.equal(r.status, 400, `${path}: ${JSON.stringify(r.body)}`);
          assert.equal((r.body as Json).code, 'LABEL_AMBIGUOUS');
          assert.match(String((r.body as Json).message), /House 1 \[P1\].*House 3 \[P3\]|House 3 \[P3\].*House 1 \[P1\]/);
        }
        const flo = await tool('run_report', { report: 'profit-and-loss', params: { ...P, labels: 'property=House 1' } });
        assert.equal((flo.body as Json).code, 'LABEL_AMBIGUOUS');
        assert.equal(await net('property=P1', 'shared-p1'), RCC1_EXPECTED.p1.net, 'by its code House 1 is still answered');

        // Codex P2 on #1349: a draft carrying that shared name is in no report, so it refuses nothing
        await db.collection('transactions').doc(id('T15')).set({
          workspaceId: ws, date: '2026-11-04', description: 'T15', status: 'draft', type: 'actual', currency, dimensions: {},
          lines: [{ accountId: id('cash'), amountCents: 555 }, { accountId: id('sales'), amountCents: -555, dimensions: { property: 'House 1' } }],
        });
        assert.equal(await net('property=P1', 'draft-p1'), RCC1_EXPECTED.p1.net, 'the draft is skipped before its labels are read');
        assert.equal(registryRow(await ok('registry/profit-and-loss', { ...P, labels: 'property=P1', _read: 'draft-reg' }), 'Net Income'), RCC1_EXPECTED.p1.net);
        // Codex P2 on #1349: an entry before the period carrying that shared name cannot change a period's profit and
        // loss; on cash basis (the whole history is read for settlement) it used to refuse P1 for 2026. Balances read it.
        await db.collection('transactions').doc(id('T16')).set({
          workspaceId: ws, date: '2025-12-20', description: 'T16', status: 'completed', type: 'actual', currency, dimensions: {},
          lines: [{ accountId: id('cash'), amountCents: 444 }, { accountId: id('sales'), amountCents: -444, dimensions: { property: 'House 1' } }],
        });
        for (const path of ['profit-and-loss', 'registry/profit-and-loss']) {
          for (const basis of ['accrual', 'cash']) {
            const r = await report(path, { ...P, basis, labels: 'property=P1', _read: `t16-${path}-${basis}` });
            assert.equal(r.status, 200, `${path} ${basis}: ${JSON.stringify(r.body)}`);
            const net = path === 'profit-and-loss' ? (r.body as Json).netIncome : registryRow(r.body as Json, 'Net Income');
            assert.equal(net, RCC1_EXPECTED.p1.net, `${path} ${basis}: P1's 2026 figure, untouched by the 2025 entry`);
          }
        }
        for (const path of ['balance-sheet', 'general-ledger']) {
          const params = path === 'balance-sheet' ? { endDate: P.endDate } : { ...P };
          const r = await report(path, { ...params, labels: 'property=P1', _read: `t16-${path}` });
          assert.equal((r.body as Json).code, 'LABEL_AMBIGUOUS', `${path}: a labelled balance includes the 2025 entry, so it is still refused`);
        }
        await db.pool.query('delete from public."transactions" where id = $1', [id('T16')]);
        // a line that stores that shared name cannot be said to be either house: refused (400, not 500), on both routes
        await db.collection('transactions').doc(id('T14')).set({
          workspaceId: ws, date: '2026-11-03', description: 'T14', status: 'completed', type: 'actual', currency, dimensions: {},
          lines: [{ accountId: id('cash'), amountCents: 777 }, { accountId: id('sales'), amountCents: -777, dimensions: { property: 'House 1' } }],
        });
        for (const path of ['profit-and-loss', 'registry/profit-and-loss', 'balance-sheet', 'general-ledger']) {
          const params = path === 'balance-sheet' ? { endDate: P.endDate } : { ...P };
          const r = await report(path, { ...params, labels: 'property=P1', _read: `t14-${path}` });
          assert.equal(r.status, 400, `${path}: ${JSON.stringify(r.body)}`);
          assert.equal((r.body as Json).code, 'LABEL_AMBIGUOUS', path);
          assert.match(String((r.body as Json).message), /A line carries property "House 1"/);
        }
        assert.equal((await ok('profit-and-loss', { ...P, _read: 't14-whole' })).netIncome, RCC1_EXPECTED.whole.net + 777, 'the whole company is unaffected');
      } finally {
        await db.pool.query('delete from public."transactions" where id = any($1)', [[id('T14'), id('T15'), id('T16')]]);
        await node('P1', {});
        await node('P3', {});
      }
      assert.equal(await net('property=P2', 'alias-restored'), 30_734);
    });

    test('a label’s id wins over another label’s name; a workspace with no labels of its own filters by the built-in ones', async () => {
      const workspace = (await db.collection('workspaces').doc(ws).get()).data() as Record<string, unknown>;
      const withLabels = (dimensions: unknown) => {
        const { dimensions: _old, ...rest } = workspace;
        return db.collection('workspaces').doc(ws).set(dimensions === undefined ? rest : { ...rest, dimensions });
      };
      const front = RCC1_EXPECTED.front.net; // 127,234: the department FRONT
      try {
        // Codex P1 on #1349: the label `property` displayed as "Department" took department=FRONT to property=FRONT
        await withLabels([{ id: 'property', name: 'Department' }, { id: 'project', name: 'Project' }, { id: 'department', name: 'Unit' }]);
        for (const [labels, tag] of [['department=FRONT', 'id'], ['Unit=FRONT', 'name'], ['Department=FRONT', 'id-any-case']]) {
          assert.equal((await ok('profit-and-loss', { ...P, labels, _read: `dim-${tag}` })).netIncome, front, labels);
        }
        assert.equal(registryRow(await ok('registry/profit-and-loss', { ...P, labels: 'department=FRONT', _read: 'dim-reg' }), 'Net Income'), front);
        // a display name two labels share, and neither has as its id: refused, never one of them
        await withLabels([{ id: 'property', name: 'Site' }, { id: 'project', name: 'Site' }, { id: 'department', name: 'Department' }]);
        const shared = await report('profit-and-loss', { ...P, labels: 'Site=ROOF', _read: 'dim-shared' });
        assert.deepEqual([shared.status, (shared.body as Json).code], [400, 'LABEL_AMBIGUOUS']);

        // Codex P2 on #1349: a legacy workspace with no labels stored filters by the labels the app gives it (Company,
        // Class, Location, Project), as the screens offer; Roof job = T1 100,000 + T3 7,000 + T10 1,234 − T6 500 − T7 1,000
        await withLabels(undefined);
        assert.equal((await ok('profit-and-loss', { ...P, labels: 'project=ROOF', _read: 'legacy-roof' })).netIncome, 106_734);
        assert.equal(registryRow(await ok('registry/profit-and-loss', { ...P, labels: 'Project=ROOF', _read: 'legacy-roof-reg' }), 'Net Income'), 106_734);
        for (const labels of ['property=P1', 'department=FRONT']) {
          const notBuiltIn = await report('profit-and-loss', { ...P, labels, _read: `legacy-${labels}` });
          assert.deepEqual([notBuiltIn.status, (notBuiltIn.body as Json).code], [400, 'LABEL_UNKNOWN'], `${labels}: not a label such a workspace has, and the screen does not offer it`);
        }
      } finally {
        await withLabels(workspace.dimensions);
      }
      assert.equal((await ok('profit-and-loss', { ...P, labels: 'property=P1', _read: 'dim-restored' })).netIncome, RCC1_EXPECTED.p1.net);
    });

    test('Flo reads every label a question names, and asks when two values could mean two answers', async () => {
      const ask = async (question: string) => {
        const r = await tool('ask_books', { question });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        return r.body as Json;
      };
      const both = await ask('How much did House 1 earn on the Roof job in 2026?');
      assert.equal(both.reading.filter.labels, 'property=P1;project=ROOF');
      assert.equal(both.answer.answerCents, RCC1_EXPECTED.p1AndRoof.income);
      const minus = await ask('How much did the Roof job earn excluding House 2 in 2026?');
      assert.equal(minus.answer.answerCents, RCC1_EXPECTED.roofNotP2.income);
      const region = await ask('How much did North region earn in 2026?');
      assert.equal(region.answer.answerCents, RCC1_EXPECTED.p1OrP2.income);
      const spent = await ask('How much did House 1 spend on repairs in 2026?');
      assert.equal(spent.answer.answerCents, 2_600, 'T5 and 600 of the split T7');
      const two = await ask('How much did House 1 and House 2 earn in 2026?');
      assert.equal(two.answer, null, 'no total is given for an ambiguous question');
      assert.match(String(two.reading.problem), /add them together, or give each on its own\?/);
    });

    describe('the P&L screen and its Excel export', () => {
      afterEach(() => {
        cleanup();
        globalThis.fetch = nodeFetch;
        window.history.replaceState(null, '', '/');
      });

      test('with a comparison, changing the filter never shows the new filter’s period beside the old filter’s comparison', async () => {
        // Codex on #1349: the period's answer was published before the comparison's, so a slow comparison left the
        // previous filter's figures beside the new filter's. P2's 2026 net is 30,734 (T2 + T10 − T6); P1's 2025 is
        // 50,000 (T8); P2's 2025 is nothing. The P2 comparison is held back until the screen has been looked at.
        const workspace = setComponentWorkspace('owner', currency);
        const accounts = RCC1_ACCOUNTS.map(({ key, ...a }) => ({ ...a, id: id(key), workspaceId: ws }) as unknown as ChartAccount);
        useAuthStore.setState({ currentWorkspaceId: ws, workspaces: [{ ...workspace, id: ws, currency, dimensions: [{ id: 'property', name: 'Property' }] }] } as never);
        useLedgerStore.setState({ accounts, transactions: [], journalEntries: [], isDataTruncated: false } as never);
        useDataNeedsStore.setState({ loadedWorkspaceId: ws, loaded: { accounts: true, transactions: true }, failed: {} });
        let release: () => void = () => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        let heldAsked = false;
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const path = String(input);
          const q = new URLSearchParams(path.split('?')[1] || '');
          if (path.startsWith('/api/v1/reports/profit-and-loss?') && q.get('labels') === 'property=P2' && q.get('startDate') === '2025-01-01') {
            heldAsked = true;
            await held;
          }
          return nodeFetch(`${base}${path}`, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), 'x-test-uid': OWNER } });
        }) as typeof fetch;
        const money = (cents: number) => new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(cents / 10 ** digits);
        const p2Net = RCC1_EXPECTED.p1OrP2.net - RCC1_EXPECTED.p1.net; // 30,734
        window.history.replaceState(null, '', `/${plLabelLink({ dimensionId: 'property', value: 'P1' }, P.startDate, P.endDate)}`);
        render(<ProfitAndLossView startDate={P.startDate} endDate={P.endDate} compareStartDate="2025-01-01" compareEndDate="2025-12-31" />);
        await waitFor(() => {
          const text = document.body.textContent || '';
          assert.ok(text.includes(money(RCC1_EXPECTED.p1.net)) && text.includes(money(50_000)), 'P1 2026 beside P1 2025');
        }, { timeout: 10_000 });

        fireEvent.change(screen.getByLabelText('Label value'), { target: { value: 'P2' } });
        await waitFor(() => assert.ok(heldAsked, 'the P2 comparison was asked'), { timeout: 10_000 });
        await new Promise(resolve => setTimeout(resolve, 300)); // the P2 period answer has had time to arrive
        const during = document.body.textContent || '';
        assert.ok(!(during.includes(money(p2Net)) && during.includes(money(50_000))), 'P2’s period beside P1’s comparison');

        release();
        await waitFor(() => assert.ok((document.body.textContent || '').includes(money(p2Net)), 'P2 2026 once both arrived'), { timeout: 10_000 });
        assert.ok(!(document.body.textContent || '').includes(money(50_000)), 'P2 has no 2025 figures');
      });

      test('a filter the server refuses shows its reason on every basis and in the columns, with no figure and no export; offline too', async () => {
        // Codex P1 on #1349: a refusal came back as null, read as "server not reached", so the screen showed (and
        // exported) its own figure for a name two houses share — here 4,321 on a line the browser holds as "House 1" —
        // and on cash basis exportable zeros under "could not be reached". House 3 is given the alias "House 1".
        const p3 = RCC1_NODES.find(n => n.id === 'P3')!;
        await db.collection('dimensionNodes').doc(`${ws}_${p3.dimensionId}_${p3.id}`).set({ ...p3, aliases: ['House 1'], workspaceId: ws });
        const workspace = setComponentWorkspace('owner', currency);
        const accounts = RCC1_ACCOUNTS.map(({ key, ...a }) => ({ ...a, id: id(key), workspaceId: ws }) as unknown as ChartAccount);
        useAuthStore.setState({ currentWorkspaceId: ws, workspaces: [{ ...workspace, id: ws, currency, dimensions: [{ id: 'property', name: 'Property' }] }] } as never);
        const local = [{ id: 'local-twin', workspaceId: ws, date: '2026-06-01', description: 'local', status: 'completed', currency,
          lines: [{ accountId: id('cash'), amountCents: 4_321 }, { accountId: id('sales'), amountCents: -4_321, dimensions: { property: 'House 1' } }] }] as unknown as Transaction[];
        const nodes = RCC1_NODES.filter(n => n.dimensionId === 'property').map(n => ({ ...n, ...(n.id === 'P3' ? { aliases: ['House 1'] } : {}), workspaceId: ws })) as unknown as DimensionNode[];
        useLedgerStore.setState({ accounts, transactions: local, journalEntries: [], dimensionNodes: nodes, isDataTruncated: false } as never);
        useDataNeedsStore.setState({ loadedWorkspaceId: ws, loaded: { accounts: true, transactions: true }, failed: {} });
        let offline = false;
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          if (offline) throw new TypeError('Failed to fetch');
          return nodeFetch(`${base}${String(input)}`, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), 'x-test-uid': OWNER } });
        }) as typeof fetch;
        const money = (cents: number) => new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(cents / 10 ** digits);
        const refusedOnScreen = async (why: string) => {
          const alert = await waitFor(() => screen.getByTestId('pl-label-refusal'), { timeout: 10_000 });
          assert.match(alert.textContent || '', /House 1 \[P1\].*House 3 \[P3\]|House 3 \[P3\].*House 1 \[P1\]/, why);
          const text = document.body.textContent || '';
          assert.ok(!text.includes(money(4_321)), `${why}: no local figure`);
          assert.ok(!/could not be reached/.test(text), `${why}: a refusal is not "not reached"`);
          assert.equal(screen.queryByRole('button', { name: 'Export to Excel' }), null, `${why}: nothing to export`);
        };
        try {
          window.history.replaceState(null, '', `/${plLabelLink({ dimensionId: 'property', value: 'House 1' }, P.startDate, P.endDate)}`);
          const view = render(<ProfitAndLossView startDate={P.startDate} endDate={P.endDate} />);
          await refusedOnScreen('accrual');
          fireEvent.change(screen.getByLabelText('Basis'), { target: { value: 'cash' } });
          await new Promise(resolve => setTimeout(resolve, 300));
          await refusedOnScreen('cash basis');
          view.unmount();

          // the columns ask the server for every period: refused there too, never a local column
          const empty = { income: { total: 0, accounts: {} }, cogs: { total: 0, accounts: {} }, expense: { total: 0, accounts: {} }, grossProfit: 0, netIncome: 0 };
          const columns = render(<StatementColumns kind="pl" title="Columns" accounts={accounts} transactions={local} startDate={P.startDate} endDate={P.endDate}
            labelFilter={{ dimensionId: 'property', value: 'House 1' }} compare={false} previousTotalData={empty} totalData={empty} mode="quarters" onModeChange={() => {}}
            showPercent={false} onPercentChange={() => {}} totalAuthoritative formatMoney={money} onSort={() => {}} onDrillDown={() => {}} />);
          const columnAlert = await waitFor(() => screen.getByTestId('statement-columns-refusal'), { timeout: 10_000 });
          assert.match(columnAlert.textContent || '', /House 1 \[P1\]|House 3 \[P3\]/);
          assert.ok(!(document.body.textContent || '').includes(money(4_321)), 'no local column figure');
          assert.equal((screen.getByRole('button', { name: 'Export columns CSV' }) as HTMLButtonElement).disabled, true);
          columns.unmount();

          // the server not reached: the browser's figures are the fallback, but not for a name two values share
          offline = true;
          window.history.replaceState(null, '', `/${plLabelLink({ dimensionId: 'property', value: 'House 1' }, P.startDate, P.endDate)}`);
          const away = render(<ProfitAndLossView startDate={P.startDate} endDate={P.endDate} />);
          await refusedOnScreen('offline');
          // a filter that can be answered clears the refusal: House 1 by its code, from the server
          offline = false;
          fireEvent.change(screen.getByLabelText('Label value'), { target: { value: 'P1' } });
          await waitFor(() => assert.ok((document.body.textContent || '').includes(money(RCC1_EXPECTED.p1.net)), 'P1 from the server'), { timeout: 10_000 });
          assert.equal(screen.queryByTestId('pl-label-refusal'), null);
          away.unmount();
        } finally {
          await db.collection('dimensionNodes').doc(`${ws}_${p3.dimensionId}_${p3.id}`).set({ ...p3, workspaceId: ws });
        }
      });

      test('a refusal that arrives after a newer answer changes nothing: the newer filter’s figure stays the server’s', async () => {
        // Codex P1 on #1349: only part of the refusal handling checked the request generation, so a slow refusal of
        // the old filter unset the newer answer, and the screen fell back to its own figure (the local 4,321 line,
        // which carries P1's name) in place of the server's 93,400.
        const p3 = RCC1_NODES.find(n => n.id === 'P3')!;
        await db.collection('dimensionNodes').doc(`${ws}_${p3.dimensionId}_${p3.id}`).set({ ...p3, aliases: ['House 1'], workspaceId: ws });
        const workspace = setComponentWorkspace('owner', currency);
        const accounts = RCC1_ACCOUNTS.map(({ key, ...a }) => ({ ...a, id: id(key), workspaceId: ws }) as unknown as ChartAccount);
        useAuthStore.setState({ currentWorkspaceId: ws, workspaces: [{ ...workspace, id: ws, currency, dimensions: [{ id: 'property', name: 'Property' }] }] } as never);
        const local = [{ id: 'local-twin', workspaceId: ws, date: '2026-06-01', description: 'local', status: 'completed', currency,
          lines: [{ accountId: id('cash'), amountCents: 4_321 }, { accountId: id('sales'), amountCents: -4_321, dimensions: { property: 'House 1' } }] }] as unknown as Transaction[];
        useLedgerStore.setState({ accounts, transactions: local, journalEntries: [], dimensionNodes: RCC1_NODES.map(n => ({ ...n, workspaceId: ws })), isDataTruncated: false } as never);
        useDataNeedsStore.setState({ loadedWorkspaceId: ws, loaded: { accounts: true, transactions: true }, failed: {} });
        let release: () => void = () => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        let heldAsked = false;
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const path = String(input);
          const res = nodeFetch(`${base}${path}`, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), 'x-test-uid': OWNER } });
          if (path.startsWith('/api/v1/reports/profit-and-loss?') && new URLSearchParams(path.split('?')[1]).get('labels') === 'property=House 1') {
            heldAsked = true;
            await held;
          }
          return res;
        }) as typeof fetch;
        const money = (cents: number) => new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(cents / 10 ** digits);
        try {
          window.history.replaceState(null, '', `/${plLabelLink({ dimensionId: 'property', value: 'House 1' }, P.startDate, P.endDate)}`);
          render(<ProfitAndLossView startDate={P.startDate} endDate={P.endDate} />);
          await waitFor(() => assert.ok(heldAsked, 'the House 1 request is held'), { timeout: 10_000 });
          fireEvent.change(screen.getByLabelText('Label value'), { target: { value: 'P1' } });
          await waitFor(() => assert.ok((document.body.textContent || '').includes(money(RCC1_EXPECTED.p1.net)), 'P1 from the server'), { timeout: 10_000 });
          release(); // the old filter's refusal arrives now
          await new Promise(resolve => setTimeout(resolve, 500));
          const text = document.body.textContent || '';
          assert.ok(text.includes(money(RCC1_EXPECTED.p1.net)), 'still the server’s P1 figure');
          assert.ok(!text.includes(money(4_321)), 'never the browser’s own figure');
          assert.equal(screen.queryByTestId('pl-label-refusal'), null, 'the old filter’s refusal is not shown');
          assert.ok(screen.getByRole('button', { name: 'Export to Excel' }));
        } finally {
          release();
          await db.collection('dimensionNodes').doc(`${ws}_${p3.dimensionId}_${p3.id}`).set({ ...p3, workspaceId: ws });
        }
      });

      test('the screen shows the server’s labelled figure (not its own), says the filter, and the export carries both', async () => {
        const workspace = setComponentWorkspace('owner', currency);
        const accounts = RCC1_ACCOUNTS.map(({ key, ...a }) => ({ ...a, id: id(key), workspaceId: ws }) as unknown as ChartAccount);
        useAuthStore.setState({ currentWorkspaceId: ws, workspaces: [{ ...workspace, id: ws, currency, dimensions: [{ id: 'property', name: 'Property' }] }] } as never);
        // the browser holds no entries: any figure on screen must have come from the server
        useLedgerStore.setState({ accounts, transactions: [], journalEntries: [], isDataTruncated: false } as never);
        useDataNeedsStore.setState({ loadedWorkspaceId: ws, loaded: { accounts: true, transactions: true }, failed: {} });
        const asked: string[] = [];
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const path = String(input);
          asked.push(path);
          const headers = { ...(init?.headers as Record<string, string> | undefined), 'x-test-uid': OWNER };
          const res = await nodeFetch(`${base}${path}`, { ...init, headers });
          asked.push(`${res.status} ${path}`);
          return res;
        }) as typeof fetch;
        let blob: Blob | undefined;
        const created = window.URL.createObjectURL;
        const revoked = window.URL.revokeObjectURL;
        window.URL.createObjectURL = ((b: Blob) => { blob = b; return 'blob:rcc1'; }) as typeof window.URL.createObjectURL;
        window.URL.revokeObjectURL = (() => {}) as typeof window.URL.revokeObjectURL;
        try {
          // opened by the value's name: the server answers with the canonical property=P1 (Codex on #1349: the columns must accept it)
          window.history.replaceState(null, '', `/${plLabelLink({ dimensionId: 'property', value: 'House 1' }, P.startDate, P.endDate)}`);
          render(<ProfitAndLossView startDate={P.startDate} endDate={P.endDate} />);
          const money = (cents: number) => new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(cents / 10 ** digits);
          const note = await waitFor(() => screen.getByTestId('pl-label-scope'), { timeout: 10_000 });
          assert.match(note.textContent || '', /Property is House 1/);
          const text = document.body.textContent || '';
          assert.ok(text.includes(money(RCC1_EXPECTED.p1.net)), `P1 net ${money(RCC1_EXPECTED.p1.net)} on screen`);
          assert.ok(!text.includes(money(RCC1_EXPECTED.whole.net)), 'never the whole company under a label');
          assert.ok(asked.some(u => u.startsWith('/api/v1/reports/profit-and-loss?') && new URLSearchParams(u.split('?')[1]).get('labels') === 'property=House 1'), asked.join('\n'));

          fireEvent.click(screen.getByRole('button', { name: 'Export to Excel' }));
          await waitFor(() => assert.ok(blob, 'the export was written'), { timeout: 10_000 });
          const book = await createWorkbook();
          await book.xlsx.load(await blob!.arrayBuffer());
          const rows: unknown[][] = [];
          book.worksheets[0].eachRow(row => { rows.push((row.values as unknown[]).slice(1)); });
          const flat = rows.flat().map(String);
          assert.ok(flat.some(cell => /^Filter: .*Property is House 1/.test(cell)), flat.join(' | '));
          const netRow = rows.find(row => String(row[0]).toUpperCase().startsWith('NET'));
          assert.equal(minor(netRow?.[1]), RCC1_EXPECTED.p1.net, 'the export’s net is the screen’s');
          const cogsTotal = rows.find(row => row[0] === 'Total Cost of Sales');
          assert.equal(minor(cogsTotal?.[1]), RCC1_EXPECTED.p1.cogs, 'cost of sales is in the file, so its lines add up to the net');

          // the period columns ask for the same filter: P1's first quarter is T1 alone (100,000); the whole company's
          // is 130,000 (T1 + T2). The browser holds no entries, so a column can only show what the server answered.
          fireEvent.change(screen.getByLabelText('Columns:'), { target: { value: 'quarters' } });
          const quarterAsks = () => asked.filter(u => / \/api\/v1\/reports\/profit-and-loss\?/.test(u) && !u.includes('startDate=2026-01-01&endDate=2026-12-31'));
          await waitFor(() => assert.equal(quarterAsks().length, 4, asked.join('\n')), { timeout: 10_000 });
          for (const ask of quarterAsks()) {
            assert.ok(ask.startsWith('200 '), ask);
            assert.equal(new URLSearchParams(ask.split('?')[1]).get('labels'), 'property=House 1', `a column asked without the filter: ${ask}`);
          }
          const table = await waitFor(() => {
            const region = screen.getByRole('region', { name: /period table/ });
            assert.ok((region.textContent || '').includes(money(100_000)), region.textContent || '');
            return region;
          }, { timeout: 10_000 });
          assert.ok(!(table.textContent || '').includes(money(130_000)), 'no whole-company quarter beside a filtered total');
        } finally {
          window.URL.createObjectURL = created;
          window.URL.revokeObjectURL = revoked;
        }
      });

      test('the General ledger screen applies the server’s filter: the same entries, and a value the label does not have refused in the route’s words', async () => {
        const workspace = setComponentWorkspace('owner', currency);
        const accounts = RCC1_ACCOUNTS.map(({ key, ...a }) => ({ ...a, id: id(key), workspaceId: ws }) as unknown as ChartAccount);
        const rows = async <T,>(collection: string) => (await db.collection(collection).where('workspaceId', '==', ws).get()).docs.map(d => ({ id: d.id, ...d.data() }) as T);
        useAuthStore.setState({ currentWorkspaceId: ws, workspaces: [{ ...workspace, id: ws, currency, dimensions: [{ id: 'property', name: 'Property' }] }] } as never);
        useLedgerStore.setState({ accounts, transactions: await rows<Transaction>('transactions'), dimensionNodes: await rows<DimensionNode>('dimensionNodes'), journalEntries: [], isDataTruncated: false, truncatedCollections: {} } as never);
        useDataNeedsStore.setState({ loadedWorkspaceId: ws, loaded: { accounts: true, transactions: true }, failed: {} });
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
          nodeFetch(`${base}${String(input)}`, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), 'x-test-uid': OWNER } })) as typeof fetch;
        const server = await ok('general-ledger', { ...P, accountId: id('cash'), labels: 'property=P1' });
        const serverEntries = ((server.accounts as Json[])[0].entries as Json[]).map(e => String(e.description));
        assert.deepEqual(serverEntries, ['T1', 'T4', 'T5', 'T7']);
        render(<GeneralLedgerView startDate={P.startDate} endDate={P.endDate} />);
        fireEvent.change(screen.getByLabelText('Account'), { target: { value: id('cash') } });
        fireEvent.change(screen.getByLabelText('Label kind'), { target: { value: 'property' } });
        fireEvent.change(screen.getByLabelText('Label value'), { target: { value: 'House 1' } });
        const shown = () => screen.queryAllByText(/^T\d+$/).map(e => e.textContent);
        await waitFor(() => assert.deepEqual(shown(), serverEntries), { timeout: 10_000 });

        const refused = await report('general-ledger', { ...P, labels: 'property=House 9' });
        assert.equal(refused.status, 400);
        assert.equal((refused.body as Json).code, 'LABEL_UNKNOWN');
        fireEvent.change(screen.getByLabelText('Label value'), { target: { value: 'House 9' } });
        const alert = await waitFor(() => screen.getByTestId('gl-label-refusal'), { timeout: 10_000 });
        assert.equal(alert.textContent, String((refused.body as Json).message), 'the route’s words, not an empty ledger');
        assert.deepEqual(shown(), [], 'no entries beside the refusal');
      });

      test('the Cash flow screen applies the server’s cash rule: the same labelled figure, and the same refusal for a split receipt', async () => {
        // the browser computes a labelled cash flow from the entries it holds; it must use the server's rule
        // (computeReports.ts scopeCashFlowToLabels), so these are the real books, read back from PostgreSQL
        const workspace = setComponentWorkspace('owner', currency);
        const accounts = RCC1_ACCOUNTS.map(({ key, ...a }) => ({ ...a, id: id(key), workspaceId: ws }) as unknown as ChartAccount);
        const rows = async <T,>(collection: string) => (await db.collection(collection).where('workspaceId', '==', ws).get()).docs.map(d => ({ id: d.id, ...d.data() }) as T);
        const load = async () => useLedgerStore.setState({ accounts, transactions: await rows<Transaction>('transactions'), dimensionNodes: await rows<DimensionNode>('dimensionNodes'), journalEntries: [], isDataTruncated: false, truncatedCollections: {} } as never);
        useAuthStore.setState({ currentWorkspaceId: ws, workspaces: [{ ...workspace, id: ws, currency, dimensions: [{ id: 'property', name: 'Property' }] }] } as never);
        await load();
        useDataNeedsStore.setState({ loadedWorkspaceId: ws, loaded: { accounts: true, transactions: true }, failed: {} });
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
          nodeFetch(`${base}${String(input)}`, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), 'x-test-uid': OWNER } })) as typeof fetch;
        let blob: Blob | undefined;
        const created = window.URL.createObjectURL;
        const revoked = window.URL.revokeObjectURL;
        window.URL.createObjectURL = ((b: Blob) => { blob = b; return 'blob:rcc1-cf'; }) as typeof window.URL.createObjectURL;
        window.URL.revokeObjectURL = (() => {}) as typeof window.URL.revokeObjectURL;
        const server = await ok('cash-flow', { ...P, labels: 'property=P1' });
        const whole = await ok('cash-flow', { ...P });
        assert.notEqual(server.netChange, whole.netChange, 'the books make House 1 differ from the whole company');
        try {
          render(<CashFlowView startDate={P.startDate} endDate={P.endDate} />);
          fireEvent.change(screen.getByLabelText('Label kind'), { target: { value: 'property' } });
          fireEvent.change(screen.getByLabelText('Label value'), { target: { value: 'House 1' } });
          fireEvent.click(screen.getByRole('button', { name: 'Export to Excel' }));
          await waitFor(() => assert.ok(blob, 'the export was written'), { timeout: 10_000 });
          const book = await createWorkbook();
          await book.xlsx.load(await blob!.arrayBuffer());
          const sheet: unknown[][] = [];
          book.worksheets[0].eachRow(row => { sheet.push((row.values as unknown[]).slice(1)); });
          assert.ok(sheet.flat().map(String).some(cell => /^Filter: .*Property is House 1/.test(cell)), 'a filtered file says its filter');
          const netRow = sheet.find(row => /^NET /.test(String(row[0])));
          assert.equal(minor(netRow?.[1]), server.netChange, 'the screen’s House 1 net change is the server’s');

          // Codex P2 on #1349: the same split receipt in January 2027, after the period on screen, does not hide the
          // 2026 statement — the screen shows the period's activity (no opening cash), and that receipt is not in it
          await db.collection('transactions').doc(id('T12')).set({
            workspaceId: ws, date: '2027-01-15', description: 'T12', status: 'completed', type: 'actual', currency, dimensions: {},
            lines: [{ accountId: id('cash'), amountCents: 10_000 }, { accountId: id('sales'), amountCents: -6_000, dimensions: { property: 'P1' } }, { accountId: id('sales'), amountCents: -4_000, dimensions: { property: 'P2' } }],
          });
          await act(async () => { await load(); });
          assert.equal((await report('cash-flow', { ...P, labels: 'property=P1', _read: 't12-2027' })).status, 200, 'the server reads to the period end');
          assert.equal(screen.queryByTestId('cf-label-refusal'), null, 'a receipt outside the period on screen refuses nothing');
          blob = undefined;
          fireEvent.click(screen.getByRole('button', { name: 'Export to Excel' }));
          await waitFor(() => assert.ok(blob, 'exported again'), { timeout: 10_000 });
          const again = await createWorkbook();
          await again.xlsx.load(await blob!.arrayBuffer());
          const againRows: unknown[][] = [];
          again.worksheets[0].eachRow(row => { againRows.push((row.values as unknown[]).slice(1)); });
          assert.equal(minor(againRows.find(row => /^NET /.test(String(row[0])))?.[1]), server.netChange, 'still the server’s House 1 figure');

          // TB-9: T12 split receipt with one unlabelled bank line is no longer refused: the screen shows the rest
          // and puts the 10,000 on its own Unexplained cash line, and the export is still available.
          await db.collection('transactions').doc(id('T12')).set({
            workspaceId: ws, date: '2026-11-01', description: 'T12', status: 'completed', type: 'actual', currency, dimensions: {},
            lines: [{ accountId: id('cash'), amountCents: 10_000 }, { accountId: id('sales'), amountCents: -6_000, dimensions: { property: 'P1' } }, { accountId: id('sales'), amountCents: -4_000, dimensions: { property: 'P2' } }],
          });
          try {
            const shown = await ok('cash-flow', { ...P, labels: 'property=P1', _read: 't12-screen' });
            assert.equal(shown.unexplained?.total, 10_000);
            await act(async () => { await load(); });
            await waitFor(() => assert.ok(screen.getByText('Unexplained cash'), 'the screen names the line'), { timeout: 10_000 });
            assert.equal(screen.queryByTestId('cf-label-refusal'), null, 'the filter is not refused');
            assert.equal((screen.getByRole('button', { name: 'Export to Excel' }) as HTMLButtonElement).disabled, false, 'the report can be exported');
          } finally {
            await db.pool.query('delete from public."transactions" where id = $1', [id('T12')]);
          }
        } finally {
          window.URL.createObjectURL = created;
          window.URL.revokeObjectURL = revoked;
        }
      });
    });

    test('negative security: signed out, a stranger, other books and a viewer, on every changed route, both mounts and through Flo', async () => {
      // every report route whose label handling changed, GET and POST, on both mounts
      const routes: Array<[string, Record<string, string>]> = [
        ['profit-and-loss', { ...P }], ['pl', { ...P }], ['balance-sheet', { endDate: P.endDate }], ['trial-balance', { asOfDate: P.endDate }],
        ['cash-flow', { ...P }], ['general-ledger', { ...P }], ['explain', { accountIds: id('sales'), ...P }], ['registry/profit-and-loss', { ...P }],
      ];
      for (const mount of ['/api/v1/reports', '/api/reports']) {
        for (const [path, params] of routes) {
          const q = { ...params, labels: 'property=P1' };
          const why = `${mount}/${path}`;
          assert.equal((await report(path, q, { uid: null, mount })).status, 401, `${why} signed out`);
          assert.equal((await report(path, q, { uid: 'rcc1-stranger', mount })).status, 403, `${why} stranger`);
          assert.equal((await report(path, q, { mount, workspaceId: otherWs })).status, 403, `${why} other books`);
          const viewer = await report(path, q, { uid: VIEWER, mount });
          assert.equal(viewer.status, 200, `${why} viewer: ${JSON.stringify(viewer.body).slice(0, 300)}`);
        }
        const post = (uid: string | null, workspaceId: string) => send(`${mount}/explain`, { method: 'POST', uid, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId, accountIds: [id('sales')], ...P, labels: 'property=P1' }) });
        assert.equal((await post(null, ws)).status, 401, `${mount} POST /explain signed out`);
        assert.equal((await post('rcc1-stranger', ws)).status, 403, `${mount} POST /explain stranger`);
        assert.equal((await post(OWNER, otherWs)).status, 403, `${mount} POST /explain other books`);
        const viewerPost = await post(VIEWER, ws);
        assert.equal(viewerPost.status, 200);
        assert.equal((viewerPost.body as Json).totalCents, -RCC1_EXPECTED.p1.income, 'the viewer reads the same labelled figure');
        const signedOut = await report('profit-and-loss', { ...P, labels: 'property=P1' }, { uid: null, mount });
        assert.equal(signedOut.status, 401, `${mount} signed out: ${JSON.stringify(signedOut.body)}`);
        const stranger = await report('profit-and-loss', { ...P, labels: 'property=P1' }, { uid: 'rcc1-stranger', mount });
        assert.equal(stranger.status, 403, `${mount} stranger`);
        const other = await report('profit-and-loss', { ...P, labels: 'property=P1' }, { mount, workspaceId: otherWs });
        assert.equal(other.status, 403, `${mount} books the owner is not a member of`);
        const regOther = await report('registry/profit-and-loss', { ...P, labels: 'property=P1' }, { mount, workspaceId: otherWs });
        assert.equal(regOther.status, 403, `${mount} registry, other books`);
        const viewer = await report('profit-and-loss', { ...P, labels: 'property=P1' }, { uid: VIEWER, mount });
        assert.equal(viewer.status, 200, 'a viewer reads reports');
        assert.equal((viewer.body as Json).netIncome, RCC1_EXPECTED.p1.net);
      }
      // a refusal for a bad filter never comes before the identity check
      const badFilterSignedOut = await report('profit-and-loss', { ...P, labels: 'property=P9' }, { uid: 'rcc1-stranger' });
      assert.equal(badFilterSignedOut.status, 403, 'a stranger learns nothing about the books’ labels');
      const floStranger = await tool('run_report', { report: 'profit-and-loss', params: { ...P, labels: 'property=P1' } }, 'rcc1-stranger');
      assert.ok([403, 404].includes(floStranger.status), `Flo, stranger: ${floStranger.status}`);
      const floViewer = await tool('explain_number', { accountIds: plAccounts(), ...P, labels: 'property=P1' }, VIEWER);
      assert.equal(floViewer.status, 404, 'the sandbox is the owner’s; a viewer cannot read through it');
    });
  });
}
