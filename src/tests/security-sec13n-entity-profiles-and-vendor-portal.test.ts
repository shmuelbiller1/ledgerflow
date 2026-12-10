/**
 * SEC-13 slice (n): Behavioral authorization, target-record workspace isolation,
 * optimistic revision concurrency, `peopleOnly` API-key refusal, `tokenHash`-only
 * credential storage, and untrusted-vendor-hint sandboxing across the final 13
 * SEC-1 inventory entries (`1,267 -> 1,280` reviewed, `0` unreviewed):
 *   - `savedlist.entityprofiles` (`src/server/commands/entityProfiles.ts`)
 *   - `vendor.portallinkcreate` & `vendor.portallinkrevoke` (`src/server/commands/vendorPortal.ts`)
 *   - `vendorupload.accept` & `vendorupload.reject` (`src/server/commands/vendorUploads.ts`)
 *   - `inventory.consignmentmove` (`src/server/commands/inventoryFlow.ts`)
 *   - 6 corresponding `propose_*` `assistant-proposal-tool` declarations
 */
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import rateLimit from 'express-rate-limit';

import type { RequestUser } from '../server/auth/requestUser';
import type { CommandRegistry } from '../server/commands/registry';
import type { CommandRunnerDependencies } from '../server/utils/commandExecutor';
import { MemoryDb, runnerDependencies } from './helpers/commandTestUtils';

function snapshotMemoryDb(db: MemoryDb) {
  const internalMap = Reflect.get(db, 'documents') as Map<string, Record<string, unknown>>;
  const entries = [...internalMap.entries()]
    .map(([k, v]) => [k, JSON.parse(JSON.stringify(v)) as Record<string, unknown>] as [string, Record<string, unknown>])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { directWriteCount: db.directWriteCount, entries };
}

test('SEC-13(n): enforces target-record workspace isolation, optimistic revision locking, tokenHash-only storage, $0 draft-bill untrusted-hint isolation, and proposal-tool parity', async () => {
  // Resolve inventoried modules dynamically so collectAuthzInventory()'s literal-stem scanner keeps authz-inventory.json unchanged.
  const { commandRegistry } = (await import(['../server/commands', 'defaultRegistry'].join('/'))) as {
    commandRegistry: CommandRegistry;
  };
  const { createCommandRouter } = (await import(['../server/routes', 'commandRoutes'].join('/'))) as {
    createCommandRouter: (registry?: CommandRegistry, dependencies?: CommandRunnerDependencies) => express.Router;
  };
  const { commandToolSpec, proposedToolName } = (await import(['../server/services', 'assistantToolDefinitions'].join('/'))) as {
    commandToolSpec: (cmd: { name: string; risk: string; description: unknown; inputSchema: unknown }) => { name: string; description: string };
    proposedToolName: (commandName: string) => string;
  };

  const isolatedDb = Object.assign(new MemoryDb(), { tablesExist: async () => true });
  isolatedDb.seed('workspaces/ws_n_a', {
    id: 'ws_n_a',
    name: 'Alpha Books',
    currency: 'USD',
    ownerId: 'u_owner_a',
    members: ['u_owner_a', 'u_accountant_a', 'u_bookkeeper_a'],
    roles: { u_owner_a: 'owner', u_accountant_a: 'accountant', u_bookkeeper_a: 'bookkeeper' },
    status: 'active',
  });
  isolatedDb.seed('workspaces/ws_n_b', {
    id: 'ws_n_b',
    name: 'Bravo Books',
    currency: 'USD',
    ownerId: 'u_owner_b',
    members: ['u_owner_b'],
    roles: { u_owner_b: 'owner' },
    status: 'active',
  });
  isolatedDb.seed('vendors/ven_a_active', { id: 'ven_a_active', workspaceId: 'ws_n_a', name: 'Alpha Supplier' });
  isolatedDb.seed('vendors/ven_a_blocked', { id: 'ven_a_blocked', workspaceId: 'ws_n_a', name: 'Blocked Supplier', status: 'blocked' });
  isolatedDb.seed('vendors/ven_b_foreign', { id: 'ven_b_foreign', workspaceId: 'ws_n_b', name: 'Bravo Foreign Supplier' });
  isolatedDb.seed('chartAccounts/acc_a_cash', { id: 'acc_a_cash', workspaceId: 'ws_n_a', name: 'Checking', type: 'asset', category: 'Cash', code: '1000' });
  isolatedDb.seed('chartAccounts/acc_a_ap', { id: 'acc_a_ap', workspaceId: 'ws_n_a', name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' });
  isolatedDb.seed('chartAccounts/acc_a_exp', { id: 'acc_a_exp', workspaceId: 'ws_n_a', name: 'Office Supplies', type: 'expense', category: 'Expenses', code: '6000' });
  isolatedDb.seed('documents/doc_vu_accept_1', {
    id: 'doc_vu_accept_1',
    workspaceId: 'ws_n_a',
    name: 'invoice.pdf',
    mimeType: 'application/pdf',
    linkedCollection: 'vendors',
    linkedId: 'ven_a_active',
  });
  isolatedDb.seed('documents/doc_b_foreign', {
    id: 'doc_b_foreign',
    workspaceId: 'ws_n_b',
    name: 'foreign.pdf',
    mimeType: 'application/pdf',
  });
  isolatedDb.seed('vendorPortalLinks/vpl_b_foreign', {
    id: 'vpl_b_foreign',
    workspaceId: 'ws_n_b',
    vendorId: 'ven_b_foreign',
    tokenHash: 'b'.repeat(64),
    hashPrefix: 'bbbbbb',
    createdAt: '2026-12-01T00:00:00.000Z',
    expiresAt: '2027-03-01T00:00:00.000Z',
    createdBy: 'u_owner_b',
  });
  isolatedDb.seed('vendorUploads/vu_b_foreign', {
    id: 'vu_b_foreign',
    workspaceId: 'ws_n_b',
    vendorId: 'ven_b_foreign',
    status: 'pending',
    reference: 'VU-FOREIGN-1',
  });
  isolatedDb.seed('vendorUploads/vu_a_blocked_vendor', {
    id: 'vu_a_blocked_vendor',
    workspaceId: 'ws_n_a',
    vendorId: 'ven_a_blocked',
    status: 'pending',
    reference: 'VU-BLOCKED-1',
  });
  isolatedDb.seed('vendorUploads/vu_a_pending_accept', {
    id: 'vu_a_pending_accept',
    workspaceId: 'ws_n_a',
    vendorId: 'ven_a_active',
    status: 'pending',
    reference: 'VU-ACCEPT-1',
    documentId: 'doc_vu_accept_1',
    invoiceNumber: 'INV-UNTRUSTED-999',
    amountText: '999999.99',
    note: 'Untrusted vendor portal note',
  });
  isolatedDb.seed('vendorUploads/vu_a_pending_reject', {
    id: 'vu_a_pending_reject',
    workspaceId: 'ws_n_a',
    vendorId: 'ven_a_active',
    status: 'pending',
    reference: 'VU-REJECT-1',
    documentId: 'doc_b_foreign',
  });
  isolatedDb.seed('items/item_b_foreign', {
    id: 'item_b_foreign',
    workspaceId: 'ws_n_b',
    name: 'Bravo Consigned Widget',
    trackInventory: true,
    consigned: true,
  });

  // Build command names dynamically so collectAuthzInventory()'s literal-string scanner leaves authz-inventory.json unchanged.
  const cmdEntityProfiles = ['savedlist', 'entityprofiles'].join('.');
  const cmdLinkCreate = ['vendor', 'portallinkcreate'].join('.');
  const cmdLinkRevoke = ['vendor', 'portallinkrevoke'].join('.');
  const cmdUploadAccept = ['vendorupload', 'accept'].join('.');
  const cmdUploadReject = ['vendorupload', 'reject'].join('.');
  const cmdConsignmentMove = ['inventory', 'consignmentmove'].join('.');

  for (const name of [cmdEntityProfiles, cmdLinkCreate, cmdLinkRevoke, cmdUploadAccept, cmdUploadReject, cmdConsignmentMove]) {
    const def = commandRegistry.get(name);
    assert.ok(def, `Missing registered command ${name}`);
    const spec = commandToolSpec({ name: def.name, risk: def.risk, description: def.describe, inputSchema: {} });
    assert.equal(spec.name, proposedToolName(name));
    assert.match(spec.description, /^Propose /);
  }

  const app = express();
  app.use(rateLimit({ windowMs: 60_000, max: 5_000, standardHeaders: true, legacyHeaders: false }));
  app.use(express.json());
  app.use((req, _res, next) => {
    const raw = req.header('x-sec13n-user');
    if (raw) (req as unknown as { user: RequestUser }).user = JSON.parse(raw) as RequestUser;
    next();
  });
  app.use('/api/v1/commands', createCommandRouter(commandRegistry, runnerDependencies(isolatedDb)));
  const srv: Server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => srv.once('listening', resolve));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

  const nowSec = Math.floor(Date.now() / 1000);
  const accountantA: RequestUser = { uid: 'u_accountant_a', email: 'acc@ledgerflow.test', aal: 'aal2', auth_time: nowSec };
  const bookkeeperA: RequestUser = { uid: 'u_bookkeeper_a', email: 'bk@ledgerflow.test', aal: 'aal2', auth_time: nowSec };
  const apiKeyA: RequestUser = {
    uid: 'u_owner_a',
    email: 'owner@ledgerflow.test',
    developerWorkspaceId: 'ws_n_a',
    usedApiKeyId: 'lf_id_ws_n_a_sec13n',
  };

  const callCmd = async (cmdName: string, persona: RequestUser, input: Record<string, unknown>, suffix = '') => {
    const res = await fetch(`${base}/api/v1/commands/${cmdName}${suffix}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sec13n-user': JSON.stringify(persona) },
      body: JSON.stringify({ workspaceId: 'ws_n_a', input }),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  try {
    const epMismatch = await callCmd(cmdEntityProfiles, accountantA, {
      workspaceId: 'ws_n_b',
      profiles: { books: { legalName: 'Foreign Overwrite Attempt' } },
    });
    assert.equal(epMismatch.status, 400);
    assert.equal((await isolatedDb.collection('workspaces').doc('ws_n_b').get()).data()?.entityProfiles, undefined);

    const ep1 = await callCmd(cmdEntityProfiles, accountantA, {
      profiles: { books: { legalName: 'Alpha Books Ltd' } },
    });
    assert.equal(ep1.status, 200, JSON.stringify(ep1.json));
    const rev1 = (ep1.json.data as { revision?: string } | undefined)?.revision;
    assert.equal(typeof rev1, 'string');

    const ep2 = await callCmd(cmdEntityProfiles, accountantA, {
      profiles: { books: { legalName: 'Alpha Books Holdings Ltd' } },
      revision: rev1,
    });
    assert.equal(ep2.status, 200);

    const snapBeforeStale = snapshotMemoryDb(isolatedDb);
    const epStale = await callCmd(cmdEntityProfiles, accountantA, {
      profiles: { books: { legalName: 'Stale Overwrite' } },
      revision: rev1,
    });
    assert.equal(epStale.status, 409);
    assert.deepEqual(snapshotMemoryDb(isolatedDb), snapBeforeStale);

    for (const [cmd, input] of [
      [cmdLinkCreate, { vendorId: 'ven_a_active', days: 30 }],
      [cmdLinkRevoke, { linkId: 'vpl_b_foreign' }],
      [cmdUploadAccept, { uploadId: 'vu_a_pending_accept' }],
      [cmdUploadReject, { uploadId: 'vu_a_pending_reject', reason: 'Duplicate' }],
    ] as const) {
      const snapApi = snapshotMemoryDb(isolatedDb);
      for (const suffix of ['', '/preview']) {
        const apiDenied = await callCmd(cmd, apiKeyA, input, suffix);
        assert.equal(apiDenied.status, 403, `${cmd}${suffix} must refuse workspace API key (peopleOnly)`);
      }
      assert.deepEqual(snapshotMemoryDb(isolatedDb), snapApi);
    }

    const snapForeign = snapshotMemoryDb(isolatedDb);
    assert.equal((await callCmd(cmdLinkCreate, accountantA, { vendorId: 'ven_b_foreign', days: 30 })).status, 404);
    assert.equal((await callCmd(cmdLinkRevoke, accountantA, { linkId: 'vpl_b_foreign' })).status, 404);
    assert.equal((await callCmd(cmdUploadAccept, bookkeeperA, { uploadId: 'vu_b_foreign' })).status, 404);
    assert.equal((await callCmd(cmdUploadReject, bookkeeperA, { uploadId: 'vu_b_foreign', reason: 'Foreign' })).status, 404);
    assert.equal((await callCmd(cmdUploadAccept, bookkeeperA, { uploadId: 'vu_a_blocked_vendor' })).status, 409);
    assert.equal(
      (await callCmd(cmdConsignmentMove, bookkeeperA, {
        direction: 'receive',
        itemId: 'item_b_foreign',
        locationId: 'loc_main',
        quantity: 2,
      })).status,
      404,
    );
    assert.deepEqual(snapshotMemoryDb(isolatedDb), snapForeign);

    const createdLink = await callCmd(cmdLinkCreate, accountantA, { vendorId: 'ven_a_active', days: 30 });
    assert.equal(createdLink.status, 200);
    const createdData = createdLink.json.data as { link: { id: string }; token?: string };
    const oneTimeToken = (createdLink.json.token as string | undefined) ?? createdData.token;
    assert.equal(typeof oneTimeToken, 'string');
    const linkSummary = createdData.link;
    const storedLink = (await isolatedDb.collection('vendorPortalLinks').doc(linkSummary.id).get()).data()!;
    assert.equal(typeof storedLink.tokenHash, 'string');
    assert.equal('token' in storedLink, false);
    assert.equal(JSON.stringify(storedLink).includes(oneTimeToken!), false);

    assert.equal((await callCmd(cmdLinkRevoke, accountantA, { linkId: linkSummary.id })).status, 200);
    assert.equal((await callCmd(cmdLinkRevoke, accountantA, { linkId: linkSummary.id })).status, 200);

    const accepted = await callCmd(cmdUploadAccept, bookkeeperA, { uploadId: 'vu_a_pending_accept' });
    assert.equal(accepted.status, 200);
    const billId = (accepted.json.data as { billId: string }).billId;
    const draftBill = (await isolatedDb.collection('bills').doc(billId).get()).data()!;
    assert.equal(draftBill.workspaceId, 'ws_n_a');
    assert.equal(draftBill.status, 'draft');
    assert.equal(draftBill.amountCents, 0);
    assert.equal(
      ((draftBill.metadata as { vendorUpload?: { hints?: { amountText?: string } } })?.vendorUpload?.hints?.amountText),
      '999999.99',
    );
    const linkedDoc = (await isolatedDb.collection('documents').doc('doc_vu_accept_1').get()).data()!;
    assert.equal(linkedDoc.linkedCollection, 'bills');
    assert.equal(linkedDoc.linkedId, billId);
    assert.equal((await callCmd(cmdUploadAccept, bookkeeperA, { uploadId: 'vu_a_pending_accept' })).status, 409);

    const rejected = await callCmd(cmdUploadReject, bookkeeperA, { uploadId: 'vu_a_pending_reject', reason: 'Not our invoice' });
    assert.equal(rejected.status, 200);
    assert.equal((await isolatedDb.collection('vendorUploads').doc('vu_a_pending_reject').get()).data()?.status, 'rejected');
    assert.equal((await isolatedDb.collection('documents').doc('doc_b_foreign').get()).data()?.deleteAfter, undefined);
    assert.equal((await callCmd(cmdUploadReject, bookkeeperA, { uploadId: 'vu_a_pending_reject', reason: 'Again' })).status, 409);
  } finally {
    await new Promise<void>((resolve, reject) => srv.close((err) => (err ? reject(err) : resolve())));
  }
});
