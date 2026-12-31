/**
 * Section E (#1470): the one shared partner service used by both the versioned HTTP routes and the
 * MCP translation layer. It resolves capabilities, reads the one allowed report through C's tool
 * surface, stores partner evidence, drafts one bill proposal into the person's review sandbox and
 * returns opaque status pagination. It never accepts, approves, posts or moves money: the only
 * write is an unaccepted draft step in the consenting person's sandbox, and every response is
 * re-authorized against the live grant so revocation also stops cached answers and status links.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import type { DocumentReference, Firestore } from '../db/firestore';
import { evidenceBillId, evidenceCanonicalDocumentId } from '../integrations/evidenceIntake';
import { evidenceSourceVersion } from '../integrations/evidenceIdentity';
import { isUnresolved } from '../commands/sandboxReviewPlan';
import { listOpenSandboxes, stepsOf, waitingDraftsInBooks, type StoredStep } from '../db/pg/sandboxReviewStore';
import { consumePartnerDraft, releasePartnerDraft } from '../../areas/connect-ai/server/partnerDraftUsage';
import { openSandbox, reviewSandbox } from '../commands/sandboxReview';
import type express from 'express';
import { agentGrantKey } from '../auth/agentSecrets';
import { personBehindGrant } from '../auth/requestUser';
import {
  AGENT_EVIDENCE_COLLECTION, AGENT_GRANTS_COLLECTION, AgentGrantRefused, agentGrantContext, agentRequestUser,
  assertAgentGrantUsable, consumeAgentGrantBudget, requireAgentOperation,
  type AgentGrantContext, type AgentGrantRecord,
} from '../auth/agentGrant';
import { parseIdempotencyKey, requirePartnerWriter, type AgentEvidenceRecord } from './agentPartnerEvidence';
import { configuredAssistantWorldScope, executeAgentRead } from './agentOperations';
import { partnerBookReports, partnerReader } from './agentBooks';
import { cutLongNumbers } from './partnerRecordView';
import { tellWaiting } from './agentWaiting';
import { RECORDS_PER_ANSWER_MAX } from './sandboxTools';
import { figureScopeOf } from '../../lib/figureScope';
import { CommandRefusal } from '../utils/commandExecutor';
import {
  newOperationsFor, PARTNER_BUDGET, PARTNER_CONTRACT_VERSION, PARTNER_FILE_UPLOAD_MAX_BYTES, PARTNER_FILE_UPLOAD_TTL_SECONDS, PARTNER_MCP_ENDPOINT,
  PARTNER_OPERATIONS, PARTNER_PAGE_SIZE_DEFAULT, PARTNER_PAGE_SIZE_MAX, PARTNER_POLICY_VERSION,
  PARTNER_PROHIBITED_OPERATIONS, PARTNER_RATE_LIMIT_DEFAULT_PER_MINUTE, PARTNER_REPORTS, PARTNER_REPORT_NAMES,
  PARTNER_SUPPORTED_CONTRACT_VERSIONS,
  type PartnerCapabilities, type PartnerRecordingSwitch, type PartnerReportField, type PartnerReportName, type PartnerStatusView,
} from '../../lib/agentPartnerContract';
export { canonicalJson, parseIdempotencyKey, requirePartnerWriter, submitPartnerEvidence } from './agentPartnerEvidence';
export type { AgentEvidenceRecord };



// ── Validation ───────────────────────────────────────────────────────────────────────────────

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'Use a real calendar date');

export const partnerBillProposalSchema = z.object({
  evidenceId: z.string().trim().min(1).max(240),
  accountId: z.string().trim().min(1).max(200),
}).strict();

export const partnerReportQuerySchema = z.object({
  startDate: isoDate.optional(),
  endDate: isoDate.optional(),
  asOfDate: isoDate.optional(),
  basis: z.enum(['accrual', 'cash']).optional(),
}).strict();
export type PartnerReportQuery = z.infer<typeof partnerReportQuerySchema>;

export function parsePartnerReportQuery(query: unknown): PartnerReportQuery {
  if (query === undefined || query === null) return {};
  if (typeof query !== 'object' || Array.isArray(query)) {
    throw new AgentGrantRefused('Invalid report parameters', 400, 'INVALID_INPUT');
  }
  const parsed = partnerReportQuerySchema.safeParse(query);
  if (!parsed.success) throw new AgentGrantRefused('Invalid report parameters', 400, 'INVALID_INPUT', parsed.error.issues);
  return parsed.data;
}

export function partnerReportDefinition(reportName: string) {
  const definition = PARTNER_REPORTS.find(report => report.name === reportName);
  if (!definition) throw new AgentGrantRefused('No such partner report', 404, 'NOT_FOUND', { reports: PARTNER_REPORT_NAMES });
  return definition;
}

export function partnerReportParamsFor(reportName: string, query: PartnerReportQuery): Record<string, string> {
  const definition = partnerReportDefinition(reportName);
  const allowed = new Set<string>(definition.parameters);
  const params: Record<string, string> = {};
  const unsupported = Object.entries(query).filter(([key, value]) => value !== undefined && !allowed.has(key)).map(([key]) => key);
  // Dropping one silently would answer another question than the one asked (cash basis, for example).
  if (unsupported.length) throw new AgentGrantRefused(`Only ${definition.parameters.join(', ')} are allowed for this report`, 400, 'INVALID_INPUT', { parameters: unsupported });
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params[key] = value;
  }
  if (reportName === 'balance-sheet' && params.asOfDate && params.endDate && params.asOfDate !== params.endDate) {
    throw new AgentGrantRefused('asOfDate and endDate name different dates; give one', 400, 'INVALID_INPUT');
  }
  return params;
}

export const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

// ── Capabilities ─────────────────────────────────────────────────────────────────────────────

/** The owner's limits, without the number LedgerFlow gives the person who set them. */
const withoutPerson = (limit: PartnerRecordingSwitch | undefined): PartnerRecordingSwitch | null => {
  if (!limit) return null;
  const { byUid: _byUid, ...shown } = limit;
  return shown;
};

export function partnerCapabilities(context: AgentGrantContext): PartnerCapabilities {
  const workspaceCurrency = typeof context.workspace.currency === 'string' && context.workspace.currency.trim()
    ? context.workspace.currency.trim().toUpperCase() : null;
  const operations = PARTNER_OPERATIONS.filter(operation => context.operations.includes(operation.name));
  return {
    contractVersion: PARTNER_CONTRACT_VERSION,
    apiVersion: 'v1',
    policyVersion: PARTNER_POLICY_VERSION,
    client: { id: context.grant.clientId, name: context.grant.clientName, ...(context.grant.clientVersion ? { version: context.grant.clientVersion } : {}) },
    workspace: { id: context.workspaceId, currency: workspaceCurrency },
    grant: {
      id: context.grant.id, operations: context.operations, ...(context.grant.work ? { work: context.grant.work } : {}), fields: context.fields, sources: context.sources,
      purpose: context.purpose, budget: context.budget,
      usage: context.grant.usage ?? { day: new Date().toISOString().slice(0, 10), requests: 0, evidence: 0, proposals: 0 },
      expiresAt: context.grant.expiresAt, plan: context.plan, schedules: context.grant.schedules ?? [],
      ...(newOperationsFor(context.grant).length ? { newOperations: newOperationsFor(context.grant), newOperationsAre: 'Not allowed yet. The person can allow them in Settings, under Developer, without connecting again.' } : {}),
      recording: { recordAlone: withoutPerson(context.grant.recordAlone), throughApp: withoutPerson(context.grant.throughApp),
        ...(context.grant.recordingGroups ? { groups: context.grant.recordingGroups } : {}) },
    },
    reports: [...PARTNER_REPORTS],
    ...(context.operations.includes('books.read') ? { bookReports: partnerBookReports() } : {}),
    operations,
    limits: {
      pageSizeMax: PARTNER_PAGE_SIZE_MAX, recordsPerAnswerMax: RECORDS_PER_ANSWER_MAX,
      maxRequestBytes: 1_000_000,
      maxUploadBytes: PARTNER_FILE_UPLOAD_MAX_BYTES,
      uploadPlaceTtlSeconds: PARTNER_FILE_UPLOAD_TTL_SECONDS,
      rateLimitPerMinute: Number(process.env.LF_AGENT_RATE_LIMIT_PER_MIN || PARTNER_RATE_LIMIT_DEFAULT_PER_MINUTE),
    },
    mcp: { endpoint: PARTNER_MCP_ENDPOINT, transport: 'streamable-http', supportedProtocolVersions: ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'],
      ifToolsDiffer: 'If your tools offer fewer reports, kinds of records or parameters than this answer, your app kept an old copy of them. Tell the person to refresh the tools of this connection in the app, or to disconnect and connect again.' },
    prohibited: PARTNER_PROHIBITED_OPERATIONS,
    prohibitedMeans: 'No tool here does these by itself. Many can still be prepared for a person to accept, such as reversing an entry: ask ledgerflow_find_action.',
  };
}

// ── Run one partner operation through the shared boundary ────────────────────────────────────

export async function runPartnerOperation<T>(
  db: Firestore,
  context: AgentGrantContext,
  operation: Parameters<typeof requireAgentOperation>[1],
  fn: () => Promise<T>,
  options: { budgetKind?: 'request' | 'evidence' | 'proposal'; now?: number; requires?: readonly Parameters<typeof requireAgentOperation>[1][]; allowWorldScoped?: boolean } = {},
): Promise<T> {
  const now = options.now ?? Date.now();
  // Re-check live grant state before any work: a request that started before revocation must stop.
  await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  requireAgentOperation(context, operation);
  for (const extra of options.requires ?? []) requireAgentOperation(context, extra);
  if (operation === 'setup.prepare' && configuredAssistantWorldScope(context.workspace)) {
    throw new AgentGrantRefused('The owner keeps assistants to one company of these books, so setup is not available.', 403, 'ASSISTANT_WORLD_SCOPE');
  }
  if (!options.allowWorldScoped
    && (operation === 'drafts.prepare' || operation === 'drafts.record' || operation === 'bills.propose')
    && configuredAssistantWorldScope(context.workspace)) {
    const message = operation === 'drafts.record'
      ? 'The owner keeps assistants to one company of these books, so recording without a person is not available.'
      : 'The owner keeps assistants to one company of these books, so drafting is not available.';
    throw new AgentGrantRefused(message, 403, 'ASSISTANT_WORLD_SCOPE');
  }
  await consumeAgentGrantBudget(db, { grantId: context.grant.id, workspaceId: context.workspaceId, kind: options.budgetKind ?? 'request', now });
  // Refusals are recorded once at the request boundary (HTTP error handler or MCP tool handler).
  return fn();
}

// ── One report: profit-and-loss through C's tool surface ────────────────────────────────────

function projectReport(reportName: PartnerReportName, body: Record<string, unknown>, fields: PartnerReportField[]): Record<string, unknown> {
  const definition = partnerReportDefinition(reportName);
  const selected = fields.filter(field => (definition.fields as readonly string[]).includes(field));
  const out: Record<string, unknown> = {
    report: reportName,
    amountUnit: 'minor-units-of-workspace-currency',
    fields: selected,
  };
  const totalsWanted = selected.includes('totals');
  if (reportName === 'profit-and-loss') {
    const income = (body.income ?? {}) as { total?: unknown; accounts?: Record<string, unknown> };
    const expense = (body.expense ?? {}) as { total?: unknown; accounts?: Record<string, unknown> };
    const cogs = (body.cogs ?? {}) as { total?: unknown; accounts?: Record<string, unknown> };
    if (totalsWanted) out.totals = { income: income.total ?? 0, expense: expense.total ?? 0, cogs: cogs.total ?? 0, grossProfit: body.grossProfit ?? 0, netIncome: body.netIncome ?? 0 };
    if (selected.includes('netIncome')) out.netIncome = body.netIncome ?? 0;
    if (selected.includes('income')) out.income = { total: income.total ?? 0, accounts: income.accounts ?? {} };
    if (selected.includes('expense')) out.expense = { total: expense.total ?? 0, accounts: expense.accounts ?? {} };
    if (selected.includes('cogs')) out.cogs = { total: cogs.total ?? 0, accounts: cogs.accounts ?? {} };
    return out;
  }
  if (reportName === 'balance-sheet') {
    if (totalsWanted) out.totals = { assets: body.totalAssets ?? 0, liabilities: body.totalLiabilities ?? 0, equity: body.totalEquity ?? 0, netIncome: body.netIncome ?? 0, totalClaims: body.totalClaims ?? 0, isBalanced: body.isBalanced === true };
    if (selected.includes('assets')) out.assets = { total: body.totalAssets ?? 0, accounts: body.assets ?? {} };
    if (selected.includes('liabilities')) out.liabilities = { total: body.totalLiabilities ?? 0, accounts: body.liabilities ?? {} };
    if (selected.includes('equity')) out.equity = { total: body.totalEquity ?? 0, accounts: body.equity ?? {} };
    return out;
  }
  if (reportName === 'trial-balance') {
    if (totalsWanted) out.totals = { debit: body.totalDebit ?? 0, credit: body.totalCredit ?? 0, isBalanced: body.isBalanced === true };
    if (selected.includes('accounts')) out.accounts = Array.isArray(body.accounts) ? body.accounts : [];
    return out;
  }
  if (reportName === 'cash-flow') {
    if (totalsWanted) out.totals = { netChange: body.netChange ?? 0, openingCash: body.openingCashCents ?? 0, closingCash: body.closingCashCents ?? 0 };
    if (selected.includes('operating')) out.operating = body.operating ?? { total: 0, inflow: 0, outflow: 0 };
    if (selected.includes('investing')) out.investing = body.investing ?? { total: 0, inflow: 0, outflow: 0 };
    if (selected.includes('financing')) out.financing = body.financing ?? { total: 0, inflow: 0, outflow: 0 };
    return out;
  }
  return out;
}

/** The balance sheet gives its accounts by id. Their names go beside them, and only of accounts that are in the answer. */
async function namesOfAccounts(db: Firestore, workspaceId: string, figures: Record<string, unknown>): Promise<{ accountNames?: Record<string, { name: string; code?: string }> }> {
  const ids = new Set(['assets', 'liabilities', 'equity'].flatMap(part => Object.keys((figures[part] as { accounts?: Record<string, unknown> } | undefined)?.accounts ?? {})));
  if (!ids.size) return {};
  const rows = (await db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get()).docs.filter(doc => ids.has(doc.id));
  return { accountNames: Object.fromEntries(rows.map(doc => {
    const { name, code } = doc.data() as { name?: unknown; code?: unknown };
    return [doc.id, { name: cutLongNumbers(String(name ?? '')), ...(code ? { code: String(code) } : {}) }];
  })) };
}

export async function partnerReadReport(
  db: Firestore,
  context: AgentGrantContext,
  reportName: string,
  params: PartnerReportQuery,
  options: { cached?: boolean; now?: number } = {},
): Promise<{ report: Record<string, unknown>; cached: boolean }> {
  requireAgentOperation(context, 'reports.read');
  const definition = partnerReportDefinition(reportName);
  const query = partnerReportParamsFor(reportName, params);
  // The owner allowed other figures than this report has: never widen that to its totals.
  if (!context.fields.some(field => (definition.fields as readonly string[]).includes(field))) {
    throw new AgentGrantRefused('This grant does not include any figure of this report', 403, 'REPORT_NOT_GRANTED', { fields: definition.fields });
  }
  if (typeof context.workspace.currency !== 'string' || !context.workspace.currency.trim()) {
    throw new AgentGrantRefused('The workspace currency is not set', 409, 'INVALID_INPUT', { reason: 'WORKSPACE_CURRENCY_MISSING' });
  }
  const { caller, handle, options: readOptions } = partnerReader(db, context);
  let result: { status: number; body: unknown; cached: boolean };
  try {
    result = await executeAgentRead(caller, handle, 'run_report', {
      report: definition.name, source: 'reports', params: query,
    }, readOptions);
  } catch (error) {
    if (error instanceof CommandRefusal) {
      throw new AgentGrantRefused(error.message, error.status, error.code === 'ASSISTANT_READ_UNAVAILABLE' ? 'REPORT_NOT_GRANTED' : (error.code || 'FORBIDDEN'), error.details);
    }
    throw error;
  }
  if (result.status !== 200) {
    const errorBody = (result.body ?? {}) as { code?: string; message?: string; details?: unknown };
    throw new AgentGrantRefused(errorBody.message || 'The report could not be read', result.status, result.status === 403 ? 'FORBIDDEN' : (errorBody.code || 'INVALID_INPUT'), errorBody.details);
  }
  const body = result.body as Record<string, unknown>;
  // Re-check the live grant after a cached answer too: revocation stops the cached response.
  await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now: options.now });
  const figures = projectReport(definition.name, body, context.fields);
  return {
    report: {
      ...figures, ...(definition.name === 'balance-sheet' ? await namesOfAccounts(db, context.workspaceId, figures) : {}),
      books: figureScopeOf(body)?.books ?? null,
      period: {
        startDate: params.startDate ?? null, endDate: params.endDate ?? params.asOfDate ?? null,
        asOfDate: params.asOfDate ?? params.endDate ?? null, basis: params.basis ?? (definition.name === 'cash-flow' ? 'cash' : 'accrual'),
      },
      currency: String(context.workspace.currency).toUpperCase(),
    },
    cached: result.cached,
  };
}

// ── One bill proposal into the person's review sandbox ───────────────────────────────────────

export interface PartnerProposalResult {
  proposalId: string;
  sandboxId: string;
  stepId: string;
  reviewUrl: string;
  proposalStatus: string;
  evidenceId: string;
  created: boolean;
}


function findOpenSandboxId(grant: { openSandboxId?: string | null }): string | null {
  return typeof grant.openSandboxId === 'string' && grant.openSandboxId ? grant.openSandboxId : null;
}

/** Save where the draft is and answer with it: the same link and shape whether the step is new or was found again. */
async function recordProposal(db: Firestore, context: AgentGrantContext, evidence: AgentEvidenceRecord, sandboxId: string, step: StoredStep, at: string, askedAccountId: string): Promise<AgentEvidenceRecord> {
  const stepId = step.id;
  const reviewUrl = `/?sandboxId=${encodeURIComponent(sandboxId)}&workspaceId=${encodeURIComponent(context.workspaceId)}#sandbox-review`;
  const saved: AgentEvidenceRecord = { ...evidence, status: 'proposed', proposal: { proposalId: stepId, sandboxId, stepId, reviewUrl, createdAt: at, accountId: askedAccountId }, proposalClaim: null, updatedAt: at };
  await db.collection(AGENT_EVIDENCE_COLLECTION).doc(evidence.id).set(saved);
  await tellPerson(db, context, sandboxId, step);
  return saved;
}

/**
 * #1470 B02, E17: the person is told, at most once a day however much arrives, and only while it waits for them; the
 * notice opens this draft. The amount and the supplier stay inside the app: a notice may also go out by email.
 */
async function tellPerson(db: Firestore, context: AgentGrantContext, sandboxId: string, step: StoredStep | undefined): Promise<void> {
  if (step && isUnresolved(step)) await tellWaiting(db, context.grant, context.workspace, {
    title: `${context.grant.clientName} prepared a bill for you to check`, message: 'Nothing is recorded until you accept it.', recordId: sandboxId,
  });
}

export async function proposalStatusWithHandoff(db: Firestore, proposal: { sandboxId: string; stepId: string }, evidence?: { handoff?: { status?: string; expiresAt?: string; decision?: { outcome?: string } } | null } | null): Promise<string> {
  const handoff = evidence?.handoff;
  if (handoff?.decision?.outcome) return handoff.decision.outcome === 'applied' ? 'accepted' : 'rejected';
  if (handoff?.status === 'active' && (!handoff.expiresAt || Date.parse(handoff.expiresAt) > Date.now())) return 'awaiting_accountant_review';
  return proposalReviewStatus(db, proposal);
}

async function proposalAnswer(db: Firestore, evidence: AgentEvidenceRecord, created = false): Promise<PartnerProposalResult> {
  const { proposalId, sandboxId, stepId, reviewUrl } = evidence.proposal!;
  return { proposalId, sandboxId, stepId, reviewUrl, proposalStatus: await proposalStatusWithHandoff(db, evidence.proposal!, evidence as unknown as { handoff?: { status?: string; expiresAt?: string; decision?: { outcome?: string } } }), evidenceId: evidence.id, created };
}

export function isBillStepForEvidence(step: StoredStep, evidenceId: string): boolean {
  return step.command === 'bill.create'
    && (step.input as { bill?: { metadata?: { evidenceId?: string } } })?.bill?.metadata?.evidenceId === evidenceId;
}

/** Resolve a proposal's current review state from the authoritative sandbox step, not only the link. */
async function proposalReviewStatus(db: Firestore, proposal: { sandboxId: string; stepId: string }): Promise<string> {
  const steps = await stepsOf(db.pool, proposal.sandboxId);
  const step = steps.find(row => row.id === proposal.stepId);
  if (!step) return 'awaiting_person_review';
  if (step.state === 'accepted' || step.state === 'rejected' || step.state === 'undone') return step.state;
  if (step.state === 'needs-recheck') return 'needs_recheck';
  if (step.state === 'failed') return 'failed';
  return 'awaiting_person_review';
}

const PROPOSAL_CLAIM_TTL_MS = 60_000;
const PROPOSAL_SANDBOX_WAIT_MS = 3_000;
const PROPOSAL_SANDBOX_RETRY_MS = 25;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Take a short row claim on the evidence; no database connection is held while work runs. */
async function claimEvidenceProposal(
  db: Firestore, context: AgentGrantContext, evidenceId: string, now: number,
): Promise<{ claimId: string; evidence: AgentEvidenceRecord } | { existing: AgentEvidenceRecord }> {
  const ref = db.collection(AGENT_EVIDENCE_COLLECTION).doc(evidenceId);
  const claimId = crypto.randomUUID();
  const at = new Date(now).toISOString();
  let claimed: { claimId: string; evidence: AgentEvidenceRecord } | undefined;
  let existing: AgentEvidenceRecord | undefined;
  await db.runTransaction(async tx => {
    const evidence = (await tx.get(ref)).data() as AgentEvidenceRecord | undefined;
    if (!evidence || evidence.workspaceId !== context.workspaceId || evidence.grantId !== context.grant.id) {
      throw new AgentGrantRefused('Evidence not found for this grant', 404, 'EVIDENCE_NOT_FOUND');
    }
    if (evidence.proposal) { existing = evidence; return; }
    const current = evidence.proposalClaim;
    const started = current ? Date.parse(current.at) : Number.NaN;
    if (current && Number.isFinite(started) && now - started < PROPOSAL_CLAIM_TTL_MS) {
      throw new AgentGrantRefused('Another proposal for this evidence is in progress. Retry shortly.', 409, 'PROPOSAL_IN_PROGRESS', { evidenceId }, { retryable: true });
    }
    tx.set(ref, { ...evidence, proposalClaim: { id: claimId, at } }, { merge: false });
    claimed = { claimId, evidence };
  });
  if (existing) return { existing };
  if (!claimed) throw new Error('The evidence proposal claim did not complete');
  return claimed;
}

async function releaseEvidenceProposalClaim(db: Firestore, evidenceId: string, claimId: string): Promise<void> {
  const ref = db.collection(AGENT_EVIDENCE_COLLECTION).doc(evidenceId);
  await db.runTransaction(async tx => {
    const evidence = (await tx.get(ref)).data() as AgentEvidenceRecord | undefined;
    if (!evidence || evidence.proposalClaim?.id !== claimId) return;
    tx.set(ref, { ...evidence, proposalClaim: null }, { merge: false });
  });
}

/** One grant-level claim serializes opening a review sandbox, so parallel proposals share one sandbox. */
export async function chooseProposalSandbox(
  db: Firestore, context: AgentGrantContext, liveGrant: AgentGrantRecord, personReq: express.Request, at: string,
): Promise<string> {
  const grantRef = db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id);
  const initialOpen = (await listOpenSandboxes(db.pool, context.workspaceId, context.personId)).map(row => row.id);
  const preferred = findOpenSandboxId(liveGrant);
  if (preferred && initialOpen.includes(preferred)) return preferred;
  const claimId = crypto.randomUUID();
  const deadline = Date.now() + PROPOSAL_SANDBOX_WAIT_MS;
  while (true) {
    const decision: { outcome: 'use' | 'claim' | 'wait'; chosen: string | null } = { outcome: 'wait', chosen: null };
    await db.runTransaction(async tx => {
      const grant = (await tx.get(grantRef)).data() as AgentGrantRecord | undefined;
      if (!grant || grant.workspaceId !== context.workspaceId) {
        throw new AgentGrantRefused('This grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
      }
      const saved = findOpenSandboxId(grant);
      if (saved) { decision.chosen = saved; decision.outcome = 'use'; return; }
      const current = grant.openSandboxClaim;
      const started = current ? Date.parse(current.at) : Number.NaN;
      if (current && Number.isFinite(started) && Date.now() - started < PROPOSAL_CLAIM_TTL_MS) {
        decision.outcome = 'wait';
        return;
      }
      tx.set(grantRef, { ...grant, openSandboxClaim: { id: claimId, at } }, { merge: false });
      decision.outcome = 'claim';
    });
    if (decision.outcome === 'use' && decision.chosen) {
      const freshOpenIds = (await listOpenSandboxes(db.pool, context.workspaceId, context.personId)).map(row => row.id);
      if (freshOpenIds.includes(decision.chosen)) return decision.chosen;
      await clearClosedSandboxId(db, grantRef, decision.chosen);
    } else if (decision.outcome === 'claim') {
      try {
        const opened = await openSandbox(personReq, context.workspaceId, db, true);
        await db.runTransaction(async tx => {
          const grant = (await tx.get(grantRef)).data() as AgentGrantRecord | undefined;
          if (!grant) return;
          tx.set(grantRef, { ...grant, openSandboxId: opened.id, openSandboxClaim: null, updatedAt: at }, { merge: false });
        });
        return opened.id;
      } catch (error) {
        await db.runTransaction(async tx => {
          const grant = (await tx.get(grantRef)).data() as AgentGrantRecord | undefined;
          if (!grant || grant.openSandboxClaim?.id !== claimId) return;
          tx.set(grantRef, { ...grant, openSandboxClaim: null }, { merge: false });
        }).catch(() => { /* the claim expires on its own */ });
        throw error;
      }
    }
    if (Date.now() >= deadline) {
      throw new AgentGrantRefused('The review sandbox is still being opened. Retry shortly.', 409, 'PROPOSAL_IN_PROGRESS', { sandbox: true }, { retryable: true });
    }
    await sleep(PROPOSAL_SANDBOX_RETRY_MS);
  }
}

async function clearClosedSandboxId(db: Firestore, grantRef: DocumentReference, sandboxId: string): Promise<void> {
  await db.runTransaction(async tx => {
    const grant = (await tx.get(grantRef)).data() as AgentGrantRecord | undefined;
    if (!grant || findOpenSandboxId(grant) !== sandboxId) return;
    tx.set(grantRef, { ...grant, openSandboxId: null }, { merge: false });
  });
}

/** Another account for a document that already has a proposal is not a retry; answering it as one would look like success. */
function refuseOtherAccount(askedFor: string | undefined, asked: string, proposalId: string): void {
  if (askedFor && askedFor !== asked) {
    throw new AgentGrantRefused('This document already has a proposal, on another account.', 409, 'EVIDENCE_ALREADY_PROPOSED', { proposalId, accountId: askedFor });
  }
}

export async function proposePartnerBill(
  db: Firestore,
  context: AgentGrantContext,
  rawInput: unknown,
  idempotencyKeyHeader: unknown,
  now = Date.now(),
): Promise<PartnerProposalResult> {
  requireAgentOperation(context, 'bills.propose');
  if (configuredAssistantWorldScope(context.workspace)) {
    throw new AgentGrantRefused('The owner keeps assistants to one company of these books, so drafting is not available.', 403, 'ASSISTANT_WORLD_SCOPE');
  }
  const parsed = partnerBillProposalSchema.safeParse(rawInput);
  if (!parsed.success) throw new AgentGrantRefused('Invalid bill proposal input', 400, 'INVALID_INPUT', parsed.error.issues);
  const input = parsed.data;
  parseIdempotencyKey(idempotencyKeyHeader);
  requirePartnerWriter(context, 'This person’s role cannot draft a bill proposal');
  // Drafting must be a live, authorized act on the current grant and role.
  const liveGrant = await assertAgentGrantUsable(db, {
    grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now,
  });
  const claim = await claimEvidenceProposal(db, context, input.evidenceId, now);
  if ('existing' in claim) {
    // One proposal per evidence: a retry with a new key returns the same draft, never a second bill.
    // A notice that was lost the first time is sent now, while the step still waits.
    // Another account is not a retry: say so, instead of answering as if the draft were on it. A draft from before
    // 25 December does not say which account was asked for.
    const { sandboxId, stepId, accountId: askedFor } = claim.existing.proposal!;
    refuseOtherAccount(askedFor, input.accountId, stepId);
    await tellPerson(db, context, sandboxId, (await stepsOf(db.pool, sandboxId)).find(step => step.id === stepId));
    return proposalAnswer(db, claim.existing);
  }
  const { claimId, evidence } = claim;
  try {
    if (!evidence.dueDate) throw new AgentGrantRefused('Evidence needs a dueDate before a bill can be proposed', 422, 'EVIDENCE_INCOMPLETE', { missing: ['dueDate'] });
    if (evidence.accountId && evidence.accountId !== input.accountId) {
      throw new AgentGrantRefused('The proposal account does not match the submitted evidence account', 422, 'INVALID_INPUT');
    }
    const accounts = await db.collection('chartAccounts').where('workspaceId', '==', context.workspaceId).get();
    const account = accounts.docs.map(doc => ({ id: doc.id, ...doc.data() }) as { id: string; type?: string; category?: string; name?: string; archived?: boolean })
      .find(row => row.id === input.accountId);
    if (!account || account.archived === true) throw new AgentGrantRefused('Choose an active expense or cost-of-goods account in this workspace', 422, 'ACCOUNT_NOT_FOUND', { accountId: input.accountId });
    const type = String(account.type ?? '').toLowerCase();
    const category = String(account.category ?? '').toLowerCase();
    if (!(type === 'expense' || type === 'cost_of_goods' || category === 'expense' || category === 'cogs' || category === 'direct costs')) {
      throw new AgentGrantRefused('A bill proposal account must be an expense or cost-of-goods account', 422, 'ACCOUNT_NOT_FOUND', { accountId: input.accountId });
    }

    const at = new Date(now).toISOString();
    const subdocument = evidence.sourceRef.subdocumentId;
    const documentContentHash = evidence.documentContentHash ?? evidence.contentHash;
    const sourceVersion = evidence.sourceVersion ?? evidenceSourceVersion(documentContentHash);
    const canonicalDocumentId = evidence.canonicalDocumentId ?? evidenceCanonicalDocumentId(context.workspaceId, documentContentHash);
    // Same deterministic bill id as the in-app worker for the first bill of a document, with one
    // distinct id per subdocument so one file can hold more than one bill.
    const billId = evidenceBillId(context.workspaceId, documentContentHash, subdocument);
    const openIds = (await listOpenSandboxes(db.pool, context.workspaceId, context.personId)).map(row => row.id);
    const preferred = findOpenSandboxId(liveGrant);
    const candidateIds = preferred && openIds.includes(preferred)
      ? [preferred, ...openIds.filter(id => id !== preferred)] : openIds;
    // Recover a step whose draft committed before the evidence write could finish, and never add a
    // second step for the same evidence. Grant.openSandboxId is saved before drafting to make this cheap.
    for (const candidateSandboxId of candidateIds) {
      const existingStep = (await stepsOf(db.pool, candidateSandboxId)).find(step => isBillStepForEvidence(step, evidence.id));
      if (!existingStep) continue;
      const askedFor = (existingStep.input as { bill?: { splits?: Array<{ accountId?: string }> } }).bill?.splits?.[0]?.accountId;
      const found = await recordProposal(db, context, evidence, candidateSandboxId, existingStep, at, askedFor ?? input.accountId);
      refuseOtherAccount(askedFor, input.accountId, existingStep.id);
      await db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id).update({ openSandboxId: candidateSandboxId, updatedAt: at });
      // the step is saved, so the store counts this proposal itself: a place left behind by a failure between the
      // charge and the save is given back here, or a replay would count one proposal twice until it lapsed (codex review)
      await releasePartnerDraft(db, { workspaceId: context.workspaceId, draftId: `bp_${billId}` });
      return proposalAnswer(db, found);
    }

    // Never target an existing bill: bill.create would update it in place. Report it instead of overwriting it.
    const existingBillSnap = await db.collection('bills').doc(billId).get();
    if (existingBillSnap.exists) {
      const existingBill = existingBillSnap.data() as Record<string, unknown> | undefined;
      if (!existingBill || existingBill.workspaceId !== context.workspaceId) {
        throw new AgentGrantRefused('The existing bill is not in this workspace', 409, 'EVIDENCE_ALREADY_PROPOSED', { existingBillId: billId });
      }
      throw new AgentGrantRefused('A bill for this evidence already exists; it was not changed', 409, 'EVIDENCE_ALREADY_PROPOSED', {
        existingBillId: billId, status: existingBill.status ?? null,
      });
    }

    // TB-18 (#2086): a bill proposal is a draft like any other, so it takes a place in the books' own allowance and
    // waits behind the review pause. The id is the bill's, so a retry of the same evidence takes no second place.
    const waiting = await waitingDraftsInBooks(db.pool, context.workspaceId);
    await consumePartnerDraft(db, { workspaceId: context.workspaceId, waiting, now, draftId: `bp_${billId}` });
    const sandboxId = await chooseProposalSandbox(db, context, liveGrant, personBehindGrant(liveGrant), at);
    const partnerReq = { user: agentRequestUser(context), headers: {} } as unknown as express.Request;
    const sourceRef = `${evidence.canonicalSourceId ?? `${context.grant.clientId}:${evidence.source}:${evidence.sourceRef.externalId}:${evidence.sourceRef.version ?? 'v1'}`}`;
    const billInput = {
      bill: {
        id: billId,
        vendorId: `unverified:${context.grant.clientId}:${evidence.sourceRef.externalId}${subdocument ? `:${subdocument}` : ''}`.slice(0, 200),
        vendorName: evidence.vendorName,
        ...(evidence.invoiceNumber ? { number: evidence.invoiceNumber } : {}),
        date: evidence.date, dueDate: evidence.dueDate, status: 'draft', currency: evidence.currency,
        amountCents: evidence.amountCents, taxAmountCents: 0,
        splits: [{ accountId: account.id, amountCents: evidence.amountCents, description: evidence.memo || `Partner evidence ${evidence.id}` }],
        metadata: {
          sourceRef, evidenceRef: evidence.id, evidenceId: evidence.id,
          evidenceDocumentId: canonicalDocumentId, evidenceContentHash: documentContentHash,
          evidenceSourceVersion: sourceVersion, ...(subdocument ? { evidenceSubdocumentId: subdocument } : {}),
          ...(evidence.fileNumber ? { evidenceFileNumber: evidence.fileNumber } : {}),
          ...(evidence.moreFiles?.length ? { evidenceMoreDocumentIds: evidence.moreFiles.map(file => file.canonicalDocumentId) } : {}),
          partnerGrantId: context.grant.id, partnerClientId: context.grant.clientId, partnerSourceVersion: evidence.sourceRef.version ?? null,
        },
      },
    };
    const review = await reviewSandbox(partnerReq, { workspaceId: context.workspaceId, sandboxId }, { kind: 'add', command: 'bill.create', input: billInput }, db);
    const step = review.steps.find(candidate => isBillStepForEvidence(candidate, evidence.id));
    if (!step) throw new Error('The bill proposal step was not drafted');
    const saved = await recordProposal(db, context, evidence, sandboxId, step, at, input.accountId);
    // the step is saved, so the queue counts the draft itself from now on
    await releasePartnerDraft(db, { workspaceId: context.workspaceId, draftId: `bp_${billId}` });
    return proposalAnswer(db, saved, true);
  } finally {
    await releaseEvidenceProposalClaim(db, input.evidenceId, claimId).catch(() => { /* the claim expires on its own */ });
  }
}

// ── Status and opaque pagination ─────────────────────────────────────────────────────────────

function signCursor(payload: string): string {
  return crypto.createHmac('sha256', agentGrantKey('cursor')).update(payload).digest('base64url');
}

export function encodeAgentCursor(grantId: string, offset: number): string {
  const payload = Buffer.from(JSON.stringify({ v: 1, g: grantId, o: offset }), 'utf8').toString('base64url');
  return `${payload}.${signCursor(payload)}`;
}

export function decodeAgentCursor(cursor: string, grantId: string): number {
  const [payload, signature, ...rest] = cursor.split('.');
  if (!payload || !signature || rest.length) throw new AgentGrantRefused('Invalid status cursor', 400, 'INVALID_CURSOR');
  const expected = Buffer.from(signCursor(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) throw new AgentGrantRefused('Invalid status cursor', 400, 'INVALID_CURSOR');
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { throw new AgentGrantRefused('Invalid status cursor', 400, 'INVALID_CURSOR'); }
  const value = parsed as { v?: unknown; g?: unknown; o?: unknown };
  if (value.v !== 1 || value.g !== grantId || typeof value.o !== 'number' || !Number.isInteger(value.o) || value.o < 0) {
    throw new AgentGrantRefused('Invalid status cursor', 400, 'INVALID_CURSOR');
  }
  return value.o;
}

export async function statusViewOf(db: Firestore, evidence: AgentEvidenceRecord): Promise<PartnerStatusView> {
  if (evidence.proposal) {
    return {
      id: evidence.proposal.proposalId, kind: 'proposal', status: await proposalStatusWithHandoff(db, evidence.proposal, evidence as unknown as { handoff?: { status?: string; expiresAt?: string; decision?: { outcome?: string } } }), evidenceId: evidence.id,
      proposalId: evidence.proposal.proposalId, sandboxId: evidence.proposal.sandboxId, reviewUrl: evidence.proposal.reviewUrl,
      createdAt: evidence.createdAt, updatedAt: evidence.updatedAt,
    };
  }
  return {
    id: evidence.id, kind: 'evidence', status: evidence.status, evidenceId: evidence.id,
    createdAt: evidence.createdAt, updatedAt: evidence.updatedAt,
  };
}

export function partnerLimits() {
  return {
    pageSizeDefault: PARTNER_PAGE_SIZE_DEFAULT, pageSizeMax: PARTNER_PAGE_SIZE_MAX,
    reportNames: PARTNER_REPORT_NAMES, supportedVersions: PARTNER_SUPPORTED_CONTRACT_VERSIONS,
    budget: PARTNER_BUDGET, contractVersion: PARTNER_CONTRACT_VERSION, policyVersion: PARTNER_POLICY_VERSION,
  };
}

export { agentGrantContext, type AgentGrantContext };
