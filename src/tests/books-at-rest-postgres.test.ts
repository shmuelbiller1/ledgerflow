/**
 * Books waiting to be deleted, and the old copy of books that moved to another home currency, do nothing by themselves:
 * no reminder to a customer who is dealt with elsewhere, no repeating invoice, no notice. Needs LF_TEST_DATABASE_URL.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { booksAtRest } from '../lib/scheduledWork';
import { setMailTransportForTests } from '../server/services/mailer';
import type { Firestore } from '../server/db/pgFirestore';

test('which books rest', () => {
  assert.deepEqual([{}, { status: 'active' }, { deletedAt: '2026-09-20' }, { status: 'pending_deletion' }, { movedTo: { workspaceId: 'x' } }, null].map(booksAtRest), [false, false, true, true, true, false]);
});

const url = process.env.LF_TEST_DATABASE_URL;
describe('The nightly jobs and books at rest', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const run = `rest${crypto.randomBytes(4).toString('hex')}`;
  const books = { open: {}, binned: { status: 'pending_deletion', deletedAt: '2026-09-20T00:00:00Z' }, moved: { movedTo: { workspaceId: 'new', currency: 'EUR', date: '2026-09-20' } } };
  const ids = Object.keys(books).map(name => `${run}_${name}`);
  const mails: string[] = [];
  let db: Firestore;

  before(async () => {
    process.env.DATABASE_URL = url;
    setMailTransportForTests(async mail => { mails.push(String(mail.subject)); return { delivered: true, provider: 'test', messageId: crypto.randomUUID() }; });
    db = (await import('../server/db/firestore')).getDb();
    for (const [name, extra] of Object.entries(books)) {
      const ws = `${run}_${name}`;
      await db.collection('workspaces').doc(ws).set({ uid: `${run}-owner`, name, currency: 'USD', timezone: 'UTC', reminderSettings: { enabled: true, daysAfterDue: [3] }, ...extra });
      await db.collection('customers').doc(`${ws}_c`).set({ workspaceId: ws, name: 'Harbor Cafe', email: `${ws}@rest.test` });
      await db.collection('invoices').doc(`${ws}_i`).set({ workspaceId: ws, customerId: `${ws}_c`, customerName: 'Harbor Cafe', number: name, amountCents: 5_000, currency: 'USD', status: 'sent', dueDate: '2026-09-20' });
      await db.collection('recurring').doc(`${ws}_r`).set({ workspaceId: ws, uid: `${run}-owner`, type: 'estimate', description: 'Monthly quote', frequency: 'monthly', nextOccurrence: '2026-09-01', anchorDay: 1, isActive: true, amountCents: 5_000, template: {} });
    }
  });
  after(async () => {
    setMailTransportForTests(null);
    await db.pool.query(`delete from public."emailEvents" where data->>'recipient' like '%@rest.test'`);
    for (const table of ['recurring', 'invoices', 'customers', 'notifications', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [ids]);
    await db.terminate();
  });
  const told = async () => (await db.pool.query<{ workspace_id: string }>(`select distinct workspace_id from public.notifications where workspace_id = any($1)`, [ids])).rows.map(row => row.workspace_id);

  test('only the books in use remind their customer', async () => {
    const { runReminders } = await import('../server/services/reminderService');
    await runReminders(db, new Date('2026-09-25T12:00:00Z'), 'https://app.test');
    const ours = mails.filter(subject => /open|binned|moved/.test(subject));
    assert.equal(ours.length, 1);
    assert.match(ours[0], /open/);
  });
  test('only their schedules run, and only their people get notices', async () => {
    const { processRecurring } = await import('../server/services/recurringService');
    const { notifyNewlyOverdue } = await import('../server/services/notificationService');
    const ran: string[] = [];
    for (const id of ids) if ((await processRecurring(db, '2026-09-02', id)).details.length) ran.push(id);
    await notifyNewlyOverdue(db, new Date('2026-09-25T12:00:00Z'));
    assert.deepEqual([ran, await told()], [[ids[0]], [ids[0]]]);
    assert.equal((await db.collection('recurring').doc(`${ids[1]}_r`).get()).data()?.nextOccurrence, '2026-09-01', 'its turn is kept for when the books come back');
  });
});
