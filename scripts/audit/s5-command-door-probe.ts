/**
 * S-5 probe (lane B, 2 Dec): does a headerless retry through the command door post twice?
 * Evidence only, not a test (a test asserting today's double-post would pin the bug; one asserting the fix would
 * fail until AI #1 decides). Run against a disposable database:
 *   NODE_ENV=test ENCRYPTION_SECRET=… SYSTEM_SALT=… LF_TEST_DATABASE_URL=postgresql://… npx tsx scripts/audit/s5-command-door-probe.ts
 * Prints one line per probe: how many new ledger entries two identical headerless requests made, and with a key.
 */
import crypto from 'node:crypto';
import { callApi, closeServer, listenOnRandomPort, restoreEnv, signTestJwt, useLiveApiEnv as liveApiEnv } from '../../src/tests/helpers/liveApiServer';

async function main() {
  if (!process.env.LF_TEST_DATABASE_URL) throw new Error('needs LF_TEST_DATABASE_URL (a disposable database)');
  const prevEnv = liveApiEnv('s5-door-probe', { RATE_LIMIT_HIGH: '1' });
  const [{ getDb }, { createApp }] = await Promise.all([import('../../src/server/db/firestore'), import('../../server')]);
  const db = getDb();
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_s5probe_${tag}`;
  const uid = crypto.randomUUID();
  const email = `owner.s5probe.${tag}@example.test`;
  const cash = `acc_s5p_cash_${tag}`;
  const rev = `acc_s5p_rev_${tag}`;
  const now = new Date().toISOString();
  await db.pool.query(`insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data) values ($1::uuid, $2, now(), '{}'::jsonb)`, [uid, email]);
  await db.collection('workspaces').doc(ws).set({ id: ws, name: 'S5 probe', uid, members: [uid], roles: { [uid]: 'owner' }, currency: 'USD', plan: 'pro', bypassBilling: true, computeCreditBalance: 10000, createdAt: now });
  for (const a of [{ id: cash, name: 'Cash', type: 'asset', code: '1010' }, { id: rev, name: 'Sales', type: 'revenue', code: '4000' }]) {
    await db.collection('chartAccounts').doc(a.id).set({ ...a, workspaceId: ws, createdAt: now });
  }
  const token = await signTestJwt({ uid, email, aal: 'aal2', userMetadata: { email_verified: true } });
  const { server, base } = await listenOnRandomPort(await createApp());
  const count = async () => (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.length;
  const call = (path: string, body: unknown, headers: Record<string, string> = {}) => callApi(base, 'POST', path, { token, body, headers, alwaysJson: true });
  const entry = (description: string) => ({ uid, workspaceId: ws, date: '2026-11-20', description, lines: [{ accountId: cash, amountCents: 1234 }, { accountId: rev, amountCents: -1234 }] });
  // the command door's envelope is { workspaceId, input }; the legacy route takes { workspaceId, transaction }
  const door = (description: string) => ({ workspaceId: ws, input: { transaction: entry(description) } });
  const legacy = (description: string) => ({ workspaceId: ws, transaction: entry(description) });
  const rows: string[] = [];
  try {
    const probe = async (label: string, path: string, body: unknown, headers?: Record<string, string>) => {
      const before = await count();
      const a = await call(path, body, headers);
      const b = await call(path, body, headers);
      rows.push(`${label}\tstatuses ${a.status}/${b.status}\tnew entries ${await count() - before}`);
    };
    await probe('POST /api/v1/commands/journal.create, no key', '/api/v1/commands/journal.create', door('S5 door headerless'));
    await probe('POST /api/v1/commands/journal.create, same Idempotency-Key', '/api/v1/commands/journal.create', door('S5 door keyed'), { 'Idempotency-Key': `s5-${tag}` });
    await probe('POST /api/v1/commands/journal.bulk, no key', '/api/v1/commands/journal.bulk', { workspaceId: ws, input: { workspaceId: ws, transactions: [entry('S5 bulk headerless')] } });
    await probe('POST /api/v1/transactions, no key (ID-01 implicit)', '/api/v1/transactions', legacy('S5 legacy headerless'));
  } finally {
    await closeServer(server);
    for (const table of ['transactions', '"auditLogs"', '"idempotencyKeys"', '"chartAccounts"']) await db.pool.query(`delete from public.${table} where workspace_id = $1`, [ws]).catch(() => undefined);
    await db.pool.query('delete from public.workspaces where id = $1', [ws]);
    await db.pool.query('delete from auth.users where id = $1::uuid', [uid]);
    restoreEnv(prevEnv);
  }
  console.log(rows.join('\n'));
  process.exit(0);
}
main().catch(error => { console.error(error); process.exit(1); });
