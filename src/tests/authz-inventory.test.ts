import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import express from 'express';
import { collectRuntimeRoutes, enumerateRoutes } from './helpers/authzRuntimeRoutes';
import { AUTHZ_POLICIES, collectAuthzInventory, discoverSql, discoverTypeScript, recordedSurface, reviewedCoverageProblems, type RecordedSurface, type ReviewedCoverage, type Surface } from './helpers/authzInventory';

const inventoryPath = 'docs/security/authz-inventory.json';

test('SEC-1: discovered entry points and command authorization metadata match the reviewed inventory snapshot', () => {
  const inventory = JSON.parse(fs.readFileSync(inventoryPath, 'utf8')) as {
    schemaVersion: number; sourceRevision: string; policies: typeof AUTHZ_POLICIES; entries: RecordedSurface[];
  };
  assert.equal(inventory.schemaVersion, 1);
  assert.match(inventory.sourceRevision, /^[a-f0-9]{40}$/);
  assert.deepEqual(inventory.policies, AUTHZ_POLICIES, 'Policy semantics changed; review the inventory documentation');
  const actual = collectAuthzInventory();
  const reviews = JSON.parse(fs.readFileSync('docs/security/authz-reviewed-coverage.json', 'utf8')) as { entries: ReviewedCoverage[] };
  assert.deepEqual(reviewedCoverageProblems(actual, reviews.entries), []);
  for (const review of reviews.entries) for (const file of review.tests) assert.ok(fs.existsSync(file), `Missing reviewed test: ${file}`);
  const recorded = new Map(inventory.entries.map(entry => [entry.id, entry]));
  assert.equal(recorded.size, inventory.entries.length, 'Duplicate inventory IDs');
  const current = new Map(actual.map(entry => [entry.id, entry]));
  const added = actual.filter(entry => !recorded.has(entry.id)).map(entry => entry.id);
  const removed = inventory.entries.filter(entry => !current.has(entry.id)).map(entry => entry.id);
  assert.deepEqual(added, [], 'Uninventoried surface: review and regenerate docs/security/authz-inventory.json');
  assert.deepEqual(removed, [], 'Stale surface: review removals before regenerating the inventory');
  for (const entry of actual) {
    assert.ok(Object.hasOwn(AUTHZ_POLICIES, entry.policy), `Missing policy: ${entry.id}`);
    assert.deepEqual(recorded.get(entry.id), recordedSurface(entry), `Surface or policy metadata drift: ${entry.id}`);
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

test('runtime inventory refuses a RegExp mount instead of silently making it pathless', async () => {
  const appUse = express.application.use;
  const routerUse = express.Router().use;
  await assert.rejects(enumerateRoutes(async () => {
    const app = express();
    const router = express.Router();
    router.get('/item', (_req, res) => res.end());
    app.use(/^\/re/, router);
    return app;
  }), /Unresolved non-string mount path; extend the inventory enumerator/);
  assert.equal(express.application.use, appUse);
  assert.equal(express.Router().use, routerUse);
  assert.deepEqual(await enumerateRoutes(async () => {
    const app = express();
    const router = express.Router();
    router.get('/item', (_req, res) => res.end());
    app.use(router);
    return app;
  }), [{ method: 'GET', path: '/item' }]);
});

test('SEC-1: every actually mounted Express method/path is inventoried, including dynamic registrations', async () => {
  const inventory = JSON.parse(fs.readFileSync(inventoryPath, 'utf8')) as { runtimeRoutes: Array<{ method: string; path: string }> };
  const actual = await collectRuntimeRoutes();
  assert.ok(actual.length > 300, 'Runtime route discovery is unexpectedly incomplete');
  assert.deepEqual(actual, inventory.runtimeRoutes, 'Mounted route drift: review every added/removed method and full URL');
  assert.ok(actual.some(route => route.path === '/api/v1/workspaces/:workspaceId/sandboxes/:sandboxId/accept' && route.method === 'POST'));
  assert.ok(actual.some(route => route.path === '/api/cron/daily' && route.method === 'GET'));
});


test('SQL attributes after bodies affect fingerprints; body strings, comments and fake declarations do not become policy', () => {
  const scan = (attribute: string) => discoverSql('supabase/migrations/fixture.sql', `
    -- create function public.fake() returns int as $$$$;
    create function public.real() returns text
      as $body$ select 'security definer; create function public.fake()' $body$
      language sql ${attribute};
    create function public."quoted"() returns int as 'select 1' language sql
      /* security definer */ security invoker;
  `);
  const invoker = scan('security invoker');
  const definer = scan('security definer');
  assert.deepEqual(invoker.map(entry => entry.operation), ['public.real', 'public."quoted"']);
  assert.ok(invoker.every(entry => entry.details.securityDefiner === false));
  assert.equal(definer[0].details.securityDefiner, true);
  assert.notEqual(invoker[0].fingerprint, definer[0].fingerprint);
  assert.equal(invoker[1].details.securityDefiner, false);
});

test('pathless middleware factories stay middleware, while explicit paths stay paths', () => {
  const entries = discoverTypeScript('server.ts', `
    app.use(csrfProtection({ isAllowedOrigin }));
    app.use('/api/reports', authenticate, reportRouter);
  `);
  assert.equal(entries[0].details.pathExpression, '(pathless middleware)');
  assert.equal(entries[0].details.pathResolution, 'pathless');
  assert.deepEqual(entries[0].details.middleware, ['csrfProtection({ isAllowedOrigin })']);
  assert.equal(entries[1].details.pathExpression, "'/api/reports'");
  assert.deepEqual(entries[1].details.middleware, ['authenticate', 'reportRouter']);
});

test('separate manual assertion evidence survives discovery and requires re-review for changed source, metadata or policy', () => {
  const raw = discoverTypeScript('src/server/routes/fixture.ts', "router.post('/pay', pay);")[0];
  const entry: Surface = { ...raw, id: 'fixture', relatedTests: [], evidence: 'SOURCE_PATTERN' };
  const review: ReviewedCoverage = { id: entry.id, fingerprint: entry.fingerprint, policy: entry.policy, details: entry.details,
    tests: ['src/tests/authz-inventory.test.ts'], assertions: 'Owner allowed, viewer refused; independent persisted state unchanged',
    reviewedAtRevision: '1a86fe0bead55c9c28ec8215cd511d43203bf1d8' };
  const original = JSON.stringify(review);
  assert.deepEqual(reviewedCoverageProblems([entry], [review]), []);
  assert.match(reviewedCoverageProblems([{ ...entry, fingerprint: 'changed' }], [review]).join(), /Stale assertion evidence/);
  assert.match(reviewedCoverageProblems([{ ...entry, details: { ...entry.details, capacity: 'seats' } }], [review]).join(), /Stale assertion evidence/);
  assert.match(reviewedCoverageProblems([{ ...entry, policy: 'changed' }], [review]).join(), /Stale assertion evidence/);
  assert.match(reviewedCoverageProblems([], [review]).join(), /Retired or unknown/);
  assert.equal(JSON.stringify(review), original, 'validation must never rewrite manual evidence');
});

test('SEC-1 source invariants: SQL SECURITY DEFINER search_path, no anon function grants, and no server credentials in browser DB helpers', () => {
  const actual = collectAuthzInventory();

  // 1. Active SQL functions across ordered migrations: every latest SECURITY DEFINER pins search_path; zero anon EXECUTE grants.
  const migrationFiles = fs.readdirSync('supabase/migrations').filter(f => f.endsWith('.sql')).sort();
  const latestSql = new Map<string, { file: string; definer: boolean; hasSearchPath: boolean }>();
  const anonFunctionGrants: string[] = [];
  for (const file of migrationFiles) {
    const sql = fs.readFileSync(`supabase/migrations/${file}`, 'utf8');
    const fnRe = /create\s+(?:or\s+replace\s+)?function\s+([a-zA-Z0-9_."]+)\s*\([^;]*?\$\$[\s\S]*?\$\$[^;]*/gi;
    let match: RegExpExecArray | null;
    while ((match = fnRe.exec(sql)) !== null) {
      const block = match[0];
      const fnName = match[1].replace(/"/g, '').toLowerCase();
      latestSql.set(fnName, {
        file,
        definer: /security\s+definer/i.test(block),
        hasSearchPath: /set\s+search_path\b/i.test(block),
      });
    }
    const grantRe = /grant\s+execute\s+on\s+function\s+([^;]+?)\s+to\s+([^;]+);/gi;
    while ((match = grantRe.exec(sql)) !== null) {
      if (/\banon\b/i.test(match[2])) anonFunctionGrants.push(`${file}: ${match[0]}`);
    }
  }
  const activeDefiners = [...latestSql.entries()].filter(([, meta]) => meta.definer);
  assert.ok(activeDefiners.length >= 15, 'expected active SECURITY DEFINER functions in migrations');
  assert.deepEqual(
    activeDefiners.filter(([, meta]) => !meta.hasSearchPath),
    [],
    'every active SECURITY DEFINER SQL function must pin SET search_path',
  );
  assert.deepEqual(anonFunctionGrants, [], 'no SQL function may grant EXECUTE to anon');

  // 2. Browser DB exported functions never reference service-role keys or server database adapters.
  const browserDbSources = new Set(actual.filter(e => e.kind === 'browser-db-function').map(e => e.source));
  assert.ok(browserDbSources.size >= 8);
  for (const src of browserDbSources) {
    const text = fs.readFileSync(src, 'utf8');
    assert.equal(/SUPABASE_SERVICE_ROLE_KEY|server\/db|pgFirestore/.test(text), false, `browser DB module leaked server DB reference: ${src}`);
  }

  // The separate SEC-5 safeFetch-net test validates raw network sinks against fingerprinted
  // exceptions. Inventory outbound candidates also include provider SDKs and deliberate false
  // positives, so neither the recorded aggregate counts nor a filename match proves their safety.
});
