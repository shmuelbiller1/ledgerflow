/**
 * #1470 D06: a connection sync can be previewed as a mapping run that writes nothing.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { restoreEnv, saveEnv, setTestEnv } from './helpers/secHarness';
import { fakeRequest, runnerDependencies } from './helpers/commandTestUtils';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

describe('D06 mapping-only sync preview on PostgreSQL', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_d06_${tag}`;
  const owner = crypto.randomUUID();
  const connectionId = `intconn_d06_${tag}`;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Awaited<ReturnType<(typeof import('../server/db/firestore'))['getDb']>>;
  let unregister: (() => void) | undefined;
  let asked = 0;
  const scan = `data:application/pdf;base64,${'A'.repeat(200_000)}`;

  const item = (externalId: string, externalVersion: string, commandName = 'customer.create', input: Record<string, unknown> = { name: externalId }) => ({
    entityType: 'customer' as const, externalId, externalVersion, commandName, input,
  });

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('sectiond06');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({
      id: ws, uid: owner, name: 'D06 Books', currency: 'USD', members: [owner], roles: { [owner]: 'owner' }, rolloutControls: { review: { enabled: true }, ingestion: { enabled: true }, jobs: { enabled: true }, externalClient: { enabled: true }, bulkApproval: { enabled: true } },
    });
    const { upsertIntegrationConnection } = await import('../server/integrations/connectionVault');
    await upsertIntegrationConnection(db, {
      connectionId, workspaceId: ws, actorUid: owner, provider: 'shopify', displayName: 'Preview Shop',
      credentials: { accessToken: 'preview-token', expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
    });
    const { externalEntityLinkDocId } = await import('../server/integrations/externalLinks');
    const baseKey = { workspaceId: ws, provider: 'shopify' as const, connectionId, entityType: 'customer' as const };
    const now = new Date().toISOString();
    for (const [externalId, internalId, externalVersion, contentHash] of [
      ['ext_same', 'cust_same', 'v1', 'hash_same'],
      ['ext_upd', 'cust_upd', 'v1', 'hash_old'],
      ['ext_nomap', 'cust_nomap', 'v1', 'hash_nomap_old'],
    ] as const) {
      await db.collection('externalEntityLinks').doc(externalEntityLinkDocId({ ...baseKey, externalId })).set({
        id: externalEntityLinkDocId({ ...baseKey, externalId }), ...baseKey, externalId,
        internalId, externalVersion, contentHash, syncedAt: now, createdAt: now, updatedAt: now,
      });
    }
    await db.collection('syncExceptions').doc(`synexc_ignored_${tag}`).set({
      id: `synexc_ignored_${tag}`, workspaceId: ws, connectionId, provider: 'shopify', entityType: 'customer',
      externalId: 'ext_ignored', status: 'ignored', reasonCode: 'VALIDATION_REFUSED', message: 'closed by person',
      createdAt: now, updatedAt: now, lastSeenAt: now, occurrences: 1,
    });
    const { registerIntegrationSyncAdapter } = await import('../server/integrations/syncEngine');
    unregister = registerIntegrationSyncAdapter('shopify', {
      async pullPage({ cursor }) {
        asked += 1;
        if (cursor === 'page_2') {
          return { records: [item('ext_page2', 'v1')], nextCursor: 'page_3', hasMore: true };
        }
        return {
          records: [
            item('ext_new', 'v1', 'customer.create', { name: 'ext_new', files: [{ name: 'scan.pdf', fileUrl: scan }] }),
            item('ext_same', 'v1'),
            { ...item('ext_refused', 'v1'), refusal: { reasonCode: 'CURRENCY_MISMATCH' as const, message: 'Needs a rate' } },
            { ...item('ext_ignored', 'v1'), refusal: { reasonCode: 'VALIDATION_REFUSED' as const, message: 'Would be refused' } },
            item('ext_nomap', 'v2'),
            {
              ...item('ext_upd', 'v2'),
              commandName: 'customer.create', onExistingLink: () => ({ commandName: 'customer.update', input: { id: 'cust_upd', name: 'Updated Co' } }),
            },
          ],
          nextCursor: 'page_2', hasMore: true,
        };
      },
    });
  });

  after(async () => {
    unregister?.();
    if (db) {
      for (const table of ['externalEntityLinks', 'syncExceptions', 'integrationSyncRuns', 'integrationConnections', 'auditLogs', 'idempotencyKeys']) {
        await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [ws]).catch(() => {});
      }
      await db.pool.query('delete from public.workspaces where id = $1', [ws]);
    }
    restoreEnv(savedEnv);
  });

  test('preview classifies records and writes no links, exceptions, runs or cursor, whether called directly or through integration.sync dryRun', async () => {
    const { previewIntegrationConnectionSync } = await import('../server/integrations/syncEngine');
    const { fingerprintIngestInput } = await import('../server/integrations/commandIngestion');
    const preview = await previewIntegrationConnectionSync(db, { workspaceId: ws, connectionId, maxPages: 2 });
    assert.equal(preview.kind, 'preview');
    if (preview.kind !== 'preview') return;
    assert.equal(preview.cursor, null);
    assert.equal(preview.nextCursor, 'page_3', 'the preview reports the next cursor without saving it');
    assert.equal(preview.hasMore, true);
    assert.equal(preview.pages, 2, 'the preview followed the adapter to its page limit');
    const byId = new Map(preview.records.map(record => [record.externalId, record]));
    assert.equal(byId.get('ext_page2')?.action, 'import');
    assert.equal(byId.get('ext_new')?.action, 'import');
    assert.deepEqual(byId.get('ext_new')?.input, { name: 'ext_new', files: [{ name: 'scan.pdf', fileUrl: `[text of ${scan.length} characters]` }] }, 'a whole file is named, not returned');
    assert.equal(byId.get('ext_new')?.contentHash, fingerprintIngestInput({ name: 'ext_new', files: [{ name: 'scan.pdf', fileUrl: scan }] }), 'the fingerprint is the one a live sync takes');
    assert.equal(byId.get('ext_same')?.action, 'skip_unchanged');
    assert.equal(byId.get('ext_same')?.existingInternalId, 'cust_same');
    assert.equal(byId.get('ext_upd')?.action, 'update');
    assert.equal(byId.get('ext_upd')?.commandName, 'customer.update');
    assert.deepEqual(byId.get('ext_upd')?.input, { id: 'cust_upd', name: 'Updated Co' });
    assert.equal(byId.get('ext_refused')?.action, 'quarantine');
    assert.equal(byId.get('ext_refused')?.reasonCode, 'CURRENCY_MISMATCH');
    assert.equal(byId.get('ext_ignored')?.action, 'skip_closed', 'an ignored exception wins over an adapter refusal');
    assert.equal(byId.get('ext_nomap')?.action, 'quarantine');
    assert.equal(byId.get('ext_nomap')?.reasonCode, 'VALIDATION_REFUSED');
    assert.match(byId.get('ext_nomap')?.message || '', /no update strategy/);
    assert.equal(preview.summary.import, 2, 'one record on each preview page');
    assert.equal(preview.summary.update, 1);
    assert.equal(preview.summary.skipUnchanged, 1);
    assert.equal(preview.summary.skipClosed, 1);
    assert.equal(preview.summary.quarantine, 2, 'an adapter refusal and a changed link with no update mapping');

    const newLinks = await db.collection('externalEntityLinks').where('workspaceId', '==', ws).where('externalId', '==', 'ext_new').get();
    assert.equal(newLinks.size, 0, 'the preview created no external link');
    const runs = await db.collection('integrationSyncRuns').where('workspaceId', '==', ws).get();
    assert.equal(runs.size, 0, 'the preview started no live sync run');
    const exceptions = await db.collection('syncExceptions').where('workspaceId', '==', ws).where('externalId', '==', 'ext_refused').get();
    assert.equal(exceptions.size, 0, 'the preview created no exception');
    const connection = (await db.collection('integrationConnections').doc(connectionId).get()).data() as { syncCursor?: string | null };
    assert.ok(!connection.syncCursor, 'the stored cursor did not move');

    const { integrationSyncCommand } = await import('../server/commands/integrations');
    const { runRegisteredCommand } = await import('../server/utils/commandExecutor');
    const input = { connectionId, dryRun: true };
    const result = await runRegisteredCommand(fakeRequest({ uid: owner, email_verified: true } as never, input), {
      definition: integrationSyncCommand, workspaceId: ws, input,
    }, runnerDependencies(db as never));
    assert.equal(result.ok, true, JSON.stringify(result));
    if (!result.ok) return;
    const data = result.data as { triggered: boolean; preview?: { kind: string; summary: { import: number } } };
    assert.equal(data.triggered, false);
    assert.equal(data.preview?.kind, 'preview');
    assert.ok((data.preview?.summary.import || 0) >= 1);
    assert.equal((await db.collection('integrationSyncRuns').where('workspaceId', '==', ws).get()).size, 0, 'dryRun started no live sync run');
  });

  test('the same preview asked again answers from what is kept: the outside service is called once', async () => {
    const { integrationSyncCommand } = await import('../server/commands/integrations');
    const { runRegisteredCommand } = await import('../server/utils/commandExecutor');
    const input = { connectionId, dryRun: true };
    const run = () => {
      const req = fakeRequest({ uid: owner, email_verified: true } as never, input);
      req.headers['idempotency-key'] = `preview-${tag}`;
      return runRegisteredCommand(req, { definition: integrationSyncCommand, workspaceId: ws, input }, runnerDependencies(db as never));
    };
    asked = 0;
    const first = await run();
    const pages = asked;
    assert.ok(first.ok && pages > 0, JSON.stringify(first));
    const again = await run();
    assert.ok(again.ok, JSON.stringify(again));
    assert.equal(asked, pages, 'the second answer asked nobody');
    assert.deepEqual(again.data, first.data);
    const { rows } = await db.pool.query('select max(length(data::text))::int as size from public."idempotencyKeys" where workspace_id = $1', [ws]);
    assert.ok(rows[0].size > 0 && rows[0].size < 20_000, `no file is kept with the answer (${rows[0].size})`);
  });
});
