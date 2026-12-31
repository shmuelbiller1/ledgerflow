/**
 * #1423 CR6/CR9: enforcement of the plans.ts limits that already exist (entities, firm clients,
 * storage, monthly outbound emails). Values are not changed; each gate refuses with 402, a stable
 * code and a plain-language reason, and an active bypass still waives it.
 */
import test, { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { executeCommand, runRegisteredCommand } from '../server/utils/commandExecutor';
import type { CommandExecutionOutcome } from '../server/commands/types';
import { documentSaveCommand, documentSaveInput } from '../server/commands/attachments';
import { sellerProvisionClientCommand } from '../server/commands/sellerBilling';
import { billCreateCommand } from '../server/commands/documents';
import { buildEmailStagedDraftBill } from '../lib/receiptEmailParser';
import { workspaceCreateCommand, workspaceCreateInput } from '../server/commands/bootstrap';
import { PLANS } from '../lib/plans';
import { emailNoticeNow } from '../server/services/notificationEmailService';
import { setMailTransportForTests } from '../server/services/mailer';
import {
  assertEmailAllowance,
  assertStorageCapacity,
  PlanLimitError,
  storedFileBytes,
  writeStorageBytesCache,
} from '../server/services/planLimitEnforcement';
import { captureResponse, fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import type { RequestUser } from '../server/auth/requestUser';
import type { Firestore } from '../server/db/pgFirestore';

function runCommand(db: MemoryDb, definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown, ws = workspaceId, user: RequestUser = owner) {
  return runRegisteredCommand(fakeRequest(user, input), { definition, workspaceId: ws, input }, runnerDependencies(db)) as Promise<CommandExecutionOutcome>;
}

test('CR6 storage: document.save refuses over the existing plan storage cap and reports 402 with a clear reason', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { plan: 'free', maxStorageMb: 1 });
  db.seed('bills/bill-1', { id: 'bill-1', workspaceId, status: 'draft' });
  const document = (name: string) => documentSaveInput.parse({
    name, fileUrl: 'https://files.example.test/receipt.pdf', mimeType: 'application/pdf',
    sizeBytes: 600_000, linkedCollection: 'bills', linkedId: 'bill-1',
  });

  const first = await runCommand(db, documentSaveCommand, document('first.pdf'));
  assert.equal(first.ok, true, first.ok ? '' : first.message);
  assert.equal(db.entries('documents').length, 1);

  const second = await runCommand(db, documentSaveCommand, document('second.pdf'));
  assert.equal(second.ok, false);
  if (!second.ok) {
    assert.equal(second.status, 402);
    assert.equal(second.code, 'STORAGE_CAPACITY_EXCEEDED');
    assert.match(second.message, /Plan storage limit reached/i);
    assert.match(second.message, /Settings → Billing & Plan/);
  }
  assert.equal(db.entries('documents').length, 1, 'the over-cap file row is not saved');

  // An explicit bypass keeps the legacy/grant behaviour: the cap is waived.
  const bypassDb = new MemoryDb();
  seedWorkspace(bypassDb, workspaceId, { plan: 'free', maxStorageMb: 1, bypassBilling: true });
  bypassDb.seed('bills/bill-1', { id: 'bill-1', workspaceId, status: 'draft' });
  assert.equal((await runCommand(bypassDb, documentSaveCommand, document('a.pdf'))).ok, true);
  assert.equal((await runCommand(bypassDb, documentSaveCommand, document('b.pdf'))).ok, true);
  assert.equal(bypassDb.entries('documents').length, 2);
});

test('CR6 storage: stored bytes come from recorded sizeBytes or base64 data URI length, never the smaller of the two', () => {
  assert.equal(storedFileBytes({ fileUrl: 'https://x.test/a.pdf', sizeBytes: 1234 }), 1234);
  // "hello" is 5 bytes -> base64 "aGVsbG8="
  assert.equal(storedFileBytes({ fileUrl: 'data:text/plain;base64,aGVsbG8=' }), 5);
  // A supplied sizeBytes must never lower the real data URI byte count.
  assert.equal(storedFileBytes({ fileUrl: 'data:text/plain;base64,aGVsbG8=', sizeBytes: 0 }), 5);
  assert.equal(storedFileBytes({ fileUrl: 'data:text/plain;base64,aGVsbG8=', sizeBytes: 1 }), 5);
  assert.equal(storedFileBytes({ fileUrl: 'data:text/plain;base64,aGVsbG8=', sizeBytes: 50 }), 50);
  // The stored-file validator accepts a case-insensitive scheme, so byte counting must too.
  assert.equal(storedFileBytes({ fileUrl: 'DATA:text/plain;base64,aGVsbG8=', sizeBytes: 0 }), 5);
  assert.equal(storedFileBytes({ fileUrl: '' }), 0);
  assert.equal(storedFileBytes(undefined), 0);
});

test('CR6 storage: document.save with sizeBytes 0 and a large data URI is still counted and refused over the cap', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { plan: 'free', maxStorageMb: 1 });
  db.seed('bills/bill-1', { id: 'bill-1', workspaceId, status: 'draft' });
  // 2,000,000 base64 characters decode to 1,500,000 bytes, above the 1 MB cap, while sizeBytes claims 0.
  for (const scheme of ['data:', 'DATA:']) {
    const fileUrl = `${scheme}application/octet-stream;base64,${'A'.repeat(2_000_000)}`;
    const input = documentSaveInput.parse({
      name: 'big.bin', fileUrl, mimeType: 'application/octet-stream', sizeBytes: 0,
      linkedCollection: 'bills', linkedId: 'bill-1',
    });
    const refused = await runCommand(db, documentSaveCommand, input);
    assert.equal(refused.ok, false);
    if (!refused.ok) {
      assert.equal(refused.status, 402);
      assert.equal(refused.code, 'STORAGE_CAPACITY_EXCEEDED');
      assert.match(refused.message, /Plan storage limit reached/i);
    }
  }
  assert.equal(db.entries('documents').length, 0, 'the under-reported file row is not saved');
});

test('CR6 storage: replacing a file updates the saved sizeBytes so later uploads use the new size', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { plan: 'free', maxStorageMb: 1 });
  db.seed('bills/bill-1', { id: 'bill-1', workspaceId, status: 'draft' });
  db.seed('documents/doc1', {
    id: 'doc1', workspaceId, uid: owner.uid, name: 'old.pdf', createdAt: '2026-12-01T00:00:00.000Z',
    fileUrl: 'https://files.example.test/old.pdf', sizeBytes: 900_000,
  });
  const smallBytes = 100_000;
  const smallPdf = Buffer.alloc(smallBytes, 0x20);
  smallPdf.write('%PDF-1.4\n', 0, 'latin1');
  smallPdf.write('%%EOF', smallBytes - 5, 'latin1');
  const replaced = await runCommand(db, documentSaveCommand, documentSaveInput.parse({
    id: 'doc1', mimeType: 'application/pdf',
    fileUrl: `data:application/pdf;base64,${smallPdf.toString('base64')}`,
  }));
  assert.equal(replaced.ok, true, replaced.ok ? '' : replaced.message);
  assert.equal(db.read('documents/doc1')?.sizeBytes, smallBytes, 'the saved row carries the replacement size, not the old 900,000');

  const added = await runCommand(db, documentSaveCommand, documentSaveInput.parse({
    name: 'new.pdf', fileUrl: 'https://files.example.test/new.pdf', mimeType: 'application/pdf', sizeBytes: 900_000,
    linkedCollection: 'bills', linkedId: 'bill-1',
  }));
  assert.equal(added.ok, true, added.ok ? '' : added.message);
  assert.equal(db.entries('documents').length, 2);
});

test('CR6 storage: replacing a file with a smaller or equal file is allowed while the workspace is over its cap', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { plan: 'free', maxStorageMb: 1 });
  db.seed('documents/doc1', {
    id: 'doc1', workspaceId, uid: owner.uid, name: 'old.pdf', createdAt: '2026-12-01T00:00:00.000Z',
    fileUrl: 'https://files.example.test/old.pdf', sizeBytes: 1_100_000,
  });
  const smaller = await runCommand(db, documentSaveCommand, documentSaveInput.parse({
    id: 'doc1', mimeType: 'application/pdf', fileUrl: 'https://files.example.test/smaller.pdf', sizeBytes: 100_000,
  }));
  assert.equal(smaller.ok, true, smaller.ok ? '' : smaller.message);
  assert.equal(db.read('documents/doc1')?.sizeBytes, 100_000);
  assert.equal(db.read('documents/doc1')?.storageBytes, 100_000);
});

test('CR6 storage: bill.create email receipt with a small sizeBytes and a large data URI is refused over the cap', async () => {
  const db = new MemoryDb();
  const ws = 'ws_email_receipt_cr6';
  Object.assign(db, { tablesExist: async () => true });
  seedWorkspace(db, ws, { currency: 'USD', defaultCurrency: 'USD', plan: 'free', maxStorageMb: 1 });
  for (const acc of [
    { id: `${ws}_cash`, name: 'Cash', type: 'asset', category: 'Cash & Cash Equivalents', code: '1000' },
    { id: `${ws}_ap`, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
    { id: `${ws}_exp`, name: 'Operating Expense', type: 'expense', category: 'Expense', code: '6000' },
  ]) {
    db.seed(`chartAccounts/${acc.id}`, { workspaceId: ws, uid: owner.uid, balanceCents: 0, ...acc });
  }
  db.seed(`vendors/${ws}_v1`, { id: `${ws}_v1`, workspaceId: ws, uid: owner.uid, name: 'CloudHost Inc' });
  db.seed('documents/existing', { id: 'existing', workspaceId: ws, fileUrl: 'https://x.test/a.pdf', sizeBytes: 500_000 });
  const pngChunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
  };
  const pngBytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', Buffer.alloc(13)),
    pngChunk('tEXt', Buffer.alloc(599_943, 0x41)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]); // 600,000 bytes: a small complete PNG
  const fileUrl = `data:image/png;base64,${pngBytes.toString('base64')}`;
  const input = {
    bill: buildEmailStagedDraftBill({ vendorId: `${ws}_v1`, vendorName: 'CloudHost Inc', currency: 'USD',
      amountCents: 12_500, taxAmountCents: 0, date: '2026-11-20', receiptDocId: '' }),
    emailReceipt: { name: 'receipt.png', mimeType: 'image/png' as const, sizeBytes: 1,
      fileUrl, messageId: '<storage-cap@example.test>' },
  };
  const refused = await runCommand(db, billCreateCommand, input, ws);
  assert.equal(refused.ok, false);
  if (!refused.ok) {
    assert.equal(refused.status, 402);
    assert.equal(refused.code, 'STORAGE_CAPACITY_EXCEEDED');
  }
  assert.equal(db.entries('bills').length, 0, 'no bill is saved when the receipt exceeds the storage cap');
  assert.equal(db.entries('documents').length, 1, 'only the pre-existing document remains');
});

test('CR6 firm clients: seller.provisionclient enforces the seller plan allowance from durable markers', async () => {
  const sellerWs = 'ws_seller_cr6';
  const sellerKey: RequestUser = { ...owner, developerWorkspaceId: sellerWs, usedApiKeyId: 'lf_id_ws_seller_test_0123456789abcdef' };
  const db = new MemoryDb();
  seedWorkspace(db, sellerWs, { uid: owner.uid, name: 'Practice', currency: 'USD', plan: 'free' });

  const first = await runCommand(db, sellerProvisionClientCommand, { name: 'Client One', currency: 'USD' }, sellerWs, sellerKey);
  assert.equal(first.ok, true, first.ok ? '' : first.message);
  const second = await runCommand(db, sellerProvisionClientCommand, { name: 'Client Two', currency: 'USD' }, sellerWs, sellerKey);
  assert.equal(second.ok, false);
  if (!second.ok) {
    assert.equal(second.status, 402);
    assert.equal(second.code, 'FIRM_CLIENT_CAPACITY_EXCEEDED');
    assert.match(second.message, /client limit reached \(1\/1\)/i);
  }
  assert.equal(db.entries('workspaces').filter(w => (w.data.provisionedBySeller as { sellerWorkspaceId?: string } | undefined)?.sellerWorkspaceId === sellerWs).length, 1);

  // Growth includes 5 firm clients: the next two books pass without any new plan value.
  seedWorkspace(db, sellerWs, { uid: owner.uid, name: 'Practice', currency: 'USD', plan: 'growth' });
  assert.equal((await runCommand(db, sellerProvisionClientCommand, { name: 'Client Two', currency: 'USD' }, sellerWs, sellerKey)).ok, true);
  assert.equal((await runCommand(db, sellerProvisionClientCommand, { name: 'Client Three', currency: 'USD' }, sellerWs, sellerKey)).ok, true);
  assert.equal(db.entries('workspaces').filter(w => (w.data.provisionedBySeller as { sellerWorkspaceId?: string } | undefined)?.sellerWorkspaceId === sellerWs).length, 3);
});

test('CR6 entities: workspace.create enforces owned-workspace allowance, excludes seller-provisioned books and honours a covering grant', async () => {
  const db = new MemoryDb();
  db.seed('workspaces/ws_existing', { id: 'ws_existing', uid: owner.uid, name: 'First', currency: 'USD', plan: 'free', maxEntities: 1 });
  const input = workspaceCreateInput.parse({ name: 'Second', currency: 'USD' });
  const blocked = await executeCommand(fakeRequest(owner, { input }), captureResponse().response,
    { definition: workspaceCreateCommand, workspaceId: '', input }, runnerDependencies(db));
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 402);
  assert.equal(blocked.code, 'ENTITY_CAPACITY_EXCEEDED');
  assert.match(blocked.message, /company\/entity limit reached \(1\/1\)/i);
  assert.equal(db.entries('workspaces').length, 1, 'the second owned workspace is not created');

  // Pro allows 3 owned entities; a seller-provisioned client book does not count as an owned entity.
  const proDb = new MemoryDb();
  proDb.seed('workspaces/ws_a', { id: 'ws_a', uid: owner.uid, name: 'A', currency: 'USD', plan: 'pro' });
  proDb.seed('workspaces/ws_b', { id: 'ws_b', uid: owner.uid, name: 'B', currency: 'USD', plan: 'pro' });
  proDb.seed('workspaces/ws_client', { id: 'ws_client', uid: owner.uid, name: 'Client', currency: 'USD', provisionedBySeller: { sellerWorkspaceId: 'ws_seller' } });
  const allowed = await executeCommand(fakeRequest(owner, { input }), captureResponse().response,
    { definition: workspaceCreateCommand, workspaceId: '', input }, runnerDependencies(proDb));
  assert.equal(allowed.ok, true, allowed.ok ? '' : allowed.message);
  assert.equal(proDb.entries('workspaces').length, 4);

  // An active all-owned-workspaces grant covers the new workspace and waives the entity count.
  const grantDb = new MemoryDb();
  grantDb.seed('workspaces/ws_g', { id: 'ws_g', uid: owner.uid, name: 'Granted', currency: 'USD', plan: 'free' });
  grantDb.seed('platformGrants/grant_cr6', {
    id: 'grant_cr6', uid: owner.uid, kind: 'tester', scope: 'all_owned_workspaces', status: 'active',
    reason: 'CR6 entity bypass fixture', grantedAt: '2026-12-01T00:00:00.000Z', expiresAt: null,
    grantedBy: { uid: 'admin', email: 'admin@example.test' },
  });
  const granted = await executeCommand(fakeRequest(owner, { input }), captureResponse().response,
    { definition: workspaceCreateCommand, workspaceId: '', input }, runnerDependencies(grantDb));
  assert.equal(granted.ok, true, granted.ok ? '' : granted.message);
  assert.equal(grantDb.entries('workspaces').length, 2);

  // A grant scoped to the existing book bypasses that book only; creating another is still capped.
  const scopedDb = new MemoryDb();
  scopedDb.seed('workspaces/ws_scoped', { id: 'ws_scoped', uid: owner.uid, name: 'Scoped', currency: 'USD', plan: 'free', maxEntities: 1 });
  scopedDb.seed('platformGrants/grant_scoped', {
    id: 'grant_scoped', uid: owner.uid, kind: 'tester', scope: 'selected_workspaces', workspaceIds: ['ws_scoped'], status: 'active',
    reason: 'CR6 scoped grant fixture', grantedAt: '2026-12-01T00:00:00.000Z', expiresAt: null,
    grantedBy: { uid: 'admin', email: 'admin@example.test' },
  });
  const scopedBlocked = await executeCommand(fakeRequest(owner, { input }), captureResponse().response,
    { definition: workspaceCreateCommand, workspaceId: '', input }, runnerDependencies(scopedDb));
  assert.equal(scopedBlocked.ok, false);
  assert.equal(scopedBlocked.status, 402);
  assert.equal(scopedBlocked.code, 'ENTITY_CAPACITY_EXCEEDED');

  // A selected-workspace grant held by a co-owner on an existing book does not waive the new-book cap.
  const coOwnerDb = new MemoryDb();
  coOwnerDb.seed('workspaces/ws_co', {
    id: 'ws_co', uid: owner.uid, name: 'Co-owned', currency: 'USD', plan: 'free', maxEntities: 1,
    members: [owner.uid, 'co-owner-1'], roles: { [owner.uid]: 'owner', 'co-owner-1': 'owner' },
  });
  coOwnerDb.seed('platformGrants/grant_co', {
    id: 'grant_co', uid: 'co-owner-1', kind: 'tester', scope: 'selected_workspaces', workspaceIds: ['ws_co'], status: 'active',
    reason: 'CR6 co-owner scoped grant fixture', grantedAt: '2026-12-01T00:00:00.000Z', expiresAt: null,
    grantedBy: { uid: 'admin', email: 'admin@example.test' },
  });
  const coOwnerBlocked = await executeCommand(fakeRequest(owner, { input }), captureResponse().response,
    { definition: workspaceCreateCommand, workspaceId: '', input }, runnerDependencies(coOwnerDb));
  assert.equal(coOwnerBlocked.ok, false);
  assert.equal(coOwnerBlocked.status, 402);
  assert.equal(coOwnerBlocked.code, 'ENTITY_CAPACITY_EXCEEDED');

  // A legacy unscoped bypass still waives the gate, even alongside an active scoped grant and
  // the grant-backed mirror fields (so workspaceGrantState reads the grant instead of returning early).
  scopedDb.seed('workspaces/ws_scoped', {
    id: 'ws_scoped', uid: owner.uid, name: 'Scoped', currency: 'USD', plan: 'free', maxEntities: 1,
    bypassBilling: true, bypassBillingGrantId: 'grant_scoped', legacyBypassBilling: true,
  });
  const legacyAllowed = await executeCommand(fakeRequest(owner, { input }), captureResponse().response,
    { definition: workspaceCreateCommand, workspaceId: '', input }, runnerDependencies(scopedDb));
  assert.equal(legacyAllowed.ok, true, legacyAllowed.ok ? '' : legacyAllowed.message);
  assert.equal(scopedDb.entries('workspaces').length, 2);
});

test('CR6 emails: the final plan allowances are 50/500/2,500/10,000 and the monthly send log is enforced', async () => {
  assert.deepEqual(PLANS.map(p => p.limits.emailsPerMonth), [50, 500, 2500, 10000]);
  const db = new MemoryDb();
  const ws = 'ws_email_allowance';
  seedWorkspace(db, ws, { plan: 'free' });
  const month = new Date().toISOString().slice(0, 7);
  for (let i = 0; i < 49; i++) {
    db.seed(`emailEvents/sent-${i}`, { workspaceId: ws, event: 'sent', timestamp: `${month}-01T00:00:00.000Z` });
  }
  db.seed('emailEvents/previous-month', { workspaceId: ws, event: 'sent', timestamp: '2020-01-01T00:00:00.000Z' });
  db.seed('emailEvents/failed', { workspaceId: ws, event: 'failed', timestamp: `${month}-01T00:00:00.000Z` });
  const wsData = (await db.collection('workspaces').doc(ws).get()).data() || {};
  await assert.doesNotReject(() => assertEmailAllowance(db as never, ws, wsData));
  db.seed('emailEvents/sent-49', { workspaceId: ws, event: 'sent', timestamp: `${month}-01T00:00:00.000Z` });
  await assert.rejects(
    () => assertEmailAllowance(db as never, ws, wsData),
    (err: unknown) => err instanceof PlanLimitError && err.status === 402 && err.code === 'EMAIL_CAPACITY_EXCEEDED' && /50\/50/.test(err.message),
  );
  const bypass = new MemoryDb();
  const bypassWs = 'ws_email_bypass';
  seedWorkspace(bypass, bypassWs, { plan: 'free', bypassBilling: true });
  for (let i = 0; i < 50; i++) bypass.seed(`emailEvents/sent-${i}`, { workspaceId: bypassWs, event: 'sent', timestamp: `${month}-01T00:00:00.000Z` });
  const bypassData = (await bypass.collection('workspaces').doc(bypassWs).get()).data() || {};
  await assert.doesNotReject(() => assertEmailAllowance(bypass as never, bypassWs, bypassData));
});

test('CR6 emails: an immediate notice email counts against the workspace allowance and stops at the cap', async () => {
  const db = new MemoryDb();
  const ws = 'ws_notice_email';
  seedWorkspace(db, ws, { plan: 'free', uid: owner.uid, members: [owner.uid] });
  const month = new Date().toISOString().slice(0, 7);
  for (let i = 0; i < 49; i++) db.seed(`emailEvents/sent-${i}`, { workspaceId: ws, event: 'sent', timestamp: `${month}-01T00:00:00.000Z` });
  const wsData = (await db.collection('workspaces').doc(ws).get()).data() || {};
  let mailed = 0;
  setMailTransportForTests(async () => { mailed += 1; return { delivered: true, provider: 'test', messageId: `m${mailed}` }; });
  try {
    const notice = { workspaceId: ws, workspace: wsData, workspaceName: 'Notice Co', title: 'Invoice overdue', message: 'Please pay' };
    const recipients = [{ uid: owner.uid, user: { email: 'owner@example.test', notificationEmail: 'immediate' } }];
    assert.equal(await emailNoticeNow(db as never, recipients, notice), 1);
    const logged = db.entries('emailEvents').filter(entry => entry.data.event === 'sent' && entry.data.workspaceId === ws);
    assert.equal(logged.length, 50, 'the delivered notice was logged as a sent email');
    assert.equal(logged.some(entry => entry.data.kind === 'notice'), true);
    assert.equal(await emailNoticeNow(db as never, recipients, notice), 0, 'the cap refuses the next notice email');
    assert.equal(mailed, 1, 'no provider call after the cap');
  } finally {
    setMailTransportForTests(null);
  }
});

test('CR6 storage helper refuses direct over-cap writes inside a transaction with a clear message', async () => {
  const db = new MemoryDb();
  const ws = 'ws_direct_storage';
  seedWorkspace(db, ws, { plan: 'free', maxStorageMb: 1 });
  db.seed('documents/d1', { workspaceId: ws, fileUrl: 'https://x.test/a.pdf', sizeBytes: 900_000 });
  await assert.rejects(async () => {
    await db.runTransaction(async tx => {
      const snap = (await tx.get(db.collection('workspaces').doc(ws))) as { data: () => Record<string, unknown> | undefined };
      await assertStorageCapacity(tx as never, db as never, ws, snap.data() || {}, 200_000, 0);
    });
  }, (err: unknown) => err instanceof PlanLimitError && err.code === 'STORAGE_CAPACITY_EXCEEDED' && /1\.05\/1 MB/.test(err.message));
});

const databaseUrl = process.env.LF_TEST_DATABASE_URL;

describe('CR6 entities enforced against real PostgreSQL', { skip: !databaseUrl && 'LF_TEST_DATABASE_URL not set' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const scopedUid = crypto.randomUUID();
  const legacyUid = crypto.randomUUID();
  const raceUid = crypto.randomUUID();
  const allUids = [scopedUid, legacyUid, raceUid];
  const wsScoped = `ws_cr6_pg_scoped_${tag}`;
  const wsLegacy = `ws_cr6_pg_legacy_${tag}`;
  const wsRaceExisting = `ws_cr6_pg_race_existing_${tag}`;
  const wsStorage = `ws_cr6_pg_storage_${tag}`;
  const grantScopedId = `grant_cr6_pg_scoped_${tag}`;
  const grantLegacyId = `grant_cr6_pg_legacy_${tag}`;
  let db: Firestore;

  const userFor = (uid: string): RequestUser => ({ ...owner, uid, email: `${uid}@example.test` });
  const createWorkspace = (uid: string, name: string) => runCommand(
    db as unknown as MemoryDb,
    workspaceCreateCommand,
    workspaceCreateInput.parse({ name, currency: 'USD' }),
    '',
    userFor(uid),
  );
  const ownedWorkspaces = async (uid: string) => (await db.collection('workspaces').where('uid', '==', uid).get()).docs;

  before(async () => {
    process.env.DATABASE_URL = databaseUrl;
    const dbModule = ['../server/db', 'firestore'].join('/');
    db = (await import(dbModule)).getDb() as Firestore;
    const now = new Date().toISOString();
    const baseWorkspace = (id: string, uid: string, name: string, extra: Record<string, unknown> = {}) => ({
      id, uid, name, businessType: 'personal', currency: 'USD', plan: 'free', createdAt: now,
      ownerEmail: `${uid}@example.test`, ownerName: '', ...extra,
    });
    await db.collection('workspaces').doc(wsScoped).set(baseWorkspace(wsScoped, scopedUid, 'Scoped Existing', { maxEntities: 1 }));
    await db.collection('platformGrants').doc(grantScopedId).set({
      id: grantScopedId, uid: scopedUid, kind: 'tester', scope: 'selected_workspaces', workspaceIds: [wsScoped],
      status: 'active', reason: 'CR6 PG scoped grant fixture', grantedAt: now, expiresAt: null,
      grantedBy: { uid: 'admin', email: 'admin@example.test' },
    });
    await db.collection('workspaces').doc(wsLegacy).set(baseWorkspace(wsLegacy, legacyUid, 'Legacy Existing', {
      maxEntities: 1, bypassBilling: true, bypassBillingGrantId: grantLegacyId, legacyBypassBilling: true,
    }));
    await db.collection('platformGrants').doc(grantLegacyId).set({
      id: grantLegacyId, uid: legacyUid, kind: 'tester', scope: 'selected_workspaces', workspaceIds: [wsLegacy],
      status: 'active', reason: 'CR6 PG legacy bypass fixture', grantedAt: now, expiresAt: null,
      grantedBy: { uid: 'admin', email: 'admin@example.test' },
    });
    // One existing book for raceUid (Free allows 2): the two concurrent creates compete for the last free entity.
    await db.collection('workspaces').doc(wsRaceExisting).set(baseWorkspace(wsRaceExisting, raceUid, 'Race Existing'));
    assert.equal((await db.collection('workspaces').where('uid', '==', raceUid).get()).size, 1);
  });

  after(async () => {
    if (!db) return;
    try {
      await db.pool.query('delete from public."platformGrants" where id = any($1::text[]) or data->>\'uid\' = any($2::text[])', [[grantScopedId, grantLegacyId], allUids]);
      await db.pool.query('delete from public."documents" where workspace_id = $1', [wsStorage]);
      await db.pool.query('delete from public."workspaces" where data->>\'uid\' = any($1::text[]) or id = $2', [allUids, wsStorage]);
      await db.pool.query('delete from public."auditLogs" where data->>\'uid\' = any($1::text[])', [allUids]);
    } finally {
      await db.terminate();
    }
  });

  it('enforces the entity cap for a workspace-scoped grant and persists only the existing workspace', async () => {
    const refused = await createWorkspace(scopedUid, 'Scoped Second');
    assert.equal(refused.ok, false, 'a grant scoped to another workspace does not waive the new-book cap');
    if (!refused.ok) {
      assert.equal(refused.status, 402);
      assert.equal(refused.code, 'ENTITY_CAPACITY_EXCEEDED');
      assert.match(refused.message, /company\/entity limit reached \(1\/1\)/i);
    }
    const owned = await ownedWorkspaces(scopedUid);
    assert.deepEqual(owned.map(doc => doc.data().name), ['Scoped Existing'], 'the refused workspace is not persisted');
    assert.equal((await db.collection('platformGrants').doc(grantScopedId).get()).exists, true, 'the scoped grant itself is unchanged');
  });

  it('enforces a legacy unscoped bypass even alongside an active scoped grant and persists the created workspace', async () => {
    const allowed = await createWorkspace(legacyUid, 'Legacy Second');
    assert.equal(allowed.ok, true, allowed.ok ? '' : allowed.message);
    if (allowed.ok) {
      assert.equal((allowed.data as { created: boolean }).created, true);
    }
    const owned = await ownedWorkspaces(legacyUid);
    assert.deepEqual(owned.map(doc => doc.data().name).sort(), ['Legacy Existing', 'Legacy Second'].sort());
    assert.equal(owned.some(doc => doc.data().name === 'Legacy Second'), true, 'the new workspace row is stored in PostgreSQL');
  });

  it('lets only one of two concurrent workspace.create calls through for the last free entity, persisted as one created and one refused', async () => {
    const [first, second] = await Promise.all([
      createWorkspace(raceUid, 'Race A'),
      createWorkspace(raceUid, 'Race B'),
    ]);
    const outcomes = [first, second];
    const successes = outcomes.filter(outcome => outcome.ok);
    const refusals = outcomes.filter(outcome => !outcome.ok);
    assert.equal(successes.length, 1, `exactly one concurrent create must succeed: ${JSON.stringify(outcomes)}`);
    assert.equal(refusals.length, 1, 'the other concurrent create must be refused');
    const refused = refusals[0];
    if (!refused.ok) {
      assert.equal(refused.status, 402);
      assert.equal(refused.code, 'ENTITY_CAPACITY_EXCEEDED');
    }
    const winner = successes[0];
    const winnerName = winner.ok ? (winner.data as { workspace: { name: string } }).workspace.name : '';
    const loserName = winnerName === 'Race A' ? 'Race B' : 'Race A';
    const owned = await ownedWorkspaces(raceUid);
    assert.equal(owned.length, 2, 'stored rows are the existing book and only the one winner');
    const names = owned.map(doc => doc.data().name);
    assert.ok(names.includes('Race Existing'));
    assert.ok(names.includes(winnerName));
    assert.equal(names.includes(loserName), false, 'the refused workspace is absent from PostgreSQL');
  });

  it('sums stored file bytes in SQL without loading file bodies and refuses over the storage cap', async () => {
    const storageUid = crypto.randomUUID();
    await db.collection('workspaces').doc(wsStorage).set({
      id: wsStorage, uid: storageUid, name: 'Storage', currency: 'USD', plan: 'free', maxStorageMb: 1,
      createdAt: new Date().toISOString(),
    });
    // 700,000 bytes in a base64 data URI claimed as 0, 340,000 recorded external bytes, and 11 decoded
    // bytes from a percent-encoded data URI: 1,040,011 bytes stored in total.
    const big = Buffer.alloc(700_000, 0x41).toString('base64');
    await db.collection('documents').doc(`${wsStorage}_b64`).set({
      id: `${wsStorage}_b64`, workspaceId: wsStorage, name: 'big.bin', fileUrl: `data:application/octet-stream;base64,${big}`, sizeBytes: 0,
    });
    await db.collection('documents').doc(`${wsStorage}_url`).set({
      id: `${wsStorage}_url`, workspaceId: wsStorage, name: 'small.pdf', fileUrl: 'https://files.example.test/small.pdf', sizeBytes: 340_000,
    });
    await db.collection('documents').doc(`${wsStorage}_pct`).set({
      id: `${wsStorage}_pct`, workspaceId: wsStorage, name: 'note.txt', fileUrl: 'data:text/plain,hello%20world', sizeBytes: 0,
    });
    const fits = async (addedBytes: number) => db.runTransaction(async tx => {
      const updates = await assertStorageCapacity(tx as never, db as never, wsStorage, { plan: 'free', currency: 'USD', maxStorageMb: 1 }, addedBytes);
      writeStorageBytesCache(tx as never, db as never, updates);
    });
    await assert.doesNotReject(() => fits(8_565), '1,040,011 + 8,565 = 1,048,576 bytes (exactly 1 MB)');
    const cached = await Promise.all(['b64', 'url', 'pct'].map(suffix => db.collection('documents').doc(`${wsStorage}_${suffix}`).get()));
    assert.deepEqual(cached.map(doc => doc.data()?.storageBytes), [700_000, 340_000, 11], 'legacy file rows were measured once and cached');
    await assert.rejects(
      () => fits(8_566),
      (err: unknown) => err instanceof PlanLimitError && err.code === 'STORAGE_CAPACITY_EXCEEDED' && /1\.000001\/1 MB|1\/1 MB/.test(err.message),
    );
  });

  it('measures old files with damaged base64 the way the app reads them, so one of them cannot stop every upload', async () => {
    const ws = `ws_cr6_pg_b64_${tag}`;
    const bodies = ['QUJDRA==', 'QUJDRA', 'QUJDR', 'QUJD\r\nRA==', '_-_-', 'Q', '', 'QUI=QUJD', 'QU*JD'];
    for (const [i, body] of bodies.entries()) {
      const id = `${ws}_${i}`;
      await db.collection('documents').doc(id).set({ id, workspaceId: ws, uid: owner.uid, name: `${i}.bin`, fileUrl: `data:application/octet-stream;base64,${body}`, sizeBytes: 0 });
    }
    try {
      const updates = await db.runTransaction(tx => assertStorageCapacity(tx as never, db as never, ws, { plan: 'free', currency: 'USD', maxStorageMb: 1 }, 1));
      const measured = new Map(updates.map(update => [update.id, update.bytes]));
      assert.deepEqual(bodies.map((_, i) => measured.get(`${ws}_${i}`)), bodies.map(body => Buffer.from(body, 'base64').length));
    } finally {
      await db.pool.query('delete from public."documents" where workspace_id = $1', [ws]);
    }
  });

  it('creates a bill with an emailed receipt when the workspace has an older file row without storageBytes', async () => {
    const ws = `ws_cr6_pg_bill_receipt_${tag}`;
    const nowIso = new Date().toISOString();
    const pngChunk = (chunkType: string, data: Buffer) => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(data.length, 0);
      return Buffer.concat([length, Buffer.from(chunkType, 'latin1'), data, Buffer.alloc(4)]);
    };
    const pngBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk('IHDR', Buffer.alloc(13)),
      pngChunk('tEXt', Buffer.alloc(20, 0x41)),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
    await db.collection('workspaces').doc(ws).set({
      id: ws, uid: owner.uid, name: 'Receipt Books', currency: 'USD', defaultCurrency: 'USD', plan: 'free', maxStorageMb: 1,
      members: [owner.uid], roles: { [owner.uid]: 'owner' }, createdAt: nowIso,
    });
    for (const acc of [
      { id: `${ws}_cash`, name: 'Cash', type: 'asset', category: 'Cash & Cash Equivalents', code: '1000' },
      { id: `${ws}_ap`, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
      { id: `${ws}_exp`, name: 'Operating Expense', type: 'expense', category: 'Expense', code: '6000' },
    ]) {
      await db.collection('chartAccounts').doc(acc.id).set({ workspaceId: ws, uid: owner.uid, balanceCents: 0, ...acc });
    }
    await db.collection('vendors').doc(`${ws}_v1`).set({ id: `${ws}_v1`, workspaceId: ws, uid: owner.uid, name: 'CloudHost Inc' });
    await db.collection('documents').doc(`${ws}_old`).set({
      id: `${ws}_old`, workspaceId: ws, uid: owner.uid, name: 'older.pdf', fileUrl: 'https://files.example.test/older.pdf',
      sizeBytes: 100_000, createdAt: nowIso,
    });
    const input = {
      bill: buildEmailStagedDraftBill({ vendorId: `${ws}_v1`, vendorName: 'CloudHost Inc', currency: 'USD',
        amountCents: 12_500, taxAmountCents: 0, date: '2026-11-20', receiptDocId: '' }),
      emailReceipt: { name: 'receipt.png', mimeType: 'image/png' as const, sizeBytes: pngBytes.length,
        fileUrl: `data:image/png;base64,${pngBytes.toString('base64')}`, messageId: `<older-file-${ws}@example.test>` },
    };
    try {
      const result = await runCommand(db as unknown as MemoryDb, billCreateCommand, input, ws, owner);
      assert.equal(result.ok, true, result.ok ? '' : result.message);
      const billId = result.ok ? (result.data as { documentId: string }).documentId : '';
      assert.equal((await db.collection('bills').doc(billId).get()).exists, true, 'the draft bill is saved');
      const receipt = await db.collection('documents').doc(`${billId}-receipt`).get();
      assert.equal(receipt.exists, true, 'the emailed receipt row is saved');
      assert.equal(receipt.data()?.storageBytes, pngBytes.length);
      const older = await db.collection('documents').doc(`${ws}_old`).get();
      assert.equal(older.data()?.storageBytes, 100_000, 'the older file row is measured and cached after the last read');
    } finally {
      for (const table of ['documents', 'bills', 'auditLogs', 'chartAccounts', 'vendors']) {
        await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [ws]);
      }
      await db.pool.query('delete from public."workspaces" where id = $1', [ws]);
    }
  });

  it('counts sent emails for the current month in SQL without loading email rows', async () => {
    const emailUid = crypto.randomUUID();
    const emailWs = `ws_cr6_pg_email_${tag}`;
    await db.collection('workspaces').doc(emailWs).set({
      id: emailWs, uid: emailUid, name: 'Email', currency: 'USD', plan: 'free', maxStorageMb: 1,
      createdAt: new Date().toISOString(),
    });
    const month = new Date().toISOString().slice(0, 7);
    for (let i = 0; i < 3; i++) await db.collection('emailEvents').doc(`${emailWs}_m${i}`).set({ workspaceId: emailWs, event: 'sent', timestamp: `${month}-02T00:00:00.000Z` });
    await db.collection('emailEvents').doc(`${emailWs}_old`).set({ workspaceId: emailWs, event: 'sent', timestamp: '2020-01-02T00:00:00.000Z' });
    await db.collection('emailEvents').doc(`${emailWs}_failed`).set({ workspaceId: emailWs, event: 'failed', timestamp: `${month}-02T00:00:00.000Z` });
    const wsData = (await db.collection('workspaces').doc(emailWs).get()).data() || {};
    await assertEmailAllowance(db, emailWs, wsData);
    for (let i = 3; i < 50; i++) await db.collection('emailEvents').doc(`${emailWs}_m${i}`).set({ workspaceId: emailWs, event: 'sent', timestamp: `${month}-02T00:00:00.000Z` });
    await assert.rejects(
      () => assertEmailAllowance(db, emailWs, wsData),
      (err: unknown) => err instanceof PlanLimitError && err.code === 'EMAIL_CAPACITY_EXCEEDED' && /50\/50/.test(err.message),
    );
    await db.pool.query('delete from public."workspaces" where id = $1', [emailWs]);
    await db.pool.query('delete from public."emailEvents" where id like $1', [`${emailWs}_%`]);
  });

  it('lets only one of two concurrent firm-client provisions through for the last free client, persisted as one created and one refused', async () => {
    const sellerUid = crypto.randomUUID();
    const sellerWs = `ws_cr6_pg_seller_${tag}`;
    await db.collection('workspaces').doc(sellerWs).set({
      id: sellerWs, uid: sellerUid, name: 'Practice', currency: 'USD', plan: 'free', createdAt: new Date().toISOString(),
    });
    const sellerKey: RequestUser = { ...userFor(sellerUid), developerWorkspaceId: sellerWs, usedApiKeyId: 'lf_id_ws_seller_pg_0123456789abcdef' };
    const provision = (name: string) => runCommand(db as unknown as MemoryDb, sellerProvisionClientCommand, { name, currency: 'USD' }, sellerWs, sellerKey);
    const [first, second] = await Promise.all([provision('Client A'), provision('Client B')]);
    const outcomes = [first, second];
    assert.equal(outcomes.filter(outcome => outcome.ok).length, 1, `exactly one concurrent provision succeeds: ${JSON.stringify(outcomes)}`);
    const refused = outcomes.find(outcome => !outcome.ok);
    if (refused && !refused.ok) {
      assert.equal(refused.status, 402);
      assert.equal(refused.code, 'FIRM_CLIENT_CAPACITY_EXCEEDED');
    }
    const clients = await db.pool.query<{ n: number }>(
      `select count(*)::int as n from public."workspaces" where data->'provisionedBySeller'->>'sellerWorkspaceId' = $1`,
      [sellerWs],
    );
    assert.equal(Number(clients.rows[0]?.n || 0), 1, 'only the winning client book is persisted');
    await db.pool.query(`delete from public."workspaces" where data->'provisionedBySeller'->>'sellerWorkspaceId' = $1 or id = $2`, [sellerWs, sellerWs]);
    await db.pool.query(`delete from public."auditLogs" where data->>'uid' = $1`, [sellerUid]);
  });

  it('lets only one of two concurrent storage writes through for the last free byte and persists only the winner', async () => {
    const storageWs = `ws_cr6_pg_slot_${tag}`;
    const storageWsUid = crypto.randomUUID();
    await db.collection('workspaces').doc(storageWs).set({
      id: storageWs, uid: storageWsUid, name: 'Storage Slot', currency: 'USD', plan: 'free', maxStorageMb: 1, createdAt: new Date().toISOString(),
    });
    await db.collection('documents').doc(`${storageWs}_existing`).set({
      id: `${storageWs}_existing`, workspaceId: storageWs, name: 'existing.pdf', fileUrl: 'https://files.example.test/existing.pdf', sizeBytes: 700_000,
    });
    const wsData = (await db.collection('workspaces').doc(storageWs).get()).data() || {};
    const add = (suffix: string) => db.runTransaction(async tx => {
      const updates = await assertStorageCapacity(tx as never, db as never, storageWs, wsData, 200_000);
      const ref = db.collection('documents').doc(`${storageWs}_${suffix}`);
      tx.set(ref, { id: `${storageWs}_${suffix}`, workspaceId: storageWs, name: `${suffix}.pdf`, fileUrl: `https://files.example.test/${suffix}.pdf`, sizeBytes: 200_000, storageBytes: 200_000 });
      writeStorageBytesCache(tx as never, db as never, updates);
    });
    const outcomes = await Promise.allSettled([add('a'), add('b')]);
    assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1, `exactly one concurrent write fits: ${JSON.stringify(outcomes)}`);
    const failure = outcomes.find(outcome => outcome.status === 'rejected') as PromiseRejectedResult | undefined;
    assert.ok(failure && failure.reason instanceof PlanLimitError && failure.reason.code === 'STORAGE_CAPACITY_EXCEEDED');
    const rows = await db.pool.query<{ n: number }>(
      `select count(*)::int as n from public."documents" where workspace_id = $1`,
      [storageWs],
    );
    assert.equal(Number(rows.rows[0]?.n || 0), 2, 'the existing row and only the winning write are persisted');
    await db.pool.query('delete from public."documents" where workspace_id = $1', [storageWs]);
    await db.pool.query('delete from public."workspaces" where id = $1', [storageWs]);
    await db.pool.query(`delete from public."auditLogs" where data->>'uid' = $1`, [storageWsUid]);
  });
});
