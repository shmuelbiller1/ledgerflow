/** Section D13: a person turns on daily preparation, and only new scanned files of that workspace become draft bills. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { drainBackgroundJobs, listAgentRuns, startEvidenceIntakeRun } from '../server/services/agentRuns';
import { startScheduledBillPreparation } from '../server/services/scheduledBillPreparation';

const url = process.env.LF_TEST_DATABASE_URL;
/** Other tests run the daily job for every workspace in this database. Three years ahead, none of them reaches these runs. */
const START = Date.now() + 3 * 365 * 86_400_000;

describe('daily bill preparation (PostgreSQL)', { skip: !url && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const [on, off, left] = ['on', 'off', 'left'].map(name => `ws_sched_${name}_${tag}`);
  const [owner, former] = [`owner_${tag}`, `former_${tag}`];
  const at = '2026-12-20T00:00:00.000Z';
  let db: Firestore;

  before(async () => {
    db = new Firestore({ connectionString: url, max: 4 });
    for (const [ws, prepareBills] of [[on, { enabled: true, byUid: owner, at }], [off, { enabled: false, byUid: owner, at }], [left, { enabled: true, byUid: former, at }]] as const) {
      await db.doc(`workspaces/${ws}`).create({ uid: owner, name: ws, members: [owner], currency: 'USD', timezone: 'UTC', scheduledWorkflows: { prepareBills } });
      for (const [key, name, type, category] of [['ap', 'Accounts Payable', 'liability', 'Payables'], ['exp', 'Operating Expense', 'expense', 'Expense'], ['cash', 'Cash', 'asset', 'Cash']]) {
        await db.doc(`chartAccounts/${ws}_${key}`).create({ id: `${ws}_${key}`, workspaceId: ws, name, type, category });
      }
    }
  });
  after(async () => {
    for (const table of ['documents', 'bills', 'agentRuns', 'backgroundJobs', 'chartAccounts']) await db.pool.query(`delete from public."${table}" where workspace_id = any($1)`, [[on, off, left]]);
    await db.pool.query('delete from public.workspaces where id = any($1)', [[on, off, left]]);
    await db.terminate();
  });

  const addFile = async (ws: string, name: string, extra: Record<string, unknown> = {}) => {
    const id = `${name}_${ws}`;
    await db.doc(`documents/${id}`).create({ id, workspaceId: ws, uid: owner, name: `${name}.pdf`, fileUrl: `data:application/pdf;base64,${Buffer.from(`%PDF-1.4\n${id}\n%%EOF\n`).toString('base64')}`, mimeType: 'application/pdf', sizeBytes: 9,
      tags: ['General'], source: 'vault', metadata: { ocrText: `Vendor: Daily Co\nInvoice #${name}\nDate: 2026-12-21\nTotal: $12.00` }, createdAt: '2026-12-21T08:00:00.000Z', updatedAt: '2026-12-21T08:00:00.000Z', ...extra });
    return id;
  };
  const filesTried = async (ws: string) => (await listAgentRuns(db, ws)).flatMap(run => run.steps.map(step => step.documentId)).sort();

  it('starts one run for the new scanned files, once, and leaves every other file and workspace alone', async () => {
    const fresh = await addFile(on, 'NEW-1');
    const tried = await addFile(on, 'TRIED');
    await startEvidenceIntakeRun(db, { workspaceId: on, actorUser: { uid: owner } as never, documentIds: [tried], idempotencyKey: 'by-hand', now: new Date(START) });
    await addFile(on, 'OLD', { createdAt: '2026-12-19T08:00:00.000Z' });
    await addFile(on, 'UNREAD', { metadata: { ocrText: ' ' } });
    await addFile(on, 'LINKED', { linkedCollection: 'bills', linkedId: 'b1' });
    await addFile(on, 'BOOKED', { linkedTransactionId: 't1' });
    await addFile(on, 'SUPPLIER', { source: 'vendor_portal' });
    await addFile(on, 'STORED', { fileUrl: 'https://files.example.test/a.pdf' });
    await addFile(off, 'NEW-2');
    await addFile(left, 'NEW-3');

    await startScheduledBillPreparation(db, new Date(START));
    assert.deepEqual(await filesTried(on), [fresh, tried].sort());
    assert.deepEqual([await filesTried(off), await filesTried(left)], [[], []], 'off, or turned on by someone who left');

    await drainBackgroundJobs(db, { workspaceId: on, now: () => new Date(START + 150_000) });
    await startScheduledBillPreparation(db, new Date(START + 86_400_000));
    assert.equal((await listAgentRuns(db, on)).length, 2, 'the next day finds nothing new');
    const bills = (await db.collection('bills').where('workspaceId', '==', on).get()).docs.map(doc => doc.data());
    assert.deepEqual(bills.map(bill => [bill.number, bill.status]).sort(), [['NEW-1', 'draft'], ['TRIED', 'draft']]);
    assert.equal((await db.collection('transactions').where('workspaceId', '==', on).get()).size, 0, 'nothing is posted');
  });

  it('two passes at the same moment start one run', async () => {
    await addFile(on, 'RACE-1');
    const before = (await listAgentRuns(db, on)).length;
    await Promise.all([startScheduledBillPreparation(db, new Date(START)), startScheduledBillPreparation(db, new Date(START))]);
    assert.equal((await listAgentRuns(db, on)).length, before + 1);
  });
});
