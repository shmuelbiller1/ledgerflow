import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { insertUser, makeAccount, makeWorkspace, startServer, type CreateApp, type Db } from './secHarness';
import { partnerApi as api, partnerPkce as pkce, type PartnerApiResult as ApiResult } from './partnerApi';

export const ALL_OPERATIONS = ['capabilities.read', 'reports.read', 'evidence.submit', 'bills.propose', 'work.request', 'status.read'];
export const SECTION_E_REPORT_PATH = '/api/v1/agent/v1/reports/profit-and-loss?startDate=2026-01-01&endDate=2026-12-31';
export const SECTION_E_EVIDENCE_BODY = {
  source: 'partner-upload',
  sourceRef: { externalId: 'inv-1001', version: '1', contentHash: crypto.createHash('sha256').update('document-1001').digest('hex') },
  vendorName: 'Northwind Supplies', invoiceNumber: '1001', date: '2026-03-15', dueDate: '2026-04-15',
  amountCents: 12500, currency: 'USD', memo: 'Office supplies',
};

export interface PartnerConsentOptions {
  operations?: string[] | null;
  budget?: Record<string, number>;
  purpose?: string;
}

export async function seedSectionE(db: Db, ws: string, tag: string, owner: string, viewer: string, outsider: string): Promise<void> {
  for (const [uid, local] of [[owner, 'owner'], [viewer, 'viewer'], [outsider, 'outsider']] as const) {
    await insertUser(db, uid, `${local}_${tag}@sectione.test`);
  }
  await makeWorkspace(db, ws, 'Section E Books', owner, { [owner]: 'owner', [viewer]: 'viewer' });
  await makeAccount(db, `${ws}_rev`, ws, '4000', 'Services Income', 'revenue', 'Income');
  await makeAccount(db, `${ws}_exp`, ws, '6000', 'Operating Expense', 'expense', 'Expense');
  await makeAccount(db, `${ws}_other`, ws, '6100', 'Repairs', 'expense', 'Expense');
  await makeAccount(db, `${ws}_cash`, ws, '1000', 'Cash', 'asset', 'Cash');
  await makeAccount(db, `${ws}_ap`, ws, '2000', 'Accounts Payable', 'liability', 'Payables');
  await db.collection('transactions').doc(`${ws}_tx_income`).set({
    id: `${ws}_tx_income`, workspaceId: ws, date: '2026-03-10', status: 'completed', description: 'March revenue',
    lines: [{ accountId: `${ws}_rev`, amountCents: -100000 }, { accountId: `${ws}_cash`, amountCents: 100000 }],
  });
  await db.collection('transactions').doc(`${ws}_tx_expense`).set({
    id: `${ws}_tx_expense`, workspaceId: ws, date: '2026-03-12', status: 'completed', description: 'March expense',
    lines: [{ accountId: `${ws}_exp`, amountCents: 40000 }, { accountId: `${ws}_cash`, amountCents: -40000 }],
  });
}

export async function cleanSectionE(db: Db | undefined, ws: string): Promise<void> {
  if (!db) return;
  for (const table of ['agentEvidence', 'agentGrants', 'agentClients', 'chartAccounts', 'transactions', 'auditLogs', 'workspaces']) {
    await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => {});
  }
  await db.terminate().catch(() => {});
}

export async function consentPartner(
  base: string, ws: string, allOperations: readonly string[], clientId: string,
  options: PartnerConsentOptions = {}, token: string,
): Promise<{ res: ApiResult; verifier: string }> {
  const { verifier, challenge } = pkce();
  const body: Record<string, unknown> = {
    clientId, clientName: `${clientId} app`, clientVersion: '1.0.0', purpose: options.purpose ?? 'Accounts payable assistant',
    fields: ['totals'], sources: ['partner-upload'], expiresInDays: 30,
    codeChallenge: challenge, codeChallengeMethod: 'S256',
    ...(options.budget ? { budget: options.budget } : {}),
  };
  if (options.operations !== null) body.operations = options.operations ?? allOperations;
  const res = await api(base, 'POST', `/api/v1/workspaces/${ws}/connected-apps`, token, body);
  return { res, verifier };
}

// External apps call the token endpoint without a browser CSRF header or cookie.
export async function partnerTokenRequest(base: string, payload: unknown): Promise<ApiResult> {
  const response = await fetch(`${base}/api/v1/agent/v1/oauth/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const text = await response.text();
  let json: unknown = {};
  try { json = text ? JSON.parse(text) : {}; } catch { /* keep the refusal */ }
  return { status: response.status, headers: response.headers, text, json: (json && typeof json === 'object' ? json : {}) as Record<string, unknown> };
}

export async function exchangePartnerCode(
  base: string, grant: string, code: string, verifier: string, clientId = 'partner-sample',
): Promise<ApiResult> {
  return partnerTokenRequest(base, { grant_type: 'authorization_code', grant_id: grant, client_id: clientId, code, code_verifier: verifier });
}

export async function restartPartnerServer(
  server: Server | undefined, createApp: CreateApp,
): Promise<{ server: Server; base: string }> {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  const started = await startServer(createApp);
  if (!started.server) throw new Error('Section E server did not start');
  return {
    server: started.server,
    base: `http://127.0.0.1:${(started.server.address() as { port: number }).port}`,
  };
}
