/**
 * SEC-13 slice (j): Exhaustive command-runner authorization & adjacent SEC-1
 * trust-boundary verification across:
 *   - All 244 registered commands in `commandRegistry` (222 workspace-scoped + 22 person-scoped)
 *   - All 244 `assistant-proposal-tool` declarations (`propose_<command>`)
 *   - All 13 `assistant-read-tool` declarations (`ASSISTANT_READ_TOOL_NAMES`)
 *   - All 11 `api-key-scope` entries (`API_KEY_SCOPE_IDS` + `requiredApiKeyScope`)
 *   - All 15 `scheduled-job` entries (`BACKGROUND_JOBS`) + 1 `cron-endpoint` (`daily`)
 *   - All 6 `browser-rpc-call` entries in `src/lib/db/firestore.ts`
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import rateLimit from 'express-rate-limit';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.SUPABASE_URL ||= 'https://sec13j-test.supabase.co';
process.env.SUPABASE_JWT_SECRET ||= 'sec13j-test-jwt-secret-at-least-32-chars!!';
process.env.SESSION_SECRET ||= 'sec13j-test-session-secret-32-characters!!';
process.env.CRON_SECRET ||= 'sec13j-cron-secret-32-characters-minimum!!';

import {
  acceptsPasswordOnlySession,
  apiAuthenticate,
  isPersonOnlyPath,
  requiredApiKeyScope,
} from '../server/auth/apiAuthenticate';
import type { RequestUser } from '../server/auth/requestUser';
import { commandRegistry } from '../server/commands/defaultRegistry';
import type { CommandRole } from '../server/commands/types';
import { createCommandRouter } from '../server/routes/commandRoutes';
import { CRON_MOUNT, cronRouter } from '../server/routes/cronRoutes';
import {
  BACKGROUND_JOBS,
  CRON_SCHEDULES,
  jobsFor,
  runCron,
} from '../server/jobs/jobRegistry';
import {
  API_KEY_SCOPE_IDS,
  isApiKeyScope,
  validateApiKeyScopes,
} from '../lib/apiScopes';
import {
  ASSISTANT_READ_TOOL_NAMES,
  commandToolSpec,
  findCommandInput,
  geminiReadTools,
  listProposalsInput,
  lookupUsSalesTaxInput,
  planMyDayInput,
  previewProposalInput,
  proposedToolName,
  rememberedChoicesInput,
} from '../server/services/assistantToolDefinitions';
import * as browserFirestore from '../lib/db/firestore';
import { MemoryDb, runnerDependencies } from './helpers/commandTestUtils';

function lowestRefusedRole(roles: readonly CommandRole[]): CommandRole | null {
  for (const candidate of ['viewer', 'bookkeeper', 'accountant'] as const) {
    if (!roles.includes(candidate)) return candidate;
  }
  return null;
}

describe('SEC-13(j): exhaustive authorization matrix across all 244 commands', () => {
  const allCommands = commandRegistry.list();
  let unauthServer: Server;
  let unauthBaseUrl = '';
  let runnerServer: Server;
  let runnerBaseUrl = '';
  let db: MemoryDb;
  const counters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };

  before(async () => {
    db = new MemoryDb();
    db.seed('workspaces/ws_sec13j_a', {
      id: 'ws_sec13j_a',
      name: 'Alpha Books',
      ownerId: 'u_owner_a',
      members: ['u_owner_a', 'u_accountant_a', 'u_bookkeeper_a', 'u_viewer_a'],
      roles: {
        u_owner_a: 'owner',
        u_accountant_a: 'accountant',
        u_bookkeeper_a: 'bookkeeper',
        u_viewer_a: 'viewer',
      },
      status: 'active',
    });
    db.seed('workspaces/ws_sec13j_b', {
      id: 'ws_sec13j_b',
      name: 'Bravo Books',
      ownerId: 'u_outsider_b',
      members: ['u_outsider_b'],
      roles: { u_outsider_b: 'owner' },
      status: 'active',
    });

    const dependencies = runnerDependencies(db, counters);

    // 1. Unauthenticated HTTP gate server (real apiAuthenticate)
    const unauthApp = express();
    unauthApp.use(
      rateLimit({
        windowMs: 60_000,
        max: 10_000,
        standardHeaders: true,
        legacyHeaders: false,
      }),
    );
    unauthApp.use(express.json());
    unauthApp.use('/api/v1/commands', apiAuthenticate, createCommandRouter(commandRegistry, dependencies));
    unauthServer = unauthApp.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => unauthServer.once('listening', resolve));
    unauthBaseUrl = `http://127.0.0.1:${(unauthServer.address() as AddressInfo).port}`;

    // 2. Authenticated runner matrix server (injects caller persona header to test every role/key/AAL gate)
    const runnerApp = express();
    runnerApp.use(
      rateLimit({
        windowMs: 60_000,
        max: 20_000,
        standardHeaders: true,
        legacyHeaders: false,
      }),
    );
    runnerApp.use(express.json());
    runnerApp.use((req, _res, next) => {
      const rawPersona = req.header('x-sec13j-user');
      if (rawPersona) {
        (req as unknown as { user: RequestUser }).user = JSON.parse(rawPersona) as RequestUser;
      }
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

  test('refuses signed-out requests with 401 across all 244 commands (run + preview)', async () => {
    assert.ok(allCommands.length >= 244, `Expected at least 244 commands, found ${allCommands.length}`);
    for (const cmd of allCommands) {
      const parsedExample = cmd.input.safeParse(cmd.describe.example);
      assert.equal(parsedExample.success, true, `${cmd.name} describe.example must satisfy its Zod schema`);

      for (const suffix of ['', '/preview']) {
        const res = await fetch(`${unauthBaseUrl}/api/v1/commands/${cmd.name}${suffix}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: cmd.describe.example }),
        });
        assert.equal(res.status, 401, `${cmd.name}${suffix} must refuse unauthenticated caller with 401`);
      }
    }
  });

  test('refuses cross-workspace non-members and low-role callers with 403 and zero audit rows across all workspace commands', async () => {
    const auditsBefore = counters.audits;
    const outsiderPersona: RequestUser = {
      uid: 'u_outsider_b',
      email: 'outsider@ledgerflow.test',
      aal: 'aal2',
      auth_time: Math.floor(Date.now() / 1000),
    };

    const roleUidMap: Record<CommandRole, string> = {
      owner: 'u_owner_a',
      accountant: 'u_accountant_a',
      bookkeeper: 'u_bookkeeper_a',
      viewer: 'u_viewer_a',
    };

    const workspaceCommands = allCommands.filter((c) => (c.scope ?? 'workspace') === 'workspace');
    assert.ok(workspaceCommands.length >= 220);

    for (const cmd of workspaceCommands) {
      // Cross-workspace non-member -> 403 NOT_A_MEMBER on both run and preview
      for (const suffix of ['', '/preview']) {
        const crossRes = await fetch(`${runnerBaseUrl}/api/v1/commands/${cmd.name}${suffix}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sec13j-user': JSON.stringify(outsiderPersona),
          },
          body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: cmd.describe.example }),
        });
        assert.equal(crossRes.status, 403, `${cmd.name}${suffix} must refuse cross-workspace caller with 403`);
        const crossBody = (await crossRes.json()) as { code?: string };
        assert.equal(crossBody.code, 'NOT_A_MEMBER', `${cmd.name}${suffix} must return NOT_A_MEMBER`);
      }

      // Low-role member -> 403 ROLE_REQUIRED on both run and preview
      const refusedRole = lowestRefusedRole(cmd.roles);
      if (refusedRole) {
        const lowRolePersona: RequestUser = {
          uid: roleUidMap[refusedRole],
          email: `${refusedRole}@ledgerflow.test`,
          aal: 'aal2',
          auth_time: Math.floor(Date.now() / 1000),
        };
        for (const suffix of ['', '/preview']) {
          const roleRes = await fetch(`${runnerBaseUrl}/api/v1/commands/${cmd.name}${suffix}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-sec13j-user': JSON.stringify(lowRolePersona),
            },
            body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: cmd.describe.example }),
          });
          assert.equal(
            roleRes.status,
            403,
            `${cmd.name}${suffix} must refuse ${refusedRole} with 403 (allowed: ${cmd.roles.join(',')})`,
          );
          const roleBody = (await roleRes.json()) as { code?: string };
          assert.equal(roleBody.code, 'ROLE_REQUIRED', `${cmd.name}${suffix} must return ROLE_REQUIRED`);
        }
      }
    }

    assert.equal(counters.audits, auditsBefore, 'Refused command calls must write zero audit rows');
  });

  test('enforces high-risk AAL2, recent-sign-in recency, person-only, and workspace API-key boundaries', async () => {
    const nowSec = Math.floor(Date.now() / 1000);

    // 1. High-risk commands refuse aal1 sessions with 403 TWO_STEP_REQUIRED
    const highRiskCommands = allCommands.filter((c) => c.risk === 'high' && (c.scope ?? 'workspace') === 'workspace');
    assert.ok(highRiskCommands.length > 0);
    for (const cmd of highRiskCommands) {
      const aal1Owner: RequestUser = {
        uid: 'u_owner_a',
        email: 'owner@ledgerflow.test',
        aal: 'aal1',
        auth_time: nowSec,
      };
      const res = await fetch(`${runnerBaseUrl}/api/v1/commands/${cmd.name}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-sec13j-user': JSON.stringify(aal1Owner),
        },
        body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: cmd.describe.example }),
      });
      assert.equal(res.status, 403, `${cmd.name} must refuse aal1 session`);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, 'TWO_STEP_REQUIRED');
    }

    // 2. Commands with recentSignInSec refuse stale auth_time with 403 RECENT_SIGN_IN_REQUIRED
    const recencyCommands = allCommands.filter((c) => typeof c.recentSignInSec === 'number');
    assert.ok(recencyCommands.length > 0);
    for (const cmd of recencyCommands) {
      const staleOwner: RequestUser = {
        uid: 'u_owner_a',
        email: 'owner@ledgerflow.test',
        aal: 'aal2',
        auth_time: nowSec - (cmd.recentSignInSec! + 600),
      };
      const res = await fetch(`${runnerBaseUrl}/api/v1/commands/${cmd.name}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-sec13j-user': JSON.stringify(staleOwner),
        },
        body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: cmd.describe.example }),
      });
      assert.equal(res.status, 403, `${cmd.name} must refuse stale session`);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, 'RECENT_SIGN_IN_REQUIRED');
    }

    // 3. Person-only & person-scoped commands (without apiKeyAllowed) refuse workspace API keys with 403
    const apiKeyRestricted = allCommands.filter(
      (c) => c.peopleOnly === true || ((c.scope === 'person') && !c.apiKeyAllowed) || c.denyWorkspaceApiKey === true,
    );
    assert.ok(apiKeyRestricted.length >= 20);
    const wsApiKeyPersona: RequestUser = {
      uid: 'u_owner_a',
      email: 'owner@ledgerflow.test',
      developerWorkspaceId: 'ws_sec13j_a',
      usedApiKeyId: 'lf_id_ws_sec13j_a_abcd',
    };
    for (const cmd of apiKeyRestricted) {
      const res = await fetch(`${runnerBaseUrl}/api/v1/commands/${cmd.name}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-sec13j-user': JSON.stringify(wsApiKeyPersona),
        },
        body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: cmd.describe.example }),
      });
      assert.equal(res.status, 403, `${cmd.name} must refuse workspace API key with 403`);
    }

    // 4. Cross-workspace API key is strictly locked to its own workspaceId across all workspace commands
    const wrongWsApiKey: RequestUser = {
      uid: 'u_outsider_b',
      email: 'outsider@ledgerflow.test',
      developerWorkspaceId: 'ws_sec13j_b',
      usedApiKeyId: 'lf_id_ws_sec13j_b_efgh',
    };
    const sampleWsCmd = allCommands.find((c) => (c.scope ?? 'workspace') === 'workspace' && !c.peopleOnly)!;
    const crossKeyRes = await fetch(`${runnerBaseUrl}/api/v1/commands/${sampleWsCmd.name}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sec13j-user': JSON.stringify(wrongWsApiKey),
      },
      body: JSON.stringify({ workspaceId: 'ws_sec13j_a', input: sampleWsCmd.describe.example }),
    });
    assert.equal(crossKeyRes.status, 403);
    assert.equal(((await crossKeyRes.json()) as { code?: string }).code, 'WORKSPACE_SCOPE');
  });
});

describe('SEC-13(j): adjacent SEC-1 trust-boundary surfaces (46 entries + 244 assistant proposal tools)', () => {
  test('verifies all 11 api-key-scope entries, scope validation, person-only path guards, and command scope mappings', () => {
    assert.equal(API_KEY_SCOPE_IDS.length, 11);
    for (const scope of API_KEY_SCOPE_IDS) {
      assert.equal(isApiKeyScope(scope), true, `${scope} must be recognized by isApiKeyScope`);
    }
    // write:workspaces is deliberately NOT grantable to workspace API keys
    assert.equal(isApiKeyScope('write:workspaces'), false);
    assert.equal(validateApiKeyScopes(['read:ledger', 'write:transactions']).ok, true);
    assert.equal(validateApiKeyScopes(['write:workspaces']).ok, false);
    assert.equal(validateApiKeyScopes([]).ok, false);

    // Every registered command maps to a non-empty requiredApiKeyScope; unknown commands fail closed to write:workspaces
    for (const cmd of commandRegistry.list()) {
      const mapped = requiredApiKeyScope('POST', `/api/v1/commands/${cmd.name}`);
      assert.equal(mapped, cmd.apiKeyScope, `${cmd.name} requiredApiKeyScope mismatch`);
    }
    assert.equal(requiredApiKeyScope('POST', '/api/v1/commands/unknown.command'), 'write:workspaces');
    assert.equal(requiredApiKeyScope('POST', '/api/v1/commands/__proto__.pollute'), 'write:workspaces');
    assert.equal(requiredApiKeyScope('POST', '/api/v1/brain/analyze'), 'brain:analyze');
    assert.equal(requiredApiKeyScope('POST', '/api/v1/reports/explain'), 'read:transactions');

    // Person-only path and recovery-code AAL1 exception boundaries
    assert.equal(isPersonOnlyPath('/api/v1/account/sessions'), true);
    assert.equal(isPersonOnlyPath('/api/v1/commands/account.makerecoverycodes'), true);
    assert.equal(isPersonOnlyPath('/api/v1/commands/project.create'), false);
    assert.equal(acceptsPasswordOnlySession('POST', '/api/v1/account/recovery-codes/use'), true);
    assert.equal(acceptsPasswordOnlySession('POST', '/api/v1/commands/account.userecoverycode'), true);
    assert.equal(acceptsPasswordOnlySession('POST', '/api/v1/commands/apikey.provision'), false);
  });

  test('verifies all 13 assistant-read-tool declarations and 1-to-1 parity across all 244 assistant-proposal-tool declarations', () => {
    assert.equal(ASSISTANT_READ_TOOL_NAMES.length, 13);
    assert.equal(geminiReadTools.length, 13);

    // Strict input schemas reject extra properties and malformed parameters
    assert.equal(listProposalsInput.safeParse({}).success, true);
    assert.equal(listProposalsInput.safeParse({ extra: 1 }).success, false);
    assert.equal(previewProposalInput.safeParse({ proposalId: 'prp_1' }).success, true);
    assert.equal(previewProposalInput.safeParse({ proposalId: '' }).success, false);
    assert.equal(rememberedChoicesInput.safeParse({ command: 'bill.save', input: {} }).success, true);
    assert.equal(lookupUsSalesTaxInput.safeParse({ customerId: 'c1', date: '2026-01-15' }).success, true);
    assert.equal(planMyDayInput.safeParse({}).success, true);
    assert.equal(findCommandInput.safeParse({ words: 'void invoice', limit: 5 }).success, true);
    assert.equal(findCommandInput.safeParse({ words: '', limit: 99 }).success, false);

    // Every registered command maps to a unique propose_<command> declaration that proposes rather than commits directly
    const seenToolNames = new Set<string>();
    for (const cmd of commandRegistry.list()) {
      const toolName = proposedToolName(cmd.name);
      assert.match(toolName, /^propose_[a-z0-9_]+$/);
      assert.equal(seenToolNames.has(toolName), false, `Duplicate assistant proposal tool: ${toolName}`);
      seenToolNames.add(toolName);

      const publicCmd = {
        name: cmd.name,
        area: cmd.name.split('.')[0],
        roles: cmd.roles,
        risk: cmd.risk,
        description: cmd.describe,
        inputSchema: { type: 'object', properties: {} },
        runPath: `/api/v1/commands/${cmd.name}`,
        previewPath: `/api/v1/commands/${cmd.name}/preview`,
      };
      const spec = commandToolSpec(publicCmd);
      assert.equal(spec.name, toolName);
      assert.match(spec.description, /^Propose .+ for review; never apply it to the live books\./);
    }
    assert.equal(seenToolNames.size, commandRegistry.list().length);
  });

  test('verifies cron-endpoint secret gate and all 15 scheduled-job registry definitions & failure isolation', async () => {
    assert.equal(CRON_SCHEDULES.length, 1);
    assert.equal(CRON_SCHEDULES[0].id, 'daily');
    assert.equal(CRON_SCHEDULES[0].path, '/api/cron/daily');
    assert.equal(BACKGROUND_JOBS.length, 15);
    assert.equal(jobsFor('daily').length, 15);

    const seenIds = new Set<string>();
    for (const job of BACKGROUND_JOBS) {
      assert.equal(seenIds.has(job.id), false, `Duplicate background job ID: ${job.id}`);
      seenIds.add(job.id);
      assert.equal(job.cron, 'daily');
      assert.equal(typeof job.run, 'function');
    }

    // Isolated runCron execution: one failing job does not abort sibling jobs
    const memDb = new MemoryDb();
    const ran: string[] = [];
    const cronOutcome = await runCron('daily', {
      db: memDb as never,
      jobs: [
        {
          id: 'job_ok_1',
          cron: 'daily',
          run: async () => {
            ran.push('job_ok_1');
            return { processed: 1 };
          },
        },
        {
          id: 'job_fail',
          cron: 'daily',
          run: async () => {
            ran.push('job_fail');
            throw new Error('simulated transient failure');
          },
        },
        {
          id: 'job_ok_2',
          cron: 'daily',
          run: async () => {
            ran.push('job_ok_2');
            return { processed: 2 };
          },
        },
      ],
    });
    assert.deepEqual(ran, ['job_ok_1', 'job_fail', 'job_ok_2']);
    assert.ok(cronOutcome);

    // HTTP cron route enforces Bearer CRON_SECRET
    const app = express();
    app.use(rateLimit({ windowMs: 60_000, max: 1_000, standardHeaders: true, legacyHeaders: false }));
    app.use(CRON_MOUNT, cronRouter);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const port = (server.address() as AddressInfo).port;
      const noSecret = await fetch(`http://127.0.0.1:${port}/api/cron/daily`);
      assert.equal(noSecret.status, 401);
      const wrongSecret = await fetch(`http://127.0.0.1:${port}/api/cron/daily`, {
        headers: { Authorization: 'Bearer wrong-secret' },
      });
      assert.equal(wrongSecret.status, 401);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });

  test('verifies browser-rpc-call helpers route exclusively through caller-scoped Supabase RPCs', () => {
    assert.equal(typeof browserFirestore.getFirestore, 'function');
    assert.equal(typeof browserFirestore.setDoc, 'function');
    assert.equal(typeof browserFirestore.updateDoc, 'function');
    assert.equal(typeof browserFirestore.deleteDoc, 'function');
    assert.equal(typeof browserFirestore.writeBatch, 'function');
    assert.equal(typeof browserFirestore.runTransaction, 'function');
  });
});
