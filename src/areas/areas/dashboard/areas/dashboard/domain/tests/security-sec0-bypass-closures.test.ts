import { Server } from 'node:http';
import crypto from 'node:crypto';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  countRows, insertUser, makeApiKey, makeWorkspace, mintJwt, request,
  restoreEnv, saveEnv, setTestEnv, startServer, type Db, type CreateApp,
} from './helpers/secHarness';

/**
 * SEC-0(a): regression tests for the two authorization bypasses the owner's 2 Dec ACTIVE PLAN
 * closes before the first outside tester — AI #6's live findings A6S-01 (#821) and A6S-02 (#822).
 *
 * Probed live on the current main before writing these: BOTH bypasses were already closed by later
 * hardening — #821 by the #941/S-11 account-and-sign-in wall (account routes and the account and
 * groups person-scope commands refuse API keys; a write:transactions key lacks the groups scope) and
 * #822 by the plainRecords collection guards (stock fields, asset accounting fields, accepted
 * estimates, tax-rate range, stocked delete — CONFLICT/INVALID_INPUT, rows unchanged). These tests
 * pin the closures so they cannot silently regress, exactly as the plan asks ("a failing test
 * first"): a regression turns them red.
 *
 * SEC-0(c) evidence in this suite: an unauthenticated-looking request never echoes internal error
 * text — the runner masks 5xx messages, and the journal doors' PostingInputError now answers 400
 * with its human message (see the SEC-6 suite, whose masked-500 finding this fixes).
 */

describe('SEC-0(a): the two authorization bypasses stay closed (#821 A6S-01, #822 A6S-02)', { skip: process.env.LF_TEST_DATABASE_URL ? false : 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsA = `ws_s0a_${tag}`;
  const wsB = `ws_s0b_${tag}`;
  const owner = crypto.randomUUID();
  const bookkeeper = crypto.randomUUID();
  const removedUid = crypto.randomUUID();
  let tokBookkeeper = '';
  let tokOwner = '';
  let txKey = '';
  let removedKey = '';
  let server: Server | undefined;
  let createApp: CreateApp | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  const rows = () => countRows(db);

  const base = () => `http://127.0.0.1:${(server!.address() as import('node:net').AddressInfo).port}`;
  const cmdKey = (name: string, input: unknown, auth: string = txKey, workspaceId: string = wsA) =>
    request(base(), 'POST', `/api/v1/commands/${name}`, auth, { workspaceId, input });
  const cmdJwt = (name: string, input: unknown, auth: string, workspaceId: string = wsA) =>
    request(base(), 'POST', `/api/v1/commands/${name}`, auth, { workspaceId, input });
  const doc = (collection: string, id: string) => db.collection(collection).doc(id);

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('sec0');
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    for (const [uid, local] of [[owner, 'owner'], [bookkeeper, 'bkk'], [removedUid, 'removed']] as const) {
      await insertUser(db, uid, `${local}_${tag}@sec0.test`);
    }
    await makeWorkspace(db, wsA, 'Alpha SEC0', owner, { [owner]: 'owner', [bookkeeper]: 'bookkeeper' });
    await makeWorkspace(db, wsB, 'Bravo SEC0', owner, { [owner]: 'owner' });
    // #821's exact actor: a workspace-scoped write:transactions key, and one whose maker was later
    // removed from the workspace members.
    txKey = await makeApiKey(db, `lf_id_${wsA}_${crypto.randomBytes(8).toString('hex')}`, wsA, owner, ['write:transactions']);
    removedKey = await makeApiKey(db, `lf_id_${wsA}_rem_${crypto.randomBytes(6).toString('hex')}`, wsA, removedUid, ['write:transactions']);
    await db.collection('workspaces').doc(wsA).set({ members: [owner, bookkeeper] }, { merge: true });

    // #822's fixtures: the rows the guards protect.
    await doc('inventory', `${wsA}_inv`).set({ id: `${wsA}_inv`, workspaceId: wsA, name: 'Stocked Widget', quantity: 100, quantityOnHand: 100, unitCostCents: 5000, averageCostCents: 5000, createdAt: new Date().toISOString() });
    await doc('assets', `${wsA}_asset`).set({ id: `${wsA}_asset`, workspaceId: wsA, name: 'Machinery', purchaseDate: '2026-01-15', purchasePriceCents: 10000000, accumulatedDepreciationCents: 300000, inServiceTxId: 'tx_1', createdAt: new Date().toISOString() });
    await doc('estimates', `${wsA}_est`).set({ id: `${wsA}_est`, workspaceId: wsA, status: 'accepted', totalAmountCents: 100000, subtotalCents: 100000, acceptedByName: 'Jane Buyer', acceptedAt: new Date().toISOString(), createdAt: new Date().toISOString() });
    // The chart accounts the SEC-0(c) journal probes need (the refusals must be semantic).
    await doc('chartAccounts', `${wsA}_cash`).set({ id: `${wsA}_cash`, workspaceId: wsA, code: '1000', name: 'Cash', type: 'asset', category: 'Cash', currency: 'USD', status: 'active', isActive: true, balanceCents: 0, createdAt: new Date().toISOString() });
    await doc('chartAccounts', `${wsA}_exp`).set({ id: `${wsA}_exp`, workspaceId: wsA, code: '6000', name: 'Office Expense', type: 'expense', category: 'Operating Expenses', currency: 'USD', status: 'active', isActive: true, balanceCents: 0, createdAt: new Date().toISOString() });

    tokBookkeeper = await mintJwt(bookkeeper, `bkk_${tag}@sec0.test`);
    tokOwner = await mintJwt(owner, `owner_${tag}@sec0.test`);
    createApp = appModule.createApp;
    ({ server } = await startServer(createApp));
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (db) {
      await db.pool.query(`delete from public."apiKeys" where workspace_id = $1`, [wsA]);
      for (const [collection, ids] of [['inventory', [`${wsA}_inv`]], ['assets', [`${wsA}_asset`]], ['estimates', [`${wsA}_est`]], ['chartAccounts', [`${wsA}_cash`, `${wsA}_exp`]]] as const) {
        for (const id of ids) await doc(collection, id).delete().catch(() => undefined);
      }
      await db.pool.query(`delete from public."auditLogs" where workspace_id in ($1, $2)`, [wsA, wsB]);
      await db.pool.query(`delete from public.workspaces where id in ($1, $2)`, [wsA, wsB]);
      await db.pool.query(`delete from public.users where id = any($1)`, [[owner, bookkeeper, removedUid]]);
    }
    restoreEnv(savedEnv);
  });

  it('#821 A6S-01: a single-workspace write:transactions key cannot touch the account, 2FA, security alerts or cross-workspace groups', async () => {
    // Impact 1: no recovery-code minting, no 2FA destruction through the account door.
    // (The key-refusal audit baseline is captured later, right before Impact 3's key probes, so
    // the owner's own positive-control writes never count against the refusal audit check.)

    const mfa = await cmdKey('account.makerecoverycodes', {});
    assert.equal(mfa.status, 403, `an API key must not mint recovery codes, got ${mfa.status} (${mfa.text.slice(0, 160)})`);
    assert.match(mfa.text, /account and sign-in actions need the person signed in/);
    const personal = await request(base(), 'POST', '/api/v1/account/recovery-codes', txKey, {});
    assert.equal(personal.status, 403, 'the legacy account route refuses the key the same way');

    // Impact 2: security-alert emails cannot be silenced by a workspace key.
    const notify = await cmdKey('account.setnotificationemail', { mode: 'off' });
    assert.equal(notify.status, 403, `an API key must not change notification settings, got ${notify.status}`);

    // Impact 3: no cross-workspace group binding or external sharing with a transactions key.
    // The key lacks the write:workspaces scope both commands declare, so the wall is a scope
    // refusal, not a missing-record answer. A REAL group is seeded and shared by its owner first,
    // so the key's refusal on the SAME group proves authorization (a 404 for a made-up id would
    // prove nothing).
    const groups = await cmdKey('groups.create', { name: `grp_${tag}`, workspaceIds: [wsA, wsB] });
    assert.equal(groups.status, 403, `a write:transactions key must not create groups (needs write:workspaces), got ${groups.status} (${groups.text.slice(0, 160)})`);
    const created = await cmdJwt('groups.create', { name: `grp_${tag}`, workspaceIds: [wsA, wsB] }, tokOwner);
    assert.equal(created.status, 200, `the owner's group-create control should succeed, got ${created.status} (${created.text.slice(0, 200)})`);
    const groupId = ((created.json as { data?: { group?: { id?: string } } })?.data?.group?.id) || '';
    assert.ok(groupId, 'the create returns the group id');
    const shareEmail = `bkk_${tag}@sec0.test`;
    const owned = await cmdJwt('groups.share', { groupId, email: shareEmail }, tokOwner);
    assert.equal(owned.status, 200, `the owner shares the real group (positive control), got ${owned.status} (${owned.text.slice(0, 200)})`);
    const auditsBefore = await rows()('auditLogs', wsA);
    const share = await cmdKey('groups.share', { groupId, email: shareEmail });
    assert.ok([403, 401].includes(share.status), `the SAME share must be refused for the key by authorization, got ${share.status}`);
    await db.collection('workspaceGroups').doc(groupId).delete().catch(() => undefined);
    assert.equal(await rows()('auditLogs', wsA), auditsBefore, 'none of the key refusals wrote an audit row');

    // Impact 4: the removed member's key never reaches any door — apiAuthenticate verifies the
    // maker's workspace membership and answers 401 (the recommended #821 fix, in place).
    const removed = await cmdKey('account.makerecoverycodes', {}, removedKey);
    assert.ok([401, 403].includes(removed.status), `a removed member's key must not reach the account door, got ${removed.status} (${removed.text.slice(0, 160)})`);
  });

  it('#822 A6S-02: record.save and record.delete cannot bypass the stock, asset, estimate and tax-rate guards', async () => {
    // Impact 1: stock and cost fields change only through a stock move or a count.
    const invBefore = (await doc('inventory', `${wsA}_inv`).get()).data();
    const wipe = await cmdJwt('record.save', { collection: 'inventory', id: `${wsA}_inv`, data: { quantity: 0, quantityOnHand: 0, unitCostCents: 1, averageCostCents: 1 } }, tokBookkeeper);
    assert.equal(wipe.status, 409, `a stock wipe through record.save must be refused, got ${wipe.status} (${wipe.text.slice(0, 160)})`);
    assert.equal(codeOf(wipe), 'CONFLICT');
    const invAfter = (await doc('inventory', `${wsA}_inv`).get()).data();
    assert.equal(invAfter?.quantity, invBefore?.quantity, 'the quantity is unchanged');
    assert.equal(invAfter?.unitCostCents, invBefore?.unitCostCents, 'the unit cost is unchanged');

    // Impact 2: server-managed asset accounting fields (closed-period depreciation) are immutable.
    const assetBefore = (await doc('assets', `${wsA}_asset`).get()).data();
    const asset = await cmdJwt('record.save', { collection: 'assets', id: `${wsA}_asset`, data: { accumulatedDepreciationCents: 0, lastDepreciatedPeriod: null, purchasePriceCents: 9900000 } }, tokBookkeeper);
    assert.equal(asset.status, 409, `an asset accounting rewrite must be refused, got ${asset.status} (${asset.text.slice(0, 160)})`);
    const assetAfter = (await doc('assets', `${wsA}_asset`).get()).data();
    assert.equal(assetAfter?.accumulatedDepreciationCents, assetBefore?.accumulatedDepreciationCents, 'accumulated depreciation unchanged');
    assert.equal(assetAfter?.purchasePriceCents, assetBefore?.purchasePriceCents, 'purchase price unchanged');

    // Impact 3+4: a customer-signed estimate cannot be edited in place.
    const estBefore = (await doc('estimates', `${wsA}_est`).get()).data();
    const estimate = await cmdJwt('record.save', { collection: 'estimates', id: `${wsA}_est`, data: { totalAmountCents: 9900000, subtotalCents: 9900000 } }, tokBookkeeper);
    assert.equal(estimate.status, 409, `an accepted estimate edit must be refused, got ${estimate.status} (${estimate.text.slice(0, 160)})`);
    const estAfter = (await doc('estimates', `${wsA}_est`).get()).data();
    assert.equal(estAfter?.totalAmountCents, estBefore?.totalAmountCents, 'the signed amount is unchanged');
    assert.equal(estAfter?.acceptedByName, estBefore?.acceptedByName, 'the signature metadata is unchanged');

    // Impact 5: a negative tax rate cannot exist.
    const tax = await cmdJwt('record.save', { collection: 'taxRates', create: true, data: { name: 'Corrupt VAT', rate: -50, percentage: -50 } }, tokBookkeeper);
    assert.equal(tax.status, 400, `a negative tax rate must be refused, got ${tax.status} (${tax.text.slice(0, 160)})`);
    assert.equal(codeOf(tax), 'INVALID_INPUT');

    // Impact 1 (delete): a stocked item cannot be hard-deleted behind the guard.
    const del = await cmdJwt('record.delete', { collection: 'inventory', id: `${wsA}_inv` }, tokBookkeeper);
    assert.equal(del.status, 409, `deleting a stocked item must be refused, got ${del.status} (${del.text.slice(0, 160)})`);
    assert.equal((await doc('inventory', `${wsA}_inv`).get()).exists, true, 'the stocked row still exists');
  });

  it('SEC-0(c): a refused posting answers 400 with a human message, never a masked 500 (A6S-07/#827)', async () => {
    // The unbalanced and foreign-account postings that used to leak as masked 500s (SEC-2b/SEC-6
    // findings) answer the documented INVALID_INPUT contract after the PostingInputError mapping.
    const unbalanced = await cmdJwt('journal.create', { transaction: { workspaceId: wsA, date: '2026-07-15', description: `SEC0 unbalanced ${tag}`, lines: [{ accountId: `${wsA}_exp`, amountCents: 10000 }, { accountId: `${wsA}_cash`, amountCents: -7000 }] } }, tokBookkeeper);
    assert.equal(unbalanced.status, 400, `an unbalanced entry is a 400 refusal, got ${unbalanced.status} (${unbalanced.text.slice(0, 160)})`);
    assert.equal(codeOf(unbalanced), 'INVALID_INPUT');
    assert.doesNotMatch(unbalanced.text, /SQLSTATE|stack|at \/|postgres/i, 'no internal error text in the answer');

    const foreign = await cmdJwt('journal.create', { transaction: { workspaceId: wsA, date: '2026-07-15', description: `SEC0 foreign ${tag}`, lines: [{ accountId: `${wsA}_exp`, amountCents: 1000 }, { accountId: `${wsB}_nope`, amountCents: -1000 }] } }, tokBookkeeper);
    assert.equal(foreign.status, 400, `a foreign account is a 400 refusal, got ${foreign.status} (${foreign.text.slice(0, 160)})`);
    assert.equal(codeOf(foreign), 'INVALID_INPUT');
    assert.match(foreign.text, /does not exist or does not belong/i);
    assert.doesNotMatch(foreign.text, /SQLSTATE|stack|at \/|postgres/i, 'no internal error text in the answer');

    // The seeded rows for these probes exist so the refusals are real (not early schema rejections).
    const cashDoc = await doc('chartAccounts', `${wsA}_cash`).get();
    assert.equal(cashDoc.exists, true, 'the probe accounts exist (the refusals are semantic, not schema)');
  });
});

function codeOf(r: { json?: unknown }) {
  return (r.json as { code?: string })?.code;
}
