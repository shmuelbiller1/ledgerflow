/**
 * Section D: a prepared bill next to what people do by hand. A person's link to a file always wins, a bill that looks
 * like one already in the books is pointed out, and a run whose owner lost access writes nothing more.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { looksLikeSameBill } from '../lib/duplicateBills';
import { Firestore } from '../server/db/firestore';
import { postDocument } from '../server/services/documentPostService';
import { drainBackgroundJobs, getAgentRun, startEvidenceIntakeRun } from '../server/services/agentRuns';

const url = process.env.LF_TEST_DATABASE_URL;

describe('which bills look the same', () => {
  const read = { vendorName: 'Northwind Supplies', number: 'NW-1', date: '2026-12-10', amountCents: 5_000, currency: 'USD' };
  const bill = { vendorName: 'northwind  supplies', number: 'typed by hand', date: '2026-12-12', amountCents: 5_000, currency: 'usd', status: 'pending' };
  for (const [what, change, same] of [
    ['the same vendor name and amount, two days apart', {}, true],
    ['the same number, with another vendor name and date', { vendorName: 'NW', number: 'nw - 1', date: '2026-01-01' }, true],
    ['a week apart with another number', { date: '2026-12-17' }, false],
    ['another vendor on the same day', { vendorName: 'Acme Design' }, false],
    ['another amount', { amountCents: 5_001 }, false],
    ['the same digits in yen', { currency: 'JPY' }, false],
    ['a bill whose currency is not known', { currency: undefined }, false],
    ['a void bill', { status: 'void' }, false],
  ] as const) {
    it(`${same ? 'yes' : 'no'}: ${what}`, () => assert.equal(looksLikeSameBill({ ...bill, ...change }, read), same));
  }
});

describe('Section D: prepared bills next to work done by hand (PostgreSQL)', { skip: !url && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_sds_${tag}`;
  const [owner, helper] = [`owner_${tag}`, `helper_${tag}`];
  let db: Firestore;

  before(async () => {
    db = new Firestore({ connectionString: url, max: 4 });
    await db.doc(`workspaces/${ws}`).create({ uid: owner, name: 'By hand', members: [owner, helper], roles: { [helper]: 'bookkeeper' }, currency: 'USD', timezone: 'UTC' });
    for (const [key, name, type, category] of [['ap', 'Accounts Payable', 'liability', 'Payables'], ['exp', 'Operating Expense', 'expense', 'Expense'], ['cash', 'Cash', 'asset', 'Cash']]) {
      await db.doc(`chartAccounts/${ws}_${key}`).create({ id: `${ws}_${key}`, workspaceId: ws, name, type, category });
    }
  });
  after(() => db.terminate());

  const addFile = async (name: string, ocrText: string, extra: Record<string, unknown> = {}) => {
    const id = `${name}_${tag}`;
    const now = new Date().toISOString();
    const bytes = Buffer.from(`%PDF-1.4\n${id}\n%%EOF\n`);
    await db.doc(`documents/${id}`).create({ id, workspaceId: ws, uid: owner, name: `${name}.pdf`, fileUrl: `data:application/pdf;base64,${bytes.toString('base64')}`, mimeType: 'application/pdf',
      sizeBytes: bytes.length, tags: ['inbox', 'gmail'], source: 'gmail', metadata: { ocrText }, createdAt: now, updatedAt: now, ...extra });
    return id;
  };
  const addBill = async (name: string, fields: Record<string, unknown>) => {
    const id = `${name}_${tag}`;
    await db.doc(`bills/${id}`).create({ id, workspaceId: ws, uid: owner, vendorId: 'vendor', status: 'draft', dueDate: '2026-12-31', ...fields });
    return id;
  };
  const start = async (documentIds: string[], actorUid = owner) =>
    (await startEvidenceIntakeRun(db, { workspaceId: ws, actorUser: { uid: actorUid, email: `${actorUid}@example.test` } as never, documentIds, idempotencyKey: crypto.randomUUID() })).run.id;
  const work = (maxDocumentsPerJob?: number) => drainBackgroundJobs(db, { workspaceId: ws, now: () => new Date(Date.now() + 150_000), ...(maxDocumentsPerJob ? { maxDocumentsPerJob, maxJobs: 1 } : {}) });
  const steps = async (runId: string) => (await getAgentRun(db, ws, runId))!.steps;
  const billsNumbered = async (number: string) => (await db.collection('bills').where('workspaceId', '==', ws).where('number', '==', number).get()).docs.map(row => row.id);
  const linkOf = async (id: string) => (await db.doc(`documents/${id}`).get()).data()?.linkedId;

  it('a file a person links to their own bill while the run works keeps that link, and no second bill stays', async () => {
    const file = await addFile('race', 'Vendor: Race Co\nInvoice #RC-1\nDate: 2026-12-10\nTotal: $44.00');
    const typed = await addBill('typed', { number: 'typed', amountCents: 9_900, currency: 'USD' });
    const fn = `lf_test_race_${tag}`;
    // the person's link lands between the new draft and its link: it is saved together with the draft
    await db.pool.query(`create function public."${fn}"() returns trigger language plpgsql as $$ begin
      if new.data->>'number' = 'RC-1' and new.workspace_id = '${ws}' then
        update public.documents set data = data || '{"linkedCollection":"bills","linkedId":"${typed}"}'::jsonb where id = '${file}';
      end if; return new; end $$; create trigger "${fn}" after insert on public.bills for each row execute function public."${fn}"()`);
    const run = await start([file]);
    try { await work(); } finally {
      await db.pool.query(`drop trigger "${fn}" on public.bills; drop function public."${fn}"()`);
    }
    const [step] = await steps(run);
    assert.equal(step.status, 'skipped_duplicate', JSON.stringify(step));
    assert.match(step.note ?? '', /that link was kept/);
    assert.equal(step.billId, undefined);
    assert.equal(await linkOf(file), typed);
    assert.deepEqual(await billsNumbered('RC-1'), []);
  });

  it('a bill that looks like one typed by hand is prepared and pointed out; a different one is not', async () => {
    await addBill('hand', { vendorName: 'Lookalike Co', number: 'LA-1', date: '2026-12-08', amountCents: 6_100, currency: 'USD', status: 'pending' });
    const same = await addFile('same', 'Vendor: Lookalike Co\nInvoice #LA-1\nDate: 2026-12-09\nTotal: $61.00');
    const other = await addFile('other', 'Vendor: Lookalike Co\nInvoice #LA-2\nDate: 2026-12-29\nTotal: $61.00');
    const run = await start([same, other]);
    await work();
    const [first, second] = await steps(run);
    assert.deepEqual([first.status, second.status], ['prepared', 'prepared']);
    assert.match(first.note ?? '', /Looks like bill LA-1, already in the books/);
    assert.equal(second.note, undefined);
    assert.equal((await billsNumbered('LA-1')).length, 2, 'nothing is merged or removed');
  });

  describe('one file cannot be issued as two bills', () => {
    const issue = (id: string, more: Record<string, unknown> = {}) => postDocument(db, { uid: owner, email: `${owner}@example.test` } as never, { collection: 'bills', docId: id, workspaceId: ws, action: 'update', data: { status: 'pending', ...more }, idempotencyKey: crypto.randomUUID() } as never);
    const statusOf = async (id: string) => (await db.doc(`bills/${id}`).get()).data()?.status;
    /** A bill Flo prepared from a file, and one a person typed and linked to the same file afterwards. */
    const pair = async (name: string, typed: Record<string, unknown> = {}) => {
      const file = await addFile(name, `Vendor: ${name} Co\nInvoice #${name}-1\nDate: 2026-12-10\nTotal: $70.00`);
      await start([file]);
      await work();
      const [prepared] = await billsNumbered(`${name}-1`);
      assert.ok(prepared, 'the bill was prepared');
      const hand = await addBill(`${name}_hand`, { vendorName: 'Typed Co', number: 'my own', date: '2026-12-10', amountCents: 7_000, currency: 'USD', expenseAccountId: `${ws}_exp`, ...typed });
      await db.doc(`documents/${file}`).update({ linkedCollection: 'bills', linkedId: hand });
      return { file, prepared, hand };
    };
    const refused = (error: { status?: number; body?: { error?: string } }) => error.status === 409 && /already in the books as bill/.test(JSON.stringify(error.body));

    it('the prepared bill is refused once the typed one is issued', async () => {
      const { prepared, hand } = await pair('ONE');
      await issue(hand);
      await assert.rejects(issue(prepared), refused);
      assert.equal(await statusOf(prepared), 'draft');
    });
    it('an edit that also sends other details does not hide where the bill came from', async () => {
      const { prepared, hand } = await pair('META');
      await issue(hand);
      await assert.rejects(issue(prepared, { metadata: { note: 'reviewed' } }), refused);
      await assert.rejects(issue(prepared, { metadata: null }), refused);
    });
    it('the typed bill is refused once the prepared one is issued, and goes through after its file is unlinked', async () => {
      const { file, prepared, hand } = await pair('TWO');
      await issue(prepared);
      await assert.rejects(issue(hand), refused);
      await db.doc(`documents/${file}`).update({ linkedCollection: null, linkedId: null });
      await issue(hand);
      assert.equal(await statusOf(hand), 'pending');
    });
    it('issued at the same moment, only one of them succeeds', async () => {
      const { prepared, hand } = await pair('SAME');
      const results = await Promise.allSettled([issue(prepared), issue(hand)]);
      assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected']);
      assert.deepEqual([await statusOf(prepared), await statusOf(hand)].sort(), ['draft', 'pending']);
    });
    it('a different bill from the same file, or one whose twin was voided, is issued', async () => {
      const other = await pair('OTHER', { amountCents: 1_500 });
      await issue(other.prepared);
      await issue(other.hand);
      const voided = await pair('VOIDED');
      await db.doc(`bills/${voided.hand}`).update({ status: 'void' });
      await issue(voided.prepared);
      assert.equal(await statusOf(voided.prepared), 'pending');
    });
    it('a bill that was already issued can still be edited', async () => {
      const { prepared, hand } = await pair('EDIT');
      await issue(hand);
      await db.doc(`bills/${prepared}`).update({ status: 'pending' });
      await postDocument(db, { uid: owner, email: `${owner}@example.test` } as never, { collection: 'bills', docId: hand, workspaceId: ws, action: 'update', data: { dueDate: '2027-01-15' }, idempotencyKey: crypto.randomUUID() } as never);
      assert.equal((await db.doc(`bills/${hand}`).get()).data()?.dueDate, '2027-01-15');
    });
  });

  it('a person removed from the books during a run: what is done stays, and the rest writes nothing', async () => {
    const files = [await addFile('kept', 'Vendor: Access Co\nInvoice #AC-1\nDate: 2026-12-10\nTotal: $10.00', { uid: helper }), await addFile('refused', 'Vendor: Access Co\nInvoice #AC-2\nDate: 2026-12-11\nTotal: $20.00', { uid: helper })];
    const run = await start(files, helper);
    await work(1);
    assert.equal((await billsNumbered('AC-1')).length, 1);
    assert.deepEqual(await billsNumbered('AC-2'), [], 'the second file is still to do');
    await db.doc(`workspaces/${ws}`).update({ members: [owner], roles: {} });
    await drainBackgroundJobs(db, { workspaceId: ws, now: () => new Date(Date.now() + 900_000) });
    const [kept, refused] = await steps(run);
    assert.equal(kept.status, 'prepared');
    assert.equal(refused.status, 'failed', JSON.stringify(refused));
    assert.ok(refused.error);
    assert.deepEqual(await billsNumbered('AC-2'), []);
    assert.equal(await linkOf(files[1]), undefined);
  });
});
