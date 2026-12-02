import http from 'node:http';
import { Server } from 'node:http';
import crypto from 'node:crypto';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  countRows, insertUser, makeApiKey, makeWorkspace, mintJwt, request,
  restoreEnv, saveEnv, setTestEnv, startServer, type Db, type CreateApp,
} from './helpers/secHarness';
import { signTestJwt } from './helpers/liveApiServer';
import {
  readBoundedResponseText, requestPinned,
  type SafeTarget,
} from '../server/utils/safeFetch';
import { verifyWebhookSignature } from '../server/events/webhookDeliveryService';

/**
 * SEC-5: API keys, step-up and outbound URLs (handoff P1.1 outbound-URL safety + P1.3 API keys and
 * alternate paths; test-matrix rows AUTH-06, AUTH-07, AUTH-11; lane item LF-07 static safeFetch net).
 *
 * Findings pinned for AI #1 (never patched tests-only): none reproduced. The suspected gap — a
 * `write:workspaces` API key running `workspace.restorebackup` where the legacy route demands a
 * person at aal2 — is CLOSED by the risk-'high' gate in the command executor (403 TWO_STEP_REQUIRED
 * "API keys cannot confirm this step", identical on the command route and the legacy route).
 * A workspace key running owner-only workspace commands (e.g. savedlist.customergroup) is the
 * documented scope design: `apiKeyScope` is the command's declared API policy (#823/#1073), the
 * key acts with its maker's role, and the restore surface is separately person-gated. A restricted
 * (read-scope) key is refused everywhere it must be.
 *
 * Not duplicated here (already proven): S-11 covers the API-key block on sign-in history / session
 * revoke / account delete, the stale-aal1 refusal on the legacy /keys/provision route, and the
 * stale-aal1 refusal on the restore command and legacy restore route. S-28/S-45 sessions live in
 * auth-sessions-945. Sandbox expiry and the person-router assistant guards live in
 * sandbox-review.test.ts and the SEC-4 suite.
 */

const CLIENT_PATTERNS: RegExp[] = [
  /\bfetch\s*\(/,
  /\baxios\b/,
  /https?\.request\b/,
  /\bnet\.connect\b/,
  /\bundici\b/,
  /node-fetch/,
  /globalThis\.fetch/,
  /\bgot\s*\(/,
  /from\s+['"]node:(http|https|net|dns|tls)['"]/,
  // the global fetch aliased or defaulted: `= fetch` / `?? fetch` (a fetchImpl seam's fallback)
  /(?:=|\?\?)\s*fetch\b/,
  // direct global access: `globalThis.fetch` or `globalThis['fetch']`
  /globalThis\s*(?:\.\s*fetch|\[\s*['"]fetch['"]\s*\])/,
];
const SAFEFETCH_IMPORT = /from\s+['"].*utils\/safeFetch['"]/;
const BOUNDARY_FILE = 'src/server/utils/safeFetch.ts';

describe('SEC-5: API keys, step-up and outbound URLs (AUTH-06/07/11)', { skip: process.env.LF_TEST_DATABASE_URL ? false : 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const wsA = `ws_s5_${tag}`;
  const ownerA = crypto.randomUUID();
  const ownerEmail = `owner_${tag}@sec5.test`;
  let tokOwnerA = '';
  let tokAal1 = '';
  let tokStaleAal1 = '';
  let writeKey = '';
  let roKey = '';
  let server: Server | undefined;
  let createApp: CreateApp | undefined;
  let savedEnv: Record<string, string | undefined> = {};
  let db: Db;
  const rows = () => countRows(db);
  const auditCount = async () => rows()('auditLogs', wsA);

  // Local recording mock: every probe the suite makes against it is counted, so a refusal can be
  // bracketed with "zero external effect". Suite-level, one definition each.
  const mockHits: Array<{ url: string; method: string; kind: string }> = [];
  let mock: Server | undefined;
  let mockBase = '';
  // Command helpers over the real HTTP layer (suite-level, one definition each).
  const cmd = (path: string, auth: string, input: unknown, workspaceId: string = wsA) =>
    request(base(), 'POST', path, auth, { workspaceId, input });
  const base = () => `http://127.0.0.1:${(server?.address() as import('node:net').AddressInfo).port}`;
  const codeOf = (r: { json?: unknown }) => (r.json as { code?: string })?.code;
  const waitFor = async (probe: () => boolean, ms = 3000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) { if (probe()) return true; await new Promise(res => setTimeout(res, 100)); }
    return probe();
  };

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('sec5');
    const { getDb } = await import('../server/db/firestore');
    const appModule = await import('../../server');
    db = getDb();
    // No rate-limit cleanup: every identifier this suite uses (fresh uids and lf_ key ids per run)
    // is random, so no stale counter can collide with a rerun, and an unscoped delete here would
    // wipe other suites' counters on a shared database.
    await insertUser(db, ownerA, ownerEmail);
    await makeWorkspace(db, wsA, 'Alpha SEC5', ownerA, { [ownerA]: 'owner' });
    writeKey = await makeApiKey(db, `lf_id_${wsA}_${crypto.randomBytes(8).toString('hex')}`, wsA, ownerA, ['read:transactions', 'write:transactions', 'write:workspaces', 'read:workspaces']);
    roKey = await makeApiKey(db, `lf_id_${wsA}_${crypto.randomBytes(8).toString('hex')}`, wsA, ownerA, ['read:transactions']);

    tokOwnerA = await mintJwt(ownerA, ownerEmail);
    tokAal1 = await signTestJwt({ uid: ownerA, email: ownerEmail, aal: 'aal1', authTimeOffsetSec: 0, userMetadata: { email_verified: true } });
    tokStaleAal1 = await signTestJwt({ uid: ownerA, email: ownerEmail, aal: 'aal1', authTimeOffsetSec: -7200, userMetadata: { email_verified: true } });

    createApp = appModule.createApp;
    ({ server } = await startServer(createApp));

    // The local mock: a redirect answer, an oversized answer, a slow answer and a plain 200.
    const listener: http.RequestListener = (req, res) => {
      mockHits.push({ url: req.url ?? '', method: req.method ?? '', kind: 'mock' });
      if ((req.url ?? '').startsWith('/redirect')) { res.writeHead(302, { location: `${mockBase}/after` }); res.end(); return; }
      if ((req.url ?? '').startsWith('/big')) { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('x'.repeat(100_000)); return; }
      if ((req.url ?? '').startsWith('/slow')) { return; /* never answers: the abort must cut it */ }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    };
    mock = http.createServer(listener);
    await new Promise<void>(resolve => mock!.listen(0, '127.0.0.1', () => resolve()));
    mockBase = `http://127.0.0.1:${(mock!.address() as import('node:net').AddressInfo).port}`;
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (mock) await new Promise<void>(resolve => mock!.close(() => resolve()));
    if (db) {
      await db.pool.query(`delete from public."apiKeys" where workspace_id = $1`, [wsA]);
      await db.pool.query(`delete from public."webhookSubscriptions" where workspace_id = $1`, [wsA]);
      await db.pool.query(`delete from public."auditLogs" where workspace_id = $1`, [wsA]);
      await db.pool.query(`delete from public.workspaces where id = $1`, [wsA]);
      await db.pool.query(`delete from public.users where id = $1`, [ownerA]);
    }
    restoreEnv(savedEnv);
  });

  it('AUTH-06: a restricted API key has no alternate path to personal, owner-only or restore actions', async () => {
    // Personal doors: even a write:workspaces key is refused — the person must be signed in.
    const auditsBefore = await auditCount();
    const personal = await request(base(), 'POST', '/api/v1/account/recovery-codes', writeKey, {});
    assert.equal(personal.status, 403, `the personal recovery-code route must refuse an API key, got ${personal.status}`);
    assert.match(personal.text, /account and sign-in actions need the person signed in/);
    assert.equal(await auditCount(), auditsBefore, 'the personal-door refusals wrote no audit rows');

    // Owner-only command with a RESTRICTED key: the scope gate answers, not the role gate.
    const roOwner = await cmd('/api/v1/commands/savedlist.customergroup', roKey, { op: 'add', name: `ro_${tag}`, layout: null });
    assert.equal(roOwner.status, 403, `a read-only key must not run an owner-only command, got ${roOwner.status} (${roOwner.text.slice(0, 160)})`);
    assert.match(roOwner.text, /requires 'write:workspaces' scope/);

    // Restore action with the restricted key: the scope gate again (fail-closed metadata).
    const roRestore = await cmd('/api/v1/commands/workspace.restorebackup', roKey, { backup: { schemaVersion: 1 } });
    assert.equal(roRestore.status, 403, `a read-only key must not restore, got ${roRestore.status}`);
    assert.match(roRestore.text, /requires 'write:workspaces' scope/);

    // Restore action with a write:workspaces key: the risk-high person gate — keys cannot confirm.
    // Identical answer on the command route and the legacy route (AUTH-06 wants BOTH refused).
    // The bracket is a canary ROW, not just audit counts: the command route drops command-level
    // audit summaries (the pinned auditWriter gap), so a canary the restore would have replaced
    // proves "no state change" independently of the audit trail.
    const canary = await cmd('/api/v1/commands/customer.create', tokOwnerA, { customer: { name: `SEC5 Canary ${tag}` } });
    assert.equal(canary.status, 200, `the aal2 owner seeds the canary row, got ${canary.status} (${canary.text.slice(0, 160)})`);
    const customers = () => rows()('customers', wsA);
    assert.equal(await customers(), 1, 'exactly the canary row exists');
    const auditsBeforeRestore = await auditCount();
    const restoreCmd = await cmd('/api/v1/commands/workspace.restorebackup', writeKey, { backup: { schemaVersion: 1 } });
    assert.equal(restoreCmd.status, 403, `the restore command must refuse an API key, got ${restoreCmd.status} (${restoreCmd.text.slice(0, 200)})`);
    assert.equal(codeOf(restoreCmd), 'TWO_STEP_REQUIRED');
    assert.match(restoreCmd.text, /API keys cannot confirm this step/);
    const restoreLegacy = await request(base(), 'POST', `/api/v1/workspaces/${wsA}/restore`, writeKey, { invalid: true });
    assert.equal(restoreLegacy.status, 403, `the legacy restore route must refuse an API key, got ${restoreLegacy.status}`);
    assert.equal(codeOf(restoreLegacy), 'TWO_STEP_REQUIRED');
    assert.equal(await customers(), 1, 'neither restore refusal touched the canary row (no partial live write)');
    assert.equal(await auditCount(), auditsBeforeRestore, 'neither restore refusal wrote an audit row (weak check: the pinned auditWriter gap)');

    // Positive control: the same write:workspaces key runs an owner-only workspace command — the
    // gate is the declared apiKeyScope (the owner provisioned this power), not the role check.
    const add = await cmd('/api/v1/commands/savedlist.customergroup', writeKey, { op: 'add', name: `scoped_${tag}`, layout: null });
    assert.equal(add.status, 200, `the scoped key must run its in-scope command, got ${add.status} (${add.text.slice(0, 160)})`);
    assert.ok(JSON.stringify(add.json).includes(`scoped_${tag}`), 'the group the key made is really in the workspace answer');
  });

  it('AUTH-07: weak-assurance sessions cannot provision credentials or alter security policy', async () => {
    // A stale aal1 session cannot mint an API key — on the command route (S-11 pinned the legacy door).
    const auditsBefore = await auditCount();
    const stale = await cmd('/api/v1/commands/apikey.provision', tokStaleAal1, { workspaceId: wsA, scopes: ['read:transactions'], name: 'stale' });
    assert.equal(stale.status, 403, `a stale session must not provision a key, got ${stale.status} (${stale.text.slice(0, 160)})`);
    assert.equal(codeOf(stale), 'RECENT_SIGN_IN_REQUIRED');
    assert.equal(await auditCount(), auditsBefore, 'the refused provision wrote no audit row');

    // Policy: recency (30 minutes) is the minting requirement — a fresh password session may mint,
    // and the minted key is scope-locked to exactly what it asked for.
    const fresh = await cmd('/api/v1/commands/apikey.provision', tokAal1, { workspaceId: wsA, scopes: ['read:transactions'], name: `fresh_${tag}` });
    assert.equal(fresh.status, 200, `a fresh session may provision by policy, got ${fresh.status} (${fresh.text.slice(0, 160)})`);
    const provisioned = fresh.json as { apiKey?: string; data?: { apiKey?: string; key?: { keyId?: string } } };
    const mintedId = provisioned.data?.key?.keyId ?? '';
    const mintedSecret = provisioned.apiKey ?? provisioned.data?.apiKey ?? '';
    assert.match(mintedId, /^lf_id_/);
    assert.ok(mintedSecret.length > 0, 'the provision answer carries the one-time credential');
    // The answer's apiKey is the full keyId.secret credential; the minted read-only key must be
    // scope-locked: an owner-only command is refused at the scope gate.
    const mintedTry = await cmd('/api/v1/commands/savedlist.customergroup', mintedSecret, { op: 'add', name: 'stray', layout: null });
    assert.equal(mintedTry.status, 403, `the minted read-only key must not run an owner-only command, got ${mintedTry.status}`);

    // Altering the workspace security policy needs a strong session: aal1 is refused with the
    // enrollment answer, aal2 is accepted, and the DB read confirms the flip.
    const aal1Put = await request(base(), 'PUT', `/api/v1/workspaces/${wsA}/security/two-step`, tokAal1, { required: true });
    assert.equal(aal1Put.status, 409, `an aal1 session must not turn on two-step, got ${aal1Put.status}`);
    assert.match(aal1Put.text, /Turn on two-step login for your own account first/);
    const aal2Put = await request(base(), 'PUT', `/api/v1/workspaces/${wsA}/security/two-step`, tokOwnerA, { required: true });
    assert.equal(aal2Put.status, 200, `the aal2 owner turns on two-step, got ${aal2Put.status} (${aal2Put.text.slice(0, 160)})`);
    const wsDoc = await db.collection('workspaces').doc(wsA).get();
    assert.equal((wsDoc.data() as { requireTwoStep?: boolean })?.requireTwoStep, true, 'the policy flip is in the workspace document');
  });

  it('AUTH-11: caller-controlled outbound URLs are refused before any external effect', async () => {
    const hitsBefore = mockHits.length;
    const create = (url: string) => cmd('/api/v1/commands/webhook.create', tokOwnerA, { url, events: ['*'] });

    // Plain-HTTP, FTP and credential-embedded answers are the scheme/shape gates.
    const httpLoopback = await create('http://127.0.0.1:9/hook');
    assert.equal(httpLoopback.status, 400);
    assert.equal(codeOf(httpLoopback), 'HTTPS_REQUIRED');
    const ftp = await create('ftp://hooks.example.test/hook');
    assert.equal(ftp.status, 400);
    assert.equal(codeOf(ftp), 'HTTPS_REQUIRED');
    const credentialed = await create('https://user:pass@hooks.example.test/hook');
    assert.equal(credentialed.status, 400);
    assert.equal(codeOf(credentialed), 'INVALID_INPUT');

    // HTTPS to reserved ranges — loopback v4, loopback v6, the cloud metadata address.
    for (const [label, url] of [['loopback', 'https://127.0.0.1/hook'], ['ipv6', 'https://[::1]/hook'], ['metadata', 'https://169.254.169.254/latest/meta-data/']] as const) {
      const refusal = await create(url);
      assert.equal(refusal.status, 400, `the ${label} target must be refused, got ${refusal.status}`);
      assert.equal(codeOf(refusal), 'UNSAFE_WEBHOOK_TARGET', `the ${label} refusal is the SSRF one`);
    }

    // A DNS-rebinding shape: a clean hostname whose resolution points into a private range.
    const { setWebhookCommandRuntimeOverridesForTests } = await import('../server/commands/webhooks');
    setWebhookCommandRuntimeOverridesForTests({ resolver: async () => [{ address: '10.1.2.3', family: 4 }] });
    const rebinding = await create('https://rebind.example.test/hook');
    assert.equal(rebinding.status, 400, `a rebind-resolving host must be refused, got ${rebinding.status}`);
    assert.equal(codeOf(rebinding), 'UNSAFE_WEBHOOK_TARGET');
    setWebhookCommandRuntimeOverridesForTests({});
    assert.equal(mockHits.length, hitsBefore, 'not one refused target reached the local mock');

    // Positive control: a public-routable answer passes validation and the test ping is delivered
    // through the documented deliveryDeps.fetchImpl seam — recorded, HMAC-signed, exactly once.
    const recorded: Array<{ url: string; options: { headers?: Record<string, string>; body?: string } }> = [];
    setWebhookCommandRuntimeOverridesForTests({
      resolver: async () => [{ address: '203.0.113.7', family: 4 }],
      deliveryDeps: { fetchImpl: async (url, options) => { recorded.push({ url, options: options as { headers?: Record<string, string>; body?: string } }); return new Response('{"ok":true}', { status: 200 }); } },
    });
    const created = await create('https://webhookmock.test/hook');
    assert.equal(created.status, 200, `a public target creates the subscription, got ${created.status} (${created.text.slice(0, 200)})`);
    const data = created.json as { data?: { subscription?: { id?: string }; signingSecret?: string } };
    const subId = data.data?.subscription?.id ?? '';
    const signingSecret = data.data?.signingSecret ?? '';
    assert.ok(subId && signingSecret, 'the create answer carries the subscription id and the one-time secret');
    const ping = await cmd('/api/v1/commands/webhook.test', tokOwnerA, { id: subId });
    assert.equal(ping.status, 200, `the test ping command succeeds, got ${ping.status} (${ping.text.slice(0, 160)})`);
    assert.ok(await waitFor(() => recorded.length > 0), 'the ping was delivered after the command committed');
    assert.equal(recorded.length, 1, 'exactly one ping left the boundary');
    assert.equal(recorded[0].url, 'https://webhookmock.test/hook');
    const signature = recorded[0].options.headers?.['x-ledgerflow-signature'] ?? '';
    assert.ok(signature.startsWith('t='), 'the ping carries the signature header');
    assert.ok(verifyWebhookSignature(signingSecret, signature, recorded[0].options.body ?? ''), 'the signature verifies against the one-time secret');
    setWebhookCommandRuntimeOverridesForTests({});

    // The boundary itself: redirects are refused (no follow), oversized bodies are bounded, and a
    // silent upstream dies on the deadline — each against the local mock, counted.
    const target: SafeTarget = { url: new URL(`${mockBase}/redirect`), address: '127.0.0.1', family: 4 };
    await assert.rejects(requestPinned(target, { method: 'GET' }), /redirect.*refused/i);
    const big = await requestPinned({ url: new URL(`${mockBase}/big`), address: '127.0.0.1', family: 4 }, { method: 'GET' });
    const bounded = await readBoundedResponseText(big, { maxBytes: 1024, timeoutMs: 1000 });
    assert.equal(bounded.truncated, true, 'the oversized body is cut at the byte cap, not swallowed');
    const slow = requestPinned({ url: new URL(`${mockBase}/slow`), address: '127.0.0.1', family: 4 }, { method: 'GET' }, AbortSignal.timeout(400));
    await assert.rejects(slow, /timed out|abort/i);

    // The tax/FX surface takes NO caller URL: its hosts are server-built from fixed allowlists, and
    // without CURRENCY_API_KEY the non-live endpoints answer 503 without touching the outbound cache.
    // An inherited key is cleared for the probe (and restored) so the no-key path is really the one tested.
    const savedCurrencyKey = process.env.CURRENCY_API_KEY;
    delete process.env.CURRENCY_API_KEY;
    try {
      const cacheCount = async () => Number(((await db.pool.query(`select count(*)::int as n from public."external_api_cache"`)).rows[0] as { n: number }).n);
      const cacheBefore = await cacheCount();
      const currency = await request(base(), 'GET', '/api/v1/currency/list', tokOwnerA);
      assert.ok([503, 400].includes(currency.status), `the currency endpoint answers without an outbound call, got ${currency.status}`);
      assert.equal(await cacheCount(), cacheBefore, 'the refused lookup cached nothing');
    } finally {
      if (savedCurrencyKey !== undefined) process.env.CURRENCY_API_KEY = savedCurrencyKey;
    }
    assert.ok(mockHits.every(hit => hit.kind === 'mock'), 'only the suite mock was ever contacted');
  });
});

describe('SEC-5 LF-07: the static safeFetch net (no database needed — docs-only runs)', () => {
it('LF-07: the static safeFetch net covers every server network client (machine-reviewed record)', () => {
  const record = JSON.parse(readFileSync('docs/security/outbound-reviewed.json', 'utf8')) as {
    schemaVersion?: number; sourceRevision?: string; boundaryFile?: string;
    entries?: Array<{ id: string; fingerprint?: string; reviewedAtRevision?: string }>;
  };
  assert.equal(record.schemaVersion, 1, 'the outbound record exists with the current schema');
  assert.match(record.sourceRevision ?? '', /^[a-f0-9]{40}$/, 'the record names the revision it was reviewed at');
  assert.equal(record.boundaryFile, BOUNDARY_FILE, 'the record names the safeFetch boundary file');

  // Re-run the scan exactly as the generator does: every sink imports the boundary or is stamped.
  const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return walk(p);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts') ? [p] : [];
  });
  const sinks = walk('src/server')
    .map(f => relative(process.cwd(), f).replaceAll('\\', '/'))
    .filter(id => id !== BOUNDARY_FILE && CLIENT_PATTERNS.some(re => re.test(readFileSync(id, 'utf8'))));
  assert.ok(sinks.length >= 1, `the scanner is alive (found ${sinks.length} sink files)`);
  const stamped = new Map((record.entries ?? []).map(e => [e.id, e]));
  for (const id of sinks) {
    if (SAFEFETCH_IMPORT.test(readFileSync(id, 'utf8'))) continue;
    const entry = stamped.get(id);
    assert.ok(entry, `${id} touches network clients and imports neither safeFetch nor the reviewed record`);
    assert.equal(entry.fingerprint, createHash('sha256').update(readFileSync(id)).digest('hex'),
      `${id} is byte-identical to the reviewed version (drift must re-open the review)`);
  }

  // The boundary file is exempt by name and must still be the real one (guards proven in AUTH-11).
  const boundary = readFileSync(BOUNDARY_FILE, 'utf8');
  assert.match(boundary, /redirects are not followed/, 'the boundary still refuses redirects');
  assert.match(boundary, /isPrivateOrReservedIPv4/, 'the boundary still ranges over private and reserved addresses');
});
});
