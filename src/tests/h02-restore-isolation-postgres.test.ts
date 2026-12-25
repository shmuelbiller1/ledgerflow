/**
 * H02: verify restoration and isolation with fictional data before enabling real records.
 *
 * One story on a real PostgreSQL through the real app:
 *  - two different people own two separate sets of books, with different currencies, charts and balances;
 *  - person A backs up their books in the middle of work (a posted history plus an unposted draft) by taking
 *    the workspace backup and the signed full-account archive at that moment;
 *  - after the backup A posts another sale, so the live books no longer match the backup;
 *  - A opens new books and imports that signed archive snapshot into them.
 *
 * The story then proves:
 *  1. the restored books show the same figures as the moment of the backup (and the draft came back while
 *     the sale posted after the backup did not);
 *  2. the second person's books were not touched at all (every stored row, row timestamp, ledger line and
 *     figure is identical before and after);
 *  3. a person from one set of books cannot see or change the other set (reports, backup export, archive
 *     export, commands, restore and archive import are refused; each archive holds only its owner's books).
 *
 * Worked figures in minor units:
 *  - Alder (USD): investment 100,000; January sale 120,000; rent 15,000; draft purchase 3,000 (draft).
 *    At the backup: cash 205,000 Dr, capital 100,000 Cr, sales 120,000 Cr, rent 15,000 Dr; net income 105,000.
 *    After the backup: another sale 30,000 -> cash 235,000, sales 150,000, net income 135,000.
 *  - Birch (EUR): investment 500,000; sale 70,000; rent 9,000.
 *    Cash 561,000 Dr, capital 500,000 Cr, sales 70,000 Cr, rent 9,000 Dr; net income 61,000.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { callApi, closeServer, listenOnRandomPort, restoreEnv, signTestJwt, useLiveApiEnv } from './helpers/liveApiServer';
import type { Firestore } from '../server/db/firestore';
import { RESTORE_COLLECTIONS } from '../server/services/workspaceRestoreService';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('H02 restoration and isolation with fictional books', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsA = `ws_h02_a_${tag}`;
  const wsB = `ws_h02_b_${tag}`;
  let wsC = '';
  const uidA = crypto.randomUUID();
  const uidB = crypto.randomUUID();
  const emailA = `alder.h02.${tag}@example.test`;
  const emailB = `birch.h02.${tag}@example.test`;
  const accounts = (ws: string) => ({
    cash: `${ws}_cash`, sales: `${ws}_sales`, rent: `${ws}_rent`, capital: `${ws}_capital`,
  });
  const a = accounts(wsA);
  const b = accounts(wsB);

  let prevEnv: Record<string, string | undefined> = {};
  let server: Server | undefined;
  let base = '';
  let db: Firestore;
  let tokenA = '';
  let tokenB = '';
  let sent = 0;
  const address = () => ({ 'X-Forwarded-For': `198.51.100.${1 + (++sent % 250)}` });

  const command = async (token: string, workspaceId: string, name: string, input: Row): Promise<Row> => {
    const res = await callApi(base, 'POST', `/api/v1/commands/${name}`, {
      token, body: { workspaceId, input }, headers: { 'Idempotency-Key': crypto.randomUUID(), ...address() },
    });
    assert.ok(res.status < 300, `${name} for ${workspaceId}: ${res.status} ${JSON.stringify(res.json).slice(0, 400)}`);
    const json = res.json as Row;
    return (json.data ?? json) as Row;
  };
  const attempt = (token: string, workspaceId: string, name: string, input: Row) => callApi(base, 'POST', `/api/v1/commands/${name}`, {
    token, body: { workspaceId, input }, headers: { 'Idempotency-Key': crypto.randomUUID(), ...address() },
  });
  const read = (token: string, path: string, params: Record<string, string> = {}) => {
    const query = new URLSearchParams(params).toString();
    return callApi(base, 'GET', query ? `${path}?${query}` : path, { token, headers: address() });
  };
  const report = async (token: string, workspaceId: string, name: string, params: Record<string, string>): Promise<Row> => {
    const res = await read(token, `/api/v1/reports/${name}`, { workspaceId, ...params });
    assert.equal(res.status, 200, `${name} on ${workspaceId}: ${res.status} ${JSON.stringify(res.json).slice(0, 300)}`);
    return res.json as Row;
  };
  const figures = async (token: string, workspaceId: string) => {
    const tb = await report(token, workspaceId, 'trial-balance', { asOfDate: '2026-01-31' });
    const bs = await report(token, workspaceId, 'balance-sheet', { endDate: '2026-01-31' });
    const pl = await report(token, workspaceId, 'profit-and-loss', { startDate: '2026-01-01', endDate: '2026-01-31' });
    const net = (tb.accounts as Row[]).map(account => [String(account.code), Number(account.debit) - Number(account.credit)] as const)
      .sort(([x], [y]) => x.localeCompare(y));
    return {
      trialBalance: { accounts: Object.fromEntries(net), totalDebit: tb.totalDebit, totalCredit: tb.totalCredit, isBalanced: tb.isBalanced },
      balanceSheet: {
        totalAssets: bs.totalAssets, totalLiabilities: bs.totalLiabilities, totalEquity: bs.totalEquity,
        netIncome: bs.netIncome, isBalanced: bs.isBalanced,
      },
      profitAndLoss: { income: pl.income.total, expenses: pl.expense.total, netIncome: pl.netIncome },
    };
  };
  const entry = async (token: string, workspaceId: string, ids: ReturnType<typeof accounts>, date: string, description: string,
    lines: Array<[string, number]>, status: 'completed' | 'draft' = 'completed') => command(token, workspaceId, 'journal.create', {
    transaction: {
      workspaceId, date, description, currency: workspaceId === wsB ? 'EUR' : 'USD', status, type: 'actual',
      lines: lines.map(([accountId, amountCents]) => ({ accountId, amountCents })),
    },
  });
  const exportBackup = async (token: string, workspaceId: string) => {
    const res = await fetch(`${base}/api/v1/workspaces/${workspaceId}/export?format=json`, {
      headers: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': address()['X-Forwarded-For'] },
    });
    const text = await res.text();
    assert.equal(res.status, 200, `backup export for ${workspaceId}: ${res.status} ${text.slice(0, 300)}`);
    return text;
  };
  /** Every restorable row and its database timestamp, plus the ledger projection and the workspace row. */
  const storedRows = async (workspaceId: string) => {
    const out: Record<string, unknown[]> = {};
    const tables = [...new Set([...RESTORE_COLLECTIONS.map(t => t.coll), 'periodBalances', 'stockClosings'])];
    for (const table of tables) {
      const rows = await db.pool.query(
        `select id, data::text as data, updated_at::text as updated_at from public."${table}" where workspace_id = $1 order by id`,
        [workspaceId],
      ).catch(() => ({ rows: [] }));
      out[table] = rows.rows;
    }
    out.workspaces = (await db.pool.query(
      'select id, data::text as data, updated_at::text as updated_at from public.workspaces where id = $1 order by id',
      [workspaceId],
    )).rows;
    out.transactionLines = (await db.pool.query(
      'select account_id, sum(base_amount_cents)::text as total from public.transaction_lines where workspace_id = $1 group by account_id order by account_id',
      [workspaceId],
    )).rows;
    return out;
  };
  const expectRefused = async (promise: Promise<{ status: number; json: unknown }>, what: string) => {
    const res = await promise;
    assert.equal(res.status, 403, `${what}: expected refusal, got ${res.status} ${JSON.stringify(res.json).slice(0, 240)}`);
  };

  before(async () => {
    prevEnv = useLiveApiEnv('h02-restore-isolation', { RATE_LIMIT_HIGH: '1' });
    const [{ getDb }, { createApp }] = await Promise.all([import('../server/db/firestore'), import('../../server')]);
    db = getDb();
    const now = new Date().toISOString();
    for (const [uid, email] of [[uidA, emailA], [uidB, emailB]]) {
      await db.pool.query(`insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, now(), '{}'::jsonb)`, [uid, email]);
    }
    await db.collection('workspaces').doc(wsA).set({
      id: wsA, name: 'Alder Design Studio', uid: uidA, members: [uidA], roles: { [uidA]: 'owner' },
      plan: 'pro', bypassBilling: true, currency: 'USD', createdAt: now,
    });
    await db.collection('workspaces').doc(wsB).set({
      id: wsB, name: 'Birch Field Services', uid: uidB, members: [uidB], roles: { [uidB]: 'owner' },
      plan: 'pro', bypassBilling: true, currency: 'EUR', createdAt: now,
    });
    const chart = (ws: string, label: string) => {
      const ids = accounts(ws);
      return [
        { id: ids.cash, workspaceId: ws, code: '1010', name: `${label} Operating Cash`, type: 'asset', category: 'Cash' },
        { id: ids.capital, workspaceId: ws, code: '3000', name: `${label} Owner Capital`, type: 'equity', category: 'Equity' },
        { id: ids.sales, workspaceId: ws, code: '4000', name: `${label} Design Revenue`, type: 'revenue', category: 'Revenue' },
        { id: ids.rent, workspaceId: ws, code: '6100', name: `${label} Studio Rent`, type: 'expense', category: 'Expenses' },
      ];
    };
    for (const account of [...chart(wsA, 'Alder'), ...chart(wsB, 'Birch')]) await db.collection('chartAccounts').doc(account.id).set(account);
    tokenA = await signTestJwt({ uid: uidA, email: emailA, aal: 'aal2', userMetadata: { email_verified: true } });
    tokenB = await signTestJwt({ uid: uidB, email: emailB, aal: 'aal2', userMetadata: { email_verified: true } });
    ({ server, base } = await listenOnRandomPort(await createApp()));
  });

  after(async () => {
    await closeServer(server);
    if (db) {
      const ids = [wsA, wsB, wsC].filter(Boolean);
      const { rows } = await db.pool.query(
        "select table_name from information_schema.columns where table_schema = 'public' and column_name = 'workspace_id' and table_name not like 'lf\\_%'",
      );
      for (const { table_name } of rows) {
        await db.pool.query(`delete from public."${table_name}" where workspace_id = any($1::text[])`, [ids]).catch(() => undefined);
      }
      await db.pool.query('delete from public.workspaces where id = any($1::text[])', [ids]).catch(() => undefined);
      await db.pool.query('delete from public.users where id = any($1::text[])', [[uidA, uidB]]).catch(() => undefined);
      await db.pool.query('delete from auth.users where id = any($1::uuid[])', [[uidA, uidB]]).catch(() => undefined);
    }
    restoreEnv(prevEnv);
  });

  test('backup mid-work, restore into new books, and prove the second books and the other person stay isolated', async () => {
    // 1. Two sets of books, two people, different currencies and balances; Alder is in the middle of work.
    await entry(tokenA, wsA, a, '2026-01-05', 'Alder owner investment', [[a.cash, 100000], [a.capital, -100000]]);
    await entry(tokenA, wsA, a, '2026-01-10', 'Alder January design work', [[a.cash, 120000], [a.sales, -120000]]);
    await entry(tokenA, wsA, a, '2026-01-15', 'Alder studio rent', [[a.rent, 15000], [a.cash, -15000]]);
    await entry(tokenA, wsA, a, '2026-01-20', 'Alder draft equipment purchase', [[a.rent, 3000], [a.cash, -3000]], 'draft');
    await entry(tokenB, wsB, b, '2026-01-05', 'Birch owner investment', [[b.cash, 500000], [b.capital, -500000]]);
    await entry(tokenB, wsB, b, '2026-01-12', 'Birch January field work', [[b.cash, 70000], [b.sales, -70000]]);
    await entry(tokenB, wsB, b, '2026-01-18', 'Birch yard rent', [[b.rent, 9000], [b.cash, -9000]]);

    const aAtBackup = await figures(tokenA, wsA);
    const bBefore = await figures(tokenB, wsB);
    assert.deepEqual(aAtBackup.trialBalance.accounts, { '1010': 205000, '3000': -100000, '4000': -120000, '6100': 15000 });
    assert.deepEqual(aAtBackup.profitAndLoss, { income: 120000, expenses: 15000, netIncome: 105000 });
    assert.equal(aAtBackup.trialBalance.isBalanced, true);
    assert.equal(aAtBackup.trialBalance.totalDebit, aAtBackup.trialBalance.totalCredit);
    assert.equal(aAtBackup.balanceSheet.totalAssets, 205000);
    assert.equal(aAtBackup.balanceSheet.isBalanced, true);
    assert.deepEqual(bBefore.trialBalance.accounts, { '1010': 561000, '3000': -500000, '4000': -70000, '6100': 9000 });
    assert.deepEqual(bBefore.profitAndLoss, { income: 70000, expenses: 9000, netIncome: 61000 });
    assert.equal(bBefore.trialBalance.isBalanced, true);
    assert.equal(bBefore.trialBalance.totalDebit, bBefore.trialBalance.totalCredit);
    assert.equal(bBefore.balanceSheet.totalAssets, 561000);
    assert.equal(bBefore.balanceSheet.isBalanced, true);

    // 2. Back up Alder in the middle of work: the workspace backup file and the signed account archive snapshot.
    const backupFile = await exportBackup(tokenA, wsA);
    const backupA = JSON.parse(backupFile) as Row;
    assert.equal(backupA.metadata.serverAuthoritative, true);
    assert.equal(backupA.metadata.currency, 'USD');
    const archiveA = JSON.parse(JSON.stringify((await read(tokenA, '/api/v1/account/archive')).json)) as Row;
    assert.deepEqual((archiveA.workspaces as Row[]).map(ws => ws.id), [wsA], 'Alder’s archive holds only Alder’s books');
    const bStoredBefore = await storedRows(wsB);

    // 3. Change Alder after the backup; Birch stays exactly as it was.
    await entry(tokenA, wsA, a, '2026-01-25', 'Alder sale after backup', [[a.cash, 30000], [a.sales, -30000]]);
    const aChanged = await figures(tokenA, wsA);
    assert.deepEqual(aChanged.trialBalance.accounts, { '1010': 235000, '3000': -100000, '4000': -150000, '6100': 15000 });
    assert.deepEqual(aChanged.profitAndLoss, { income: 150000, expenses: 15000, netIncome: 135000 });
    assert.notDeepEqual(aChanged, aAtBackup);
    assert.deepEqual(await figures(tokenB, wsB), bBefore, 'Birch figures stayed the same after Alder’s work');

    // 4. Restore Alder’s backup snapshot into new books owned by Alder.
    const made = await command(tokenA, '', 'workspace.create', { name: 'Alder Design Studio — restored books', businessType: 'personal', currency: 'USD' });
    wsC = String(made.workspace?.id ?? '');
    assert.ok(wsC && wsC !== wsA, 'new books have their own workspace id');
    const imported = await command(tokenA, wsC, 'account.importarchive', { archive: archiveA, from: wsA });
    assert.equal((imported.workspaces as Row[])[0]?.into, wsC);
    assert.equal((imported.workspaces as Row[])[0]?.from, wsA);

    // Proof 1: restored books show the same figures as the moment of the backup.
    const aRestored = await figures(tokenA, wsC);
    assert.deepEqual(aRestored, aAtBackup, 'the restored books show the figures from the moment of the backup');
    const restoredTx = await db.collection('transactions').where('workspaceId', '==', wsC).get();
    const restoredDescriptions = restoredTx.docs.map(d => String((d.data() as Row).description ?? ''));
    assert.equal(restoredTx.docs.length, 4, 'three posted entries and the unposted draft came back');
    assert.ok(restoredDescriptions.includes('Alder draft equipment purchase'), 'the draft from the backup came back');
    assert.ok(!restoredDescriptions.includes('Alder sale after backup'), 'the sale posted after the backup did not come back');
    assert.deepEqual(await figures(tokenA, wsA), aChanged, 'the original Alder books keep their post-backup work');

    // Proof 2: the second set of books was not touched at all.
    assert.deepEqual(await storedRows(wsB), bStoredBefore, 'every Birch row, row timestamp and ledger line is unchanged');
    assert.deepEqual(await figures(tokenB, wsB), bBefore, 'Birch figures are unchanged');

    // Proof 3: a person from one set of books cannot see or change the other set.
    await expectRefused(read(tokenA, '/api/v1/reports/trial-balance', { workspaceId: wsB, asOfDate: '2026-01-31' }), 'Alder reading Birch reports');
    await expectRefused(read(tokenA, `/api/v1/workspaces/${wsB}/export`, { format: 'json' }), 'Alder exporting Birch backup');
    await expectRefused(attempt(tokenA, wsB, 'journal.create', { transaction: {
      workspaceId: wsB, date: '2026-01-26', description: 'Alder cross-books attempt', currency: 'EUR', status: 'completed', type: 'actual',
      lines: [{ accountId: b.cash, amountCents: 1000 }, { accountId: b.sales, amountCents: -1000 }],
    } }), 'Alder writing to Birch');
    await expectRefused(attempt(tokenA, wsB, 'workspace.restorebackup', { backup: backupA }), 'Alder restoring over Birch');
    await expectRefused(attempt(tokenB, wsA, 'journal.create', { transaction: {
      workspaceId: wsA, date: '2026-01-26', description: 'Birch cross-books attempt', currency: 'USD', status: 'completed', type: 'actual',
      lines: [{ accountId: a.cash, amountCents: 1000 }, { accountId: a.sales, amountCents: -1000 }],
    } }), 'Birch writing to Alder');
    await expectRefused(read(tokenB, `/api/v1/workspaces/${wsA}/export`, { format: 'json' }), 'Birch exporting Alder backup');
    await expectRefused(read(tokenB, '/api/v1/reports/trial-balance', { workspaceId: wsC, asOfDate: '2026-01-31' }), 'Birch reading restored Alder books');
    await expectRefused(attempt(tokenB, wsC, 'account.importarchive', { archive: archiveA, from: wsA }), 'Birch importing into Alder’s restored books');
    await expectRefused(attempt(tokenB, wsC, 'workspace.restorebackup', { backup: backupA }), 'Birch restoring over Alder’s restored books');

    const archiveAAfter = await read(tokenA, '/api/v1/account/archive');
    assert.equal(archiveAAfter.status, 200);
    const aOwned = (archiveAAfter.json as Row).workspaces.map((ws: Row) => String(ws.id)).sort();
    assert.deepEqual(aOwned, [wsA, wsC].sort(), 'Alder’s archive has only Alder’s two workspaces');
    const archiveB = await read(tokenB, '/api/v1/account/archive');
    assert.equal(archiveB.status, 200);
    assert.deepEqual((archiveB.json as Row).workspaces.map((ws: Row) => String(ws.id)), [wsB], 'Birch’s archive has only Birch’s books');

    assert.deepEqual(await storedRows(wsB), bStoredBefore, 'Birch is still untouched after every refused attempt');
    assert.deepEqual(await figures(tokenA, wsC), aAtBackup, 'Alder’s restored books are unchanged after the refused attempts');
  });
});
