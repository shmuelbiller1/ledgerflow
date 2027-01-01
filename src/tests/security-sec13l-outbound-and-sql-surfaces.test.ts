/**
 * SEC-13 Slice (l) — Outbound Call Candidates & SQL Function Definitions (92 surfaces)
 *
 * Covers the remaining two non-route/non-mount trust-boundary kinds in `docs/security/authz-inventory.json`:
 *   1. `outbound-call-candidate` (pinned per file below):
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
 *   2. `sql-function-definition` (131 surfaces across 60 migration files -> 73 deployed routines):
 *      - Migration-chain resolution across all 131 definitions (75 declared `schema.name` pairs ->
 *        73 deployed routines after `20261013030000_private_helpers.sql` moves `lf_ws_role`,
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
  // K-35: fetching a received email and its attachment bytes from Resend's own API (never from a URL an email supplied)
  'src/areas/email/server/emailInboxProvider.ts': 3,
  // OPEN-1209: QuickBooks OAuth token exchange/refresh/revoke and Accounting API query/companyInfo, all through safeFetch
  'src/areas/platform/server/quickBooksClient.ts': 5,
  'src/components/admin/AuditLogViewer.tsx': 1,
  'src/components/banking/Banking.tsx': 1,
  'src/components/forensics/Vault.tsx': 1,
  'src/components/hr/PayRunHistory.tsx': 1,
  'src/components/platform/SystemCommandCenterShared.tsx': 1,
  'src/components/platform/settings/BrandingSettings.tsx': 1,
  'src/components/platform/useApiHubModel.ts': 1,
  'src/components/public/FreeInvoiceMaker.tsx': 3,
  'src/components/sales/OrderDeliveryDialog.tsx': 1,
  'src/core/auth/twoStepSetup.ts': 1,
  'src/hooks/useEntityOperations.ts': 1,
  // runs only for the sample company, through the local guest transport; no network I/O
  'src/lib/commandByName.ts': 1,
  'src/lib/db/auth.ts': 27,
  'src/lib/db/client.ts': 1,
  'src/lib/errorTracker.ts': 1,
  'src/lib/fetchWithTimeout.ts': 1,
  'src/lib/runCommand.ts': 1,
  // the page's own files on its own address, for an open tab after an update
  'src/lib/versionFiles.ts': 4,
  'src/server/auth/supabaseAuth.ts': 2,
  'src/server/integrations/inboundWebhookGateway.ts': 1,
  'src/server/integrations/mcpAdapter.ts': 2,
  'src/server/integrations/stripeConnectService.ts': 4,
  // LB-04: reads the charge and transfer behind a payment row; ids come from Stripe, never from a person
  'src/server/integrations/stripeInvoicePayments.ts': 2,
  'src/server/routes/authRoutes.ts': 2,
  'src/server/routes/billingRoutes.ts': 3,
  'src/server/routes/externalDataRoutes.ts': 1,
  'src/server/routes/incomingEventRoutes.ts': 1,
  'src/server/routes/plaidRoutes.ts': 5,
  'src/server/routes/plaidWebhookRoutes.ts': 4,
  'src/server/routes/publicInvoiceRoutes.ts': 1,
  'src/server/routes/stripeWebhookRoutes.ts': 1,
  'src/server/services/FxService.ts': 2,
  'src/server/services/aiBackendService.ts': 11,
  'src/server/services/aiGateway.ts': 2,
  'src/server/services/assistantModels.ts': 1,
  'src/server/services/businessSetup.ts': 1, // the setup plan, through the same traced and limited client as Flo
  'src/server/services/assistantTurn.ts': 2,
  'src/server/services/assistantTurnHandler.ts': 1,
  'src/server/services/freeFxRates.ts': 2,
  'src/server/services/mailer.ts': 4, // three provider sends + the Resend sent-mail retrieval for its RFC Message-ID (K-35 threading)
  'src/server/services/payoutTransferService.ts': 3,
  'src/server/services/receiptOcr.ts': 1,
  'src/server/services/secondSubscription.ts': 6,
  'src/server/services/subscriptionLifecycleService.ts': 1,
  'src/server/services/usTaxLive.ts': 1,
  'src/server/utils/safeFetch.ts': 1,
  'src/services/documentDownloads.ts': 2,
};

/** AST candidates matched by identifier name that execute purely in-memory without network I/O. */
const NON_NETWORK_LOCAL_AST_CANDIDATES = new Set([
  'outbound-call-candidate:src/core/auth/twoStepSetup.ts:decodeJwt#1',
  'outbound-call-candidate:src/hooks/useEntityOperations.ts:transport.execute#1',
  // transport.execute in commandByName runs only for the sample company, through the local guest transport; no network I/O.
  'outbound-call-candidate:src/lib/commandByName.ts:transport.execute#1',
  'outbound-call-candidate:src/server/integrations/inboundWebhookGateway.ts:stripe.split#1',
  // #1470 E04: stateless in-process MCP transport methods; handleRequest parses the current req/res and close tears down the local transport, never an outbound request.
  'outbound-call-candidate:src/server/integrations/mcpAdapter.ts:transport.close#1',
  'outbound-call-candidate:src/server/integrations/mcpAdapter.ts:transport.handleRequest#1',
  'outbound-call-candidate:src/server/routes/incomingEventRoutes.ts:stripe.docs.map#1',
  'outbound-call-candidate:src/server/routes/plaidWebhookRoutes.ts:decodeProtectedHeader#1',
  'outbound-call-candidate:src/server/routes/plaidWebhookRoutes.ts:importJWK#1',
  'outbound-call-candidate:src/server/routes/stripeWebhookRoutes.ts:stripe.webhooks.constructEvent#1',
]);

describe('SEC-13(l) Part 1 — All outbound-call-candidate surfaces & SSRF/egress boundaries', () => {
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

  test('all outbound-call-candidate surfaces match pinned counts, ban raw server fetch(), and ban direct network I/O in commands', () => {
    const outbound = ALL_SURFACES.filter((entry) => entry.kind === 'outbound-call-candidate');

    const actualBySource: Record<string, number> = {};
    for (const entry of outbound) {
      actualBySource[entry.source] = (actualBySource[entry.source] ?? 0) + 1;
    }
    assert.deepEqual(actualBySource, EXPECTED_OUTBOUND_COUNTS_BY_SOURCE);
    assert.equal(actualBySource['src/server/routes/brainRoutes.ts'], undefined, 'disabled legacy analysis performs no outbound model call');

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

    for (const blockedV6 of ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '64:ff9b::10.0.0.1', '2002:7f00:0001::',
      // PR-016: local-use NAT64, IPv4-translated, Teredo, site-local, documentation, and space nobody hands out
      '64:ff9b:1::a00:1', '::ffff:0:169.254.169.254', '2001:0:4136:e378:8000:63bf:3fff:fdd2', 'fec0::1', '2001:db8::1', '3fff::1', '4000::1', '100::1']) {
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

describe('SEC-13(l) Part 2 — All 145 sql-function-definition surfaces & PostgreSQL catalog audit', () => {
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

/**
 * Extract only the attribute clauses of the single `CREATE [OR REPLACE] FUNCTION`
 * statement starting at 1-based `startLine`, stopping at its terminating `;` outside
 * quotes/comments and eliding dollar-quoted function bodies (`$$...$$` / `$tag$...$tag$`)
 * so neither body SQL nor an adjacent statement after `;` can satisfy header checks.
 */
function extractSqlFunctionAttributes(fileText: string, startLine: number): string {
  const lines = fileText.split('\n');
  let offset = 0;
  for (let idx = 0; idx < startLine - 1 && idx < lines.length; idx += 1) {
    offset += lines[idx].length + 1;
  }
  let out = '';
  let i = offset;
  const n = fileText.length;
  while (i < n) {
    const ch = fileText[i];
    // Line comment `-- ...`
    if (ch === '-' && fileText[i + 1] === '-') {
      while (i < n && fileText[i] !== '\n') i += 1;
      out += '\n';
      i += 1;
      continue;
    }
    // Block comment `/* ... */`
    if (ch === '/' && fileText[i + 1] === '*') {
      i += 2;
      while (i < n && !(fileText[i] === '*' && fileText[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }
    // Dollar-quoted body `$$...$$` or `$tag$...$tag$` -> elided from attribute text
    if (ch === '$') {
      const tagMatch = /^\$[A-Za-z0-9_]*\$/.exec(fileText.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const closeIdx = fileText.indexOf(tag, i + tag.length);
        if (closeIdx !== -1) {
          out += ' __FUNCTION_BODY__ ';
          i = closeIdx + tag.length;
          continue;
        }
      }
    }
    // Single-quoted literal `'...'` (kept in output for `SET search_path TO 'public'`,
    // while ignoring any `;` inside the literal)
    if (ch === "'") {
      out += ch;
      i += 1;
      while (i < n) {
        const c = fileText[i];
        out += c;
        i += 1;
        if (c === "'" && fileText[i] === "'") {
          out += fileText[i];
          i += 1;
          continue;
        }
        if (c === "'") break;
      }
      continue;
    }
    if (ch === ';') {
      break;
    }
    out += ch;
    i += 1;
  }
  return out;
}

  test('all 145 sql-function-definition surfaces resolve cleanly across migrations and 100% of final functions pin search_path', () => {
        const sqlSurfaces = ALL_SURFACES.filter((entry) => entry.kind === 'sql-function-definition');
        // 130th: 20261231000000_credit_note_lines_shape_guard.sql adds public.lf_credit_note_lines_guard with SET search_path = public.
        // 131st: 20261231030000_journal_line_vendor.sql replaces public.lf_transactions_ledger_integrity with SET search_path = public.
        // The 20270101010000 membership migration replaces two existing helpers, so the
        // historical declaration count grows by two while distinct operations stay unchanged.
        // F-0 (20270101060000_f0_ledger_lines.sql) adds the typed line checks, extractor wrappers,
        // rebuild, trigger/workspace-currency helpers and preflight: 12 more declarations (7 new operations).
        assert.equal(sqlSurfaces.length, 145, `Expected 145 sql-function-definition surfaces, got ${sqlSurfaces.length}`);

    // Guard helper sanity: semicolon boundary prevents adjacent function bleed
    const syntheticAdjacent = [
      'CREATE OR REPLACE FUNCTION public.f_one() RETURNS int LANGUAGE sql AS $$ select 1 $$;',
      "CREATE OR REPLACE FUNCTION public.f_two() RETURNS int LANGUAGE sql SET search_path = '' AS $$ select 2 $$;",
    ].join('\n');
    assert.equal(/\bset\s+search_path\b/i.test(extractSqlFunctionAttributes(syntheticAdjacent, 1)), false);
    assert.equal(/\bset\s+search_path\b/i.test(extractSqlFunctionAttributes(syntheticAdjacent, 2)), true);

    const byOperation = new Map<string, typeof sqlSurfaces>();
    for (const surface of sqlSurfaces) {
      const list = byOperation.get(surface.operation) ?? [];
      list.push(surface);
      byOperation.set(surface.operation, list);
    }
    assert.equal(byOperation.size, 83, `Expected 83 distinct declared SQL operations, got ${byOperation.size}`);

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
      const fileText = fs.readFileSync(latest.source, 'utf8');
      const attrClause = extractSqlFunctionAttributes(fileText, latest.line);
      const hasInlineSearchPath = /\bset\s+search_path\s*(?:=|\bto\b)\s*(?:''|'public'|public\b)/i.test(attrClause);

      if (latest.details.securityDefiner === true) {
        finalDefinerCount += 1;
        assert.equal(
          hasInlineSearchPath,
          true,
          `Final SECURITY DEFINER function ${op} (${latest.source}:${latest.line}) MUST pin SET search_path to '' or public`,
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
    assert.equal(finalDefinerCount, 31, `Expected 31 final SECURITY DEFINER declarations, got ${finalDefinerCount}`);
  });

  describe(
    'SEC-13(l) Migrated Test PostgreSQL pg_proc catalog, overload-keyed search_path/ACL audit, & live role invocation (hosted deployment drift tracked separately via deploymentVerified: false)',
    { skip: !process.env.LF_TEST_DATABASE_URL },
    () => {
      let ctx: Sec13LiveContext;

      before(async () => {
        ctx = await bootSec13LiveContext('sec13l_sql');
      });

      after(async () => {
        if (ctx) await ctx.close();
      });

      test('migrated pg_proc keyed by (schema, name, identity_args) matches all 81 routines, pins approved search_path ("" or public), and enforces PUBLIC/anon/authenticated EXECUTE revocations', async () => {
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
        assert.equal(expectedFinalSchemaByOp.size, 81, `Expected 81 deployed routines, got ${expectedFinalSchemaByOp.size}`);

        const APPROVED_SEARCH_PATHS = new Set(['', 'public']);
        const REVOKED_PUBLIC_NON_TRIGGER_SIGS = [
          'public.lf_period_open(ws text, d text)',
          'public.lf_rebuild_workspace_transaction_lines(target_ws text)',
          'public.lf_workspace_books_currency(ws text)',
          'public.lf_extract_transaction_lines(tx_id text, ws text, data jsonb)',
          'public.lf_extract_transaction_lines_in(tx_id text, ws text, data jsonb, books_currency text)',
          'public.lf_tx_is_postable(tx_id text, ws text, data jsonb)',
        ];

        const client = await ctx.db.pool.connect();
        try {
          const { rows } = await client.query<{
            schema: string;
            name: string;
            identity_args: string;
            prosecdef: boolean;
            proconfig: string[] | null;
            rettype: string;
            public_exec: boolean;
            anon_exec: boolean;
            auth_exec: boolean;
          }>(`
            SELECT n.nspname AS schema,
                   p.proname AS name,
                   pg_catalog.pg_get_function_identity_arguments(p.oid) AS identity_args,
                   p.prosecdef,
                   p.proconfig,
                   pg_catalog.format_type(p.prorettype, NULL) AS rettype,
                   has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
                   has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
                   has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec
              FROM pg_proc p
              JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname IN ('private', 'public', 'sandbox')
               AND p.prokind = 'f'
               AND (n.nspname IN ('private', 'sandbox') OR p.proname LIKE 'lf_%')
          `);

          const byOverloadSig = new Map<string, (typeof rows)[number]>();
          const overloadsByBaseName = new Map<string, Array<(typeof rows)[number]>>();
          for (const r of rows) {
            const sig = `${r.schema}.${r.name}(${r.identity_args})`;
            assert.equal(byOverloadSig.has(sig), false, `Duplicate overload signature in pg_proc: ${sig}`);
            byOverloadSig.set(sig, r);
            const baseKey = `${r.schema}.${r.name}`;
            const list = overloadsByBaseName.get(baseKey) ?? [];
            list.push(r);
            overloadsByBaseName.set(baseKey, list);
          }

          // 1. None of the 3 moved helpers remain in `public` under any overload
          for (const moved of MOVED_TO_PRIVATE) {
            assert.equal(overloadsByBaseName.has(moved), false, `${moved} should have been moved to schema private`);
          }

          // 2. Every expected routine has an exact single overload with matching prosecdef and approved search_path ('' or 'public')
          assert.equal(overloadsByBaseName.size, 81, `Expected 81 distinct routine base names in pg_proc, got ${overloadsByBaseName.size}`);
          for (const [key, expected] of expectedFinalSchemaByOp.entries()) {
            const overloads = overloadsByBaseName.get(key);
            assert.ok(overloads && overloads.length > 0, `Missing deployed SQL function in pg_proc: ${key}`);
            assert.equal(
              overloads.length,
              1,
              `Unexpected multiple overloads for ${key}: ${overloads.map((o) => `${o.schema}.${o.name}(${o.identity_args})`).join(', ')}`,
            );
            const actual = overloads[0];
            assert.equal(actual.prosecdef, expected.definer, `SECURITY DEFINER mismatch on ${actual.schema}.${actual.name}(${actual.identity_args})`);
            const spConfigs = (actual.proconfig ?? []).filter((cfg) => cfg.startsWith('search_path='));
            assert.equal(
              spConfigs.length,
              1,
              `Deployed SQL function ${actual.schema}.${actual.name}(${actual.identity_args}) must pin search_path in pg_proc.proconfig: ${JSON.stringify(actual.proconfig)}`,
            );
            const normalizedSearchPath = spConfigs[0].slice('search_path='.length).replace(/^['"]|['"]$/g, '');
            assert.ok(
              APPROVED_SEARCH_PATHS.has(normalizedSearchPath),
              `Unapproved search_path=${JSON.stringify(normalizedSearchPath)} on ${actual.schema}.${actual.name}(${actual.identity_args})`,
            );
          }

          // 3. Schema USAGE denied to `anon` on `private` and `sandbox`, and to `authenticated` on `sandbox`
          const schemaPriv = await client.query<{
            anon_private: boolean;
            anon_sandbox: boolean;
            auth_sandbox: boolean;
          }>(`
            SELECT has_schema_privilege('anon', 'private', 'USAGE') AS anon_private,
                   has_schema_privilege('anon', 'sandbox', 'USAGE') AS anon_sandbox,
                   has_schema_privilege('authenticated', 'sandbox', 'USAGE') AS auth_sandbox
          `);
          assert.equal(schemaPriv.rows[0].anon_private, false, 'anon must not have USAGE on schema private');
          assert.equal(schemaPriv.rows[0].anon_sandbox, false, 'anon must not have USAGE on schema sandbox');
          assert.equal(schemaPriv.rows[0].auth_sandbox, false, 'authenticated must not have USAGE on schema sandbox');

          for (const writeRpc of ['public.lf_set', 'public.lf_update', 'public.lf_delete', 'public.lf_batch']) {
            for (const r of overloadsByBaseName.get(writeRpc) ?? []) {
              assert.equal(r.public_exec, false, `PUBLIC must NOT hold EXECUTE on ${r.schema}.${r.name}(${r.identity_args})`);
              assert.equal(r.anon_exec, false, `anon must NOT hold EXECUTE on ${r.schema}.${r.name}(${r.identity_args})`);
            }
          }
          for (const r of rows.filter((row) => row.schema === 'sandbox')) {
            const sig = `${r.schema}.${r.name}(${r.identity_args})`;
            assert.equal(r.public_exec, false, `PUBLIC must NOT hold EXECUTE on ${sig}`);
            assert.equal(r.anon_exec, false, `anon must NOT hold EXECUTE on ${sig}`);
            assert.equal(r.auth_exec, false, `authenticated must NOT hold EXECUTE on ${sig}`);
          }

          // 4. Explicit per-signature revocation check on non-trigger internal/maintenance routines in `public`
          for (const sig of REVOKED_PUBLIC_NON_TRIGGER_SIGS) {
            const r = byOverloadSig.get(sig);
            assert.ok(r, `Expected signature ${sig} in pg_proc; found: ${[...byOverloadSig.keys()].filter((k) => k.startsWith(sig.split('(')[0])).join(', ')}`);
            assert.equal(r.public_exec, false, `PUBLIC must NOT hold EXECUTE on ${sig}`);
            assert.equal(r.anon_exec, false, `anon must NOT hold EXECUTE on ${sig}`);
            assert.equal(r.auth_exec, false, `authenticated must NOT hold EXECUTE on ${sig}`);
          }

          // 5. Every non-trigger SECURITY DEFINER routine in `public` has EXECUTE revoked from PUBLIC, anon, and authenticated;
          //    every trigger SECURITY DEFINER routine in `public` returns `trigger` with 0 args (PostgreSQL kernel-refuses direct SQL calls with 0A000).
          for (const r of rows.filter((row) => row.schema === 'public' && row.prosecdef)) {
            const sig = `${r.schema}.${r.name}(${r.identity_args})`;
            if (r.rettype === 'trigger') {
              assert.equal(r.identity_args, '', `Trigger SECURITY DEFINER ${sig} must take zero SQL arguments`);
            } else {
              assert.equal(r.public_exec, false, `PUBLIC must NOT hold EXECUTE on non-trigger SECURITY DEFINER ${sig}`);
              assert.equal(r.anon_exec, false, `anon must NOT hold EXECUTE on non-trigger SECURITY DEFINER ${sig}`);
              assert.equal(r.auth_exec, false, `Non-trigger SECURITY DEFINER ${sig} must not be executable by authenticated`);
            }
          }
        } finally {
          client.release();
        }
      });

      test('live SQL invocation under ROLE authenticated & ROLE anon enforces positive membership/RLS reads, cross-tenant denial, MFA aal1 gate, and CMD-1/revoked routine denials', async () => {
        const client = await ctx.db.pool.connect();
        try {
          await client.query('BEGIN');
          try {
            const { rows: ownerEmailRows } = await client.query<{ email: string }>(
              'SELECT email FROM auth.users WHERE id = $1::uuid',
              [ctx.uids.ownerA],
            );
            const ownerAEmail = ownerEmailRows[0]?.email ?? 'ownerA@ledgerflow.test';

            // Seed one customer in tenant A and one in tenant B via server privileges inside the rolled-back tx
            await client.query(
              `SELECT public.lf_set('customers', 'sec13l_cust_a', $1::jsonb, false),
                      public.lf_set('customers', 'sec13l_cust_b', $2::jsonb, false)`,
              [
                JSON.stringify({ workspaceId: ctx.wsA, name: 'Tenant A Customer' }),
                JSON.stringify({ workspaceId: ctx.wsB, name: 'Tenant B Customer' }),
              ],
            );

            // Switch to `authenticated` as ownerA (`aal2`)
            await client.query(
              `SELECT set_config('request.jwt.claims', $1, true)`,
              [
                JSON.stringify({
                  role: 'authenticated',
                  sub: ctx.uids.ownerA,
                  email: ownerAEmail,
                  aal: 'aal2',
                }),
              ],
            );
            await client.query('SET LOCAL ROLE authenticated');

            // 1. Positive authorized SQL helper + RLS evaluations for tenant A vs negative cross-tenant evaluations for tenant B
            const { rows: helperRows } = await client.query<{
              uid: string | null;
              email: string | null;
              is_client: boolean;
              is_admin: boolean;
              member_a: boolean;
              member_b: boolean;
              write_a: boolean;
              write_b: boolean | null;
              admin_a: boolean;
              admin_b: boolean | null;
              ws_role_a: string | null;
              ws_role_b: string | null;
              mfa_ok: boolean;
            }>(
              `SELECT public.lf_uid() AS uid,
                      public.lf_email() AS email,
                      public.lf_is_client() AS is_client,
                      public.lf_is_platform_admin() AS is_admin,
                      public.lf_is_member($1) AS member_a,
                      public.lf_is_member($2) AS member_b,
                      public.lf_can_write($1) AS write_a,
                      public.lf_can_write($2) AS write_b,
                      public.lf_can_admin($1) AS admin_a,
                      public.lf_can_admin($2) AS admin_b,
                      private.lf_ws_role($1) AS ws_role_a,
                      private.lf_ws_role($2) AS ws_role_b,
                      private.lf_mfa_ok() AS mfa_ok`,
              [ctx.wsA, ctx.wsB],
            );
            assert.equal(helperRows[0].uid, ctx.uids.ownerA);
            assert.equal(helperRows[0].email, ownerAEmail);
            assert.equal(helperRows[0].is_client, true);
            assert.equal(helperRows[0].is_admin, false);
            assert.equal(helperRows[0].member_a, true);
            assert.equal(helperRows[0].member_b, false, 'ownerA must not evaluate as member of wsB');
            assert.equal(helperRows[0].write_a, true);
            assert.notEqual(helperRows[0].write_b, true, 'ownerA must never evaluate as writer of wsB');
            assert.equal(helperRows[0].write_b ?? false, false, 'ownerA write_b must be false or SQL NULL (falsy in RLS)');
            assert.equal(helperRows[0].admin_a, true);
            assert.notEqual(helperRows[0].admin_b, true, 'ownerA must never evaluate as admin of wsB');
            assert.equal(helperRows[0].admin_b ?? false, false, 'ownerA admin_b must be false or SQL NULL (falsy in RLS)');
            assert.equal(helperRows[0].ws_role_a, 'owner');
            assert.equal(helperRows[0].ws_role_b, null, 'private.lf_ws_role must return null on non-member workspace');
            assert.equal(helperRows[0].mfa_ok, true);

            // Tenant-isolated RLS SELECT: ownerA sees wsA customer only, never wsB customer
            const { rows: visibleCustomers } = await client.query<{ id: string }>(
              `SELECT id FROM public.customers WHERE id IN ('sec13l_cust_a', 'sec13l_cust_b') ORDER BY id`,
            );
            assert.deepEqual(
              visibleCustomers.map((r) => r.id),
              ['sec13l_cust_a'],
              'RLS SELECT under ROLE authenticated must return wsA row and hide wsB row',
            );

            // Helper to assert SQL statement failure under current role without aborting the outer transaction
            const expectSqlDenied = async (label: string, sql: string, params: unknown[] = []) => {
              await client.query('SAVEPOINT sp_sec13l_denied');
              let failed = false;
              try {
                await client.query(sql, params);
              } catch {
                failed = true;
                await client.query('ROLLBACK TO SAVEPOINT sp_sec13l_denied');
              }
              if (!failed) {
                await client.query('RELEASE SAVEPOINT sp_sec13l_denied');
                assert.fail(`${label}: expected SQL invocation to be denied, but it succeeded`);
              }
              await client.query('RELEASE SAVEPOINT sp_sec13l_denied');
            };

            // 2. Negative privilege/CMD-1 checks under `ROLE authenticated`
            await expectSqlDenied(
              'CMD-1 blocks direct lf_set mutation on own workspace from ROLE authenticated',
              `SELECT public.lf_set('customers', 'sec13l_cli_write_a', $1::jsonb, false)`,
              [JSON.stringify({ workspaceId: ctx.wsA, name: 'Blocked Client Write' })],
            );
            await expectSqlDenied(
              'CMD-1/RLS blocks cross-tenant lf_set mutation on wsB from ROLE authenticated',
              `SELECT public.lf_set('customers', 'sec13l_cli_write_b', $1::jsonb, false)`,
              [JSON.stringify({ workspaceId: ctx.wsB, name: 'Blocked Cross-Tenant Write' })],
            );
            await expectSqlDenied(
              'revoked SECURITY DEFINER public.lf_period_open denied to ROLE authenticated',
              `SELECT public.lf_period_open($1, '2026-06-01')`,
              [ctx.wsA],
            );
            await expectSqlDenied(
              'revoked maintenance public.lf_rebuild_workspace_transaction_lines denied to ROLE authenticated',
              `SELECT public.lf_rebuild_workspace_transaction_lines($1)`,
              [ctx.wsA],
            );
            await expectSqlDenied(
              'revoked helper public.lf_workspace_books_currency denied to ROLE authenticated',
              `SELECT public.lf_workspace_books_currency($1)`,
              [ctx.wsA],
            );
            await expectSqlDenied(
              'sandbox schema function sandbox.active_id denied to ROLE authenticated',
              `SELECT sandbox.active_id()`,
            );
            await expectSqlDenied(
              'trigger function public.lf_guard cannot be invoked directly as SQL',
              `SELECT public.lf_guard()`,
            );
            await expectSqlDenied(
              'trigger function public.lf_rma_guard cannot be invoked directly as SQL',
              `SELECT public.lf_rma_guard()`,
            );

            // 3. MFA two-step gate (`requireTwoStep = true` + `aal1` session) flips `private.lf_mfa_ok()` to false and hides rows
            await client.query('RESET ROLE');
            await client.query(`SELECT set_config('request.jwt.claims', '', true)`);
            await client.query(
              `UPDATE public.workspaces SET data = jsonb_set(data, '{requireTwoStep}', 'true'::jsonb) WHERE id = $1`,
              [ctx.wsA],
            );
            await client.query(
              `SELECT set_config('request.jwt.claims', $1, true)`,
              [
                JSON.stringify({
                  role: 'authenticated',
                  sub: ctx.uids.ownerA,
                  email: ownerAEmail,
                  aal: 'aal1',
                }),
              ],
            );
            await client.query('SET LOCAL ROLE authenticated');
            const { rows: aal1Rows } = await client.query<{ mfa_ok: boolean; visible_cnt: number }>(
              `SELECT private.lf_mfa_ok() AS mfa_ok,
                      (SELECT count(*)::int FROM public.customers WHERE id = 'sec13l_cust_a') AS visible_cnt`,
            );
            assert.equal(aal1Rows[0].mfa_ok, false, 'aal1 session on requireTwoStep workspace must fail lf_mfa_ok()');
            assert.equal(aal1Rows[0].visible_cnt, 0, 'aal1 session on requireTwoStep workspace must not read protected rows');

            // 4. `ROLE anon` cannot execute write RPCs or private helpers
            await client.query('RESET ROLE');
            await client.query(`SELECT set_config('request.jwt.claims', '{"role":"anon"}', true)`);
            await client.query('SET LOCAL ROLE anon');
            await expectSqlDenied(
              'ROLE anon denied EXECUTE on public.lf_set',
              `SELECT public.lf_set('customers', 'sec13l_anon_write', '{}'::jsonb, false)`,
            );
            await expectSqlDenied(
              'ROLE anon denied USAGE/EXECUTE on private.lf_ws_role',
              `SELECT private.lf_ws_role($1)`,
              [ctx.wsA],
            );
          } finally {
            await client.query('ROLLBACK');
          }
        } finally {
          client.release();
        }
      });
    },
  );
});
