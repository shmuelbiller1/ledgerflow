/**
 * INT-1 pilot: Gmail through Composio. Composio's API is replaced by a fake `fetch`; the books are the real database.
 *
 * - Only read-only Gmail tools can run; a send/delete tool is refused before any request.
 * - Connecting keeps a pending connection; checking it records "connected" only for this workspace's sign-in.
 * - A sync keeps a PDF attachment as a Vault document (tags inbox+gmail, the owner's, this workspace's) and leaves
 *   a signature logo and a web page in the mailbox; a second sync keeps nothing twice.
 * - Disconnecting removes the sign-in at Composio and keeps the documents.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Firestore } from '../server/db/pgFirestore';
import {
  downloadComposioFile,
  executeComposioReadTool,
  setComposioFetchForTests,
} from '../server/integrations/composioClient';
import {
  createGmailComposioSyncAdapter,
  disconnectGmail,
  gmailAttachmentsOf,
  keptTypeOf,
  refreshGmailConnect,
  startGmailConnect,
} from '../server/integrations/gmailComposioService';
import { registerIntegrationSyncAdapter, runIntegrationConnectionSync } from '../server/integrations/syncEngine';

const url = process.env.LF_TEST_DATABASE_URL;

type Call = { url: string; method: string; body: Record<string, unknown> | null };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n'), Buffer.alloc(20_000, 0x20), Buffer.from('\n%%EOF\n')]);
const LOGO = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(800, 1)]);

describe('Composio client guards', () => {
  before(() => {
    process.env.COMPOSIO_API_KEY = 'test-composio-key';
  });
  after(() => setComposioFetchForTests(null));

  it('refuses any tool outside the read-only list without calling Composio', async () => {
    let calls = 0;
    setComposioFetchForTests(async () => {
      calls++;
      return json({});
    });
    for (const slug of ['GMAIL_SEND_EMAIL', 'GMAIL_DELETE_MESSAGE', 'GMAIL_MOVE_TO_TRASH']) {
      await assert.rejects(
        executeComposioReadTool(slug, { connectedAccountId: 'ca_1', userId: 'lf_ws', arguments: {} }),
        (err: { code?: string }) => err.code === 'TOOL_NOT_ALLOWED',
      );
    }
    assert.equal(calls, 0);
  });

  it('downloads only from public https addresses, and stops at the size cap', async () => {
    setComposioFetchForTests(async () => new Response(Buffer.alloc(5000, 7)));
    for (const bad of ['http://files.example/x.pdf', 'https://127.0.0.1/x.pdf', 'https://localhost/x.pdf', 'https://[::1]/x.pdf', 'https://metadata.internal/x']) {
      await assert.rejects(downloadComposioFile(bad, 10_000), (err: { code?: string }) => err.code === 'COMPOSIO_TOOL_FAILED', bad);
    }
    assert.equal((await downloadComposioFile('https://files.example/x.pdf', 10_000)).length, 5000);
    await assert.rejects(downloadComposioFile('https://files.example/x.pdf', 4000), (err: { code?: string }) => err.code === 'FILE_TOO_LARGE');
  });

  it('a refused Composio key is a server setting, an ended sign-in asks to reconnect', async () => {
    setComposioFetchForTests(async () => json({ error: { message: 'bad key' } }, 401));
    await assert.rejects(
      executeComposioReadTool('GMAIL_FETCH_EMAILS', { connectedAccountId: 'ca_1', userId: 'lf_ws', arguments: {} }),
      (err: { code?: string; status?: number }) => err.code === 'INTEGRATION_NOT_CONFIGURED' && err.status === 503,
    );
    setComposioFetchForTests(async () => json({ error: { message: 'not active', slug: 'TOOL_AUTH_BadConnectedAccountState', status: 422 } }, 422));
    await assert.rejects(
      executeComposioReadTool('GMAIL_FETCH_EMAILS', { connectedAccountId: 'ca_1', userId: 'lf_ws', arguments: {} }),
      (err: { code?: string }) => err.code === 'reauth_required',
    );
  });
});

describe('Gmail attachments: which are kept', () => {
  it('reads Composio\'s attachment list and falls back to Gmail\'s message parts', () => {
    assert.deepEqual(
      gmailAttachmentsOf({ attachmentList: [{ attachmentId: 'A1', filename: 'r.pdf', mimeType: 'application/pdf', partId: '1' }] }),
      [{ attachmentId: 'A1', fileName: 'r.pdf', mimeType: 'application/pdf', partId: '1', sizeBytes: null }],
    );
    const fromParts = gmailAttachmentsOf({
      payload: { parts: [{ partId: '0', mimeType: 'text/plain', body: {} }, { partId: '1', filename: 'inv.png', mimeType: 'image/png', body: { attachmentId: 'B1', size: 40000 } }] },
    });
    assert.deepEqual(fromParts, [{ attachmentId: 'B1', fileName: 'inv.png', mimeType: 'image/png', partId: '1', sizeBytes: 40000 }]);
  });

  it('keeps receipts and statements, never pages, scripts or archives', () => {
    assert.equal(keptTypeOf({ fileName: 'r.pdf', mimeType: 'application/pdf' }), 'application/pdf');
    assert.equal(keptTypeOf({ fileName: 'scan.JPG', mimeType: 'application/octet-stream' }), 'image/jpeg');
    assert.equal(keptTypeOf({ fileName: 'stmt.csv', mimeType: '' }), 'text/csv');
    assert.equal(keptTypeOf({ fileName: 'page.html', mimeType: 'text/html' }), null);
    assert.equal(keptTypeOf({ fileName: 'logo.svg', mimeType: 'image/svg+xml' }), null);
    assert.equal(keptTypeOf({ fileName: 'x.pdf', mimeType: 'text/html' }), null, 'a page named .pdf is still a page');
    assert.equal(keptTypeOf({ fileName: 'files.zip', mimeType: 'application/zip' }), null);
  });
});

describe('Gmail through Composio, on the real database', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_gmail_${tag}`;
  const other = `ws_gmail_other_${tag}`;
  const OWNER = `owner_${tag}`;
  let db: Firestore;
  let calls: Call[] = [];
  let accountUserId = `lf_${ws}`;
  let accountStatus = 'ACTIVE';
  let unregister: () => void = () => undefined;

  const fake = async (input: string, init?: RequestInit): Promise<Response> => {
    const method = String(init?.method ?? 'GET');
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ url: input, method, body });
    if (input.endsWith('/connected_accounts/link')) {
      return json({ redirect_url: 'https://connect.composio.dev/link/lk_test', connected_account_id: 'ca_test_1', expires_at: '2026-12-08T18:00:00Z' });
    }
    if (input.includes('/connected_accounts/ca_test_1') && method === 'GET') {
      return json({ id: 'ca_test_1', status: accountStatus, user_id: accountUserId, toolkit: { slug: 'gmail' }, auth_config: { id: 'ac_test' } });
    }
    if (input.includes('/connected_accounts/ca_test_1') && method === 'DELETE') return json({ success: true });
    if (input.endsWith('/tools/execute/GMAIL_FETCH_EMAILS')) {
      return json({
        successful: true,
        data: {
          messages: [{
            messageId: 'm1',
            messageTimestamp: '2026-12-01T10:00:00Z',
            subject: 'Your receipt',
            attachmentList: [
              { attachmentId: 'att-pdf', filename: 'receipt-1042.pdf', mimeType: 'application/pdf', partId: '1' },
              { attachmentId: 'att-logo', filename: 'logo.png', mimeType: 'image/png', partId: '2' },
              { attachmentId: 'att-page', filename: 'view-online.html', mimeType: 'text/html', partId: '3' },
            ],
          }],
        },
      });
    }
    if (input.endsWith('/tools/execute/GMAIL_GET_ATTACHMENT')) {
      const args = (body?.arguments ?? {}) as { attachment_id?: string };
      return json({ successful: true, data: { file: { name: 'x', s3url: `https://files.example/${args.attachment_id}` } } });
    }
    if (input === 'https://files.example/att-pdf') return new Response(PDF);
    if (input === 'https://files.example/att-logo') return new Response(LOGO);
    return json({ error: { message: `unexpected ${method} ${input}` } }, 500);
  };

  before(async () => {
    process.env.DATABASE_URL = url;
    process.env.COMPOSIO_API_KEY = 'test-composio-key';
    process.env.COMPOSIO_GMAIL_AUTH_CONFIG_ID = 'ac_test';
    const { getDb } = await import('../server/db/firestore');
    db = getDb() as unknown as Firestore;
    for (const id of [ws, other]) {
      await db.collection('workspaces').doc(id).set({ id, uid: OWNER, name: 'Gmail books', currency: 'USD', timezone: 'UTC', members: [OWNER], roles: { [OWNER]: 'owner' } });
    }
    setComposioFetchForTests(fake);
    unregister = registerIntegrationSyncAdapter('gmail', createGmailComposioSyncAdapter({ now: () => new Date('2026-12-08T12:00:00Z') }));
  });

  after(async () => {
    unregister();
    setComposioFetchForTests(null);
    for (const id of [ws, other]) {
      for (const table of ['documents', 'externalEntityLinks', 'syncExceptions', 'integrationSyncRuns', 'integrationConnections', 'integrationInboxEvents', 'idempotencyKeys', 'auditLogs', 'outboxEvents']) {
        await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [id]).catch(() => undefined);
      }
      await db.pool.query('delete from public.workspaces where id = $1', [id]);
    }
  });

  let connectionId = '';

  it('connecting gives a sign-in link and keeps a pending connection for this workspace', async () => {
    const started = await startGmailConnect(db as never, { workspaceId: ws, actorUid: OWNER, callbackUrl: 'https://app.example/api-hub?gmail=return' });
    connectionId = started.connection.id;
    assert.equal(started.connectUrl, 'https://connect.composio.dev/link/lk_test');
    assert.equal(started.connection.provider, 'gmail');
    assert.equal(started.connection.status, 'pending_auth');
    const link = calls.find(c => c.url.endsWith('/connected_accounts/link'));
    assert.deepEqual(link?.body, { auth_config_id: 'ac_test', user_id: `lf_${ws}`, callback_url: 'https://app.example/api-hub?gmail=return' });
    await assert.rejects(
      startGmailConnect(db as never, { workspaceId: ws, actorUid: OWNER, callbackUrl: 'http://evil.example/' }),
      (err: { code?: string }) => err.code === 'INVALID_INPUT',
    );
  });

  it('a sign-in that belongs to another workspace is refused', async () => {
    accountUserId = `lf_${other}`;
    await assert.rejects(
      refreshGmailConnect(db as never, { workspaceId: ws, connectionId, actorUid: OWNER }),
      (err: { code?: string }) => err.code === 'CONNECTION_MISMATCH',
    );
    accountUserId = `lf_${ws}`;
  });

  it('checking after the sign-in records the connection as connected', async () => {
    accountStatus = 'INITIATED';
    assert.equal((await refreshGmailConnect(db as never, { workspaceId: ws, connectionId, actorUid: OWNER })).connection.status, 'pending_auth');
    accountStatus = 'ACTIVE';
    assert.equal((await refreshGmailConnect(db as never, { workspaceId: ws, connectionId, actorUid: OWNER })).connection.status, 'connected');
  });

  it('a sync keeps the PDF as a Vault document and leaves the logo and the web page in the mailbox', async () => {
    calls = [];
    const outcome = await runIntegrationConnectionSync(db as never, { workspaceId: ws, connectionId, runnerDependencies: { checkCapacity: async () => {} } });
    assert.equal(outcome.kind, 'completed');
    assert.equal(outcome.kind === 'completed' && outcome.run.status, 'succeeded');
    assert.equal(outcome.kind === 'completed' && outcome.run.importedCount, 1);

    const search = calls.find(c => c.url.endsWith('GMAIL_FETCH_EMAILS'));
    const args = search?.body?.arguments as { query?: string; max_results?: number };
    assert.match(String(args.query), /^has:attachment -in:sent -in:drafts after:\d+$/);
    assert.equal(Number(String(args.query).split('after:')[1]), Math.floor(Date.parse('2026-12-08T12:00:00Z') / 1000) - 30 * 86_400, 'the first pass reads the last 30 days');
    assert.equal(calls.filter(c => c.url.endsWith('GMAIL_GET_ATTACHMENT')).length, 2, 'the web page is never even fetched');
    assert.ok(calls.every(c => !/SEND|DELETE_MESSAGE|TRASH/.test(c.url)));

    const { rows } = await db.pool.query<{ data: Record<string, unknown> }>(`select data from public.documents where workspace_id = $1`, [ws]);
    assert.equal(rows.length, 1);
    const doc = rows[0].data;
    assert.equal(doc.name, 'receipt-1042.pdf');
    assert.equal(doc.mimeType, 'application/pdf');
    assert.equal(doc.source, 'gmail');
    assert.deepEqual(doc.tags, ['inbox', 'gmail']);
    assert.equal(doc.uid, OWNER);
    assert.equal(doc.sizeBytes, PDF.length);
    assert.equal(Buffer.from(String(doc.fileUrl).split(',')[1], 'base64').equals(PDF), true, 'the bytes kept are the attachment\'s');

    const conn = (await db.collection('integrationConnections').doc(connectionId).get()).data() as { syncCursor?: string };
    assert.equal(JSON.parse(String(conn.syncCursor)).after, Math.floor(Date.parse('2026-12-01T10:00:00Z') / 1000) - 60, 'the next pass starts at the newest mail seen');
  });

  it('a second sync keeps nothing twice', async () => {
    await db.collection('integrationConnections').doc(connectionId).update({ syncCursor: null });
    const outcome = await runIntegrationConnectionSync(db as never, { workspaceId: ws, connectionId, runnerDependencies: { checkCapacity: async () => {} } });
    assert.equal(outcome.kind === 'completed' && outcome.run.importedCount, 0);
    assert.equal(outcome.kind === 'completed' && outcome.run.skippedCount, 1);
    const { rows } = await db.pool.query(`select 1 from public.documents where workspace_id = $1`, [ws]);
    assert.equal(rows.length, 1);
  });

  it('disconnecting removes the sign-in at Composio and keeps the documents', async () => {
    calls = [];
    const { connection } = await disconnectGmail(db as never, { workspaceId: ws, connectionId, actorUid: OWNER });
    assert.equal(connection.status, 'disconnected');
    assert.ok(calls.some(c => c.method === 'DELETE' && c.url.endsWith('/connected_accounts/ca_test_1')));
    const { rows } = await db.pool.query(`select 1 from public.documents where workspace_id = $1`, [ws]);
    assert.equal(rows.length, 1);
  });

  it('another workspace cannot check or disconnect this connection', async () => {
    await assert.rejects(refreshGmailConnect(db as never, { workspaceId: other, connectionId, actorUid: OWNER }), (err: { code?: string }) => err.code === 'NOT_FOUND');
    await assert.rejects(disconnectGmail(db as never, { workspaceId: other, connectionId, actorUid: OWNER }), (err: { code?: string }) => err.code === 'NOT_FOUND');
  });
});
