// P-04-4: chartaccount.delete looks for the account only in top-level fields (transactions.accountId, …);
// a posted entry names its accounts in lines[].accountId, so an account with posted history is deleted.
import pg from 'pg';
import { Firestore } from '../../../src/server/db/pgFirestore';
import { chartAccountDeleteCommand } from '../../../src/server/commands/chartAccounts';
const pool = new pg.Pool({ connectionString: 'postgresql://postgres@127.0.0.1:55439/lf_review', max: 3 });
const db = new Firestore({ pool });
const ws = 'probe-chartdel-ws', acc = 'probe-chartdel-acc', cash = 'probe-chartdel-cash', tx = 'probe-chartdel-tx';
await db.collection('chartAccounts').doc(acc).set({ id: acc, workspaceId: ws, code: '6100', name: 'Rent expense', type: 'expense' });
await db.collection('chartAccounts').doc(cash).set({ id: cash, workspaceId: ws, code: '1000', name: 'Cash', type: 'asset', isSystem: true });
await db.collection('transactions').doc(tx).set({ id: tx, workspaceId: ws, uid: 'u1', date: '2026-10-01', description: 'October rent', status: 'completed', type: 'journal',
  lines: [{ accountId: acc, amountCents: 250000 }, { accountId: cash, amountCents: -250000 }] });
const ctx = { db, workspaceId: ws, actor: 'u1', user: { uid: 'u1' }, workspace: {} } as never;
try {
  const out = await db.runTransaction(t => chartAccountDeleteCommand.handler(ctx, t as never, { id: acc } as never));
  console.log('handler result:', JSON.stringify(out));
} catch (e) { console.log('handler refused/failed:', String((e as Error).message).slice(0, 160)); }
console.log('account row still exists:', (await db.collection('chartAccounts').doc(acc).get()).exists);
console.log('posted entry still names it:', JSON.stringify(((await db.collection('transactions').doc(tx).get()).data() as { lines: unknown[] }).lines[0]));
// cleanup
for (const [c, id] of [['chartAccounts', acc], ['chartAccounts', cash], ['transactions', tx]] as const) await pool.query(`delete from public."${c}" where id = $1`, [id]).catch(() => {});
await pool.end();
