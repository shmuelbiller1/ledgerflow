// P-04-2: a command handler that ignores its transaction and opens its own (refundCredit, payroll, …)
// needs a second pool connection while the outer command transaction holds the first. With N concurrent
// such commands and a pool of N, every outer waits on an inner that waits on a connection.
import pg from 'pg';
import { Firestore } from '../../../src/server/db/pgFirestore';
const N = 2;
const pool = new pg.Pool({ connectionString: 'postgresql://postgres@127.0.0.1:55439/lf_review', max: N, connectionTimeoutMillis: 3000 });
const db = new Firestore({ pool });
const started = Date.now();
const one = (i: number) => db.runTransaction(async t => {
  await t.get(db.collection('workspaces').doc('probe-ws'));             // the executor's commit-time recheck
  await new Promise(r => setTimeout(r, 200));                           // both outers now hold a connection
  return db.runTransaction(async t2 => (await t2.get(db.collection('workspaces').doc('probe-ws'))).exists); // the service's own transaction
}).then(() => `#${i} ok`, e => `#${i} FAILED after ${Date.now() - started} ms: ${String(e.message || e).slice(0, 90)}`);
console.log((await Promise.all(Array.from({ length: N }, (_, i) => one(i)))).join('\n'));
await pool.end();
