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
import { commandOrRefuse } from '../server/services/agentRunWorkerSupport';
import { drainBackgroundJobs, getAgentRun, startEvidenceIntakeRun } from '../server/services/agentRuns';
import { holdBackgroundJobs, type BackgroundJobLock } from './helpers/backgroundJobLock';

const url = process.env.LF_TEST_DATABASE_URL;
/** Other tests run the daily job for every workspace in this database. Two years ahead, none of them reaches these runs. */
const START = Date.now() + 730 * 86_400_000;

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
  let jobs: BackgroundJobLock;

  before(async () => {
    jobs = await holdBackgroundJobs();
    db = new Firestore({ connectionString: url, max: 4 });
    await db.doc(`workspaces/${ws}`).create({ uid: owner, name: 'By hand', members: [owner, helper], roles: { [helper]: 'bookkeeper' }, currency: 'USD', timezone: 'UTC', rolloutControls: { review: { enabled: true }, ingestion: { enabled: true }, jobs: { enabled: true }, externalClient: { enabled: true }, bulkApproval: { enabled: true } } });
    for (const [key, name, type, category] of [['ap', 'Accounts Payable', 'liability', 'Payables'], ['exp', 'Operating Expense', 'expense', 'Expense'], ['cash', 'Cash', 'asset', 'Cash']]) {
      await db.doc(`chartAccounts/${ws}_${key}`).create({ id: `${ws}_${key}`, workspaceId: ws, name, type, category });
    }
  });
  after(async () => { await jobs.release(); await db.terminate(); });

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
  const entryLines = (amountCents: number) => [{ accountId: `${ws}_exp`, amountCents }, { accountId: `${ws}_cash`, amountCents: -amountCents }];
  const start = async (documentIds: string[], actorUid = owner) =>
    (await startEvidenceIntakeRun(db, { workspaceId: ws, actorUser: { uid: actorUid, email: `${actorUid}@example.test` } as never, documentIds, idempotencyKey: crypto.randomUUID(), now: new Date(START) })).run.id;
  const work = (maxDocumentsPerJob?: number) => drainBackgroundJobs(db, { workspaceId: ws, now: () => new Date(START + 150_000), ...(maxDocumentsPerJob ? { maxDocumentsPerJob, maxJobs: 1 } : {}) });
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

  it('a like bill on another label is called a separate bill, and the label the file names is pointed out, never set', async () => {
    await db.doc(`workspaces/${ws}`).update({ dimensions: [{ id: 'site', name: 'Site' }] });
    for (const [id, description] of [['HBR', 'Harbour Shop'], ['MRK', 'Market Stall']]) await db.doc(`dimensionNodes/${ws}_${id}`).create({ id, workspaceId: ws, dimensionId: 'site', description });
    const typed = (name: string, number: string, site: string) => addBill(name, { vendorName: 'Labels Co', number, amountCents: 8_100, currency: 'USD', date: '2026-12-10', splits: [{ accountId: `${ws}_exp`, amountCents: 8_100, dimensions: { site } }] });
    await typed('lab1', 'LB-1', 'MRK');
    const file = (number: string) => addFile(number, `Vendor: Labels Co\nInvoice #${number}\nDate: 2026-12-10\nService at Harbour Shop\nTotal: $81.00`);
    const run = await start([await file('LB-2'), await file('LB-1')]);
    await work();
    const [apart, sameNumber] = await steps(run);
    assert.equal(apart.note, 'Same amount as bill LB-1 (Site: Market Stall), but this file names another label, so it is probably a separate bill. The file names Site: Harbour Shop. No label is set on the draft yet.');
    assert.match(sameNumber.note!, /^Looks like bill .*\bLB-1\b.*, already in the books/, 'one supplier number is one bill, whatever its label');
    assert.equal(JSON.stringify((await db.doc(`bills/${apart.billId}`).get()).data()).includes('HBR'), false);
  });

  describe('files people put in the Vault themselves', () => {
    const upload = { tags: ['General'], source: 'vault' };
    const text = (number: string, amount = '$30.00') => `Vendor: Upload Co\nInvoice #${number}\nDate: 2026-12-10\nTotal: ${amount}`;
    const only = async (id: string) => { const run = await start([id]); await work(); return (await steps(run))[0]; };

    const issue = (billId: string) => postDocument(db, { uid: owner, email: `${owner}@example.test` } as never, { collection: 'bills', docId: billId, workspaceId: ws, action: 'update', data: { status: 'pending' }, idempotencyKey: crypto.randomUUID() } as never);
    const refusedAsEntry = (error: { status?: number; body?: unknown }) => error.status === 409 && /as a journal entry/.test(JSON.stringify(error.body));

    it('one becomes a draft bill linked to the file; the same file uploaded again makes no second bill', async () => {
      const first = await addFile('UP1', text('UP-1'), upload);
      const step = await only(first);
      assert.deepEqual([step.status, step.matchedBy], ['prepared', 'new']);
      const [bill] = await billsNumbered('UP-1');
      assert.equal((await db.doc(`bills/${bill}`).get()).data()?.status, 'draft');
      assert.equal(await linkOf(first), bill);
      const { fileUrl } = (await db.doc(`documents/${first}`).get()).data()!;
      const again = await only(await addFile('UP1B', text('UP-1'), { ...upload, fileUrl }));
      assert.deepEqual([again.status, again.matchedBy, again.canonicalDocumentId, again.billId], ['skipped_duplicate', 'content_hash', first, bill]);
      const fromEmail = await only(await addFile('UP1C', text('UP-1'), { fileUrl }));
      assert.deepEqual([fromEmail.status, fromEmail.billId], ['skipped_duplicate', bill], 'the same file by email is the same bill too');
      assert.equal((await billsNumbered('UP-1')).length, 1);
    });
    it('a copy whose content is replaced is a file of its own', async () => {
      const first = await addFile('REP', text('REP-1'), upload);
      const copy = await addFile('REPB', text('REP-1'), { ...upload, fileUrl: (await db.doc(`documents/${first}`).get()).data()!.fileUrl });
      await only(first);
      await only(copy);
      await db.doc(`documents/${copy}`).update({ fileUrl: `data:application/pdf;base64,${Buffer.from('%PDF-1.4\nnew page\n%%EOF\n').toString('base64')}`, metadata: { ocrText: text('REP-2', '$45.00') } });
      const step = await only(copy);
      assert.deepEqual([step.status, step.canonicalDocumentId], ['prepared', copy]);
      assert.equal(await linkOf(copy), (await billsNumbered('REP-2'))[0]);
    });
    it('one that is already recorded as a journal entry makes no bill, until the entry is reversed', async () => {
      const entry = `inject_${tag}`;
      await db.doc(`transactions/${entry}`).create({ id: entry, workspaceId: ws, uid: owner, date: '2026-12-10', description: 'Upload Co', status: 'completed', type: 'actual', currency: 'USD', totalAmountCents: 3_000, lines: entryLines(3_000) });
      const file = await addFile('INJ', text('INJ-1'), { ...upload, linkedTransactionId: entry });
      const step = await only(file);
      assert.equal(step.status, 'skipped_duplicate');
      assert.match(step.note!, /journal entry/);
      assert.equal((await billsNumbered('INJ-1')).length, 0);
      await db.doc(`transactions/${entry}`).update({ reversalEventId: 'undo' });
      assert.equal((await only(file)).status, 'prepared');
    });
    it('a draft or failed entry is not in the books, so the file still becomes a bill', async () => {
      for (const status of ['draft', 'failed']) {
        const name = `NB${status}`;
        const entry = `${name}_${tag}`;
        await db.doc(`transactions/${entry}`).create({ id: entry, workspaceId: ws, uid: owner, date: '2026-12-10', description: 'Upload Co', status, type: 'actual', currency: 'USD', totalAmountCents: 3_000, lines: entryLines(3_000) });
        assert.equal((await only(await addFile(name, text(`${name}-1`), { ...upload, linkedTransactionId: entry }))).status, 'prepared', status);
      }
    });
    it('the second copy of a file is recorded as an entry: no bill is made from either, and one made before cannot be issued', async () => {
      const record = async (file: string) => {
        const entry = `copy_${file}`;
        await db.doc(`transactions/${entry}`).create({ id: entry, workspaceId: ws, uid: owner, date: '2026-12-10', description: 'Upload Co', status: 'completed', type: 'actual', currency: 'USD', totalAmountCents: 3_000, metadata: { vaultDocId: file }, lines: entryLines(3_000) });
        await db.doc(`documents/${file}`).update({ linkedTransactionId: entry });
      };
      const copyOf = async (file: string, name: string) => addFile(name, text(`${name}-1`), { ...upload, fileUrl: (await db.doc(`documents/${file}`).get()).data()!.fileUrl });
      // the first copy was looked at and left for a person to read; then someone recorded the second
      const unread = await addFile('CPA', '', upload);
      assert.equal((await only(unread)).status, 'needs_reading');
      const recorded = await copyOf(unread, 'CPB');
      await record(recorded);
      const step = await only(recorded);
      assert.deepEqual([step.status, step.canonicalDocumentId], ['skipped_duplicate', unread]);
      assert.match(step.note!, /journal entry/);
      // the first copy has a draft bill already when the second is recorded
      const first = await addFile('CPC', text('CPC-1'), upload);
      const { billId } = await only(first);
      const second = await copyOf(first, 'CPD');
      await only(second);
      await record(second);
      await assert.rejects(issue(billId!), refusedAsEntry);
    });
    it('a copy whose content was replaced since no longer speaks for the first file', async () => {
      const first = await addFile('RPA', text('RPA-1'), upload);
      const { billId } = await only(first);
      const second = await addFile('RPB', text('RPB-1'), { ...upload, fileUrl: (await db.doc(`documents/${first}`).get()).data()!.fileUrl });
      await only(second);
      const entry = `vault-receipt-${second}`;
      await db.doc(`documents/${second}`).update({ fileUrl: `data:application/pdf;base64,${Buffer.from(`%PDF-1.4\nanother ${tag}\n%%EOF\n`).toString('base64')}`, linkedTransactionId: entry });
      await db.doc(`transactions/${entry}`).create({ id: entry, workspaceId: ws, uid: owner, date: '2026-12-10', description: 'Upload Co', status: 'completed', type: 'actual', currency: 'USD', totalAmountCents: 3_000, metadata: { vaultDocId: second }, lines: entryLines(3_000) });
      await issue(billId!);
      assert.equal((await db.doc(`bills/${billId}`).get()).data()?.status, 'pending');
    });
    it('the server refuses an entry from a file that has a bill, however old the screen is, and a bill whose entry has no link yet', async () => {
      const record = (file: string) => commandOrRefuse(db, owner, ws, 'journal.create' as never, crypto.randomUUID(), { transaction: {
        id: `vault-receipt-${file}`, workspaceId: ws, date: '2026-12-10', description: 'Upload Co', status: 'completed', type: 'actual', currency: 'USD',
        totalAmountCents: 3_000, metadata: { vaultDocId: file }, lines: entryLines(3_000) } });
      const billed = await addFile('SRA', text('SRA-1'), upload);
      const { billId } = await only(billed);
      await assert.rejects(record(billed), (error: Error & { status?: number }) => error.status === 409 && /already belongs to bill SRA-1/.test(error.message));
      const copy = await addFile('SRB', text('SRB-1'), { ...upload, fileUrl: (await db.doc(`documents/${billed}`).get()).data()!.fileUrl });
      await only(copy);
      await assert.rejects(record(copy), /already belongs to bill SRA-1/);
      // a bill that is gone, or void, blocks nothing
      await db.doc(`bills/${billId}`).update({ status: 'void' });
      await record(copy);
      // the entry is saved, and the Vault has not put its link on the file yet
      const other = await addFile('SRC', text('SRC-1'), upload);
      const made = await only(other);
      await db.doc(`transactions/vault-receipt-${other}`).create({ id: `vault-receipt-${other}`, workspaceId: ws, uid: owner, date: '2026-12-10', description: 'Upload Co', status: 'completed', type: 'actual', currency: 'USD', totalAmountCents: 3_000, metadata: { vaultDocId: other }, lines: entryLines(3_000) });
      await assert.rejects(issue(made.billId!), refusedAsEntry);
    });
    it("a supplier's file waits for its own accept or reject, and a rejected one is never used", async () => {
      for (const extra of [{ source: 'vendor_portal', tags: ['inbox', 'vendor_portal'] }, { ...upload, deleteAfter: '2027-01-20T00:00:00.000Z' }]) {
        const file = await addFile(`SUP${crypto.randomBytes(2).toString('hex')}`, text('SUP-1'), extra);
        await assert.rejects(start([file]), { status: 400, code: 'SOURCE_NOT_ALLOWED' });
      }
    });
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
    it('a bill is refused while its file is recorded as a journal entry, and goes through once that is reversed', async () => {
      const { file, prepared } = await pair('ENTRY');
      const entry = `entry_${tag}`;
      await db.doc(`transactions/${entry}`).create({ id: entry, workspaceId: ws, uid: owner, date: '2026-12-10', description: 'ENTRY Co', status: 'completed', type: 'actual', currency: 'USD', totalAmountCents: 7_000, metadata: { vaultDocId: file }, lines: entryLines(7_000) });
      await db.doc(`documents/${file}`).update({ linkedCollection: null, linkedId: null, linkedTransactionId: entry });
      await assert.rejects(issue(prepared), (error: { status?: number; body?: unknown }) => error.status === 409 && /as a journal entry/.test(JSON.stringify(error.body)));
      await db.doc(`transactions/${entry}`).update({ reversalEventId: 'undo' });
      await issue(prepared);
      assert.equal(await statusOf(prepared), 'pending');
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
    await drainBackgroundJobs(db, { workspaceId: ws, now: () => new Date(START + 900_000) });
    const [kept, refused] = await steps(run);
    assert.equal(kept.status, 'prepared');
    assert.equal(refused.status, 'failed', JSON.stringify(refused));
    assert.ok(refused.error);
    assert.deepEqual(await billsNumbered('AC-2'), []);
    assert.equal(await linkOf(files[1]), undefined);
  });
});
