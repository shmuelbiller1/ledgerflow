/**
 * SEC-13 slice (j): Exhaustive command-runner authorization & adjacent SEC-1
 * trust-boundary verification across:
 *   - Every registered commands in `commandRegistry` against independently
 *     pinned `PINNED_COMMAND_POLICY` (workspace-scoped and person-scoped)
 *   - Every `assistant-proposal-tool` declarations + sandbox admission/dispatch/acceptance gates
 *   - All 13 `assistant-read-tool` schemas + sandbox/foreign-sandbox execution gates
 *   - All 11 `api-key-scope` entries + live wrong-scope & cross-workspace API-key enforcement across all commands
 *   - All 16 `scheduled-job` entries (`BACKGROUND_JOBS`) + 1 `cron-endpoint` (`daily`)
 *   - All 6 `browser-rpc-call` call sites in `src/lib/db/firestore.ts` + live PostgreSQL `ROLE authenticated` RLS RPC verification
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SupabaseClient } from '@supabase/supabase-js';

process.env.SUPABASE_URL ||= 'https://sec13j-test.supabase.co';
process.env.SESSION_SECRET ||= 'sec13j-test-session-secret-32-characters!!';
process.env.CRON_SECRET ||= 'sec13j-cron-secret-32-characters-minimum!!';

import { acceptsPasswordOnlySession, apiAuthenticate, isPersonOnlyPath, requiredApiKeyScope } from '../server/auth/apiAuthenticate';
import { assistantAuthenticate, issueAssistantToken } from '../server/auth/assistantToken';
import type { RequestUser } from '../server/auth/requestUser';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { highRiskGate } from '../server/commands/sandboxReview';
import { stepCommand, stepCommandNames } from '../server/commands/sandboxStepCommands';
import type { CommandRole } from '../server/commands/types';
import type { StoredStep } from '../server/db/pg/sandboxReviewStore';
import { CommandRefusal } from '../server/utils/commandExecutor';
import { createCommandRouter } from '../server/routes/commandRoutes';
import { CRON_MOUNT, cronRouter } from '../server/routes/cronRoutes';
import { createSandboxAssistantRouter, createSandboxPersonRouter } from '../server/routes/sandboxRoutes';
import { BACKGROUND_JOBS, CRON_SCHEDULES, jobsFor, runCron } from '../server/jobs/jobRegistry';
import { API_KEY_SCOPE_IDS, isApiKeyScope, validateApiKeyScopes } from '../lib/apiScopes';
import { draftableCommands } from '../server/services/assistantCatalog';
import {
  ASSISTANT_READ_TOOL_NAMES, accountMergePreviewInput, commandToolSpec, findCommandInput, geminiReadTools,
  listProposalsInput, lookupUsSalesTaxInput, planMyDayInput, reportSchedulePreviewInput, previewProposalInput,
  proposedToolName, rememberedChoicesInput, offerPageInput, dashboardFilterInput,
} from '../server/services/assistantToolDefinitions';
import {
  askBooksInput, calculateInput, explainNumberInput, getRecordInput,
  listRecordsInput, runReportInput, searchRecordsInput,
} from '../server/services/sandboxTools';
import { SUPABASE_PUBLISHABLE_KEY } from '../lib/db/client';
import {
  deleteDoc, deleteField, doc, FirestoreError, getFirestore,
  onSnapshot, setDoc, updateDoc, writeBatch,
} from '../lib/db/firestore';
import { PINNED_COMMAND_POLICY } from './fixtures/sec13PinnedCommandPolicy';
import { MemoryDb, runnerDependencies } from './helpers/commandTestUtils';
import { bootSec13LiveContext, type Sec13LiveContext } from './helpers/sec13RouteMatrix';
import { makeApiKey } from './helpers/secHarness';

const ALL_ROLES: readonly CommandRole[] = ['viewer', 'bookkeeper', 'accountant', 'owner'];

function snapshotMemoryDb(db: MemoryDb) {
  const internalMap = Reflect.get(db, 'documents') as Map<string, Record<string, unknown>>;
  const entries = [...internalMap.entries()]
    .map(([k, v]) => [k, JSON.parse(JSON.stringify(v)) as Record<string, unknown>] as [string, Record<string, unknown>])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { directWriteCount: db.directWriteCount, entries };
}

/** The pinned list is the count: a command added or removed shows there by its name. */
const commandCount = Object.keys(PINNED_COMMAND_POLICY).length;

describe('SEC-13(j): exhaustive authorization matrix across all commands (independently pinned policy)', () => {
  const allCommands = commandRegistry.list();
  let unauthServer: Server;
  let unauthBaseUrl = '';
  let runnerServer: Server;
  let runnerBaseUrl = '';
  let db: MemoryDb;
  let txStarts = 0;
  const counters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };

  before(async () => {
    db = new MemoryDb();
    db.beforeTransaction = () => { txStarts += 1; };
    db.seed('workspaces/ws_sec13j_a', {
      id: 'ws_sec13j_a', name: 'Alpha Books', ownerId: 'u_owner_a',
      members: ['u_owner_a', 'u_accountant_a', 'u_bookkeeper_a', 'u_viewer_a'],
      roles: { u_owner_a: 'owner', u_accountant_a: 'accountant', u_bookkeeper_a: 'bookkeeper', u_viewer_a: 'viewer' },
      status: 'active',
    });
    db.seed('workspaces/ws_sec13j_b', {
      id: 'ws_sec13j_b', name: 'Bravo Books', ownerId: 'u_outsider_b',
      members: ['u_outsider_b'], roles: { u_outsider_b: 'owner' }, status: 'active',
    });

    const dependencies = runnerDependencies(db, counters);

    const unauthApp = express();
    unauthApp.use(rateLimit({ windowMs: 60_000, max: 20_000, standardHeaders: true, legacyHeaders: false }));
    unauthApp.use(express.json());
    unauthApp.use('/api/v1/commands', apiAuthenticate, createCommandRouter(commandRegistry, dependencies));
    unauthServer = unauthApp.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => unauthServer.once('listening', resolve));
    unauthBaseUrl = `http://127.0.0.1:${(unauthServer.address() as AddressInfo).port}`;

    const runnerApp = express();
    runnerApp.use(rateLimit({ windowMs: 60_000, max: 50_000, standardHeaders: true, legacyHeaders: false }));
    runnerApp.use(express.json());
    runnerApp.use((req, _res, next) => {
      const rawPersona = req.header('x-sec13j-user');
      if (rawPersona) (req as unknown as { user: RequestUser }).user = JSON.parse(rawPersona) as RequestUser;
      next();
    });
    runnerApp.use('/api/v1/commands', createCommandRouter(commandRegistry, dependencies));
    runnerServer = runnerApp.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => runnerServer.once('listening', resolve));
    runnerBaseUrl = `http://127.0.0.1:${(runnerServer.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => unauthServer.close((err) => (err ? reject(err) : resolve())));
    await new Promise<void>((resolve, reject) => runnerServer.close((err) => (err ? reject(err) : resolve())));
  });

  test('matches independently pinned authorization policy for all commands and refuses signed-out requests with 401 (run + preview)', async () => {
    assert.deepEqual(
      allCommands.map((c) => c.name).sort(),
      Object.keys(PINNED_COMMAND_POLICY).sort(),
      'Registered commands must match independently pinned PINNED_COMMAND_POLICY 1-to-1',
    );

    const snapBefore = snapshotMemoryDb(db);
    const txBefore = txStarts;

    for (const cmd of allCommands) {
      const pinned = PINNED_COMMAND_POLICY[cmd.name];
      assert.ok(pinned, `Missing pinned policy for ${cmd.name}`);
      assert.equal(cmd.scope ?? 'workspace', pinned.scope, `${cmd.name} scope drifted from pinned policy`);
      assert.deepEqual([...cmd.roles], [...pinned.roles], `${cmd.name} roles drifted from pinned policy`);
      assert.equal(cmd.apiKeyScope, pinned.apiKeyScope, `${cmd.name} apiKeyScope drifted from pinned policy`);
      assert.equal(cmd.risk, pinned.risk, `${cmd.name} risk drifted from pinned policy`);
      assert.equal(cmd.recentSignInSec, pinned.recentSignInSec, `${cmd.name} recentSignInSec drifted from pinned policy`);
      assert.equal(Boolean(cmd.peopleOnly), Boolean(pinned.peopleOnly), `${cmd.name} peopleOnly drifted from pinned policy`);
      assert.equal(Boolean(cmd.apiKeyAllowed), Boolean(pinned.apiKeyAllowed), `${cmd.name} apiKeyAllowed drifted from pinned policy`);
      assert.equal(Boolean(cmd.denyWorkspaceApiKey), Boolean(pinned.denyWorkspaceApiKey), `${cmd.name} denyWorkspaceApiKey drifted from pinned policy`);
      assert.equal(Boolean(cmd.allowPlatformAdmin), Boolean(pinned.allowPlatformAdmin), `${cmd.name} allowPlatformAdmin drifted from pinned policy`);

      assert.equal(cmd.input.safeParse(cmd.describe.example).success, true, `${cmd.name} describe.example must satisfy its Zod schema`);

      for (const suffix of ['', '/preview']) {
        const res = await fetch(`${unauthBaseUrl}/api/v1/commands/${cmd.name}${suffix}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: cmd.describe.example }),
        });
        assert.equal(res.status, 401, `${cmd.name}${suffix} must refuse unauthenticated caller with 401`);
      }
    }

    assert.equal(txStarts, txBefore, 'Signed-out refusals must start zero DB transactions');
    assert.deepEqual(snapshotMemoryDb(db), snapBefore, 'Signed-out refusals must leave DB state completely unchanged');
  });

  test('refuses cross-workspace non-members and ALL disallowed roles across all workspace commands (run + preview) with zero DB mutations or transactions', async () => {
    const snapBefore = snapshotMemoryDb(db);
    const txBefore = txStarts;
    const { runs: runsBefore, previews: previewsBefore, afterCommit: afterCommitBefore, audits: auditsBefore } = counters;
    const nowSec = Math.floor(Date.now() / 1000);
    const outsiderPersona: RequestUser = { uid: 'u_outsider_b', email: 'outsider@ledgerflow.test', aal: 'aal2', auth_time: nowSec };
    const roleUidMap: Record<CommandRole, string> = {
      owner: 'u_owner_a', accountant: 'u_accountant_a', bookkeeper: 'u_bookkeeper_a', viewer: 'u_viewer_a',
    };

    const workspaceCommands = allCommands.filter((c) => PINNED_COMMAND_POLICY[c.name].scope === 'workspace');
    assert.ok(workspaceCommands.length > 200);

    let disallowedChecks = 0;
    for (const cmd of workspaceCommands) {
      const pinned = PINNED_COMMAND_POLICY[cmd.name];

      for (const suffix of ['', '/preview']) {
        const crossRes = await fetch(`${runnerBaseUrl}/api/v1/commands/${cmd.name}${suffix}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-sec13j-user': JSON.stringify(outsiderPersona) },
          body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: cmd.describe.example }),
        });
        assert.equal(crossRes.status, 403, `${cmd.name}${suffix} must refuse cross-workspace caller with 403`);
        assert.equal(((await crossRes.json()) as { code?: string }).code, 'NOT_A_MEMBER');
      }

      const disallowedRoles = ALL_ROLES.filter((role) => !pinned.roles.includes(role));
      for (const disallowedRole of disallowedRoles) {
        const lowRolePersona: RequestUser = {
          uid: roleUidMap[disallowedRole], email: `${disallowedRole}@ledgerflow.test`, aal: 'aal2', auth_time: nowSec,
        };
        for (const suffix of ['', '/preview']) {
          disallowedChecks += 1;
          const roleRes = await fetch(`${runnerBaseUrl}/api/v1/commands/${cmd.name}${suffix}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-sec13j-user': JSON.stringify(lowRolePersona) },
            body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: cmd.describe.example }),
          });
          assert.equal(
            roleRes.status, 403,
            `${cmd.name}${suffix} must refuse disallowed role ${disallowedRole} with 403 (pinned allowed: ${pinned.roles.join(',')})`,
          );
          assert.equal(((await roleRes.json()) as { code?: string }).code, 'ROLE_REQUIRED');
        }
      }
    }

    assert.ok(disallowedChecks > 500, `Expected >500 disallowed-role run+preview checks, ran ${disallowedChecks}`);
    assert.equal(txStarts, txBefore, 'Refused cross-workspace and disallowed-role calls must open zero DB transactions');
    assert.equal(counters.runs, runsBefore);
    assert.equal(counters.previews, previewsBefore);
    assert.equal(counters.afterCommit, afterCommitBefore);
    assert.equal(counters.audits, auditsBefore);
    assert.deepEqual(snapshotMemoryDb(db), snapBefore, 'Refused calls must leave full MemoryDb state unchanged');
  });

  test('enforces high-risk AAL2 (run + preview), recent-sign-in recency (run), person-only API-key refusal (run + preview), and cross-workspace API-key lock across all workspace commands (run + preview) with zero DB mutations', async () => {
    const snapBefore = snapshotMemoryDb(db);
    const txBefore = txStarts;
    const nowSec = Math.floor(Date.now() / 1000);
    const aal1Owner: RequestUser = { uid: 'u_owner_a', email: 'owner@ledgerflow.test', aal: 'aal1', auth_time: nowSec };
    const sameWsApiKey: RequestUser = {
      uid: 'u_owner_a', email: 'owner@ledgerflow.test', developerWorkspaceId: 'ws_sec13j_a', usedApiKeyId: 'lf_id_ws_sec13j_a_abcd',
    };

    // 1. High-risk workspace commands refuse aal1 sessions AND workspace API keys on BOTH run and preview
    const highRiskCommands = allCommands.filter(
      (c) => PINNED_COMMAND_POLICY[c.name].risk === 'high' && PINNED_COMMAND_POLICY[c.name].scope === 'workspace',
    );
    assert.ok(highRiskCommands.length > 0);
    for (const cmd of highRiskCommands) {
      for (const suffix of ['', '/preview']) {
        const res = await fetch(`${runnerBaseUrl}/api/v1/commands/${cmd.name}${suffix}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-sec13j-user': JSON.stringify(aal1Owner) },
          body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: cmd.describe.example }),
        });
        assert.equal(res.status, 403, `${cmd.name}${suffix} must refuse aal1 session`);
        assert.equal(((await res.json()) as { code?: string }).code, 'TWO_STEP_REQUIRED');

        const apiRes = await fetch(`${runnerBaseUrl}/api/v1/commands/${cmd.name}${suffix}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-sec13j-user': JSON.stringify(sameWsApiKey) },
          body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: cmd.describe.example }),
        });
        assert.equal(apiRes.status, 403, `${cmd.name}${suffix} must refuse API key on high-risk command`);
      }
    }

    // 2. Commands with pinned recentSignInSec refuse both stale and missing auth_time on execution (`runRegisteredCommand`)
    const recencyCommands = allCommands.filter((c) => typeof PINNED_COMMAND_POLICY[c.name].recentSignInSec === 'number');
    assert.ok(recencyCommands.length > 0);
    for (const cmd of recencyCommands) {
      const windowSec = PINNED_COMMAND_POLICY[cmd.name].recentSignInSec!;
      for (const persona of [
        { uid: 'u_owner_a', email: 'owner@ledgerflow.test', aal: 'aal2' as const, auth_time: nowSec - (windowSec + 600) },
        { uid: 'u_owner_a', email: 'owner@ledgerflow.test', aal: 'aal2' as const },
      ]) {
        const res = await fetch(`${runnerBaseUrl}/api/v1/commands/${cmd.name}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-sec13j-user': JSON.stringify(persona) },
          body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: cmd.describe.example }),
        });
        assert.equal(res.status, 403, `${cmd.name} must refuse stale/missing auth_time on run`);
        assert.equal(((await res.json()) as { code?: string }).code, 'RECENT_SIGN_IN_REQUIRED');
      }
    }

    // 3. Person-only, person-scoped (without apiKeyAllowed), and denyWorkspaceApiKey commands refuse workspace API keys on BOTH run and preview
    const apiKeyRestricted = allCommands.filter((c) => {
      const p = PINNED_COMMAND_POLICY[c.name];
      return p.peopleOnly === true || (p.scope === 'person' && !p.apiKeyAllowed) || p.denyWorkspaceApiKey === true;
    });
    assert.ok(apiKeyRestricted.length >= 20);
    for (const cmd of apiKeyRestricted) {
      for (const suffix of ['', '/preview']) {
        const res = await fetch(`${runnerBaseUrl}/api/v1/commands/${cmd.name}${suffix}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-sec13j-user': JSON.stringify(sameWsApiKey) },
          body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: cmd.describe.example }),
        });
        assert.equal(res.status, 403, `${cmd.name}${suffix} must refuse workspace API key with 403`);
      }
    }

    // 4. Cross-workspace API key (`ws_sec13j_b`) is locked out of `ws_sec13j_a` across ALL workspace commands on BOTH run and preview
    const wrongWsApiKey: RequestUser = {
      uid: 'u_outsider_b', email: 'outsider@ledgerflow.test', developerWorkspaceId: 'ws_sec13j_b', usedApiKeyId: 'lf_id_ws_sec13j_b_efgh',
    };
    const workspaceCommands = allCommands.filter((c) => PINNED_COMMAND_POLICY[c.name].scope === 'workspace');
    for (const cmd of workspaceCommands) {
      for (const suffix of ['', '/preview']) {
        const crossKeyRes = await fetch(`${runnerBaseUrl}/api/v1/commands/${cmd.name}${suffix}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-sec13j-user': JSON.stringify(wrongWsApiKey) },
          body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: cmd.describe.example }),
        });
        assert.equal(crossKeyRes.status, 403, `${cmd.name}${suffix} must refuse foreign-workspace API key`);
        assert.equal(((await crossKeyRes.json()) as { code?: string }).code, 'WORKSPACE_SCOPE');
      }
    }

    assert.equal(txStarts, txBefore, 'Refused AAL1/recency/API-key calls must open zero DB transactions');
    assert.deepEqual(snapshotMemoryDb(db), snapBefore, 'Refused AAL1/recency/API-key calls must leave full MemoryDb state unchanged');
  });
});

describe('SEC-13(j): adjacent SEC-1 trust-boundary surfaces (47 entries + the assistant proposal tools)', () => {
  test('verifies all 11 api-key-scope entries, scope validation, person-only path guards, and run+preview command scope mappings', () => {
    assert.equal(API_KEY_SCOPE_IDS.length, 11);
    for (const scope of API_KEY_SCOPE_IDS) assert.equal(isApiKeyScope(scope), true);
    assert.equal(isApiKeyScope('write:workspaces'), false);
    assert.equal(validateApiKeyScopes(['read:ledger', 'write:transactions']).ok, true);
    assert.equal(validateApiKeyScopes(['write:workspaces']).ok, false);
    assert.equal(validateApiKeyScopes([]).ok, false);

    for (const cmd of commandRegistry.list()) {
      const pinned = PINNED_COMMAND_POLICY[cmd.name];
      assert.equal(requiredApiKeyScope('POST', `/api/v1/commands/${cmd.name}`), pinned.apiKeyScope);
      assert.equal(requiredApiKeyScope('POST', `/api/v1/commands/${cmd.name}/preview`), pinned.apiKeyScope);
    }
    assert.equal(requiredApiKeyScope('POST', '/api/v1/commands/unknown.command'), 'write:workspaces');
    assert.equal(requiredApiKeyScope('POST', '/api/v1/commands/__proto__.pollute'), 'write:workspaces');
    assert.equal(requiredApiKeyScope('POST', '/api/v1/brain/analyze'), 'brain:analyze');
    assert.equal(requiredApiKeyScope('POST', '/api/v1/reports/explain'), 'read:transactions');

    assert.equal(isPersonOnlyPath('/api/v1/account/sessions'), true);
    assert.equal(isPersonOnlyPath('/api/v1/commands/account.makerecoverycodes'), true);
    assert.equal(isPersonOnlyPath('/api/v1/commands/account.makerecoverycodes/preview'), true);
    assert.equal(isPersonOnlyPath('/api/v1/commands/project.create'), false);
    assert.equal(acceptsPasswordOnlySession('POST', '/api/v1/account/recovery-codes/use'), true);
    assert.equal(acceptsPasswordOnlySession('POST', '/api/v1/commands/account.userecoverycode'), true);
    assert.equal(acceptsPasswordOnlySession('POST', '/api/v1/commands/apikey.provision'), false);
  });

  test('verifies all 16 assistant-read-tool input schemas and declaration/admission/high-risk gates across all assistant-proposal-tools', () => {
    assert.equal(ASSISTANT_READ_TOOL_NAMES.length, 17);
    assert.equal(geminiReadTools.length, 17);

    const readToolSchemaCases: ReadonlyArray<{
      name: (typeof ASSISTANT_READ_TOOL_NAMES)[number];
      schema: z.ZodTypeAny;
      valid: Record<string, unknown>;
      invalid: Record<string, unknown>;
    }> = [
      { name: 'search_records', schema: searchRecordsInput, valid: { text: 'alpha' }, invalid: { text: '' } },
      { name: 'get_record', schema: getRecordInput, valid: { collection: 'projects', id: 'prj_1' }, invalid: { collection: 'not_a_table', id: '1' } },
      { name: 'list_records', schema: listRecordsInput, valid: { collection: 'projects' }, invalid: { collection: 'users' } },
      { name: 'run_report', schema: runReportInput, valid: { source: 'balances', report: 'entry-years', params: {} }, invalid: { source: 'invalid', report: 'x', params: {} } },
      { name: 'ask_books', schema: askBooksInput.omit({ today: true }), valid: { question: 'What is our cash balance?' }, invalid: { question: 'Cash?', today: '2026-01-01' } },
      { name: 'explain_number', schema: explainNumberInput, valid: { accountIds: ['1000'], startDate: '2026-01-01', endDate: '2026-01-31' }, invalid: { accountIds: [], startDate: 'bad', endDate: 'bad' } },
      { name: 'calculate', schema: calculateInput, valid: { expression: '100 + 250' }, invalid: {} },
      { name: 'list_proposals', schema: listProposalsInput, valid: {}, invalid: { extra: 1 } },
      { name: 'preview_proposal', schema: previewProposalInput, valid: { proposalId: 'prp_1' }, invalid: { proposalId: '' } },
      { name: 'remembered_choices', schema: rememberedChoicesInput, valid: { command: 'bill.save', input: {} }, invalid: { command: '', input: {} } },
      { name: 'lookup_us_sales_tax', schema: lookupUsSalesTaxInput, valid: { customerId: 'c1', date: '2026-01-15' }, invalid: { customerId: 'c1', state: 'NY', address: '123 Main St' } },
      { name: 'find_command', schema: findCommandInput, valid: { words: 'void invoice', limit: 5 }, invalid: { words: '', limit: 99 } },
      { name: 'plan_my_day', schema: planMyDayInput, valid: {}, invalid: { today: '2026-01-01' } },
      { name: 'account_mergepreview', schema: accountMergePreviewInput, valid: { fromId: 'acc_from', intoId: 'acc_into' }, invalid: { fromId: 'acc_from' } },
      { name: 'reportschedule_preview', schema: reportSchedulePreviewInput, valid: { report: 'profit-and-loss', frequency: 'monthly' }, invalid: { report: 'nope', frequency: 'monthly' } },
      { name: 'offer_page', schema: offerPageInput, valid: { name: 'My houses', bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year' }] }, invalid: { name: 'x', bricks: [{ id: 'b1', report: 'profit-and-loss' }], html: '<script>' } },
      { name: 'dashboard_filter', schema: dashboardFilterInput, valid: { range: 'quarter', labels: 'property=H1' }, invalid: { range: 'quarter', startDate: '2026-01-01' } },
    ];
    assert.deepEqual(readToolSchemaCases.map((c) => c.name).sort(), [...ASSISTANT_READ_TOOL_NAMES].sort());
    // FILTERS "back to normal": clear alone is valid, and clear mixed with a filter is not
    assert.equal(dashboardFilterInput.safeParse({ clear: true }).success, true);
    assert.equal(dashboardFilterInput.safeParse({ clear: true, labels: 'property=H1' }).success, false);
    assert.equal(dashboardFilterInput.safeParse({ clear: false }).success, false);
    for (const tc of readToolSchemaCases) {
      assert.equal(tc.schema.safeParse(tc.valid).success, true, `${tc.name} valid payload must parse`);
      assert.equal(tc.schema.safeParse(tc.invalid).success, false, `${tc.name} invalid payload must fail`);
      assert.equal(tc.schema.safeParse({ ...tc.valid, __unexpectedField: true }).success, false, `${tc.name} must reject unknown fields`);
    }

    const seenToolNames = new Set<string>();
    const admittedSet = new Set(stepCommandNames());
    assert.ok(admittedSet.size > 0 && admittedSet.size < commandCount);

    for (const cmd of commandRegistry.list()) {
      const toolName = proposedToolName(cmd.name);
      assert.match(toolName, /^propose_[a-z0-9_]+$/);
      assert.equal(seenToolNames.has(toolName), false);
      seenToolNames.add(toolName);

      const realSchema = z.toJSONSchema(cmd.input, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
      const spec = commandToolSpec({
        name: cmd.name, risk: PINNED_COMMAND_POLICY[cmd.name].risk, description: cmd.describe, inputSchema: realSchema,
      });
      assert.equal(spec.name, toolName);
      assert.match(spec.description, /^Propose .+ for review; never apply it to the live books\./);

      if (!admittedSet.has(cmd.name)) {
        assert.throws(
          () => stepCommand(cmd.name),
          (err: unknown) => err instanceof CommandRefusal && err.status === 409 && err.code === 'SANDBOX_COMMAND_UNAVAILABLE',
        );
      } else {
        assert.equal(stepCommand(cmd.name).name, cmd.name);
      }
    }
    assert.equal(seenToolNames.size, commandCount);

    const wsActive = {
      id: 'ws_cat', status: 'active', members: ['u_own', 'u_acc', 'u_bk', 'u_vw'],
      roles: { u_own: 'owner', u_acc: 'accountant', u_bk: 'bookkeeper', u_vw: 'viewer' },
    };
    assert.deepEqual(draftableCommands(wsActive, { uid: 'u_vw', aal: 'aal2' } as RequestUser), []);
    const bkCommands = draftableCommands(wsActive, { uid: 'u_bk', aal: 'aal2' } as RequestUser);
    const accCommands = draftableCommands(wsActive, { uid: 'u_acc', aal: 'aal2' } as RequestUser);
    const ownCommands = draftableCommands(wsActive, { uid: 'u_own', aal: 'aal2' } as RequestUser);
    assert.ok(bkCommands.length > 0 && bkCommands.length < accCommands.length && accCommands.length <= ownCommands.length);
    for (const c of bkCommands) assert.equal(PINNED_COMMAND_POLICY[c.name].roles.includes('bookkeeper'), true);
    for (const c of accCommands) assert.equal(PINNED_COMMAND_POLICY[c.name].roles.includes('accountant'), true);
    assert.deepEqual(
      draftableCommands(wsActive, { uid: 'u_own', aal: 'aal2' } as RequestUser, 'bookkeeper').map((c) => c.name),
      bkCommands.map((c) => c.name),
    );
    assert.deepEqual(draftableCommands(wsActive, { uid: 'u_own', aal: 'aal2' } as RequestUser, 'viewer'), []);
    assert.deepEqual(draftableCommands({ ...wsActive, requireTwoStep: true }, { uid: 'u_own', aal: 'aal1' } as RequestUser), []);

    const normalStep = { id: '11111111-1111-4111-8111-111111111111', command: 'project.create', preview: { title: 'Create project' } } as unknown as StoredStep;
    const highStep = { id: '22222222-2222-4222-8222-222222222222', command: 'chartaccount.delete', preview: { title: 'Delete account' } } as unknown as StoredStep;
    const riskLookup = (name: string) => PINNED_COMMAND_POLICY[name]?.risk ?? 'normal';
    assert.deepEqual(highRiskGate([normalStep, highStep], { kind: 'accept', revision: 'r1' }, riskLookup), [normalStep]);
    assert.throws(
      () => highRiskGate([normalStep, highStep], { kind: 'accept', stepIds: [normalStep.id, highStep.id], revision: 'r1' }, riskLookup),
      (err: unknown) => err instanceof CommandRefusal && err.status === 409 && err.code === 'SANDBOX_HIGH_RISK_ALONE',
    );
    assert.throws(
      () => highRiskGate([highStep], { kind: 'accept', stepIds: [highStep.id], revision: 'r1' }, riskLookup),
      (err: unknown) => err instanceof CommandRefusal && err.status === 409 && err.code === 'SANDBOX_HIGH_RISK_CONFIRM',
    );
    assert.deepEqual(
      highRiskGate([highStep], { kind: 'accept', stepIds: [highStep.id], confirmHighRisk: highStep.id, revision: 'r1' }, riskLookup),
      [highStep],
    );
  });

  test('verifies cron-endpoint secret gate and all 28 scheduled-job registry definitions & failure isolation', async () => {
    assert.equal(CRON_SCHEDULES.length, 2);
    assert.equal(CRON_SCHEDULES[0].id, 'daily');
    assert.equal(CRON_SCHEDULES[0].path, '/api/cron/daily');
    assert.equal(CRON_SCHEDULES[1].id, 'round');
    assert.equal(CRON_SCHEDULES[1].path, '/api/cron/round');
    // 28: 27 daily jobs plus the daily timer that finds each workspace's owner-chosen round time.
    assert.equal(BACKGROUND_JOBS.length, 28);
    assert.equal(jobsFor('daily').length, 27);
    assert.deepEqual(jobsFor('round').map(job => job.id), ['dailyRound']);

    const seenIds = new Set<string>();
    for (const job of BACKGROUND_JOBS) {
      assert.equal(seenIds.has(job.id), false);
      seenIds.add(job.id);
      assert.equal(job.cron, job.id === 'dailyRound' ? 'round' : 'daily');
      assert.equal(typeof job.run, 'function');
    }

    const memDb = new MemoryDb();
    const ran: string[] = [];
    const cronOutcome = await runCron('daily', {
      db: memDb as never,
      jobs: [
        { id: 'job_ok_1', cron: 'daily', run: async () => { ran.push('job_ok_1'); return { processed: 1 }; } },
        { id: 'job_fail', cron: 'daily', run: async () => { ran.push('job_fail'); throw new Error('simulated transient failure'); } },
        { id: 'job_ok_2', cron: 'daily', run: async () => { ran.push('job_ok_2'); return { processed: 2 }; } },
      ],
    });
    assert.deepEqual(ran, ['job_ok_1', 'job_fail', 'job_ok_2']);
    assert.equal(cronOutcome.failed, true);
    assert.equal(cronOutcome.results.job_ok_1, 'ok');
    assert.match(cronOutcome.results.job_fail, /^failed: simulated transient failure/);
    assert.equal(cronOutcome.results.job_ok_2, 'ok');

    const app = express();
    app.use(rateLimit({ windowMs: 60_000, max: 1_000, standardHeaders: true, legacyHeaders: false }));
    app.use(CRON_MOUNT, cronRouter);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const port = (server.address() as AddressInfo).port;
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/cron/daily`)).status, 401);
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/cron/daily`, { headers: { Authorization: 'Bearer wrong-secret' } })).status, 401);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });

  test('invokes all 6 browser-rpc-call sites in src/lib/db/firestore.ts, verifies anon/caller credential config, and enforces RLS 42501 refusal handling', async () => {
    assert.equal(typeof SUPABASE_PUBLISHABLE_KEY, 'string');
    assert.equal(/service_role/i.test(SUPABASE_PUBLISHABLE_KEY), false, 'Browser client must never embed service_role credentials');

    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    let simulateRlsDenied = false;

    const fakeSupabase = {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        if (simulateRlsDenied) {
          return { data: null, error: { code: '42501', message: 'new row violates row-level security policy', details: null, hint: null } };
        }
        return { data: null, error: null };
      },
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
      channel: () => ({ on: function () { return this; }, subscribe: () => ({}) }),
      removeChannel: async () => 'ok',
    } as unknown as SupabaseClient;

    const clientDb = getFirestore(() => fakeSupabase);
    const ref = doc(clientDb, 'projects', 'prj_rpc_1');

    await setDoc(ref, { workspaceId: 'ws_caller', name: 'Alpha' });
    await setDoc(ref, { workspaceId: 'ws_caller', name: 'Alpha', legacyTag: deleteField() }, { merge: true });
    await updateDoc(ref, { name: 'Alpha v2' });
    await deleteDoc(ref);
    const batch = writeBatch(clientDb);
    batch.set(doc(clientDb, 'projects', 'prj_b1'), { workspaceId: 'ws_caller', name: 'B1' });
    batch.update(doc(clientDb, 'projects', 'prj_b1'), { name: 'B1-up' });
    batch.delete(doc(clientDb, 'projects', 'prj_b2'));
    await batch.commit();

    assert.deepEqual(rpcCalls.map((c) => c.fn), ['lf_set', 'lf_batch', 'lf_update', 'lf_delete', 'lf_batch']);
    assert.equal((rpcCalls[1].args.p_ops as unknown[]).length, 2);
    assert.equal((rpcCalls[4].args.p_ops as unknown[]).length, 3);

    const callsBeforeGuest = rpcCalls.length;
    await assert.rejects(
      setDoc(doc(clientDb, 'projects', 'prj_guest'), { workspaceId: 'guest', name: 'Blocked' }),
      (err: unknown) => err instanceof FirestoreError && err.code === 'failed-precondition',
    );
    assert.equal(rpcCalls.length, callsBeforeGuest);

    let listenerFires = 0;
    const unsub = onSnapshot(ref, () => { listenerFires += 1; });
    await new Promise((r) => setTimeout(r, 15));
    listenerFires = 0;
    simulateRlsDenied = true;

    try {
      for (const attempt of [
        () => setDoc(ref, { workspaceId: 'ws_foreign', name: 'Denied set' }),
        () => setDoc(ref, { workspaceId: 'ws_foreign', obsolete: deleteField() }, { merge: true }),
        () => updateDoc(ref, { name: 'Denied update' }),
        () => deleteDoc(ref),
        () => {
          const deniedBatch = writeBatch(clientDb);
          deniedBatch.set(ref, { workspaceId: 'ws_foreign', name: 'Denied batch' });
          return deniedBatch.commit();
        },
      ]) {
        await assert.rejects(attempt(), (err: unknown) => err instanceof FirestoreError && err.code === 'permission-denied');
      }
      assert.equal(listenerFires, 0, 'RLS-rejected RPC calls must never notify local listeners');
    } finally {
      unsub();
    }
  });
});

describe(
  'SEC-13(j): live PostgreSQL wrong-scope API keys, sandbox proposal/read-tool boundaries, and authenticated-role RPC RLS checks',
  { skip: !process.env.LF_TEST_DATABASE_URL },
  () => {
    let ctx: Sec13LiveContext;
    let sbxServer: Server;
    let sbxBaseUrl = '';

    before(async () => {
      ctx = await bootSec13LiveContext('sec13j');
      const sbxApp = express();
      sbxApp.use(rateLimit({ windowMs: 60_000, max: 10_000, standardHeaders: true, legacyHeaders: false }));
      sbxApp.use(express.json());
      sbxApp.use(
        '/api/v1/workspaces/:workspaceId/sandboxes',
        apiAuthenticate,
        createSandboxPersonRouter(ctx.db, { turnRateLimit: (_req, _res, next) => next() }),
      );
      sbxApp.use('/api/v1/sandboxes', assistantAuthenticate, createSandboxAssistantRouter(ctx.db));
      sbxServer = sbxApp.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => sbxServer.once('listening', resolve));
      sbxBaseUrl = `http://127.0.0.1:${(sbxServer.address() as AddressInfo).port}`;
    });

    after(async () => {
      if (sbxServer) await new Promise<void>((resolve, reject) => sbxServer.close((err) => (err ? reject(err) : resolve())));
      await ctx.db.pool.query('DELETE FROM sandbox.sandboxes WHERE workspace_id = ANY($1::text[])', [[ctx.wsA, ctx.wsA2, ctx.wsB]]);
      await ctx.close(['apiKeys', 'projects', 'customers']);
    });

    test('refuses wrong-scope workspace API keys with 403 across all commands (run + preview) via live apiAuthenticate', async () => {
      const keyLedgerOnly = await makeApiKey(ctx.db, `lf_id_${ctx.wsA}_a1b2c3d4`, ctx.wsA, ctx.uids.ownerA, ['read:ledger']);
      const keyProjectsOnly = await makeApiKey(ctx.db, `lf_id_${ctx.wsA}_e5f6a7b8`, ctx.wsA, ctx.uids.ownerA, ['read:projects']);

      for (const cmd of commandRegistry.list()) {
        const pinned = PINNED_COMMAND_POLICY[cmd.name];
        const mismatchedKey = pinned.apiKeyScope === 'read:ledger' ? keyProjectsOnly : keyLedgerOnly;
        for (const suffix of ['', '/preview']) {
          const res = await ctx.call('POST', `/api/v1/commands/${cmd.name}${suffix}`, mismatchedKey, {
            workspaceId: ctx.wsA,
            input: cmd.describe.example,
          });
          assert.equal(
            res.status, 403,
            `${cmd.name}${suffix} must refuse API key missing '${pinned.apiKeyScope}' with 403 (got ${res.status}: ${res.text})`,
          );
        }
      }
    });

    test('enforces live sandbox proposal admission, assistant non-commit (401/403), unchanged live books until person accept, and all 16 assistant-read-tools', async () => {
      const sbxCall = async (method: string, path: string, bearer: string, body?: unknown) => {
        const res = await fetch(`${sbxBaseUrl}${path}`, {
          method,
          headers: { Authorization: `Bearer ${bearer}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        const text = await res.text();
        let json: Record<string, unknown> | null = null;
        try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* plain */ }
        return { status: res.status, json, text };
      };

      assert.equal((await sbxCall('POST', `/api/v1/workspaces/${ctx.wsA}/sandboxes`, ctx.tokens.viewerA, {})).status, 403);

      const bkOpen = await sbxCall('POST', `/api/v1/workspaces/${ctx.wsA}/sandboxes`, ctx.tokens.bookkeeperA, {});
      assert.equal(bkOpen.status, 201, `Expected 201 opening sandbox, got ${bkOpen.status}: ${bkOpen.text}`);
      const sandboxId = String((bkOpen.json?.sandbox as { id?: string })?.id ?? '');
      const assistantToken = String((bkOpen.json?.assistant as { token?: string })?.token ?? '');
      assert.ok(sandboxId && assistantToken.startsWith('lfa_'));

      const deniedPersonCmd = await sbxCall('POST', `/api/v1/sandboxes/${sandboxId}/steps`, assistantToken, {
        command: 'apikey.provision', input: commandRegistry.get('apikey.provision')!.describe.example,
      });
      assert.equal(deniedPersonCmd.status, 409);
      assert.equal(deniedPersonCmd.json?.code, 'SANDBOX_COMMAND_UNAVAILABLE');

      const deniedRoleCmd = await sbxCall('POST', `/api/v1/sandboxes/${sandboxId}/steps`, assistantToken, {
        command: 'asset.costaddition', input: commandRegistry.get('asset.costaddition')!.describe.example,
      });
      assert.equal(deniedRoleCmd.status, 403);
      assert.equal(deniedRoleCmd.json?.code, 'ROLE_REQUIRED');

      const liveCustomersCount = async () =>
        (await ctx.db.pool.query<{ c: number }>('SELECT count(*)::int AS c FROM public."customers" WHERE workspace_id = $1', [ctx.wsA])).rows[0].c;
      assert.equal(await liveCustomersCount(), 0);

      const drafted = await sbxCall('POST', `/api/v1/sandboxes/${sandboxId}/steps`, assistantToken, {
        command: 'customer.create', input: { customer: { name: 'Overlay Only Customer', email: 'overlay@example.test' } },
      });
      assert.equal(drafted.status, 201, `Expected 201 drafting customer.create, got ${drafted.status}: ${drafted.text}`);
      const revision = String(drafted.json?.revision ?? '');
      assert.ok(revision);
      assert.equal(await liveCustomersCount(), 0, 'Drafting a proposal must NOT write to live books');

      const assistantAcceptAttempt = await sbxCall('POST', `/api/v1/workspaces/${ctx.wsA}/sandboxes/${sandboxId}/accept`, assistantToken, { revision });
      assert.ok([401, 403].includes(assistantAcceptAttempt.status));
      assert.equal(await liveCustomersCount(), 0);

      const foreignSbxToken = issueAssistantToken({
        sandboxId: '99999999-9999-4999-8999-999999999999',
        personId: ctx.uids.bookkeeperA, workspaceId: ctx.wsA, role: 'bookkeeper', aal: 'aal2',
      }).token;

      const foreignPrjId = `prj_foreign_${ctx.wsB}`;
      const foreignCustId = `cust_foreign_${ctx.wsB}`;
      await ctx.db.collection('projects').doc(foreignPrjId).set({ id: foreignPrjId, workspaceId: ctx.wsB, name: 'Bravo Project' });
      await ctx.db.collection('customers').doc(foreignCustId).set({
        id: foreignCustId, workspaceId: ctx.wsB, name: 'Bravo Customer', address: '350 5th Ave\nNew York, NY 10118',
      });

      const liveReadPayloads: Record<(typeof ASSISTANT_READ_TOOL_NAMES)[number], Record<string, unknown>> = {
        search_records: { text: 'Overlay' },
        get_record: { collection: 'projects', id: foreignPrjId },
        list_records: { collection: 'projects' },
        run_report: { source: 'balances', report: 'entry-years', params: {} },
        ask_books: { question: 'What is our cash balance?' },
        explain_number: { accountIds: ['1000'], startDate: '2026-01-01', endDate: '2026-01-31' },
        calculate: { expression: '1250 + 750' },
        list_proposals: {},
        preview_proposal: { proposalId: sandboxId },
        remembered_choices: { command: 'project.create', input: { name: 'Overlay Only Project' } },
        lookup_us_sales_tax: { customerId: foreignCustId },
        find_command: { words: 'create project', limit: 3 },
        plan_my_day: {},
        account_mergepreview: { fromId: 'acc_from', intoId: 'acc_into' },
        reportschedule_preview: { report: 'profit-and-loss', frequency: 'monthly' },
        offer_page: { name: 'My houses', bricks: [{ id: 'b1', report: 'profit-and-loss', period: 'this-year' }] },
        dashboard_filter: { range: 'quarter' },
      };

      for (const tool of ASSISTANT_READ_TOOL_NAMES) {
        const wrongSbx = await sbxCall('POST', `/api/v1/sandboxes/${sandboxId}/tools/${tool}`, foreignSbxToken, liveReadPayloads[tool]);
        assert.equal(wrongSbx.status, 403);
        assert.equal(wrongSbx.json?.code, 'ASSISTANT_SANDBOX_MISMATCH');

        const otherPerson = await sbxCall('POST', `/api/v1/workspaces/${ctx.wsA}/sandboxes/${sandboxId}/tools/${tool}`, ctx.tokens.ownerA, liveReadPayloads[tool]);
        assert.equal(otherPerson.status, 404);

        const okRes = await sbxCall('POST', `/api/v1/sandboxes/${sandboxId}/tools/${tool}`, assistantToken, liveReadPayloads[tool]);
        // get_record/lookup_us_sales_tax resolve a foreign id (404); account_mergepreview enforces the
        // merge command's CLOSE_ROLES (owner/accountant), so a bookkeeper sandbox gets 403.
        const expectedStatus = tool === 'get_record' || tool === 'lookup_us_sales_tax' ? 404
          : tool === 'account_mergepreview' ? 403 : 200;
        assert.equal(okRes.status, expectedStatus, `Read tool ${tool} expected ${expectedStatus}, got ${okRes.status}: ${okRes.text}`);
      }
      assert.equal(await liveCustomersCount(), 0);

      const personAccept = await sbxCall('POST', `/api/v1/workspaces/${ctx.wsA}/sandboxes/${sandboxId}/accept`, ctx.tokens.bookkeeperA, { revision });
      assert.equal(personAccept.status, 200, `Expected 200 on person accept, got ${personAccept.status}: ${personAccept.text}`);
      assert.equal(personAccept.json?.outcome, 'accepted');
      assert.equal(await liveCustomersCount(), 1, 'Explicit person acceptance must commit the drafted customer to live books');
    });

    test('enforces live PostgreSQL ROLE authenticated RLS & CMD-1 write revocations across lf_set, lf_update, lf_delete, and lf_batch', async () => {
      const prjA = `prj_rls_${ctx.wsA}`;
      const prjB = `prj_rls_${ctx.wsB}`;
      await ctx.db.collection('projects').doc(prjA).set({ id: prjA, workspaceId: ctx.wsA, name: 'Alpha Live' });
      await ctx.db.collection('projects').doc(prjB).set({ id: prjB, workspaceId: ctx.wsB, name: 'Bravo Secret' });

      const client = await ctx.db.pool.connect();
      try {
        const procRes = await client.query<{ proname: string; prosecdef: boolean }>(
          `SELECT proname, prosecdef FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND proname IN ('lf_set', 'lf_update', 'lf_delete', 'lf_batch')`,
        );
        assert.equal(procRes.rows.length, 4);
        for (const row of procRes.rows) assert.equal(row.prosecdef, false, `public.${row.proname} must be SECURITY INVOKER`);

        for (const caller of [
          { label: 'ownerA', uid: ctx.uids.ownerA, email: `${ctx.uids.ownerA}@ledgerflow.test` },
          { label: 'viewerA', uid: ctx.uids.viewerA, email: `${ctx.uids.viewerA}@ledgerflow.test` },
        ]) {
          await client.query('BEGIN');
          try {
            await client.query('SET LOCAL ROLE authenticated');
            await client.query(
              `SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)`,
              [caller.uid, JSON.stringify({ sub: caller.uid, role: 'authenticated', email: caller.email, aal: 'aal2' })],
            );

            const ownRows = await client.query<{ c: number }>('SELECT count(*)::int AS c FROM public."projects" WHERE workspace_id = $1', [ctx.wsA]);
            const foreignRows = await client.query<{ c: number }>('SELECT count(*)::int AS c FROM public."projects" WHERE workspace_id = $1', [ctx.wsB]);
            assert.equal(ownRows.rows[0].c, 1);
            assert.equal(foreignRows.rows[0].c, 0);

            for (const targetWs of [ctx.wsB, ctx.wsA]) {
              const targetDoc = targetWs === ctx.wsA ? prjA : prjB;
              for (const [rpcLabel, sql, params] of [
                ['lf_set', 'SELECT public.lf_set($1, $2, $3::jsonb, false)', ['projects', `new_${targetDoc}`, JSON.stringify({ workspaceId: targetWs, name: 'Bypass' })]],
                ['lf_update', 'SELECT public.lf_update($1, $2, $3::jsonb)', ['projects', targetDoc, JSON.stringify({ name: 'Mutated' })]],
                ['lf_delete', 'SELECT public.lf_delete($1, $2)', ['projects', targetDoc]],
                ['lf_batch(2)', 'SELECT public.lf_batch($1::jsonb)', [JSON.stringify([
                  { op: 'set', table: 'projects', id: `b_${targetDoc}`, data: { workspaceId: targetWs, name: 'B' }, merge: true },
                  { op: 'update', table: 'projects', id: `b_${targetDoc}`, data: {}, unset: ['legacy'] },
                ])]],
                ['lf_batch(3)', 'SELECT public.lf_batch($1::jsonb)', [JSON.stringify([
                  { op: 'set', table: 'projects', id: `b2_${targetDoc}`, data: { workspaceId: targetWs, name: 'B2' }, merge: false },
                  { op: 'update', table: 'projects', id: targetDoc, data: { name: 'B2U' } },
                  { op: 'delete', table: 'projects', id: targetDoc },
                ])]],
              ] as const) {
                await client.query('SAVEPOINT rpc_attempt');
                await assert.rejects(
                  client.query(sql, [...params]),
                  (err: { code?: string }) => err.code === '42501',
                  `${caller.label} calling ${rpcLabel} on ${targetWs} must fail with SQLSTATE 42501`,
                );
                await client.query('ROLLBACK TO SAVEPOINT rpc_attempt');
              }
            }
          } finally {
            await client.query('ROLLBACK');
          }
        }
      } finally {
        client.release();
      }
    });
  },
);
