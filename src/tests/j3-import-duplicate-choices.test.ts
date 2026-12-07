/**
 * J-3: a customer or vendor in an import that is already there — same name, same email or same tax number —
 * is skipped by default, and per row the file can say to update the existing record or add it anyway. An
 * update writes only what the row supplies (never the name, never an import default such as status), keeps
 * what it replaced, and undo puts it back unless the field was changed since. Against the real route and
 * database (needs LF_TEST_DATABASE_URL, as CI has).
 */
import test, { after, before, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { contactMatchKeys } from '../lib/recordImport';

const url = process.env.LF_TEST_DATABASE_URL;

interface ImportBody {
  created?: number; updated?: number; batchId?: string | null; message?: string;
  skipped?: Array<{ row: number; message: string }>;
  matches?: Array<{ row: number; label: string; existing: Array<{ id: string; name: string }>; on: string[]; choice: string }>;
  restored?: number; changedSince?: string[]; removed?: number;
}

test('J-3: what a contact is "already there" by: name, email and tax number, written any way', () => {
  assert.deepEqual(contactMatchKeys({ name: '  ACME   Ltd ', email: ' AP@Acme.TEST ', taxId: '51-512 345/6' }), [
    { field: 'name', key: 'name:acme ltd' }, { field: 'email', key: 'email:ap@acme.test' }, { field: 'taxId', key: 'taxId:515123456' },
  ]);
  assert.deepEqual(contactMatchKeys({ name: 'B', taxNumber: 'gb 123.456' }).at(-1), { field: 'taxId', key: 'taxId:GB123456' }, 'a stored taxNumber counts');
  assert.deepEqual(contactMatchKeys({ name: 'C', email: '  ', taxId: '-' }), [{ field: 'name', key: 'name:c' }], 'empty values match nothing');
});

describe('J-3 import: skip / update / add anyway', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_j3_${crypto.randomBytes(4).toString('hex')}`;
  const OWNER = 'owner-j3';
  let server: Server;
  let base = '';
  let db: import('../server/db/pgFirestore').Firestore;

  const post = async (path: string, body?: unknown) => {
    const res = await fetch(`${base}/api/v1/workspaces/${ws}/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
    });
    return { status: res.status, body: await res.json() as ImportBody };
  };
  const customers = async () => (await db.collection('customers').where('workspaceId', '==', ws).get()).docs
    .map(d => ({ id: d.id, ...d.data() }) as Record<string, unknown> & { id: string })
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const acme = async () => (await customers()).find(c => c.id === 'cust-acme')!;

  before(async () => {
    process.env.DATABASE_URL = url;
    const express = (await import('express')).default;
    const { workspaceRouter } = await import('../server/routes/workspaceRoutes');
    db = (await import('../server/db/firestore')).getDb();
    await db.collection('workspaces').doc(ws).set({ uid: OWNER, name: 'J-3 Books', currency: 'USD', timezone: 'UTC', members: [OWNER] });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string; email: string } }).user = { uid: OWNER, email: 'owner@j3.test' }; next(); });
    app.use('/api/v1/workspaces', workspaceRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(async () => {
    for (const c of await customers()) await db.collection('customers').doc(c.id).delete();
    // the customer already in the books; inactive, with notes and a phone the file does not carry
    await db.collection('customers').doc('cust-acme').set({
      workspaceId: ws, uid: OWNER, name: 'Acme Ltd', email: 'ap@acme.test', taxId: '515123456', phone: '03-1000000',
      notes: 'Keep me', status: 'inactive', balanceCents: 125000,
    });
    await db.collection('customers').doc('cust-beta').set({ workspaceId: ws, uid: OWNER, name: 'Beta Co', email: 'hello@beta.test', taxId: '514000001' });
  });

  after(async () => {
    server?.close();
    for (const table of ['customers', 'auditLogs', 'idempotencyKeys', 'externalEntityLinks', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => undefined);
    }
    await db.terminate();
  });

  const file = [
    { name: 'ACME  ltd' },                                   // row 2: same name
    { name: 'Acme Holdings', email: 'AP@acme.test' },        // row 3: same email
    { name: 'Acme Israel', taxId: '51-512345/6' },           // row 4: same tax number
    { name: 'Gamma Inc', email: 'g@gamma.test' },            // row 5: new
  ];

  test('by default every match is skipped and named, the check says so first, and nothing is written by the check', async () => {
    const check = await post('import-records', { kind: 'customers', rows: file, dryRun: true });
    assert.equal(check.status, 200, JSON.stringify(check.body));
    assert.equal(check.body.created, 1);
    assert.equal(check.body.updated, 0);
    assert.deepEqual(check.body.matches?.map(m => [m.row, m.on, m.existing.map(e => e.name), m.choice]), [
      [2, ['name'], ['Acme Ltd'], 'skip'], [3, ['email'], ['Acme Ltd'], 'skip'], [4, ['taxId'], ['Acme Ltd'], 'skip'],
    ]);
    assert.deepEqual(check.body.skipped, [
      { row: 2, message: 'ACME ltd already exists' },
      { row: 3, message: 'Acme Holdings matches Acme Ltd (same email)' },
      { row: 4, message: 'Acme Israel matches Acme Ltd (same tax number)' },
    ]);
    assert.equal((await customers()).length, 2, 'the check writes nothing');

    const done = await post('import-records', { kind: 'customers', rows: file });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.created, 1);
    assert.deepEqual((await customers()).map(c => c.name), ['Acme Ltd', 'Beta Co', 'Gamma Inc'], 'before J-3, rows 3 and 4 made two more Acmes');
  });

  test('add anyway makes a second record; update changes only what the row supplies, and undo puts it back', async () => {
    const rows = [
      { name: 'Acme Ltd', phone: '03-9999999', website: 'acme.example', email: '', notes: '' }, // row 2 → update
      { name: 'Acme Holdings', email: 'ap@acme.test' },                                         // row 3 → add anyway
      { name: 'Acme Israel', taxId: '515123456' },                                              // row 4 → (default) skip
    ];
    const done = await post('import-records', { kind: 'customers', rows, duplicates: { 2: 'update', 3: 'create' } });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.created, 1);
    assert.equal(done.body.updated, 1);
    assert.deepEqual(done.body.skipped, [{ row: 4, message: 'Acme Israel matches Acme Ltd (same tax number)' }]);
    const updated = await acme();
    assert.equal(updated.phone, '03-9999999');
    assert.equal(updated.website, 'acme.example', 'a field it did not have is added');
    assert.equal(updated.notes, 'Keep me', 'an empty cell does not blank a field');
    assert.equal(updated.email, 'ap@acme.test');
    assert.equal(updated.status, 'inactive', 'the import default (active) is not applied to an existing record');
    assert.equal(updated.name, 'Acme Ltd', 'the name is never changed');
    assert.equal(updated.balanceCents, 125000, 'money is never touched');
    assert.deepEqual((await customers()).map(c => c.name), ['Acme Holdings', 'Acme Ltd', 'Beta Co']);

    const undo = await post(`import-records/${done.body.batchId}/undo`);
    assert.equal(undo.status, 200, JSON.stringify(undo.body));
    assert.equal(undo.body.removed, 1);
    assert.equal(undo.body.restored, 1);
    assert.deepEqual(undo.body.changedSince, []);
    const back = await acme();
    assert.equal(back.phone, '03-1000000');
    assert.equal('website' in back, false, 'a field the import added is removed again');
    assert.equal('importUpdates' in back, false);
    assert.equal('importUpdateBatchIds' in back, false);
    assert.deepEqual((await customers()).map(c => c.name), ['Acme Ltd', 'Beta Co']);
  });

  test('undo keeps a change someone made after the import, and says so', async () => {
    const done = await post('import-records', { kind: 'customers', rows: [{ name: 'Acme Ltd', phone: '03-9999999', website: 'acme.example' }], duplicates: { 2: 'update' } });
    assert.equal(done.body.updated, 1, JSON.stringify(done.body));
    await db.collection('customers').doc('cust-acme').update({ phone: '03-7777777' });
    const undo = await post(`import-records/${done.body.batchId}/undo`);
    assert.equal(undo.status, 200, JSON.stringify(undo.body));
    assert.deepEqual(undo.body.changedSince, ['Acme Ltd']);
    const after = await acme();
    assert.equal(after.phone, '03-7777777', 'the later change stays');
    assert.equal('website' in after, false, 'the untouched field still goes back');
  });

  test('two imports update the same contact: each stays undoable, in either order', async () => {
    // Codex review of #1214: the second import's undo record used to replace the first one's
    for (const order of ['later first', 'earlier first'] as const) {
      await db.collection('customers').doc('cust-acme').set({ workspaceId: ws, uid: OWNER, name: 'Acme Ltd', phone: '03-1000000' });
      const a = await post('import-records', { kind: 'customers', rows: [{ name: 'Acme Ltd', phone: '03-2222222' }], duplicates: { 2: 'update' } });
      const b = await post('import-records', { kind: 'customers', rows: [{ name: 'Acme Ltd', website: 'acme.example' }], duplicates: { 2: 'update' } });
      assert.equal(a.body.updated, 1, JSON.stringify(a.body));
      assert.equal(b.body.updated, 1, JSON.stringify(b.body));
      assert.deepEqual((await acme()).importUpdateBatchIds, [a.body.batchId, b.body.batchId]);
      const [first, second] = order === 'later first' ? [b, a] : [a, b];
      const undoFirst = await post(`import-records/${first.body.batchId}/undo`);
      assert.equal(undoFirst.status, 200, `${order}: ${JSON.stringify(undoFirst.body)}`);
      assert.equal(undoFirst.body.restored, 1);
      const between = await acme();
      assert.equal(between.phone, order === 'later first' ? '03-2222222' : '03-1000000', `${order}: only the undone import's field goes back`);
      assert.equal('website' in between, order === 'earlier first', order);
      assert.deepEqual(between.importUpdateBatchIds, [second.body.batchId], `${order}: the other import is still undoable`);
      const undoSecond = await post(`import-records/${second.body.batchId}/undo`);
      assert.equal(undoSecond.status, 200, `${order}: ${JSON.stringify(undoSecond.body)}`);
      assert.equal(undoSecond.body.restored, 1);
      assert.deepEqual(undoSecond.body.changedSince, []);
      const back = await acme();
      assert.equal(back.phone, '03-1000000', order);
      assert.equal('website' in back, false, order);
      assert.equal('importUpdates' in back, false, order);
    }
  });

  test('two imports change the same field: undoing them in either order puts back the value from before both', async () => {
    // Codex review of #1214: phone 03-1000000 → import A writes 03-2222222 → import B writes 03-3333333.
    // Undoing A first must not leave A's value behind once B is undone too.
    for (const order of ['later first', 'earlier first'] as const) {
      await db.collection('customers').doc('cust-acme').set({ workspaceId: ws, uid: OWNER, name: 'Acme Ltd', phone: '03-1000000' });
      const a = await post('import-records', { kind: 'customers', rows: [{ name: 'Acme Ltd', phone: '03-2222222' }], duplicates: { 2: 'update' } });
      const b = await post('import-records', { kind: 'customers', rows: [{ name: 'Acme Ltd', phone: '03-3333333' }], duplicates: { 2: 'update' } });
      assert.equal(a.body.updated, 1, JSON.stringify(a.body));
      assert.equal(b.body.updated, 1, JSON.stringify(b.body));
      const [first, second] = order === 'later first' ? [b, a] : [a, b];
      const undoFirst = await post(`import-records/${first.body.batchId}/undo`);
      assert.equal(undoFirst.status, 200, `${order}: ${JSON.stringify(undoFirst.body)}`);
      // B undone first: back to A's value. A undone first: B's value stays (B wrote it last), named as changed since
      assert.equal((await acme()).phone, order === 'later first' ? '03-2222222' : '03-3333333', order);
      assert.deepEqual(undoFirst.body.changedSince, order === 'later first' ? [] : ['Acme Ltd'], order);
      const undoSecond = await post(`import-records/${second.body.batchId}/undo`);
      assert.equal(undoSecond.status, 200, `${order}: ${JSON.stringify(undoSecond.body)}`);
      assert.deepEqual(undoSecond.body.changedSince, [], order);
      const back = await acme();
      assert.equal(back.phone, '03-1000000', `${order}: the value from before both imports`);
      assert.equal('importUpdates' in back, false, order);
      assert.equal('importUpdateBatchIds' in back, false, order);
    }
  });

  test('a person\'s edit between two imports survives undoing both, earlier import first', async () => {
    // Codex review of #1214: phone 03-1000000 → import A writes 03-2222222 → a person types 03-5555555 →
    // import B writes 03-3333333. Undoing A, then B, must end at the person's 03-5555555, not the original.
    await db.collection('customers').doc('cust-acme').set({ workspaceId: ws, uid: OWNER, name: 'Acme Ltd', phone: '03-1000000' });
    const a = await post('import-records', { kind: 'customers', rows: [{ name: 'Acme Ltd', phone: '03-2222222' }], duplicates: { 2: 'update' } });
    assert.equal(a.body.updated, 1, JSON.stringify(a.body));
    await db.collection('customers').doc('cust-acme').update({ phone: '03-5555555' });
    const b = await post('import-records', { kind: 'customers', rows: [{ name: 'Acme Ltd', phone: '03-3333333' }], duplicates: { 2: 'update' } });
    assert.equal(b.body.updated, 1, JSON.stringify(b.body));
    const undoA = await post(`import-records/${a.body.batchId}/undo`);
    assert.equal(undoA.status, 200, JSON.stringify(undoA.body));
    assert.equal((await acme()).phone, '03-3333333', 'B wrote last, so the phone stays');
    const undoB = await post(`import-records/${b.body.batchId}/undo`);
    assert.equal(undoB.status, 200, JSON.stringify(undoB.body));
    assert.deepEqual(undoB.body.changedSince, []);
    assert.equal((await acme()).phone, '03-5555555', "the person's edit, which B replaced");
  });

  test('refused, nothing written: an update matching two records, two rows updating one, and bad choices', async () => {
    const before = JSON.stringify(await customers());
    // Acme's email and Beta's tax number: which one to update is not clear
    const both = await post('import-records', { kind: 'customers', rows: [{ name: 'Mixed', email: 'ap@acme.test', taxId: '514000001' }], duplicates: { 2: 'update' } });
    assert.equal(both.status, 400);
    assert.match(String(both.body.message), /Row 2 \(Mixed\) matches 2 existing customers: Acme Ltd, Beta Co/);
    const twice = await post('import-records', { kind: 'customers', rows: [{ name: 'Acme Ltd', phone: '1' }, { name: 'Acme Group', email: 'ap@acme.test' }], duplicates: { 2: 'update', 3: 'update' } });
    assert.equal(twice.status, 400);
    assert.match(String(twice.body.message), /Rows 2 and 3 would both update Acme Ltd/);
    assert.equal((await post('import-records', { kind: 'customers', rows: [{ name: 'X' }], duplicates: { 2: 'merge' } })).status, 400);
    assert.match(String((await post('import-records', { kind: 'customers', rows: [{ name: 'X' }], duplicates: { 9: 'create' } })).body.message), /Row 9 is not in the file/);
    assert.match(String((await post('import-records', { kind: 'items', rows: [{ name: 'Widget' }], duplicates: { 2: 'create' } })).body.message), /only for customers and vendors/);
    assert.equal(JSON.stringify(await customers()), before);
  });

  test('an update that changes nothing is reported as up to date, not written', async () => {
    const done = await post('import-records', { kind: 'customers', rows: [{ name: 'Acme Ltd', email: 'ap@acme.test', phone: '03-1000000' }], duplicates: { 2: 'update' } });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.updated, 0);
    assert.deepEqual(done.body.skipped, [{ row: 2, message: 'Acme Ltd is already up to date' }]);
    assert.equal('importUpdates' in await acme(), false);
  });
});
