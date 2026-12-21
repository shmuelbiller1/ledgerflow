/**
 * #1319: Path A seller provisioning and seller metering commands/job.
 * Covers scoped-key provisioning, group ownership, no billing/plan writes, KWD worked figures,
 * one snapshot per seller+period, replay, role refusals and scheduled job idempotency.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { previewCommand, runRegisteredCommand } from '../server/utils/commandExecutor';
import type { CommandExecutionOutcome } from '../server/commands/types';
import {
  sellerMeteringPreviewCommand,
  sellerMeteringRunCommand,
  sellerProvisionClientCommand,
  sellerSavePlanCommand,
} from '../server/commands/sellerBilling';
import { sellerPlanProblem } from '../server/services/sellerMeteringService';
import { registerSellerRoutes } from '../server/routes/sellerRoutes';
import { runDailySellerMetering, sellerBillingRunId } from '../server/services/sellerBillingRunService';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace } from './helpers/commandTestUtils';
import type { RequestUser } from '../server/auth/requestUser';

test('seller read routes are registered as functions', () => {
  assert.equal(typeof registerSellerRoutes, 'function');
});

const sellerWorkspaceId = 'ws_seller_test';
const clientKey: RequestUser = { ...owner, developerWorkspaceId: sellerWorkspaceId, usedApiKeyId: 'lf_id_ws_seller_test_0123456789abcdef' };

function setup() {
  const db = new MemoryDb();
  seedWorkspace(db, sellerWorkspaceId, { uid: owner.uid, name: 'Seller Practice', currency: 'USD' });
  db.seed('workspaceGroups/grp_seller', { ownerUid: owner.uid, name: 'Seller Clients', workspaceIds: [sellerWorkspaceId], createdAt: '2026-01-01' });
  return db;
}

function run(db: MemoryDb, definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown, key?: string, user: RequestUser = clientKey, workspaceId = sellerWorkspaceId) {
  return runRegisteredCommand(fakeRequest(user, input, key), { definition, workspaceId, input }, runnerDependencies(db)) as Promise<CommandExecutionOutcome>;
}

const plan = { currency: 'KWD', perBookMinor: 1_500, perSeatMinor: 250, includedSeatsPerBook: 1, taxPercent: 5 };

test('all seller commands publish parseable examples, roles and refusals', () => {
  for (const command of [sellerProvisionClientCommand, sellerSavePlanCommand, sellerMeteringPreviewCommand, sellerMeteringRunCommand]) {
    assert.equal(command.input.safeParse(command.describe.example).success, true, command.name);
    assert.ok(command.describe.refusals.length > 0, command.name);
  }
  assert.equal(sellerPlanProblem(plan), null);
  assert.match(String(sellerPlanProblem({ currency: 'KWD' })), /needs a book price or a seat price/);
  assert.match(String(sellerPlanProblem({ currency: 'KWD', bookTiers: [{ upTo: 2, perBookMinor: 100 }] })), /upTo: null/);
  assert.match(String(sellerPlanProblem({ currency: 'KWD', perBookMinor: -1 })), /non-negative/);
  assert.match(String(sellerPlanProblem({ currency: 'KWD', perBookMinor: 100, taxPercent: 101 })), /0 and 100/);
});

test('seller key provisions a Path A client book into its own group, records provenance and writes no billing fields', async () => {
  const db = setup();
  const input = { name: 'Client Books Ltd', currency: 'kwd', groupId: 'grp_seller', clientReference: 'client-001' };
  const preview = await previewCommand(fakeRequest(clientKey, input), { definition: sellerProvisionClientCommand, workspaceId: sellerWorkspaceId, input }, runnerDependencies(db));
  assert.equal(preview.ok, true, !preview.ok ? preview.message : '');
  assert.match(JSON.stringify(preview.ok ? preview.preview : {}), /No plan, subscription, price or charge/);

  const first = await run(db, sellerProvisionClientCommand, input, 'prov-1');
  assert.equal(first.ok, true, !first.ok ? first.message : '');
  if (!first.ok) return;
  const data = first.data as { sellerWorkspaceId: string; workspace: { id: string; currency: string; name: string }; groupId: string; provisionedBySeller: Record<string, unknown> };
  assert.equal(data.sellerWorkspaceId, sellerWorkspaceId);
  assert.equal(data.workspace.currency, 'KWD');
  assert.equal(data.groupId, 'grp_seller');
  assert.equal(data.provisionedBySeller.keyId, clientKey.usedApiKeyId);
  assert.equal(data.provisionedBySeller.path, 'A');
  const stored = db.read(`workspaces/${data.workspace.id}`)!;
  assert.equal(stored.uid, owner.uid, 'seller remains the owner');
  assert.equal(stored.plan, undefined);
  assert.equal(stored.bypassBilling, undefined);
  assert.equal(stored.stripeSubscriptionId, undefined);
  assert.equal(stored.subscriptionStatus, undefined);
  assert.equal(stored.isClosed, false);
  assert.deepEqual((db.read('workspaceGroups/grp_seller')!.workspaceIds as string[]), [sellerWorkspaceId, data.workspace.id]);

  const replay = await run(db, sellerProvisionClientCommand, input, 'prov-1');
  assert.equal(replay.ok && replay.replayed, true, 'same operation id replays, no second book');
  assert.equal(db.entries('workspaces').filter(w => (w.data.provisionedBySeller as { sellerWorkspaceId?: string } | undefined)?.sellerWorkspaceId === sellerWorkspaceId).length, 1);
});

test('seller provisioning refuses foreign groups, groups without the seller workspace, viewers and wrongly scoped keys', async () => {
  const db = setup();
  db.seed('workspaceGroups/grp_foreign', { ownerUid: 'someone-else', name: 'Foreign', workspaceIds: [sellerWorkspaceId] });
  db.seed('workspaceGroups/grp_elsewhere', { ownerUid: owner.uid, name: 'Other seller', workspaceIds: ['ws_other_seller'] });
  const base = { name: 'Client Books Ltd', currency: 'USD' };

  const foreign = await run(db, sellerProvisionClientCommand, { ...base, groupId: 'grp_foreign' }, 'x1');
  assert.equal(foreign.ok, false); if (!foreign.ok) assert.equal(foreign.status, 403);
  const elsewhere = await run(db, sellerProvisionClientCommand, { ...base, groupId: 'grp_elsewhere' }, 'x2');
  assert.equal(elsewhere.ok, false); if (!elsewhere.ok) assert.equal(elsewhere.status, 403);
  const missingGroup = await run(db, sellerProvisionClientCommand, { ...base, groupId: 'grp_missing' }, 'x3');
  assert.equal(missingGroup.ok, false); if (!missingGroup.ok) assert.equal(missingGroup.status, 404);
  const badCurrency = await run(db, sellerProvisionClientCommand, { name: 'Client', currency: 'US' }, 'x4');
  assert.equal(badCurrency.ok, false); if (!badCurrency.ok) assert.equal(badCurrency.status, 400);

  const viewer: RequestUser = { uid: 'viewer-1', email: 'viewer@example.test', developerWorkspaceId: sellerWorkspaceId };
  seedWorkspace(db, sellerWorkspaceId, { uid: owner.uid, name: 'Seller Practice', members: [owner.uid, 'viewer-1'], roles: { 'viewer-1': 'viewer' } });
  const refusedRole = await run(db, sellerProvisionClientCommand, base, 'x5', viewer);
  assert.equal(refusedRole.ok, false); if (!refusedRole.ok) assert.equal(refusedRole.status, 403);

  const wrongScope: RequestUser = { ...clientKey, developerWorkspaceId: 'ws_someone_else' };
  const scope = await run(db, sellerProvisionClientCommand, base, 'x6', wrongScope);
  assert.equal(scope.ok, false); if (!scope.ok) assert.equal(scope.code, 'WORKSPACE_SCOPE');
  assert.equal(db.entries('workspaces').length, 1, 'no client book was created by any refusal');
});

test('metering preview and run use caller rates in KWD and never save an invoice or charge', async () => {
  const db = setup();
  db.seed('workspaces/ws_c1', { uid: 'client-owner', name: 'Client One', currency: 'KWD', members: ['client-owner', 'staff'], provisionedBySeller: { sellerWorkspaceId } });
  db.seed('workspaces/ws_c2', { uid: 'client-owner', name: 'Client Two', currency: 'KWD', members: ['client-owner'], provisionedBySeller: { sellerWorkspaceId } });
  const previewInput = { plan, customerId: 'cust-1', customerName: 'Practice Client', date: '2026-11-30', dueDate: '2026-11-30' };

  const preview = await run(db, sellerMeteringPreviewCommand, previewInput, undefined, owner);
  assert.equal(preview.ok, true, !preview.ok ? preview.message : '');
  if (!preview.ok) return;
  const p = preview.data as {
    usage: { independentBooks: number; seatAssignments: number; distinctSeats: number; billableSeats: number; chargeableSeats: number; worldValues: number };
    lines: Array<{ quantity: number; rateMinor: number; amountMinor: number }>; subtotalMinor: number; currency: string; draft: Record<string, unknown>; chargeStatus: string;
  };
  assert.equal(p.usage.independentBooks, 2);
  assert.equal(p.usage.seatAssignments, 3);
  assert.equal(p.usage.distinctSeats, 2);
  assert.equal(p.usage.chargeableSeats, 1);
  assert.equal(p.usage.worldValues, 0);
  assert.equal(p.lines.length, 2);
  assert.deepEqual(p.lines.map(l => [l.quantity, l.rateMinor, l.amountMinor]), [[2, 1_500, 3_000], [1, 250, 250]]);
  assert.equal(p.subtotalMinor, 3_250);
  assert.equal(p.currency, 'KWD');
  assert.equal(p.draft.lineSumCents, 3_250);
  assert.equal(p.draft.taxAmountCents, 163, '5% of 3.250 KWD = 0.1625 KWD, rounded half up to 163 fils');
  assert.equal(p.draft.amountCents, 3_413);
  assert.equal(p.chargeStatus, 'not_charged');
  assert.equal(db.entries('sellerBillingRuns').length, 0, 'preview writes nothing');
  assert.equal(db.entries('invoices').length, 0);

  const runInput = { ...previewInput, period: '2026-11' };
  const first = await run(db, sellerMeteringRunCommand, runInput, 'meter-1', owner);
  assert.equal(first.ok, true, !first.ok ? first.message : '');
  if (!first.ok) return;
  const outcome = first.data as { run: Record<string, unknown>; replayed: boolean };
  assert.equal(outcome.replayed, false);
  const id = sellerBillingRunId(sellerWorkspaceId, '2026-11');
  const stored = db.read(`sellerBillingRuns/${id}`)!;
  assert.equal(stored.invoiceId, null);
  assert.equal(stored.chargeStatus, 'not_charged');
  assert.equal(stored.period, '2026-11');
  assert.equal(stored.subtotalMinor, 3_250);
  assert.deepEqual(stored.workspaceIds, ['ws_c1', 'ws_c2']);
  assert.equal(db.entries('invoices').length, 0, 'no invoice is saved');
  assert.equal(db.read(`workspaces/${sellerWorkspaceId}`)!.plan, undefined, 'no platform plan change');

  const replay = await run(db, sellerMeteringRunCommand, runInput, 'meter-1', owner);
  assert.equal(replay.ok && replay.replayed, true);
  assert.equal(db.entries('sellerBillingRuns').length, 1);
  const again = await run(db, sellerMeteringRunCommand, runInput, undefined, owner);
  assert.equal(again.ok, true);
  if (again.ok) assert.equal((again.data as { replayed: boolean }).replayed, true, 'a fresh call for the same seller+period returns the same snapshot');
  assert.equal(db.entries('sellerBillingRuns').length, 1);
});

test('group metering refuses a foreign workspace in the group and never bills it', async () => {
  const db = setup();
  db.seed('workspaces/ws_own', { uid: owner.uid, name: 'Own Book', currency: 'KWD', members: [owner.uid] });
  db.seed('workspaces/ws_client', { uid: 'client-owner', name: 'Client Book', currency: 'KWD', members: ['client-owner'], provisionedBySeller: { sellerWorkspaceId } });
  // The seller is only a member here; another owner holds this book, and it has no seller marker.
  db.seed('workspaces/ws_foreign', { uid: 'other-owner', name: 'Foreign Book', currency: 'KWD', members: [owner.uid, 'other-owner'] });
  db.seed('workspaceGroups/grp_seller', { ownerUid: owner.uid, name: 'Seller Clients', workspaceIds: [sellerWorkspaceId, 'ws_own', 'ws_client', 'ws_foreign'], createdAt: '2026-01-01' });
  const kwdPlan = { currency: 'KWD', perBookMinor: 1_000 };

  const preview = await run(db, sellerMeteringPreviewCommand, { plan: kwdPlan, groupId: 'grp_seller', customerId: 'cust-1' }, undefined, owner);
  assert.equal(preview.ok, true, !preview.ok ? preview.message : '');
  if (!preview.ok) return;
  const data = preview.data as {
    usage: { independentBooks: number }; workspaceIds: string[]; clients: Array<{ id: string }>;
    subtotalMinor: number; lines: Array<{ quantity: number; amountMinor: number }>;
  };
  assert.deepEqual([...data.workspaceIds].sort(), ['ws_client', 'ws_own']);
  assert.equal(data.workspaceIds.includes('ws_foreign'), false, 'foreign book is refused');
  assert.equal(data.clients.some(c => c.id === 'ws_foreign'), false, 'foreign book is not a metered client');
  assert.equal(data.usage.independentBooks, 2, 'only the seller-owned and seller-provisioned books count');
  assert.equal(data.subtotalMinor, 2_000, 'the foreign book adds no charge');
  assert.deepEqual(data.lines.map(l => [l.quantity, l.amountMinor]), [[2, 2_000]]);

  const meter = await run(db, sellerMeteringRunCommand, { plan: kwdPlan, groupId: 'grp_seller', period: '2026-11', customerId: 'cust-1' }, 'foreign-meter', owner);
  assert.equal(meter.ok, true, !meter.ok ? meter.message : '');
  const stored = db.read(`sellerBillingRuns/${sellerBillingRunId(sellerWorkspaceId, '2026-11')}`)!;
  assert.deepEqual([...(stored.workspaceIds as string[])].sort(), ['ws_client', 'ws_own']);
  assert.equal(JSON.stringify(stored).includes('ws_foreign'), false, 'the snapshot does not mention or bill the foreign book');
  assert.equal(stored.subtotalMinor, 2_000);
});

test('seller plan is saved by the owner only and never changes platform billing fields', async () => {
  const db = setup();
  const saved = await run(db, sellerSavePlanCommand, { plan: { currency: 'JPY', perBookMinor: 3_000 }, autoRun: true, groupId: 'grp_seller', customerId: 'cust-1' }, 'plan-1', owner);
  assert.equal(saved.ok, true, !saved.ok ? saved.message : '');
  const ws = db.read(`workspaces/${sellerWorkspaceId}`)!;
  assert.deepEqual((ws.sellerBillingPlan as { plan: unknown }).plan, { currency: 'JPY', perBookMinor: 3_000 });
  assert.equal((ws.sellerBillingPlan as { autoRun: boolean }).autoRun, true);
  assert.equal(ws.plan, undefined);
  assert.equal(ws.bypassBilling, undefined);
  assert.equal(ws.stripeSubscriptionId, undefined);

  const invalid = await run(db, sellerSavePlanCommand, { plan: { currency: 'JPY' } }, 'plan-2', owner);
  assert.equal(invalid.ok, false); if (!invalid.ok) assert.equal(invalid.status, 400);
  const viewer: RequestUser = { uid: 'viewer-1', email: 'viewer@example.test' };
  seedWorkspace(db, sellerWorkspaceId, { uid: owner.uid, members: [owner.uid, 'viewer-1'], roles: { 'viewer-1': 'viewer' } });
  const refused = await run(db, sellerSavePlanCommand, { plan: { currency: 'JPY', perBookMinor: 100 } }, 'plan-3', viewer);
  assert.equal(refused.ok, false); if (!refused.ok) assert.equal(refused.status, 403);
});

test('scheduled seller metering creates one snapshot per opted-in seller and previous month, and skips bad plans', async () => {
  const db = setup();
  seedWorkspace(db, sellerWorkspaceId, {
    uid: owner.uid, name: 'Seller Practice', currency: 'USD',
    sellerBillingPlan: { plan: { currency: 'JPY', perBookMinor: 3_000 }, autoRun: true, customerId: 'cust-1', customerName: 'Practice Client' },
  });
  db.seed('workspaces/ws_cj', { uid: 'client-owner', name: 'Client JPY', currency: 'JPY', members: ['client-owner'], provisionedBySeller: { sellerWorkspaceId } });
  db.seed('workspaces/ws_bad', { uid: owner.uid, name: 'Bad Plan Seller', currency: 'USD', sellerBillingPlan: { plan: { currency: 'USD' }, autoRun: true } });

  const first = await runDailySellerMetering(new Date('2026-12-21T03:00:00.000Z'), db as never);
  assert.equal(first.period, '2026-11');
  assert.equal(first.sellersScanned, 2);
  assert.equal(first.created, 1);
  assert.equal(first.replayed, 0);
  assert.equal(first.skipped.length, 1);
  assert.match(first.skipped[0].reason, /needs a book price or a seat price/);
  const id = sellerBillingRunId(sellerWorkspaceId, '2026-11');
  const run = db.read(`sellerBillingRuns/${id}`)!;
  assert.equal(run.subtotalMinor, 3_000);
  assert.equal(run.currency, 'JPY');
  assert.equal(run.invoiceId, null);
  assert.equal(db.entries('invoices').length, 0);

  const second = await runDailySellerMetering(new Date('2026-12-22T03:00:00.000Z'), db as never);
  assert.equal(second.created, 0);
  assert.equal(second.replayed, 1);
  assert.equal(db.entries('sellerBillingRuns').length, 1);
});

test('Path B world workspaces are never counted as independent books', async () => {
  const db = setup();
  db.seed('workspaces/ws_c1', { uid: 'c', name: 'Client One', currency: 'USD', members: ['c'], provisionedBySeller: { sellerWorkspaceId } });
  db.seed('workspaces/ws_pb', { uid: 'c', name: 'Path B container', currency: 'USD', members: ['c'], provisionedBySeller: { sellerWorkspaceId, kind: 'path_b_entity' } });
  db.seed('dimensionNodes/ws_pb_world_a', { workspaceId: 'ws_pb', dimensionId: 'world', id: 'world-a', status: 'active' });
  db.seed('dimensionNodes/ws_pb_world_b', { workspaceId: 'ws_pb', dimensionId: 'world', id: 'world-b', status: 'active' });
  const preview = await run(db, sellerMeteringPreviewCommand, { plan: { currency: 'USD', perBookMinor: 1_000 }, customerId: 'c1' }, undefined, owner);
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  const data = preview.data as { usage: { independentBooks: number; pathBWorkspaces: number; worldValues: number }; lines: Array<{ amountMinor: number }> };
  assert.equal(data.usage.independentBooks, 1);
  assert.equal(data.usage.pathBWorkspaces, 1);
  assert.equal(data.usage.worldValues, 2, 'shown for transparency only');
  assert.equal(data.usage.independentBooks * 1_000, data.lines[0].amountMinor, 'only the one independent book is billed');
});
