/**
 * The plan's monthly amount for online payments only warns (#1423 CR6, owner 23 Dec), on real PostgreSQL: what counts
 * as money that moved, the books' own currency and month, and one notice a month to the owners.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { getDb, type Firestore } from '../server/db/firestore';
import { paymentVolumeUsage, warnPaymentVolume } from '../server/services/paymentVolumeUsage';

const NOW = new Date('2031-03-15T12:00:00.000Z');
const FREE = 1_000_000;
const rates = async (from: string, to: string) => (from === 'USD' && to === 'JPY' ? 150 : undefined);

describe('online payments this month against the plan', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const made: string[] = [];
  const saved = process.env.DATABASE_URL;
  let db: Firestore;
  before(() => { process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL; db = getDb(); });
  after(async () => {
    for (const table of ['payments', 'notifications']) await db.pool.query(`delete from public."${table}" where workspace_id = any($1)`, [made]);
    await db.pool.query('delete from public.workspaces where id = any($1)', [made]);
    await db.terminate();
    if (saved === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = saved;
  });

  const books = async (name: string, extra: Record<string, unknown> = {}) => {
    const id = `ws_vol_${name}_${tag}`;
    made.push(id);
    const data = { uid: `own_${name}_${tag}`, name, currency: 'USD', plan: 'free', members: [`own_${name}_${tag}`, `book_${name}_${tag}`], roles: { [`own_${name}_${tag}`]: 'owner', [`book_${name}_${tag}`]: 'bookkeeper' }, ...extra };
    await db.collection('workspaces').doc(id).set(data);
    return { id, data };
  };
  let n = 0;
  const pay = (workspaceId: string, amountCents: number, extra: Record<string, unknown> = {}) =>
    db.collection('payments').doc(`pay_${tag}_${n++}`).set({ workspaceId, amountCents, currency: 'USD', status: 'posted', paymentDate: '2031-03-02', metadata: { stripeSessionId: `cs_${n}` }, ...extra });
  const used = async ({ id, data }: { id: string; data: Record<string, unknown> }, now = NOW) => paymentVolumeUsage(db, id, data, FREE, now, rates);
  const notices = async (id: string) => (await db.collection('notifications').where('workspaceId', '==', id).get()).docs.map(doc => doc.data());

  it('counts paid checkouts and sent payouts of this month, also when the entry was voided later', async () => {
    const ws = await books('counts');
    await pay(ws.id, 1_000);
    await pay(ws.id, 200, { status: 'void' });
    await pay(ws.id, 30, { metadata: {}, payoutTransfer: { state: 'sent' } });
    // none of these moved money online this month
    await pay(ws.id, 7, { metadata: {}, payoutTransfer: { state: 'refused' } });
    await pay(ws.id, 7, { metadata: {}, payoutTransfer: { state: 'pending' } });
    await pay(ws.id, 7, { metadata: {} });
    await pay(ws.id, 7, { paymentDate: '2031-02-28' });
    // a payout belongs to the month its transfer was sent, whatever date the payment has
    await pay(ws.id, 4, { metadata: {}, paymentDate: '2031-02-28', payoutTransfer: { state: 'sent', firstAttemptAt: '2031-03-02T10:00:00.000Z' } });
    await pay(ws.id, 7, { metadata: {}, payoutTransfer: { state: 'sent', firstAttemptAt: '2031-02-27T10:00:00.000Z' } });
    assert.deepEqual(await used(ws), { used: 1_234, limit: FREE, currency: 'USD', uncounted: 0 });
  });

  it('works in the books\' currency and month', async () => {
    const yen = await books('yen', { currency: 'JPY', timezone: 'Asia/Tokyo' });
    await pay(yen.id, 5_000, { currency: 'JPY' });
    await pay(yen.id, 1_000, { currency: 'USD', exchangeRate: 150 });
    await pay(yen.id, 900, { currency: 'EUR' });
    // $10,000.00 is 1,500,000 yen; $10.00 is 1,500 yen; the euro payment has no rate
    assert.deepEqual(await used(yen), { used: 6_500, limit: 1_500_000, currency: 'JPY', uncounted: 1 });
    // 31 March, 16:00 in London is already April in Tokyo
    assert.equal((await used(yen, new Date('2031-03-31T16:00:00.000Z'))).used, 0);
    // and so is a payout sent then, whatever date its payment has
    await pay(yen.id, 70, { currency: 'JPY', metadata: {}, payoutTransfer: { state: 'sent', firstAttemptAt: '2031-03-31T16:00:00.000Z' } });
    assert.equal((await used(yen)).used, 6_500);
    assert.equal((await used(yen, new Date('2031-04-10T00:00:00.000Z'))).used, 70);
    const own = await books('own', { currency: 'KWD', maxMonthlyPaymentVolumeCents: 777 });
    assert.equal((await used(own)).limit, 777, 'an amount set for this workspace is in its own currency');
    const none = await books('none', { currency: 'CHF' });
    assert.equal((await used(none)).limit, null, 'no rate: nothing to compare with, and nothing guessed');
  });

  it('tells the owners once a month, in calm words, and nobody else', async () => {
    const over = await books('over');
    const at = await books('at');
    const free = await books('free', { bypassBilling: true });
    const gone = await books('gone', { deletedAt: '2031-03-10T00:00:00.000Z' });
    await pay(at.id, FREE);
    for (const ws of [over, free, gone]) await pay(ws.id, FREE + 50);
    await warnPaymentVolume(db, NOW, rates);
    await warnPaymentVolume(db, new Date('2031-03-20T12:00:00.000Z'), rates);
    const [notice, ...more] = await notices(over.id);
    assert.deepEqual([more.length, notice.uid, notice.kind, notice.linkTab], [0, over.data.uid, 'plan.payment_volume', 'settings']);
    assert.match(String(notice.message), /^\$10,000\.50 went through online payments this month\. The Free plan includes \$10,000\.00\. Your payments keep working\./);
    for (const ws of [at, free, gone]) assert.deepEqual(await notices(ws.id), []);
    await pay(over.id, FREE + 1, { paymentDate: '2031-04-02' });
    await warnPaymentVolume(db, new Date('2031-04-15T12:00:00.000Z'), rates);
    assert.equal((await notices(over.id)).length, 2, 'a new month, a new notice');
  });
});
