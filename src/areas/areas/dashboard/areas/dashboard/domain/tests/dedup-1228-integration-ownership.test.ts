/**
 * #1228 (4/4): the integration commands share one ownership check (`inThisWorkspace`), while every handler
 * still re-reads its record inside the transaction. A preview that was right a moment ago does not let a
 * record that has since moved to another workspace, or been disconnected, through.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  inThisWorkspace,
  integrationDismissExceptionCommand,
  integrationSyncCommand,
} from '../server/commands/integrations';
import type { CommandContext } from '../server/commands/types';
import type { Firestore } from '../server/db/firestore';
import { upsertIntegrationConnection } from '../server/integrations/connectionVault';
import { CommandRefusal, runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

class IntegrationTestDb extends MemoryDb {
  async tables(): Promise<Set<string>> {
    return new Set(['integrationConnections', 'externalEntityLinks', 'integrationSyncRuns', 'syncExceptions', 'integrationInboxEvents']);
  }
}

async function setup() {
  const db = new IntegrationTestDb();
  seedWorkspace(db, workspaceId, { members: [owner.uid], roles: { [owner.uid]: 'owner' } });
  const conn = await upsertIntegrationConnection(db as unknown as Firestore, {
    workspaceId, actorUid: owner.uid, provider: 'shopify', displayName: 'Shop', credentials: { accessToken: 'shpat_x' },
  });
  const deps = { getDb: () => db as unknown as Firestore, checkCapacity: async () => {} };
  const sync = () => runRegisteredCommand(
    fakeRequest(owner, { connectionId: conn.id }),
    { definition: integrationSyncCommand, workspaceId, input: { connectionId: conn.id } },
    deps,
  );
  const previewCtx = { db, workspaceId, user: owner } as unknown as Omit<CommandContext, 'prepared' | 'afterCommit'>;
  return { db, conn, deps, sync, previewCtx };
}

describe('#1228 (4/4) integration ownership', () => {
  test('inThisWorkspace returns the record only when it belongs to the workspace', () => {
    const record = { workspaceId: 'a', id: 'x' };
    assert.equal(inThisWorkspace(record, 'a', 'gone'), record);
    for (const [r, ws] of [[record, 'b'], [undefined, 'a']] as const) {
      assert.throws(() => inThisWorkspace(r, ws, 'gone'), (e: unknown) =>
        e instanceof CommandRefusal && e.status === 404 && e.code === 'NOT_FOUND' && e.message === 'gone');
    }
  });

  test('a connection belonging to another workspace is refused as not found', async () => {
    const f = await setup();
    await f.db.collection('integrationConnections').doc(f.conn.id).update({ workspaceId: 'ws-other' });
    const res = await f.sync();
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 404);
  });

  test('a preview made before the connection moved does not carry the sync through', async () => {
    const f = await setup();
    const preview = await integrationSyncCommand.preview(f.previewCtx, { connectionId: f.conn.id });
    assert.match(preview.title, /Shop/);
    await f.db.collection('integrationConnections').doc(f.conn.id).update({ workspaceId: 'ws-other' });
    const res = await f.sync();
    assert.equal(res.ok, false, 'the handler re-reads the record in its transaction');
    if (!res.ok) assert.equal(res.status, 404);
  });

  test('a connection disconnected after its preview is refused with CONNECTION_DISCONNECTED', async () => {
    const f = await setup();
    await integrationSyncCommand.preview(f.previewCtx, { connectionId: f.conn.id });
    await f.db.collection('integrationConnections').doc(f.conn.id).update({ status: 'disconnected' });
    const res = await f.sync();
    assert.equal(res.ok, false);
    if (!res.ok) { assert.equal(res.status, 409); assert.equal(res.code, 'CONNECTION_DISCONNECTED'); }
  });

  test('a sync exception of another workspace cannot be dismissed and stays open', async () => {
    const f = await setup();
    await f.db.collection('syncExceptions').doc('syncexc_other').set({
      id: 'syncexc_other', workspaceId: 'ws-other', connectionId: f.conn.id, provider: 'shopify', entityType: 'invoice',
      externalId: 'ord_1', reasonCode: 'UNMAPPED_ACCOUNT', message: 'x', sanitizedPayload: {}, status: 'open', occurrences: 1,
      firstSeenAt: '2026-12-01T00:00:00.000Z', lastSeenAt: '2026-12-01T00:00:00.000Z', resolvedAt: null, resolvedBy: null, resolutionNote: null,
    });
    const res = await runRegisteredCommand(
      fakeRequest(owner, { id: 'syncexc_other' }),
      { definition: integrationDismissExceptionCommand, workspaceId, input: { id: 'syncexc_other' } },
      f.deps,
    );
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 404);
    assert.equal((await f.db.collection('syncExceptions').doc('syncexc_other').get()).data()?.status, 'open');
  });
});
