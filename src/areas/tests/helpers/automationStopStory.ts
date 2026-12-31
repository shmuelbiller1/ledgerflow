/**
 * Shared setup and client calls for the real-PostgreSQL automation stop stories.
 * The stop-button suite and the H06 receipt story use the same workspace, app and route helpers.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { insertUser, makeAccount, makeWorkspace, mintJwt, readDoc, request, setTestEnv, startServer, type CreateApp, type Db } from './secHarness';
import { holdBackgroundJobs, type BackgroundJobLock } from './backgroundJobLock';
import { consentAgentGrant, exchangeAgentGrantCode } from '../../server/auth/agentGrant';
import { PARTNER_OPERATION_NAMES } from '../../lib/agentPartnerContract';
import type { ScheduledWorkflows } from '../../lib/scheduledWork';

export type StoryJson = Record<string, unknown> & {
  code?: string; draftId?: string; sandboxId?: string; created?: boolean; recorded?: boolean;
  decision?: string; next?: string; id?: string;
  steps?: Array<{ stepId: string; status: string }>;
};

export interface PartnerStoryClientArgs {
  ws: string;
  owner: string;
  email: (uid: string) => string;
  tokens: Map<string, string>;
  getDb: () => Db;
  getBase: () => string;
}

export function partnerStoryClient({ ws, owner, email, tokens, getDb, getBase }: PartnerStoryClientArgs) {
  const command = async (uid: string, name: string, input: unknown) => {
    const answer = await request(getBase(), 'POST', `/api/v1/commands/${name}`, tokens.get(uid), { workspaceId: ws, input });
    return answer.status < 300 ? 'ok' : `${answer.status} ${(answer.json as StoryJson).code}`;
  };
  const stop = (stopped: boolean, uid = owner) => command(uid, 'workspace.automationstop', { stopped });
  const books = async () => (await readDoc(getDb())('workspaces', ws)) as Record<string, unknown> & { scheduledWorkflows?: ScheduledWorkflows };
  const app = async (path: string, token: string, body?: unknown, key: string = crypto.randomUUID()) => {
    const response = await fetch(`${getBase()}/api/v1/agent/v1${path}`, {
      method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1', 'Idempotency-Key': key },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, json: await response.json() as StoryJson };
  };
  const consent = (clientId: string) => consentAgentGrant(getDb(), ws, { uid: owner, email: email(owner) },
    { clientId, clientName: `App ${clientId}`, purpose: 'Keeping the books', operations: PARTNER_OPERATION_NAMES } as unknown as Parameters<typeof consentAgentGrant>[3]);
  const connect = async (clientId: string) => {
    const made = await consent(clientId);
    const token = (await exchangeAgentGrantCode(getDb(), { grantId: made.grant.id, code: made.authorizationCode })).access_token;
    const answer = await request(getBase(), 'PATCH', `/api/v1/workspaces/${ws}/connected-apps/${made.grant.id}/recording`, tokens.get(owner), { mode: 'record_alone', enabled: true, askAboveCents: 5_000 });
    assert.equal(answer.status, 200, JSON.stringify(answer.json));
    return { id: made.grant.id, token };
  };
  const paper = (amountCents: number, description: string) => ({ steps: [{ action: 'journal.create', input: { transaction: {
    date: '2026-03-20', description, lines: [{ accountId: `${ws}_exp`, amountCents }, { accountId: `${ws}_cash`, amountCents: -amountCents }],
  } } }] });
  const entries = async () => (await getDb().collection('transactions').where('workspaceId', '==', ws).get()).docs.map(doc => String(doc.data().description)).sort((a, b) => a.localeCompare(b));
  return { command, stop, books, app, consent, connect, paper, entries };
}

export interface PartnerStorySetup {
  envName: string;
  workspaceName: string;
  ws: string;
  owner: string;
  bookkeeper: string;
  email: (uid: string) => string;
  tokens: Map<string, string>;
  accounts?: Array<{ id: string; code: string; name: string; type: string; category: string }>;
}

export async function setupPartnerStory(args: PartnerStorySetup): Promise<{ db: Db; jobs: BackgroundJobLock; server: Server; base: string }> {
  const jobs = await holdBackgroundJobs();
  setTestEnv(args.envName);
  process.env.LF_AGENT_RATE_LIMIT_PER_MIN = '1000';
  const { getDb } = await import('../../server/db/firestore');
  const { createApp } = await import('../../../server') as { createApp: CreateApp };
  const db = getDb();
  for (const uid of [args.owner, args.bookkeeper]) { await insertUser(db, uid, args.email(uid)); args.tokens.set(uid, await mintJwt(uid, args.email(uid))); }
  await makeWorkspace(db, args.ws, args.workspaceName, args.owner, { [args.owner]: 'owner', [args.bookkeeper]: 'bookkeeper' }, { currency: 'USD', baseCurrency: 'USD' });
  await makeAccount(db, `${args.ws}_exp`, args.ws, '6000', 'Office Supplies', 'expense', 'Expense');
  await makeAccount(db, `${args.ws}_cash`, args.ws, '1000', 'Cash', 'asset', 'Cash');
  for (const account of args.accounts ?? []) await makeAccount(db, `${args.ws}_${account.id}`, args.ws, account.code, account.name, account.type, account.category);
  const { server, base } = await startServer(createApp);
  return { db, jobs, server, base };
}
