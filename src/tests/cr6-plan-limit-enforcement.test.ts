/**
 * #1423 CR6/CR9: enforcement of the plans.ts limits that already exist (entities, firm clients,
 * storage, monthly payment volume). Values are not changed; each gate refuses with 402, a stable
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
import {
  assertEmailAllowance,
  assertPaymentVolumeCapacity,
  assertStorageCapacity,
  monthlyPaymentVolumeCents,
  paymentVolumeReservationId,
  PaymentVolumeRateError,
  PlanLimitError,
  releasePaymentVolumeReservation,
  reservePaymentVolumeCapacity,
  storedFileBytes,
} from '../server/services/planLimitEnforcement';
import { handlePayoutRun } from '../server/routes/paymentRoutes';
import { paymentRequestHash } from '../server/services/paymentService';
import { getDateInTimezoneISO } from '../lib/calendarDate';
import { deriveScopedOperationKey } from '../server/utils/idempotency';
import { captureResponse, fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import type { RequestUser } from '../server/auth/requestUser';
import type { Firestore } from '../server/db/pgFirestore';

function runCommand(db: MemoryDb, definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown, ws = workspaceId, user: RequestUser = owner) {
  return runRegisteredCommand(fakeRequest(user, input), { definition, workspaceId: ws, input }, runnerDependencies(db)) as Promise<CommandExecutionOutcome>;
}

function payoutRunFixture(db: MemoryDb, ws: string, operationId: string, paymentDate?: string) {
  seedWorkspace(db, ws, { uid: owner.uid, plan: 'free', currency: 'USD' });
  db.seed('vendors/v1', { id: 'v1', workspaceId: ws, name: 'Vendor', stripeConnectAccountId: 'acct_connect_1', createdAt: '2026-12-01T00:00:00.000Z' });
  db.seed('chartAccounts/cash-1', { id: 'cash-1', workspaceId: ws, name: 'Cash', type: 'asset', category: 'Cash', code: '1010', currency: 'USD', status: 'active', isActive: true });
  db.seed('chartAccounts/ap-1', { id: 'ap-1', workspaceId: ws, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2010', currency: 'USD', status: 'active', isActive: true });
  db.seed('bills/bill-1', {
    id: 'bill-1', workspaceId: ws, vendorId: 'v1', vendorName: 'Vendor', number: 'BIL-1', date: paymentDate || '2026-12-01', dueDate: '2027-01-01',
    status: 'open', amountCents: 200_000, totalAmountCents: 200_000, amountPaidCents: 0, currency: 'USD',
  });
  const allocations = [{ documentId: 'bill-1', documentType: 'bill', amountCents: 200_000 }];
  const call = async (stripe: { transfers: { create: () => Promise<{ id: string }> } }, operation = operationId) => {
    const req = {
      user: { uid: owner.uid, email: owner.email, aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) },
      body: {
        workspaceId: ws, cashAccountId: 'cash-1', ...(paymentDate ? { paymentDate } : {}),
        payouts: [{ vendorId: 'v1', vendorName: 'Vendor', amountCents: 200_000, operationId: operation, allocations }],
      },
    } as never;
    let status = 0;
    let payload: Record<string, unknown> = {};
    const res = { status(code: number) { status = code; return this; }, json(data: Record<string, unknown>) { status = status || 200; payload = data; return this; } } as never;
    await handlePayoutRun(req, res, { db: db as never, stripe: stripe as never });
    return { status, payload };
  };
  return { allocations, call };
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

test('CR6 payment volume: converts mixed-currency payments to the workspace currency and refuses a missing rate', async () => {
  const db = new MemoryDb();
  const ws = 'ws_pay_fx_cr6';
  const month = new Date().toISOString().slice(0, 7);
  seedWorkspace(db, ws, { plan: 'free', currency: 'USD' });
  db.seed('payments/p_usd', { workspaceId: ws, status: 'posted', currency: 'USD', amountCents: 400_000, paymentDate: `${month}-05`, metadata: { stripeSessionId: 'cs_fx_usd' } });
  // ¥10,000 × 0.0067 USD/JPY = $67.00 = 6,700 cents.
  db.seed('payments/p_jpy', { workspaceId: ws, status: 'posted', currency: 'JPY', amountCents: 10_000, exchangeRate: 0.0067, paymentDate: `${month}-06`, metadata: { stripeSessionId: 'cs_fx_jpy' } });
  // KWD 12.345 × 3.25 USD/KWD = $40.12125 → 4,012 cents (half away from zero).
  db.seed('payments/p_kwd', { workspaceId: ws, status: 'posted', currency: 'KWD', amountCents: 12_345, exchangeRate: 3.25, paymentDate: `${month}-07`, metadata: { stripeSessionId: 'cs_fx_kwd' } });
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 410_712, 'USD 4,000.00 + USD 67.00 + USD 40.12');
  await assert.doesNotReject(() => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'USD' }, 589_288));
  await assert.rejects(
    () => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'USD' }, 589_289),
    (err: unknown) => err instanceof PlanLimitError && err.status === 402 && err.code === 'PAYMENT_VOLUME_CAPACITY_EXCEEDED' && /USD/.test(err.message),
  );

  // Missing rate: never guess 1 or today's rate; both the meter and admission refuse with a stable code.
  db.seed('payments/p_eur', { workspaceId: ws, status: 'posted', currency: 'EUR', amountCents: 10_000, paymentDate: `${month}-08`, metadata: { stripeSessionId: 'cs_fx_eur' } });
  await assert.rejects(
    () => monthlyPaymentVolumeCents(db as never, ws),
    (err: unknown) => err instanceof PaymentVolumeRateError && err.status === 409 && err.code === 'PAYMENT_VOLUME_RATE_UNAVAILABLE',
  );
  await assert.rejects(
    () => reservePaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'USD' }, [{ key: 'checkout:fx', amountCents: 1_000 }]),
    (err: unknown) => err instanceof PaymentVolumeRateError && err.code === 'PAYMENT_VOLUME_RATE_UNAVAILABLE',
  );
});

test('CR6 payment volume: a JPY workspace converts the USD plan allowance at the month rate for admission', async () => {
  const db = new MemoryDb();
  const ws = 'ws_pay_jpy_cap_cr6';
  const now = new Date('2026-12-15T12:00:00Z');
  const month = '2026-12';
  seedWorkspace(db, ws, { plan: 'free', currency: 'JPY' });
  db.seed('payments/p_jpy', { workspaceId: ws, status: 'posted', currency: 'JPY', amountCents: 1_400_000, paymentDate: '2026-12-10', metadata: { stripeSessionId: 'cs_jpy' } });
  // Free $10,000 × 150 JPY/USD = ¥1,500,000 (whole yen).
  const lookup = async (from: string, to: string, date: string) => {
    assert.deepEqual([from, to, date], ['USD', 'JPY', '2026-12-01']);
    return 150;
  };
  await assert.doesNotReject(() => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'JPY' }, 100_000, now, month, lookup));
  await assert.rejects(
    () => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'JPY' }, 100_001, now, month, lookup),
    (err: unknown) => err instanceof PlanLimitError && err.status === 402 && /1500000 JPY/.test(err.message),
  );
  await assert.rejects(
    () => assertPaymentVolumeCapacity(db as never, ws, { plan: 'free', currency: 'JPY' }, 1, now, month, async () => undefined),
    (err: unknown) => err instanceof PaymentVolumeRateError && err.code === 'PAYMENT_VOLUME_RATE_UNAVAILABLE',
  );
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

test('CR6 payment volume: a confirmed failed payout transfer is not counted until its transfer reference exists', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payout_fail_cr6';
  const { call } = payoutRunFixture(db, ws, 'op-fail');
  const rejected = Object.assign(new Error('Transfer rejected by processor'), { type: 'StripeInvalidRequestError', statusCode: 400 });
  const first = await call({ transfers: { create: async () => { throw rejected; } } });
  assert.equal(first.status, 200, JSON.stringify(first.payload));
  assert.equal((first.payload.failed as Array<{ message: string }>)[0]?.message.includes('Transfer rejected'), true);
  const failedStored = db.entries('payments').find(entry => entry.data.payoutTransferMetadataVersion === 1);
  assert.equal(failedStored?.data.status, 'void', 'a confirmed Stripe refusal voids the payment');
  assert.equal((failedStored?.data.payoutTransfer as { state?: string })?.state, 'refused', 'a confirmed Stripe 4xx is stored as refused');
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 0, 'a confirmed failed payout is not counted');

  const fresh = await call({ transfers: { create: async () => ({ id: 'tr_retry_ok' }) } }, 'op-fail-new');
  assert.equal(fresh.status, 200, JSON.stringify(fresh.payload));
  assert.equal((fresh.payload.completed as Array<{ payoutReference: string }>)[0]?.payoutReference, 'tr_retry_ok');
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 200_000, 'the issued transfer is counted after a new payout');
});

test('CR6 payment volume: a confirmed failed payout retry must pass the capacity check again', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payout_retry_cap_cr6';
  const month = new Date().toISOString().slice(0, 7);
  const { call } = payoutRunFixture(db, ws, 'op-retry-cap');
  const rejected = Object.assign(new Error('Transfer rejected by processor'), { type: 'StripeInvalidRequestError', statusCode: 400 });
  const first = await call({ transfers: { create: async () => { throw rejected; } } });
  assert.equal(first.status, 200, JSON.stringify(first.payload));
  assert.equal((first.payload.failed as Array<unknown>).length, 1);
  const recorded = db.entries('payments').find(entry => entry.data.payoutTransferMetadataVersion === 1);
  assert.equal(recorded?.data.status, 'void');
  assert.equal((recorded?.data.payoutTransfer as { state?: string })?.state, 'refused');
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 0, 'the confirmed failure is not counted yet');

  // Other volume consumes the remaining allowance before the confirmed failure is retried.
  db.seed('payments/other', { workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_other', amountCents: 900_000, paymentDate: `${month}-02` });
  let transferCalls = 0;
  const retry = await call({ transfers: { create: async () => { transferCalls += 1; return { id: 'tr_must_not_send' }; } } });
  assert.equal(retry.status, 402, JSON.stringify(retry.payload));
  assert.equal(retry.payload.code, 'PAYMENT_VOLUME_CAPACITY_EXCEEDED');
  assert.equal(transferCalls, 0, 'the confirmed-failure retry is refused before Stripe is called');
  const stillRecorded = db.entries('payments').find(entry => entry.data.payoutTransferMetadataVersion === 1);
  assert.equal(stillRecorded?.data.status, 'void');
  assert.equal((stillRecorded?.data.payoutTransfer as { state?: string })?.state, 'refused');
  assert.equal(Boolean(stillRecorded?.data.reference), false);
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 900_000, 'only the other volume is counted');

  // Within the allowance the old operation stays voided and sends nothing; a new payout pays once.
  db.seed('payments/other', { workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_other', amountCents: 100_000, paymentDate: `${month}-02` });
  const voidedReplay = await call({ transfers: { create: async () => { transferCalls += 1; return { id: 'tr_must_not_send' }; } } });
  assert.equal(voidedReplay.status, 200, JSON.stringify(voidedReplay.payload));
  assert.equal((voidedReplay.payload.failed as Array<{ code?: string }>)[0]?.code, 'PAYOUT_VOIDED');
  assert.equal(transferCalls, 0, 'the voided payout operation sends no transfer');
  const fresh = await call({ transfers: { create: async () => { transferCalls += 1; return { id: 'tr_recovered' }; } } }, 'op-retry-cap-new');
  assert.equal(fresh.status, 200, JSON.stringify(fresh.payload));
  assert.equal(transferCalls, 1);
  assert.equal((fresh.payload.completed as Array<{ payoutReference: string }>)[0]?.payoutReference, 'tr_recovered');
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 300_000, 'the new payout is counted once');
});

test('CR6 payment volume: an unknown payout outcome is counted and its retry is not refused as new volume', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payout_unknown_cr6';
  const month = new Date().toISOString().slice(0, 7);
  const { call } = payoutRunFixture(db, ws, 'op-unknown');
  const lostResponse = { transfers: { create: async () => { throw new Error('socket hang up'); } } };
  const first = await call(lostResponse);
  assert.equal(first.status, 200, JSON.stringify(first.payload));
  const stored = db.entries('payments').find(entry => entry.data.payoutTransferMetadataVersion === 1);
  assert.equal((stored?.data.payoutTransfer as { state?: string })?.state, 'sending', 'a lost processor response stays in sending');
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 200_000, 'an unknown outcome counts against the limit');

  // Other volume consumes the remaining allowance after the unknown outcome was already counted.
  db.seed('payments/other', { workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_other', amountCents: 900_000, paymentDate: `${month}-02` });
  let transferCalls = 0;
  const retry = await call({ transfers: { create: async () => { transferCalls += 1; return { id: 'tr_unknown_retry' }; } } });
  assert.equal(retry.status, 200, JSON.stringify(retry.payload));
  assert.equal(transferCalls, 1, 'the retry is allowed because the operation is already counted, not new volume');
  assert.equal((retry.payload.completed as Array<unknown>).length, 1);
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 1_100_000, 'the retried payout is counted once, not twice');
});

for (const [label, list] of [
  ['when the lookup fails', undefined],
  ['when the lookup is empty', async function* () { /* no transfer listed yet */ }],
] as const) {
  test(`CR6 payment volume: a rejected retry keeps an unknown payout outcome counted ${label}`, async () => {
    const db = new MemoryDb();
    const ws = `ws_payout_unknown_reject_cr6_${list ? 'empty' : 'fail'}`;
    const { call } = payoutRunFixture(db, ws, 'op-unknown-reject');
    const lostResponse = { transfers: { create: async () => { throw new Error('socket hang up'); } } };
    const first = await call(lostResponse);
    assert.equal(first.status, 200, JSON.stringify(first.payload));
    assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 200_000);

    const rejected = Object.assign(new Error('Transfer rejected by processor'), { type: 'StripeInvalidRequestError', statusCode: 400 });
    const stripe = list
      ? { transfers: { create: async () => { throw rejected; }, list: () => list() }, accounts: { retrieve: async () => ({ id: 'acct_vendor' }) } }
      : { transfers: { create: async () => { throw rejected; } } };
    const retry = await call(stripe as never);
    assert.equal(retry.status, 200, JSON.stringify(retry.payload));
    assert.equal((retry.payload.failed as Array<{ code?: string }>)[0]?.code, 'PAYOUT_UNCONFIRMED');
    const stored = db.entries('payments').find(entry => entry.data.payoutTransferMetadataVersion === 1);
    assert.equal(stored?.data.status, 'posted', 'the payment is not voided while the earlier attempt may be in flight');
    assert.equal((stored?.data.payoutTransfer as { state?: string })?.state, 'sending', 'a rejected retry does not turn an unknown outcome into a confirmed failure');
    assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 200_000, 'the possibly successful transfer stays counted');
  });
}

test('CR6 payment volume: a payout whose reference write fails is counted as unknown and recovers on retry', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payout_ref_write_cr6';
  const { call } = payoutRunFixture(db, ws, 'op-ref-write');

  const originalCollection = db.collection.bind(db);
  let failReferenceWrite = true;
  db.collection = ((name: string) => {
    const collection = originalCollection(name);
    if (name !== 'payments') return collection;
    const originalDoc = collection.doc.bind(collection);
    collection.doc = (id: string) => {
      const ref = originalDoc(id);
      const originalUpdate = ref.update.bind(ref);
      ref.update = async (patch: Record<string, unknown>) => {
        if (failReferenceWrite && 'reference' in patch) {
          failReferenceWrite = false;
          throw new Error('reference write failed');
        }
        return originalUpdate(patch);
      };
      return ref;
    };
    return collection;
  }) as typeof db.collection;

  try {
    const first = await call({ transfers: { create: async () => ({ id: 'tr_issued_before_write_failed' }) } });
    assert.equal(first.status, 200, JSON.stringify(first.payload));
    assert.equal((first.payload.failed as Array<unknown>).length, 1);
    const stored = db.entries('payments').find(entry => entry.data.payoutTransferMetadataVersion === 1);
    assert.equal((stored?.data.payoutTransfer as { state?: string })?.state, 'sending', 'a lost reference write leaves an unknown outcome');
    assert.equal(Boolean(stored?.data.reference), false, 'the failed reference write left no reference');
    assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 200_000, 'the possibly successful transfer is still counted');

    const retry = await call({ transfers: { create: async () => ({ id: 'tr_issued_before_write_failed' }) } });
    assert.equal(retry.status, 200, JSON.stringify(retry.payload));
    assert.equal((retry.payload.completed as Array<unknown>).length, 1);
    const recovered = db.entries('payments').find(entry => entry.data.payoutTransferMetadataVersion === 1);
    assert.equal((recovered?.data.payoutTransfer as { state?: string })?.state, 'sent');
    assert.equal(await monthlyPaymentVolumeCents(db as never, ws), 200_000, 'recovery does not double count the transfer');
  } finally {
    db.collection = originalCollection;
  }
});

test('CR6 payment volume: checkout and payout reservations share one allowance, stay idempotent and expire', async () => {
  const db = new MemoryDb();
  const ws = 'ws_payment_reservation_cr6';
  const now = new Date();
  const month = now.toISOString().slice(0, 7);
  const wsData = { plan: 'free', currency: 'USD', maxMonthlyPaymentVolumeCents: 1_000_000 };
  seedWorkspace(db, ws, wsData);
  // An expired hold is released automatically and does not consume the allowance.
  const expiredId = paymentVolumeReservationId(ws, 'checkout:expired');
  db.seed(`paymentVolumeReservations/${expiredId}`, {
    id: expiredId, workspaceId: ws, month, key: 'checkout:expired', kind: 'checkout', amountCents: 900_000,
    expiresAt: new Date(now.getTime() - 1_000).toISOString(), createdAt: new Date(now.getTime() - 60_000).toISOString(),
  });
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws, now), 0);

  const checkout = await reservePaymentVolumeCapacity(db as never, ws, wsData, [
    { key: 'checkout:inv-1', amountCents: 600_000 },
  ], { now, month, kind: 'checkout' });
  assert.equal(checkout.length, 1);
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws, now), 600_000, 'the active hold counts as used volume');

  // The same key and amount is an idempotent replay: it does not reserve twice.
  await reservePaymentVolumeCapacity(db as never, ws, wsData, [
    { key: 'checkout:inv-1', amountCents: 600_000 },
  ], { now, month, kind: 'checkout' });
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws, now), 600_000);

  // A payout spending the remaining headroom on top of the checkout hold is refused.
  await assert.rejects(
    () => reservePaymentVolumeCapacity(db as never, ws, wsData, [
      { key: 'payout:op-1', amountCents: 500_000 },
    ], { now, month, kind: 'payout' }),
    (err: unknown) => err instanceof PlanLimitError && err.status === 402 && err.code === 'PAYMENT_VOLUME_CAPACITY_EXCEEDED',
  );
  await releasePaymentVolumeReservation(db as never, checkout[0].id);
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws, now), 0, 'releasing the hold gives the headroom back');
  await assert.doesNotReject(() => reservePaymentVolumeCapacity(db as never, ws, wsData, [
    { key: 'payout:op-1', amountCents: 500_000 },
  ], { now, month, kind: 'payout' }));
});

test('CR6 payment volume: payout admission uses the accounting month of the chosen payment date', async () => {
  const now = new Date();
  const currentMonth = now.toISOString().slice(0, 7);
  const previousDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
  const previousDate = previousDay.toISOString().slice(0, 10);
  const previousMonth = previousDate.slice(0, 7);

  // Current-month volume is at the cap, but a payout dated in the previous open month fits that month.
  const db = new MemoryDb();
  const ws = 'ws_payout_month_cr6';
  const { call } = payoutRunFixture(db, ws, 'op-prev-month', previousDate);
  db.seed('payments/current_spent', { workspaceId: ws, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_current', amountCents: 900_000, paymentDate: `${currentMonth}-02` });
  const allowed = await call({ transfers: { create: async () => ({ id: 'tr_prev_month' }) } });
  assert.equal(allowed.status, 200, JSON.stringify(allowed.payload));
  assert.equal((allowed.payload.completed as Array<unknown>).length, 1);
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws, now, currentMonth), 900_000, 'current month unchanged');
  assert.equal(await monthlyPaymentVolumeCents(db as never, ws, now, previousMonth), 200_000, 'accounted in the payment date month');

  // Previous-month volume is at the cap: the same chosen date is refused by admission.
  const blockedDb = new MemoryDb();
  const blockedWs = 'ws_payout_month_blocked_cr6';
  const blocked = payoutRunFixture(blockedDb, blockedWs, 'op-prev-month-blocked', previousDate);
  blockedDb.seed('payments/prev_spent', { workspaceId: blockedWs, status: 'posted', payoutTransferMetadataVersion: 1, reference: 'tr_prev_spent', amountCents: 900_000, paymentDate: `${previousMonth}-02` });
  const refused = await blocked.call({ transfers: { create: async () => ({ id: 'tr_must_not_send' }) } });
  assert.equal(refused.status, 402, JSON.stringify(refused.payload));
  assert.equal(refused.payload.code, 'PAYMENT_VOLUME_CAPACITY_EXCEEDED');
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
      await assertStorageCapacity(tx as never, db as never, wsStorage, { plan: 'free', currency: 'USD', maxStorageMb: 1 }, addedBytes);
    });
    await assert.doesNotReject(() => fits(8_565), '1,040,011 + 8,565 = 1,048,576 bytes (exactly 1 MB)');
    await assert.rejects(
      () => fits(8_566),
      (err: unknown) => err instanceof PlanLimitError && err.code === 'STORAGE_CAPACITY_EXCEEDED' && /1\.000001\/1 MB|1\/1 MB/.test(err.message),
    );
  });
});
