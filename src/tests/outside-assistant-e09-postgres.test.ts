/**
 * #1470 E09: one outside-assistant story over the published MCP endpoint, using the official MCP client as the
 * test double and connection keys issued by the owner. It proves the six E09 connection promises on a sample
 * company with fictional data: reports-only read, no-bills refusal, expiry/revocation at once, daily limit with
 * the remaining count, another company refused, and every refusal kept in the owner's history with key and time.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { insertUser, makeAccount, makeWorkspace, mintJwt, restoreEnv, saveEnv, setTestEnv, startServer, type CreateApp, type Db } from './helpers/secHarness';
import { partnerApi as api } from './helpers/partnerApi';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

interface ToolErrorBody {
  code?: string;
  message?: string;
  details?: Record<string, unknown>;
  retryable?: boolean;
  retryAfter?: number;
}

interface AssistantAnswer {
  isError: boolean;
  status?: number;
  data?: Record<string, unknown>;
  error?: ToolErrorBody;
}

/** What a refused call must leave behind for the owner. */
interface ExpectedRefusal {
  keyName: string;
  code: string;
}

function answerOf(result: Awaited<ReturnType<Client['callTool']>>): AssistantAnswer {
  const structured = result.structuredContent as Record<string, unknown> | undefined;
  if (structured && typeof structured === 'object') {
    if (structured.error && typeof structured.error === 'object') return { isError: true, error: structured.error as ToolErrorBody };
    return { isError: result.isError === true, data: structured };
  }
  const content = result.content as Array<{ type?: string; text?: string }> | undefined;
  const parsed = JSON.parse(content?.find(part => part.type === 'text')?.text || '{}') as Record<string, unknown>;
  if (result.isError === true || parsed.status === 'error') return { isError: true, error: parsed as ToolErrorBody };
  return { isError: false, data: parsed };
}

function thrownAnswer(error: unknown): AssistantAnswer {
  const message = error instanceof Error ? error.message : String(error);
  const at = message.indexOf('{');
  let body: ToolErrorBody | undefined;
  if (at >= 0) {
    try { body = JSON.parse(message.slice(at)) as ToolErrorBody; } catch { /* keep the transport message */ }
  }
  return {
    isError: true,
    ...(error instanceof StreamableHTTPError && typeof error.code === 'number' ? { status: error.code } : {}),
    error: body ?? { code: 'HTTP_ERROR', message },
  };
}

/** The outside assistant: the official MCP client, with only a connection key, as another company's app has. */
class OutsideAssistant {
  private readonly client = new Client({ name: 'e09-outside-assistant-double', version: '1.0.0' });
  private readonly transport: StreamableHTTPClientTransport;

  constructor(base: string, key: string) {
    this.transport = new StreamableHTTPClientTransport(new URL(`${base}/api/v1/agent/v1/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${key}`, 'X-LedgerFlow-Request': '1' } },
    });
  }

  async connect(): Promise<void> {
    await this.client.connect(this.transport);
  }

  async close(): Promise<void> {
    await this.client.close().catch(() => undefined);
  }

  async tools(): Promise<string[]> {
    return (await this.client.listTools()).tools.map(tool => tool.name);
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<AssistantAnswer> {
    try {
      return answerOf(await this.client.callTool({ name, arguments: args }));
    } catch (error) {
      return thrownAnswer(error);
    }
  }
}

describe('E09: an outside assistant over the published MCP endpoint (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_e09_${tag}`;
  const otherWs = `ws_e09o_${tag}`;
  const owner = crypto.randomUUID();
  let db: Db;
  let server: Server | undefined;
  let base = '';
  let ownerToken = '';
  let savedEnv: Record<string, string | undefined> = {};

  const connectedApps = `/api/v1/workspaces/${ws}/connected-apps`;
  const makeKey = async (name: string, operations?: string[]) => {
    const made = await api(base, 'POST', connectedApps, ownerToken, { connectionKey: { name, ...(operations ? { operations } : {}) } });
    assert.equal(made.status, 201, made.text);
    return made.json as { key: string; grant: { id: string; clientId: string; clientName: string; operations: string[]; workspaceId: string } };
  };
  const countRows = async (table: string) => Number((await db.pool.query(`select count(*)::int as n from public."${table}" where workspace_id = $1`, [ws])).rows[0].n);

  before(async () => {
    savedEnv = { ...saveEnv(), LF_AGENT_RATE_LIMIT_PER_MIN: process.env.LF_AGENT_RATE_LIMIT_PER_MIN };
    setTestEnv('outsidee09');
    process.env.SESSION_SECRET = 'test-outside-e09-session-secret-000000000000000001';
    process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
    const { getDb } = await import('../server/db/firestore');
    const { createApp } = await import('../../server') as { createApp: CreateApp };
    db = getDb();
    await insertUser(db, owner, `owner_${tag}@e09.test`);
    for (const [id, earned] of [[ws, 70000], [otherWs, 31000]] as const) {
      await makeWorkspace(db, id, `Sample Books ${id}`, owner, { [owner]: 'owner' });
      await makeAccount(db, `${id}_rev`, id, '4000', 'Services Income', 'revenue', 'Income');
      await makeAccount(db, `${id}_exp`, id, '6000', 'Office Supplies', 'expense', 'Expense');
      await makeAccount(db, `${id}_cash`, id, '1000', 'Cash', 'asset', 'Cash');
      await db.collection('transactions').doc(`${id}_income`).set({
        id: `${id}_income`, workspaceId: id, date: '2026-03-10', status: 'completed', description: 'Fictional March services',
        lines: [{ accountId: `${id}_rev`, amountCents: -earned }, { accountId: `${id}_cash`, amountCents: earned }],
      });
    }
    ownerToken = await mintJwt(owner, `owner_${tag}@e09.test`);
    ({ server } = await startServer(createApp));
    base = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    restoreEnv(savedEnv);
    if (!db) return;
    for (const table of ['agentEvidence', 'agentGrants', 'agentClients', 'notifications', 'chartAccounts', 'transactions', 'auditLogs', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [[ws, otherWs]]).catch(() => undefined);
    }
    await db.terminate().catch(() => undefined);
  });

  test('one story: reports only, no bills, expiry/revoke, daily limit, another company, and the owner history', { timeout: 120_000 }, async t => {
    const startedAt = Date.now();
    const expected: ExpectedRefusal[] = [];
    const assistants: OutsideAssistant[] = [];
    const use = async (key: string) => {
      const assistant = new OutsideAssistant(base, key);
      assistants.push(assistant);
      await assistant.connect();
      return assistant;
    };
    const refused = (answer: AssistantAnswer, keyName: string, code: string) => {
      assert.equal(answer.isError, true, `expected ${code} for ${keyName}`);
      assert.equal(answer.error?.code, code, JSON.stringify(answer.error));
      expected.push({ keyName, code });
      return answer.error!;
    };

    await t.test('1. a reports-only key reads its reports and nothing else', async () => {
      const { key, grant } = await makeKey('E09 reports only');
      assert.deepEqual(grant.operations, ['capabilities.read', 'reports.read', 'status.read']);
      const assistant = await use(key);
      const tools = await assistant.tools();
      assert.ok(tools.includes('ledgerflow_report_profit_and_loss'));
      for (const forbidden of ['ledgerflow_list_records', 'ledgerflow_get_record', 'ledgerflow_prepare', 'ledgerflow_propose_bill', 'ledgerflow_submit_evidence', 'ledgerflow_request_work']) {
        assert.equal(tools.includes(forbidden), false, `${forbidden} is not given to a reports-only key`);
      }
      const report = await assistant.call('ledgerflow_report_profit_and_loss', { startDate: '2026-01-01', endDate: '2026-12-31' });
      assert.equal(report.isError, false, JSON.stringify(report.error));
      assert.match(JSON.stringify(report.data), /(?<!\d)70000(?!\d)/);
      assert.doesNotMatch(JSON.stringify(report.data), /31000/, 'the other company of the same owner is not in the answer');
      const books = refused(await assistant.call('ledgerflow_list_records', { collection: 'transactions' }), 'E09 reports only', 'OPERATION_NOT_GRANTED');
      assert.match(String(books.message), /books\.read/);
      const bill = refused(await assistant.call('ledgerflow_propose_bill', { evidenceId: `${ws}_none`, accountId: `${ws}_exp`, idempotencyKey: 'e09-no-bills-propose' }), 'E09 reports only', 'OPERATION_NOT_GRANTED');
      assert.match(String(bill.message), /bills\.propose/);
    });

    await t.test('2. a key with no bills scope cannot prepare a bill, and the refusal is clear', async () => {
      const { key } = await makeKey('E09 no bills', ['capabilities.read', 'reports.read', 'status.read', 'books.read']);
      const assistant = await use(key);
      const tools = await assistant.tools();
      assert.ok(tools.includes('ledgerflow_list_records'), 'it may read the books');
      assert.equal(tools.includes('ledgerflow_prepare'), false, 'it is not given bill preparation');
      assert.equal(tools.includes('ledgerflow_propose_bill'), false, 'it is not given bill proposals');
      const billsBefore = await countRows('bills');
      const step = { action: 'bill.create', input: { bill: { vendorId: `${ws}_v`, date: '2026-03-15', dueDate: '2026-04-15', lines: [] } } };
      const prepare = refused(await assistant.call('ledgerflow_prepare', { idempotencyKey: 'e09-no-bills-prepare', steps: [step] }), 'E09 no bills', 'OPERATION_NOT_GRANTED');
      assert.match(String(prepare.message), /does not include drafts\.prepare/);
      const propose = refused(await assistant.call('ledgerflow_propose_bill', { evidenceId: `${ws}_none`, accountId: `${ws}_exp`, idempotencyKey: 'e09-no-bills-propose2' }), 'E09 no bills', 'OPERATION_NOT_GRANTED');
      assert.match(String(propose.message), /does not include bills\.propose/);
      assert.equal(await countRows('bills'), billsBefore, 'no bill was prepared or created');
    });

    await t.test('3. a revoked key and an expired key are refused at once', async () => {
      const revokedKey = await makeKey('E09 revoked');
      const revokedAssistant = await use(revokedKey.key);
      assert.equal((await revokedAssistant.call('ledgerflow_capabilities')).isError, false);
      const revoked = await api(base, 'DELETE', `${connectedApps}/${revokedKey.grant.id}`, ownerToken);
      assert.equal(revoked.status, 200, revoked.text);
      const afterRevoke = await revokedAssistant.call('ledgerflow_capabilities');
      const revokeError = refused(afterRevoke, 'E09 revoked', 'AGENT_TOKEN_INVALID');
      assert.equal(afterRevoke.status, 401);
      assert.match(String(revokeError.message), /invalid or has expired/i);

      const expiredKey = await makeKey('E09 expired');
      const expiredAssistant = await use(expiredKey.key);
      assert.equal((await expiredAssistant.call('ledgerflow_capabilities')).isError, false);
      await db.collection('agentGrants').doc(expiredKey.grant.id).update({ expiresAt: new Date(Date.now() - 1_000).toISOString() });
      const afterExpiry = await expiredAssistant.call('ledgerflow_capabilities');
      const expiryError = refused(afterExpiry, 'E09 expired', 'AGENT_GRANT_EXPIRED');
      assert.equal(afterExpiry.status, 401);
      assert.match(String(expiryError.message), /expired/i);
    });

    await t.test('4. a request over the per-day limit is refused, and says how much is left', async () => {
      const { key, grant } = await makeKey('E09 daily limit');
      await db.collection('agentGrants').doc(grant.id).update({ budget: { requestsPerDay: 2, evidencePerDay: 50, proposalsPerDay: 20 } });
      const assistant = await use(key);
      const first = await assistant.call('ledgerflow_capabilities');
      assert.equal(first.isError, false, JSON.stringify(first.error));
      assert.equal((first.data?.left as { requests?: number } | undefined)?.requests, 1, 'one of two requests is left after the first call');
      const report = await assistant.call('ledgerflow_report_profit_and_loss', { startDate: '2026-01-01', endDate: '2026-12-31' });
      assert.equal(report.isError, false, JSON.stringify(report.error));
      const over = await assistant.call('ledgerflow_report_profit_and_loss', { startDate: '2026-01-01', endDate: '2026-12-31' });
      const error = refused(over, 'E09 daily limit', 'GRANT_BUDGET_EXCEEDED');
      assert.match(String(error.message), /0 of 2 requests left today/);
      assert.deepEqual(error.details, { limit: 2, kind: 'requestsPerDay', used: 2, remaining: 0 });
      assert.equal(error.retryable, true);
    });

    await t.test('5. a request naming a company the key was not given is refused', async () => {
      const { key, grant } = await makeKey('E09 one company', ['drafts.prepare']);
      const assistant = await use(key);
      const otherStep = {
        action: 'journal.create',
        input: {
          transaction: {
            date: '2026-03-20', description: 'Fictional entry in another company', workspaceId: otherWs,
            lines: [{ accountId: `${ws}_exp`, amountCents: 100 }, { accountId: `${ws}_cash`, amountCents: -100 }],
          },
        },
      };
      const answer = refused(await assistant.call('ledgerflow_prepare', { idempotencyKey: 'e09-other-company-step', steps: [otherStep] }), 'E09 one company', 'INVALID_INPUT');
      assert.match(String(answer.message), /works in one set of books only/);
      assert.deepEqual(answer.details, { step: 0, field: 'transaction.workspaceId' });
      const otherCount = Number((await db.pool.query(`select count(*)::int as n from public."transactions" where workspace_id = $1`, [otherWs])).rows[0].n);
      assert.equal(otherCount, 1, 'the other company still has only its sample entry');
      const savedGrant = (await db.collection('agentGrants').doc(grant.id).get()).data() as { drafts?: unknown[] } | undefined;
      assert.equal(savedGrant?.drafts?.length ?? 0, 0, 'no draft was prepared for the refused step');
    });

    await t.test('6. every refused call is in the owner history with the key name and the time', async () => {
      const finishedAt = Date.now();
      const audit = (await db.collection('auditLogs').where('workspaceId', '==', ws).get()).docs
        .map(doc => doc.data() as { action?: string; uid?: string; timestamp?: string; details?: Record<string, unknown> })
        .filter(row => row.action === 'AGENT_REQUEST_REFUSED');
      assert.equal(audit.length, expected.length, `expected one audit row for each of ${expected.length} refused calls, got ${audit.length}`);
      const remaining = [...audit];
      for (const call of expected) {
        const index = remaining.findIndex(row => row.details?.keyName === call.keyName && row.details?.code === call.code);
        assert.ok(index >= 0, `refused call for "${call.keyName}" (${call.code}) is logged for the owner`);
        const [row] = remaining.splice(index, 1);
        assert.equal(row.uid, owner, 'the owner is the one who sees the refusal');
        assert.equal(row.details?.at, row.timestamp);
        const at = Date.parse(String(row.timestamp));
        assert.ok(Number.isFinite(at) && at >= startedAt && at <= finishedAt, 'the refusal time is recorded');
      }
      assert.equal(remaining.length, 0);

      const history = await api(base, 'GET', `/api/v1/workspaces/${ws}/who-did-what?q=AGENT_REQUEST_REFUSED&limit=200`, ownerToken);
      assert.equal(history.status, 200, history.text);
      const historyBody = history.json as { data?: { rows?: Array<{ at?: string; text?: string; action?: string }> } };
      const rows = historyBody.data?.rows ?? [];
      assert.equal(rows.length, expected.length, 'the owner sees every refused call in the history screen');
      for (const call of expected) {
        const row = rows.find(entry => entry.text?.includes(`"${call.keyName}"`) && entry.text?.includes(call.code));
        assert.ok(row, `owner history names the key and refusal for "${call.keyName}"`);
        assert.ok(Number.isFinite(Date.parse(String(row!.at))), 'owner history shows the time');
      }
    });

    for (const assistant of assistants) await assistant.close();
  });
});
