/**
 * #1423 CR6/CR9: enforcement of the plans.ts limits that already exist (entities, firm clients,
 * storage, monthly payment volume). Values are not changed; each gate refuses with 402, a stable
 * code and a plain-language reason, and an active bypass still waives it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { executeCommand, runRegisteredCommand } from '../server/utils/commandExecutor';
import type { CommandExecutionOutcome } from '../server/commands/types';
import { documentSaveCommand, documentSaveInput } from '../server/commands/attachments';
import { sellerProvisionClientCommand } from '../server/commands/sellerBilling';
import { billCreateCommand } from '../server/commands/documents';
import { buildEmailStagedDraftBill } from '../lib/receiptEmailParser';
import { workspaceCreateCommand, workspaceCreateInput } from '../server/commands/bootstrap';
import {
  assertPaymentVolumeCapacity,
  assertStorageCapacity,
  monthlyPaymentVolumeCents,
  PlanLimitError,
  storedFileBytes,
} from '../server/services/planLimitEnforcement';
import { handlePayoutRun } from '../server/routes/paymentRoutes';
import { paymentRequestHash } from '../server/services/paymentService';
import { getDateInTimezoneISO } from '../lib/calendarDate';
import { deriveScopedOperationKey } from '../server/utils/idempotency';
import { captureResponse, fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import type { RequestUser } from '../server/auth/requestUser';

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
  const replaced = await runCommand(db, documentSaveCommand, documentSaveInput.parse({
    id: 'doc1', mimeType: 'application/octet-stream',
    fileUrl: `data:application/octet-stream;base64,${Buffer.alloc(smallBytes).toString('base64')}`,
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
  const pngBytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(599_992, 0x41),
  ]); // 600,000 bytes with a valid PNG signature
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
  db.seed('workspaces/ws_existing', { id: 'ws_existing', uid: owner.uid, name: 'First', currency: 'USD', plan: 'free' });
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
  scopedDb.seed('workspaces/ws_scoped', { id: 'ws_scoped', uid: owner.uid, name: 'Scoped', currency: 'USD', plan: 'free' });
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

  // A legacy unscoped bypass still waives the gate, even alongside an active scoped grant and
  // the grant-backed mirror fields (so workspaceGrantState reads the grant instead of returning early).
  scopedDb.seed('workspaces/ws_scoped', {
    id: 'ws_scoped', uid: owner.uid, name: 'Scoped', currency: 'USD', plan: 'free',
    bypassBilling: true, bypassBillingGrantId: 'grant_scoped', legacyBypassBilling: true,
  });
  const legacyAllowed = await executeCommand(fakeRequest(owner, { input }), captureResponse().response,
    { definition: workspaceCreateCommand, workspaceId: '', input }, runnerDependencies(scopedDb));
  assert.equal(legacyAllowed.ok, true, legacyAllowed.ok ? '' : legacyAllowed.message);
  assert.equal(scopedDb.entries('workspaces').length, 2);
});

test('CR6 payment volume: sums current UTC month non-void payments inside the existing plan allowance', async () => {
  const db = new MemoryDb();
  const ws = 'ws_pay_cr6';
  seedWorkspace(db, ws, { plan: 'free', currency: 'USD' });
  const month = new Date().toISOString().slice(0, 7);
  const previous = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 10)).toISOString().slice(0, 10);
  db.seed('payments/p1', { workspaceId: ws, status: 'posted', amountCents: 400_000, paymentDate: `${month}-10`, metadata: { stripeSessionId: 'cs_test_cr6' } });
  db.seed('payments/p2', { workspaceId: ws, status: 'void', amountCents: 900_000, paymentDate: `${month}-11`, paymentMethod: 'vendor_payout' });
  db.seed('payments/p3', { workspaceId: ws, status: 'failed', amountCents: 100_000, paymentDate: `${month}-12`, paymentMethod: 'vendor_payout' });
  db.seed('payments/p4', { workspaceId: ws, status: 'posted', amountCents: 500_000, paymentDate: previous, paymentMethod: 'vendor_payout' });
  // Ordinary accounting payments (cash, checks, manual cards) do not use the online allowance.
  db.seed('payments/p5', { workspaceId: ws, status: 'posted', amountCents: 900_000, paymentDate: `${month}-13`, paymentMethod: 'cash' });
  // A manual payment cannot borrow the payout method label without server provenance and a transfer reference.
  db.seed('payments/p6', { workspaceId: ws, status: 'posted', amountCents: 900_000, paymentDate: `${month}-14`, paymentMethod: 'vendor_payout' });

  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 400_000);
  await assert.doesNotReject(() => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'USD' }, 600_000));
  await assert.rejects(
    () => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'USD' }, 600_001),
    (err: unknown) => err instanceof PlanLimitError
      && err.status === 402 && err.code === 'PAYMENT_VOLUME_CAPACITY_EXCEEDED'
      && /Monthly payment volume limit reached/.test(err.message)
      && /USD/.test(err.message),
  );
  await assert.doesNotReject(() => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'USD', bypassBilling: true }, 999_999_999));
});

test('CR6 payment volume: vendor payout run refuses with 402 before calling Stripe when the allowance is reached', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payout_cr6';
  seedWorkspace(db, ws, { uid: owner.uid, plan: 'free', currency: 'USD' });
  const month = new Date().toISOString().slice(0, 7);
  db.seed('payments/spent', { workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_spent', amountCents: 900_000, paymentDate: `${month}-02` });
  const req = {
    user: { uid: owner.uid, email: owner.email, aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) },
    body: {
      workspaceId: ws, cashAccountId: 'cash-1',
      payouts: [{ vendorId: 'v1', vendorName: 'Vendor', amountCents: 200_000, operationId: 'op-1', allocations: [{ documentId: 'bill-1', documentType: 'bill', amountCents: 200_000 }] }],
    },
  } as never;
  let status = 0;
  let body: Record<string, unknown> = {};
  const res = { status(code: number) { status = code; return this; }, json(payload: Record<string, unknown>) { body = payload; return this; } } as never;
  await handlePayoutRun(req, res, { db: db as never, stripe: {} as never });
  assert.equal(status, 402);
  assert.equal(body.code, 'PAYMENT_VOLUME_CAPACITY_EXCEEDED');
  assert.match(String(body.message), /Monthly payment volume limit reached/);
});

test('CR6 payment volume: retrying a committed payout operation does not count it as new volume', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payout_retry_cr6';
  seedWorkspace(db, ws, { uid: owner.uid, plan: 'free', currency: 'USD' });
  const month = new Date().toISOString().slice(0, 7);
  const op = 'op-retry';
  const allocations = [{ documentId: 'bill-1', documentType: 'bill', amountCents: 200_000 }];
  db.seed('payments/spent', { workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_spent', amountCents: 700_000, paymentDate: `${month}-02`, currency: 'USD' });
  db.seed('payments/p_committed', {
    id: 'p_committed', workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1, amountCents: 200_000,
    paymentDate: `${month}-03`, currency: 'USD', referenceNumber: 'tr_existing',
  });
  const effectiveDate = getDateInTimezoneISO(new Date(), undefined);
  const fp = { workspaceId: ws, uid: owner.uid, vendorId: 'v1', amountCents: 200_000, paymentDate: effectiveDate, cashAccountId: 'cash-1', allocations };
  const key = deriveScopedOperationKey(ws, 'PAYMENT_CREATE', op);
  db.seed(`idempotencyKeys/${key}`, {
    id: key, workspaceId: ws, actor: owner.uid, operationType: 'PAYMENT_CREATE', status: 'success',
    payloadHash: paymentRequestHash(fp),
    result: { paymentId: 'p_committed', payment: { currency: 'USD' }, ledgerTransaction: { totalAmountCents: 200_000 } },
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  const req = {
    user: { uid: owner.uid, email: owner.email, aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) },
    body: {
      workspaceId: ws, cashAccountId: 'cash-1',
      payouts: [{ vendorId: 'v1', vendorName: 'Vendor', amountCents: 200_000, operationId: op, allocations }],
    },
  } as never;
  let status = 0;
  let body: Record<string, unknown> = {};
  let transferCalls = 0;
  const stripe = { transfers: { create: async () => { transferCalls += 1; throw new Error('must not send a second transfer'); } } };
  const res = { status(code: number) { status = code; return this; }, json(payload: Record<string, unknown>) { status = status || 200; body = payload; return this; } } as never;
  await handlePayoutRun(req, res, { db: db as never, stripe: stripe as never });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.status, 'success');
  assert.equal((body.completed as Array<unknown>).length, 1);
  assert.equal((body.failed as Array<unknown>).length, 0);
  assert.equal(transferCalls, 0, 'the committed transfer is replayed, not sent again');
});

test('CR6 payment volume: a failed payout transfer is not counted until its transfer reference exists', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payout_fail_cr6';
  seedWorkspace(db, ws, { uid: owner.uid, plan: 'free', currency: 'USD' });
  db.seed('vendors/v1', { id: 'v1', workspaceId: ws, name: 'Vendor', stripeConnectAccountId: 'acct_connect_1', createdAt: '2026-12-01T00:00:00.000Z' });
  db.seed('chartAccounts/cash-1', { id: 'cash-1', workspaceId: ws, name: 'Cash', type: 'asset', category: 'Cash', code: '1010', currency: 'USD', status: 'active', isActive: true });
  db.seed('chartAccounts/ap-1', { id: 'ap-1', workspaceId: ws, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2010', currency: 'USD', status: 'active', isActive: true });
  db.seed('bills/bill-1', {
    id: 'bill-1', workspaceId: ws, vendorId: 'v1', vendorName: 'Vendor', number: 'BIL-1', date: '2026-12-01', dueDate: '2027-01-01',
    status: 'open', amountCents: 200_000, totalAmountCents: 200_000, amountPaidCents: 0, currency: 'USD',
  });
  const allocations = [{ documentId: 'bill-1', documentType: 'bill', amountCents: 200_000 }];
  const body = {
    workspaceId: ws, cashAccountId: 'cash-1',
    payouts: [{ vendorId: 'v1', vendorName: 'Vendor', amountCents: 200_000, operationId: 'op-fail', allocations }],
  };
  const req = {
    user: { uid: owner.uid, email: owner.email, aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) },
    body,
  } as never;
  const call = async (stripe: { transfers: { create: () => Promise<{ id: string }> } }) => {
    let status = 0;
    let payload: Record<string, unknown> = {};
    const res = { status(code: number) { status = code; return this; }, json(data: Record<string, unknown>) { status = status || 200; payload = data; return this; } } as never;
    await handlePayoutRun(req, res, { db: db as never, stripe: stripe as never });
    return { status, payload };
  };
  const first = await call({ transfers: { create: async () => { throw new Error('Transfer rejected by processor'); } } });
  assert.equal(first.status, 200, JSON.stringify(first.payload));
  assert.equal((first.payload.failed as Array<{ message: string }>)[0]?.message.includes('Transfer rejected'), true);
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 0, 'a payout without an issued transfer reference is not counted');

  const retry = await call({ transfers: { create: async () => ({ id: 'tr_retry_ok' }) } });
  assert.equal(retry.status, 200, JSON.stringify(retry.payload));
  assert.equal((retry.payload.completed as Array<{ payoutReference: string }>)[0]?.payoutReference, 'tr_retry_ok');
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 200_000, 'the issued transfer is counted after recovery');
});

test('CR6 payment volume: retrying a failed payout is refused when new volume would exceed the cap', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payout_retry_cap_cr6';
  seedWorkspace(db, ws, { uid: owner.uid, plan: 'free', currency: 'USD' });
  db.seed('vendors/v1', { id: 'v1', workspaceId: ws, name: 'Vendor', stripeConnectAccountId: 'acct_connect_1', createdAt: '2026-12-01T00:00:00.000Z' });
  db.seed('chartAccounts/cash-1', { id: 'cash-1', workspaceId: ws, name: 'Cash', type: 'asset', category: 'Cash', code: '1010', currency: 'USD', status: 'active', isActive: true });
  db.seed('chartAccounts/ap-1', { id: 'ap-1', workspaceId: ws, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2010', currency: 'USD', status: 'active', isActive: true });
  db.seed('bills/bill-1', {
    id: 'bill-1', workspaceId: ws, vendorId: 'v1', vendorName: 'Vendor', number: 'BIL-1', date: '2026-12-01', dueDate: '2027-01-01',
    status: 'open', amountCents: 200_000, totalAmountCents: 200_000, amountPaidCents: 0, currency: 'USD',
  });
  const month = new Date().toISOString().slice(0, 7);
  const allocations = [{ documentId: 'bill-1', documentType: 'bill', amountCents: 200_000 }];
  const req = {
    user: { uid: owner.uid, email: owner.email, aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) },
    body: { workspaceId: ws, cashAccountId: 'cash-1', payouts: [{ vendorId: 'v1', vendorName: 'Vendor', amountCents: 200_000, operationId: 'op-retry-cap', allocations }] },
  } as never;
  const failStripe = { transfers: { create: async () => { throw new Error('Transfer rejected by processor'); } } };
  let status = 0;
  let payload: Record<string, unknown> = {};
  const res = { status(code: number) { status = code; return this; }, json(data: Record<string, unknown>) { status = status || 200; payload = data; return this; } } as never;
  await handlePayoutRun(req, res, { db: db as never, stripe: failStripe as never });
  assert.equal(status, 200, JSON.stringify(payload));
  assert.equal((payload.failed as Array<unknown>).length, 1);

  // Other volume consumes the remaining allowance before the failed payout is retried.
  db.seed('payments/other', { workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_other', amountCents: 900_000, paymentDate: `${month}-02` });
  let transferCalls = 0;
  const retryStripe = { transfers: { create: async () => { transferCalls += 1; return { id: 'tr_should_not_send' }; } } };
  let retryStatus = 0;
  let retryPayload: Record<string, unknown> = {};
  const retryRes = { status(code: number) { retryStatus = code; return this; }, json(data: Record<string, unknown>) { retryStatus = retryStatus || 200; retryPayload = data; return this; } } as never;
  await handlePayoutRun(req, retryRes, { db: db as never, stripe: retryStripe as never });
  assert.equal(retryStatus, 402, JSON.stringify(retryPayload));
  assert.equal(retryPayload.code, 'PAYMENT_VOLUME_CAPACITY_EXCEEDED');
  assert.equal(transferCalls, 0, 'no transfer is sent when the retry would exceed the allowance');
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

