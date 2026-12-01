import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import express from 'express';
import { collectRuntimeRoutes, enumerateRoutes } from './helpers/authzRuntimeRoutes';
import { AUTHZ_POLICIES, collectAuthzInventory, discoverSql, discoverTypeScript, type Surface } from './helpers/authzInventory';

const inventoryPath = 'docs/security/authz-inventory.json';

test('SEC-1: discovered entry points and command authorization metadata match the reviewed inventory snapshot', () => {
  const inventory = JSON.parse(fs.readFileSync(inventoryPath, 'utf8')) as {
    schemaVersion: number; sourceRevision: string; policies: typeof AUTHZ_POLICIES; entries: Surface[];
  };
  assert.equal(inventory.schemaVersion, 1);
  assert.match(inventory.sourceRevision, /^[a-f0-9]{40}$/);
  assert.deepEqual(inventory.policies, AUTHZ_POLICIES, 'Policy semantics changed; review the inventory documentation');
  const actual = collectAuthzInventory();
  const recorded = new Map(inventory.entries.map(entry => [entry.id, entry]));
  assert.equal(recorded.size, inventory.entries.length, 'Duplicate inventory IDs');
  const current = new Map(actual.map(entry => [entry.id, entry]));
  const added = actual.filter(entry => !recorded.has(entry.id)).map(entry => entry.id);
  const removed = inventory.entries.filter(entry => !current.has(entry.id)).map(entry => entry.id);
  assert.deepEqual(added, [], 'Uninventoried surface: review and regenerate docs/security/authz-inventory.json');
  assert.deepEqual(removed, [], 'Stale surface: review removals before regenerating the inventory');
  for (const entry of actual) {
    assert.ok(Object.hasOwn(AUTHZ_POLICIES, entry.policy), `Missing policy: ${entry.id}`);
    assert.deepEqual(recorded.get(entry.id), entry, `Surface or policy metadata drift: ${entry.id}`);
  }
  // Floors detect broken discovery, not an authorization guarantee.
  assert.ok(actual.filter(entry => entry.kind === 'express-route').length > 200);
  assert.ok(actual.filter(entry => entry.kind === 'command').length > 100);
  assert.ok(actual.some(entry => entry.kind === 'browser-rpc-call'));
  assert.ok(actual.some(entry => entry.kind === 'scheduled-job'));
  assert.ok(actual.some(entry => entry.source.endsWith('sandboxRoutes.ts') && entry.operation.includes('accept')));
});

test('route discovery includes chains, computed verbs, nested handlers, aliases and unresolved loop paths', () => {
  const source = `
    import express from 'express';
    const api = express.Router();
    api.post('/invoices/:id', requireRole(['owner']), async req => {
      await executeCommand(req); await assertWorkspaceAccess(req.body.workspaceId);
    });
    app.use('/api', authenticate, api).get('/status', status);
    api.route('/documents/:id').get(read).patch(write);
    for (const path of paths) api[verb](path, handler);
    api.get(\`/reports/\${kind}\`, reader);
    // api.delete('/comment-is-not-a-route', bad);
    const text = "api.post('/string-is-not-a-route', bad)";
    db.get('not a router');
  `;
  const entries = discoverTypeScript('src/server/routes/example.ts', source);
  const routes = entries.filter(entry => entry.kind === 'express-route');
  assert.equal(routes.length, 7);
  assert.ok(routes.some(entry => entry.details.method === 'PATCH'));
  assert.ok(routes.some(entry => entry.details.method === 'VERB' && entry.details.pathResolution === 'expression-needs-expansion'));
  assert.ok(routes.some(entry => entry.details.pathExpression === '`/reports/${kind}`'));
  assert.ok(routes.some(entry => (entry.details.guardCallCandidates as string[]).includes('assertWorkspaceAccess')));
  assert.equal(entries.filter(entry => entry.kind === 'express-mount').length, 1);
  assert.ok(!entries.some(entry => /not-a-route|not a router/.test(entry.operation)));
});

test('a new route, changed handler, or changed role guard alters the snapshot; comments are not routes', () => {
  const scan = (body: string) => discoverTypeScript('src/server/routes/test.ts', body);
  const before = scan("router.post('/pay', requireRole(['owner']), pay);");
  assert.notDeepEqual(scan("router.post('/pay', requireRole(['viewer']), pay);"), before);
  assert.notDeepEqual(scan("router.post('/pay', requireRole(['owner']), unsafePay);"), before);
  assert.equal(scan("// router.delete('/pay', pay);").length, 0);
  assert.equal(scan("router.post('/pay', pay); router.post('/refund', refund);").length, 2);
});

test('SQL inventory distinguishes invoker and definer history without claiming deployed privileges', () => {
  const entries = discoverSql('supabase/migrations/fixture.sql', `
    create or replace function public.lf_set() returns void language plpgsql security definer as $fn$
    begin perform 'harmless'; end; $fn$;
    create function public.lf_read() returns int language sql as $$select 1$$;
  `);
  assert.deepEqual(entries.map(entry => [entry.operation, entry.details.securityDefiner]), [['public.lf_set', true], ['public.lf_read', false]]);
  assert.ok(entries.every(entry => entry.policy === 'sql-unreviewed'));
});

test('browser helper, RPC and network candidates remain separate trust boundaries', () => {
  const entries = discoverTypeScript('src/lib/db/example.ts', `
    export async function setDoc(db, data) { await db.client().rpc('lf_set', data); }
    export const writeBatch = db => new Batch(db);
    async function load(url) { return safeFetch(url); }
    const harmless = 'fetch(url)';
  `);
  assert.deepEqual(entries.filter(entry => entry.kind === 'browser-db-function').map(entry => entry.operation), ['setDoc', 'writeBatch']);
  assert.equal(entries.filter(entry => entry.kind === 'browser-rpc-call').length, 1);
  assert.equal(entries.filter(entry => entry.kind === 'outbound-call-candidate').length, 1);
});

test('runtime route walk expands nested mounts without inventing parent/child cross-products', async () => {
  const routes = await enumerateRoutes(async () => {
    const app = express();
    const a = express.Router();
    const b = express.Router();
    const shared = express.Router();
    shared.get('/item', (_req, res) => res.end());
    a.use('/left', shared);
    b.use('/right', shared);
    app.use('/a', a);
    app.use('/b', b);
    app.route('/chained').get((_req, res) => res.end()).post((_req, res) => res.end());
    return app;
  });
  assert.deepEqual(routes, [
    { method: 'GET', path: '/a/left/item' },
    { method: 'GET', path: '/b/right/item' },
    { method: 'GET', path: '/chained' },
    { method: 'POST', path: '/chained' },
  ]);
});

test('runtime instrumentation restores Express methods even when app construction fails', async () => {
  const use = express.application.use;
  const routerUse = express.Router().use;
  await assert.rejects(enumerateRoutes(async () => { throw new Error('fixture failed'); }), /fixture failed/);
  assert.equal(express.application.use, use);
  assert.equal(express.Router().use, routerUse);
});

test('SEC-1: every actually mounted Express method/path is inventoried, including dynamic registrations', async () => {
  const inventory = JSON.parse(fs.readFileSync(inventoryPath, 'utf8')) as { runtimeRoutes: Array<{ method: string; path: string }> };
  const actual = await collectRuntimeRoutes();
  assert.ok(actual.length > 300, 'Runtime route discovery is unexpectedly incomplete');
  assert.deepEqual(actual, inventory.runtimeRoutes, 'Mounted route drift: review every added/removed method and full URL');
  assert.ok(actual.some(route => route.path === '/api/v1/workspaces/:workspaceId/sandboxes/:sandboxId/accept' && route.method === 'POST'));
  assert.ok(actual.some(route => route.path === '/api/cron/daily' && route.method === 'GET'));
});
