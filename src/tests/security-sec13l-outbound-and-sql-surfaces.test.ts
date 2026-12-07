/**
 * SEC-13 Slice (l) — Outbound Call Candidates (94 surfaces) & SQL Function Definitions (78 surfaces)
 *
 * Covers the remaining two non-route/non-mount trust-boundary kinds in `docs/security/authz-inventory.json`:
 *   1. `outbound-call-candidate` (94 surfaces across 40 files):
 *      - Pinned per-file counts across browser (`fetchWithTimeout`, `runCommand`, `errorTracker`,
 *        `documentDownloads`, `auth.ts`, `client.ts`, UI components) and server (`safeFetch` callers,
 *        Stripe/Plaid/Gemini/JOSE SDK sites).
 *      - Structural boundary invariants: zero raw `fetch(...)` calls in `src/server/**` (all raw HTTP
 *        egress uses `safeFetch`), zero network calls in `src/server/commands/**` (commands emit
 *        post-commit `EffectIntent` / `outboxEvents`), and honest classification of local non-network
 *        AST matches (`stripe.split`, `stripe.docs.map`, `stripe.webhooks.constructEvent`,
 *        `decodeProtectedHeader`, `decodeJwt`, `transport.execute`).
 *      - Behavioral SSRF, DNS-rebinding, redirect, slowloris/oversized body, `runCommandStage`
 *        transaction-stage refusal, browser `fetchWithTimeout` stream deadline, and `runCommand`
 *        `x-request-id` capture tests.
 *   2. `sql-function-definition` (78 surfaces across 28 migration files -> 51 deployed routines):
 *      - Migration-chain resolution across all 78 definitions (52 declared `schema.name` pairs ->
 *        51 deployed routines after `20261013030000_private_helpers.sql` moves `lf_ws_role`,
 *        `lf_mfa_ok`, and `lf_assert_table` out of `public` into `private`).
 *      - Proves 100% of final `SECURITY DEFINER` definitions pin `SET search_path`, and after
 *        `20260924200000_harden_functions.sql` 100% of deployed functions in `private`, `public`,
 *        and `sandbox` pin `search_path`.
 *      - Live PostgreSQL catalog & privilege verification (`LF_TEST_DATABASE_URL`): verifies `pg_proc`
 *        routine presence, `prosecdef`, `proconfig` `search_path=`, `anon` schema/RPC execute denial,
 *        and that zero `SECURITY DEFINER` routines in `public` are SQL-callable by `anon` or
 *        `authenticated` (every `public` definer is either a `RETURNS trigger` function or has
 *        `EXECUTE` revoked from `public, anon, authenticated`).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http, { type Server } from 'node:http';
import test, { after, before, describe } from 'node:test';

import { FetchTimeoutError, fetchWithTimeout } from '../lib/fetchWithTimeout';
import { runCommand, ServerCommandError } from '../lib/runCommand';
import { runCommandStage, stageWrites, type StageState } from '../server/db/pg/commandStage';
import type { Firestore, Transaction } from '../server/db/pgFirestore';
import {
  isPrivateOrReservedIPv4,
  isPrivateOrReservedIPv6,
  readBoundedResponseText,
  requestPinned,
  resolveSafeTarget,
  safeFetch,
} from '../server/utils/safeFetch';

import { collectAuthzInventory } from './helpers/authzInventory';
import { bootSec13LiveContext, type Sec13LiveContext } from './helpers/sec13RouteMatrix';

const ALL_SURFACES = collectAuthzInventory();

const EXPECTED_OUTBOUND_COUNTS_BY_SOURCE: Record<string, number> = {
  'src/components/admin/AuditLogViewer.tsx': 1,
  'src/components/banking/Banking.tsx': 1,
  'src/components/forensics/Vault.tsx': 1,
  'src/components/hr/PayRunHistory.tsx': 1,
  'src/components/platform/SystemCommandCenterShared.tsx': 1,
  'src/components/platform/settings/BrandingSettings.tsx': 1,
  'src/components/platform/useApiHubModel.ts': 1,
  'src/components/sales/OrderDeliveryDialog.tsx': 1,
  'src/core/auth/twoStepSetup.ts': 1,
  'src/hooks/useEntityOperations.ts': 1,
  'src/lib/db/auth.ts': 24,
  'src/lib/db/client.ts': 1,
  'src/lib/errorTracker.ts': 1,
  'src/lib/fetchWithTimeout.ts': 1,
  'src/lib/runCommand.ts': 1,
  'src/server/auth/supabaseAuth.ts': 4,
  'src/server/integrations/inboundWebhookGateway.ts': 1,
  'src/server/integrations/stripeConnectService.ts': 4,
  'src/server/routes/authRoutes.ts': 1,
  'src/server/routes/billingRoutes.ts': 3,
  'src/server/routes/brainRoutes.ts': 1,
  'src/server/routes/externalDataRoutes.ts': 1,
  'src/server/routes/incomingEventRoutes.ts': 1,
  'src/server/routes/paymentRoutes.ts': 1,
  'src/server/routes/plaidRoutes.ts': 5,
  'src/server/routes/plaidWebhookRoutes.ts': 4,
  'src/server/routes/publicInvoiceRoutes.ts': 1,
  'src/server/routes/stripeWebhookRoutes.ts': 1,
  'src/server/services/FxService.ts': 2,
  'src/server/services/aiBackendService.ts': 11,
  'src/server/services/aiGateway.ts': 2,
  'src/server/services/assistantModels.ts': 1,
  'src/server/services/assistantTurn.ts': 2,
  'src/server/services/assistantTurnHandler.ts': 1,
  'src/server/services/mailer.ts': 3,
  'src/server/services/receiptOcr.ts': 1,
  'src/server/services/subscriptionLifecycleService.ts': 1,
  'src/server/services/usTaxLive.ts': 1,
  'src/server/utils/safeFetch.ts': 1,
  'src/services/documentDownloads.ts': 2,
};

/** AST candidates matched by identifier name that execute purely in-memory without network I/O. */
const NON_NETWORK_LOCAL_AST_CANDIDATES = new Set([
  'outbound-call-candidate:src/core/auth/twoStepSetup.ts:decodeJwt#1',
  'outbound-call-candidate:src/hooks/useEntityOperations.ts:transport.execute#1',
  'outbound-call-candidate:src/server/auth/supabaseAuth.ts:decodeProtectedHeader#1',
  'outbound-call-candidate:src/server/integrations/inboundWebhookGateway.ts:stripe.split#1',
  'outbound-call-candidate:src/server/routes/incomingEventRoutes.ts:stripe.docs.map#1',
  'outbound-call-candidate:src/server/routes/plaidWebhookRoutes.ts:decodeProtectedHeader#1',
  'outbound-call-candidate:src/server/routes/plaidWebhookRoutes.ts:importJWK#1',
  'outbound-call-candidate:src/server/routes/stripeWebhookRoutes.ts:stripe.webhooks.constructEvent#1',
]);

describe('SEC-13(l) Part 1 — All 94 outbound-call-candidate surfaces & SSRF/egress boundaries', () => {
  let upstreamServer: Server | undefined;
  let upstreamPort = 0;

  before(async () => {
    upstreamServer = http.createServer((req, res) => {
      if (req.url === '/redirect-metadata') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      if (req.url === '/stall') {
        // Deliberately never write headers/body until client aborts
        return;
      }
      if (req.url === '/oversized') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('A'.repeat(4096));
        return;
      }
      if (req.url === '/api/v1/fail-with-req-id') {
        res.writeHead(500, {
          'Content-Type': 'application/json',
          'x-request-id': 'req_sec13l_500_trace',
        });
        res.end(JSON.stringify({ message: 'Simulated fault' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => {
      upstreamServer!.listen(0, '127.0.0.1', () => {
        const addr = upstreamServer!.address();
        upstreamPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });
  });

  after(async () => {
    if (upstreamServer) {
      await new Promise<void>((resolve) => upstreamServer!.close(() => resolve()));
    }
  });

  test('all 94 outbound-call-candidate surfaces match pinned counts, ban raw server fetch(), and ban direct network I/O in commands', () => {
    const outbound = ALL_SURFACES.filter((entry) => entry.kind === 'outbound-call-candidate');
    assert.equal(outbound.length, 94, `Expected 94 outbound-call-candidate surfaces, got ${outbound.length}`);

    const actualBySource: Record<string, number> = {};
    for (const entry of outbound) {
      actualBySource[entry.source] = (actualBySource[entry.source] ?? 0) + 1;
    }
    assert.deepEqual(actualBySource, EXPECTED_OUTBOUND_COUNTS_BY_SOURCE);

    // 1. No raw `fetch(...)` in `src/server/**` — every raw HTTP request on the server must use `safeFetch`
    const rawServerFetch = outbound.filter((e) => e.source.startsWith('src/server/') && e.operation === 'fetch');
    assert.deepEqual(rawServerFetch, [], 'Raw fetch() is forbidden in src/server/**; use safeFetch()');

    // 2. No direct network/SDK call inside `src/server/commands/**` — commands stay pure DB transactions
    const commandEgress = outbound.filter((e) => e.source.startsWith('src/server/commands/'));
    assert.deepEqual(commandEgress, [], 'Command handlers must emit post-commit EffectIntents, never direct network calls');

    // 3. Every local non-network AST candidate still exists at its reviewed ID
    const ids = new Set(outbound.map((e) => e.id));
    for (const id of NON_NETWORK_LOCAL_AST_CANDIDATES) {
      assert.ok(ids.has(id), `Expected local AST candidate ${id} in inventory`);
    }
  });

  test('safeFetch & resolveSafeTarget refuse IPv4/IPv6 private, loopback, metadata, NAT64, 6to4, non-http schemes, non-allowlisted hosts, and DNS rebinding', async () => {
    // Pure IPv4/IPv6 classifiers
    for (const blockedV4 of ['0.0.0.0', '127.0.0.1', '10.0.0.5', '172.16.0.1', '172.31.255.254', '192.168.1.1', '169.254.169.254', '100.64.0.1', '224.0.0.1', '255.255.255.255']) {
      assert.equal(isPrivateOrReservedIPv4(blockedV4), true, `Expected ${blockedV4} to be refused`);
    }
    assert.equal(isPrivateOrReservedIPv4('93.184.216.34'), false);

    for (const blockedV6 of ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '64:ff9b::10.0.0.1', '2002:7f00:0001::']) {
      assert.equal(isPrivateOrReservedIPv6(blockedV6), true, `Expected ${blockedV6} to be refused`);
    }
    assert.equal(isPrivateOrReservedIPv6('2606:2800:220:1:248:1893:25c8:1946'), false);

    // URL, protocol, allowlist, literal IP, and DNS-rebinding dual-A-record refusal
    const refusedUrls: ReadonlyArray<readonly [string, RegExp]> = [
      ['file:///etc/passwd', /Forbidden protocol/],
      ['ftp://93.184.216.34/pub', /Forbidden protocol/],
      ['http://localhost:3000/api/health', /SSRF Prevention/],
      ['http://sub.localhost/secret', /SSRF Prevention/],
      ['http://metadata.google.internal/computeMetadata/v1/', /SSRF Prevention/],
      ['http://127.0.0.1:8080/admin', /private or reserved|SSRF/i],
      ['http://169.254.169.254/latest/meta-data/', /private or reserved|SSRF/i],
      ['http://[::1]:8080/admin', /private or reserved|SSRF/i],
      ['http://[::ffff:169.254.169.254]/latest', /private or reserved|SSRF/i],
      ['http://[64:ff9b::127.0.0.1]/admin', /private or reserved|SSRF/i],
    ];
    for (const [badUrl, pattern] of refusedUrls) {
      await assert.rejects(() => safeFetch(badUrl, { timeoutMs: 500 }), pattern, `Expected safeFetch to refuse ${badUrl}`);
    }

    // Hostname allowlist enforcement
    await assert.rejects(
      () => resolveSafeTarget('https://attacker.example/hook', ['api.stripe.com', 'fx.example'], async () => [{ address: '93.184.216.34', family: 4 }]),
      /not in the allowed destinations list/,
    );

    // DNS rebinding / mixed public + private A records: if ANY resolved record is private, refuse
    await assert.rejects(
      () => resolveSafeTarget('https://rebind.example/data', undefined, async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ]),
      /private or reserved|SSRF/i,
    );

    // Valid public resolution pins the exact vetted IP
    const safe = await resolveSafeTarget('https://rates.example/latest', ['rates.example'], async () => [
      { address: '93.184.216.34', family: 4 },
    ]);
    assert.equal(safe.address, '93.184.216.34');
    assert.equal(safe.family, 4);
  });

  test('requestPinned refuses 302 redirects to internal metadata, aborts hung upstreams, and readBoundedResponseText caps oversized bodies', async () => {
    const baseTarget = (urlPath: string) => ({
      url: new URL(`http://127.0.0.1:${upstreamPort}${urlPath}`),
      address: '127.0.0.1',
      family: 4 as const,
    });

    // 1. Upstream 302 redirect to cloud metadata is refused without following
    await assert.rejects(
      () => requestPinned(baseTarget('/redirect-metadata')),
      /redirect to http:\/\/169\.254\.169\.254\/latest\/meta-data\/ refused/,
    );

    // 2. Hung upstream is destroyed immediately when AbortController fires
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 60);
    try {
      await assert.rejects(() => requestPinned(baseTarget('/stall'), {}, ac.signal), /timed out/);
    } finally {
      clearTimeout(timer);
    }

    // 3. Oversized upstream response body is truncated at maxBytes without buffering all bytes
    const res = await requestPinned(baseTarget('/oversized'));
    const bounded = await readBoundedResponseText(res, { maxBytes: 256, timeoutMs: 1000 });
    assert.equal(bounded.truncated, true);
    assert.equal(bounded.timedOut, false);
    assert.equal(bounded.text.length, 256);
  });

  test('safeFetch inside runCommandStage fails closed with 409 SANDBOX_STAGE_UNSAFE even if caught by caller', async () => {
    const fakeDb = { sandboxId: null } as unknown as Firestore;
    const fakeRunner = { query: async () => ({ rows: [] }) };
    const fakeTx = {
      flush: async () => {},
      [stageWrites]: () => [],
    } as unknown as Transaction;
    const state: StageState = { failure: undefined };

    let resolverCalled = false;
    await assert.rejects(
      () =>
        runCommandStage(
          fakeDb,
          fakeRunner as never,
          fakeTx,
          state,
          { ids: new Map(), writable: new Set(['customers']) },
          async () => {
            try {
              await safeFetch('https://rates.example/latest', {
                resolver: async () => {
                  resolverCalled = true;
                  return [{ address: '93.184.216.34', family: 4 }];
                },
              });
            } catch {
              // Caller tries to swallow the stage refusal — runCommandStage must still abort!
            }
            return 'should-never-commit';
          },
        ),
      (err: { status?: number; code?: string }) => err.status === 409 && err.code === 'SANDBOX_STAGE_UNSAFE',
    );
    assert.equal(resolverCalled, false, 'safeFetch must abort before DNS resolution inside runCommandStage');
  });

  test('browser fetchWithTimeout aborts stalled body streams and runCommand preserves x-request-id on 500', async () => {
    const origFetch = globalThis.fetch;
    try {
      // Simulate a server that returns 200 headers immediately, then stalls forever while streaming body
      globalThis.fetch = (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start() {
              // Never enqueue or close
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      const wrapped = await fetchWithTimeout('/api/v1/ai/slow', { method: 'POST' }, 50);
      await assert.rejects(() => wrapped.json(), FetchTimeoutError);
    } finally {
      globalThis.fetch = origFetch;
    }

    // Exercise real HTTP call via runCommand against local 500 endpoint to verify F-22 x-request-id preservation
    await assert.rejects(
      () =>
        runCommand({
          path: `http://127.0.0.1:${upstreamPort}/api/v1/fail-with-req-id`,
          method: 'POST',
          body: { probe: true },
          token: null,
        }),
      (err: unknown) =>
        err instanceof ServerCommandError &&
        err.status === 500 &&
        err.requestId === 'req_sec13l_500_trace',
    );
  });
});

describe('SEC-13(l) Part 2 — All 78 sql-function-definition surfaces & PostgreSQL catalog audit', () => {
  /** Three helpers created in `public` in Sep 2026 and moved to `private` by 20261013030000_private_helpers.sql. */
  const MOVED_TO_PRIVATE = new Set(['public.lf_ws_role', 'public.lf_mfa_ok', 'public.lf_assert_table']);

  /** Pure `init.sql` SECURITY INVOKER helpers whose `search_path = ''` was pinned in 20260924200000_harden_functions.sql. */
  const HARDENED_VIA_ALTER_MIGRATION = new Set([
    'public.lf_claims',
    'public.lf_is_client',
    'public.lf_uid',
    'public.lf_email',
    'public.lf_is_platform_admin',
    'public.lf_set_path',
    'public.lf_deep_merge',
    'public.lf_apply_patch',
  ]);

  test('all 78 sql-function-definition surfaces resolve cleanly across migrations and 100% of final functions pin search_path', () => {
    const sqlSurfaces = ALL_SURFACES.filter((entry) => entry.kind === 'sql-function-definition');
    assert.equal(sqlSurfaces.length, 78, `Expected 78 sql-function-definition surfaces, got ${sqlSurfaces.length}`);

    const byOperation = new Map<string, typeof sqlSurfaces>();
    for (const surface of sqlSurfaces) {
      const list = byOperation.get(surface.operation) ?? [];
      list.push(surface);
      byOperation.set(surface.operation, list);
    }
    assert.equal(byOperation.size, 52, `Expected 52 distinct declared SQL operations, got ${byOperation.size}`);

    const hardenSql = fs.readFileSync('supabase/migrations/20260924200000_harden_functions.sql', 'utf8');
    const privateMoveSql = fs.readFileSync('supabase/migrations/20261013030000_private_helpers.sql', 'utf8');

    for (const moved of MOVED_TO_PRIVATE) {
      const shortName = moved.replace(/^public\./, '');
      assert.match(privateMoveSql, new RegExp(`alter\\s+function\\s+public\\.${shortName}\\b[^;]*set\\s+schema\\s+private`, 'i'));
    }

    let finalDefinerCount = 0;
    for (const [op, defs] of byOperation.entries()) {
      const ordered = [...defs].sort((a, b) => a.source.localeCompare(b.source) || a.line - b.line);
      const latest = ordered[ordered.length - 1];
      const lines = fs.readFileSync(latest.source, 'utf8').split('\n');
      const headerWindow = lines.slice(latest.line - 1, latest.line + 30).join('\n');
      const hasInlineSearchPath = /\bset\s+search_path\b/i.test(headerWindow);

      if (latest.details.securityDefiner === true) {
        finalDefinerCount += 1;
        assert.equal(
          hasInlineSearchPath,
          true,
          `Final SECURITY DEFINER function ${op} (${latest.source}:${latest.line}) MUST pin SET search_path`,
        );
      } else if (!hasInlineSearchPath) {
        assert.ok(
          HARDENED_VIA_ALTER_MIGRATION.has(op),
          `Final SECURITY INVOKER function ${op} (${latest.source}:${latest.line}) lacks inline search_path and is not in harden_functions.sql`,
        );
        const shortName = op.replace(/^public\./, '');
        assert.match(hardenSql, new RegExp(`alter\\s+function\\s+public\\.${shortName}\\b[^;]*set\\s+search_path\\s*=\\s*''`, 'i'));
      }
    }
    assert.equal(finalDefinerCount, 20, `Expected 20 final SECURITY DEFINER declarations, got ${finalDefinerCount}`);
  });

  describe(
    'SEC-13(l) Live PostgreSQL pg_proc catalog, search_path, & anon/authenticated privilege verification',
    { skip: !process.env.LF_TEST_DATABASE_URL },
    () => {
      let ctx: Sec13LiveContext;

      before(async () => {
        ctx = await bootSec13LiveContext('sec13l_sql');
      });

      after(async () => {
        if (ctx) await ctx.close();
      });

      test('live pg_proc matches all 51 deployed routines, pins search_path on 100%, and denies anon/authenticated direct execution of every public SECURITY DEFINER routine', async () => {
        const sqlSurfaces = ALL_SURFACES.filter((entry) => entry.kind === 'sql-function-definition');
        const expectedFinalSchemaByOp = new Map<string, { schema: string; name: string; definer: boolean }>();
        const grouped = new Map<string, typeof sqlSurfaces>();
        for (const s of sqlSurfaces) {
          const list = grouped.get(s.operation) ?? [];
          list.push(s);
          grouped.set(s.operation, list);
        }
        for (const [op, defs] of grouped.entries()) {
          const ordered = [...defs].sort((a, b) => a.source.localeCompare(b.source) || a.line - b.line);
          const latest = ordered[ordered.length - 1];
          const [rawSchema, rawName] = op.split('.');
          const finalSchema = MOVED_TO_PRIVATE.has(op) ? 'private' : rawSchema;
          const finalKey = `${finalSchema}.${rawName}`;
          // Note: public.lf_mfa_ok moved to private.lf_mfa_ok and was later replaced in 20261013040000_require_two_step.sql
          if (!expectedFinalSchemaByOp.has(finalKey) || rawSchema === 'private') {
            expectedFinalSchemaByOp.set(finalKey, {
              schema: finalSchema,
              name: rawName,
              definer: Boolean(latest.details.securityDefiner),
            });
          }
        }
        assert.equal(expectedFinalSchemaByOp.size, 51, `Expected 51 deployed routines, got ${expectedFinalSchemaByOp.size}`);

        const client = await ctx.db.pool.connect();
        try {
          const { rows } = await client.query<{
            schema: string;
            name: string;
            prosecdef: boolean;
            proconfig: string[] | null;
            rettype: string;
            anon_exec: boolean;
            auth_exec: boolean;
          }>(`
            SELECT n.nspname AS schema,
                   p.proname AS name,
                   p.prosecdef,
                   p.proconfig,
                   pg_catalog.format_type(p.prorettype, NULL) AS rettype,
                   has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
                   has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec
              FROM pg_proc p
              JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname IN ('private', 'public', 'sandbox')
               AND p.prokind = 'f'
               AND (n.nspname IN ('private', 'sandbox') OR p.proname LIKE 'lf_%')
          `);

          const deployedMap = new Map(rows.map((r) => [`${r.schema}.${r.name}`, r]));

          // 1. None of the 3 moved helpers remain in `public`
          for (const moved of MOVED_TO_PRIVATE) {
            assert.equal(deployedMap.has(moved), false, `${moved} should have been moved to schema private`);
          }

          // 2. Every expected routine exists in pg_proc with matching prosecdef and pinned search_path
          for (const [key, expected] of expectedFinalSchemaByOp.entries()) {
            const actual = deployedMap.get(key);
            assert.ok(actual, `Missing deployed SQL function in pg_proc: ${key}`);
            assert.equal(actual.prosecdef, expected.definer, `SECURITY DEFINER mismatch on ${key}`);
            assert.ok(
              Array.isArray(actual.proconfig) && actual.proconfig.some((cfg) => cfg.startsWith('search_path=')),
              `Deployed SQL function ${key} lacks pinned search_path in pg_proc.proconfig: ${JSON.stringify(actual.proconfig)}`,
            );
          }

          // 3. Schema USAGE denied to `anon` on `private` and `sandbox`, and `anon` denied EXECUTE on all 4 write RPCs + all sandbox functions
          const schemaPriv = await client.query<{ priv_private: boolean; priv_sandbox: boolean }>(`
            SELECT has_schema_privilege('anon', 'private', 'USAGE') AS priv_private,
                   has_schema_privilege('anon', 'sandbox', 'USAGE') AS priv_sandbox
          `);
          assert.equal(schemaPriv.rows[0].priv_private, false, 'anon must not have USAGE on schema private');
          assert.equal(schemaPriv.rows[0].priv_sandbox, false, 'anon must not have USAGE on schema sandbox');

          for (const writeRpc of ['public.lf_set', 'public.lf_update', 'public.lf_delete', 'public.lf_batch']) {
            const r = deployedMap.get(writeRpc)!;
            assert.equal(r.anon_exec, false, `anon must NOT hold EXECUTE on ${writeRpc}`);
          }
          for (const r of rows.filter((row) => row.schema === 'sandbox')) {
            assert.equal(r.anon_exec, false, `anon must NOT hold EXECUTE on sandbox.${r.name}`);
            assert.equal(r.auth_exec, false, `authenticated must NOT hold EXECUTE on sandbox.${r.name}`);
          }

          // 4. Every SECURITY DEFINER routine in `public` is either a trigger function (rettype = 'trigger',
          //    which PostgreSQL forbids calling directly via SQL) or has EXECUTE revoked from both anon & authenticated
          for (const r of rows.filter((row) => row.schema === 'public' && row.prosecdef)) {
            if (r.rettype !== 'trigger') {
              assert.equal(r.anon_exec, false, `Non-trigger SECURITY DEFINER public.${r.name} must not be executable by anon`);
              assert.equal(r.auth_exec, false, `Non-trigger SECURITY DEFINER public.${r.name} must not be executable by authenticated`);
            }
          }
        } finally {
          client.release();
        }
      });
    },
  );
});
