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
import { isUnresolved } from '../commands/sandboxReviewPlan';
import { listOpenSandboxes, stepsOf, type StoredStep } from '../db/pg/sandboxReviewStore';
import { openSandbox, reviewSandbox } from '../commands/sandboxReview';
import type express from 'express';
import {
  AGENT_EVIDENCE_COLLECTION, AGENT_GRANTS_COLLECTION, AgentGrantRefused, agentGrantContext, agentGrantKey, agentRequestUser,
  assertAgentGrantUsable, consumeAgentGrantBudget, publicGrantView, recordAgentGrantError, requireAgentOperation,
  type AgentGrantContext, type AgentGrantRecord,
} from '../auth/agentGrant';
import { LEDGER_WRITER_ROLES } from '../middleware/requireLedgerWriter';
import { executeAgentRead } from './agentOperations';
import { notify } from './notificationService';
import { figureScopeOf } from '../../lib/figureScope';
import { CommandRefusal } from '../utils/commandExecutor';
import {
  PARTNER_API_BASE, PARTNER_AUDIENCE, PARTNER_BUDGET, PARTNER_CONTRACT_VERSION, PARTNER_EVIDENCE_RETENTION_DAYS, PARTNER_ISSUER,
  PARTNER_MAX_WORK_REQUESTS, PARTNER_MCP_ENDPOINT, PARTNER_OPERATION_NAMES,
  PARTNER_OPERATIONS, PARTNER_PAGE_SIZE_DEFAULT, PARTNER_PAGE_SIZE_MAX, PARTNER_POLICY_VERSION,
  PARTNER_PROHIBITED_OPERATIONS, PARTNER_RATE_LIMIT_DEFAULT_PER_MINUTE, PARTNER_REPORTS, PARTNER_REPORT_NAMES,
  PARTNER_SOURCE_PATTERN, PARTNER_SUPPORTED_CONTRACT_VERSIONS,
  type PartnerCapabilities, type PartnerEvidenceInput, type PartnerGrantPublic, type PartnerReportField, type PartnerReportName, type PartnerSchedule,
  type PartnerStatusView, type PartnerWorkRequestView,
} from '../../lib/agentPartnerContract';
import { resolveAgentGrantContext, type AgentAccessClaims } from '../auth/agentGrant';

export interface AgentEvidenceRecord {
  id: string;
  workspaceId: string;
  grantId: string;
  clientId: string;
  source: string;
  sourceRef: { externalId: string; version?: string; contentHash?: string };
  vendorName: string;
  invoiceNumber?: string;
  date: string;
  dueDate?: string;
  amountCents: number;
  currency: string;
  memo?: string;
  idempotencyKey: string;
  requestHash: string;
  contentHash: string;
  canonicalSourceId: string;
  duplicateStatus: 'new' | 'duplicate';
  duplicateOfId?: string | null;
  accountId?: string;
  status: 'submitted' | 'proposed' | 'needs_review';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  retainUntil: string;
  proposal?: {
    proposalId: string; sandboxId: string; stepId: string; reviewUrl: string; createdAt: string;
  } | null;
  proposalClaim?: { id: string; at: string } | null;
}

// ── Validation ───────────────────────────────────────────────────────────────────────────────

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'Use a real calendar date');

const idempotencyKeySchema = z.string().trim().min(8).max(120).regex(/^[A-Za-z0-9._:-]+$/, 'Use letters, digits and . _ : -');

export const partnerEvidenceSchema = z.object({
  source: z.string().regex(PARTNER_SOURCE_PATTERN),
  sourceRef: z.object({
    externalId: z.string().trim().min(1).max(200),
    version: z.string().trim().min(1).max(80).optional(),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/, 'Use a lowercase SHA-256 hex digest').optional(),
  }).strict(),
  vendorName: z.string().trim().min(1).max(120),
  invoiceNumber: z.string().trim().min(1).max(80).optional(),
  date: isoDate,
  dueDate: isoDate.optional(),
  amountCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currency: z.string().regex(/^[A-Z]{3}$/, 'Use a three-letter ISO currency code'),
  memo: z.string().trim().max(500).optional(),
  accountId: z.string().trim().min(1).max(200).optional(),
}).strict();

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
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && allowed.has(key)) params[key] = value;
  }
  if (reportName === 'balance-sheet' && params.asOfDate && params.endDate && params.asOfDate !== params.endDate) {
    throw new AgentGrantRefused('asOfDate and endDate name different dates; give one', 400, 'INVALID_INPUT');
  }
  return params;
}

function parseIdempotencyKey(value: unknown): string {
  const parsed = idempotencyKeySchema.safeParse(value);
  if (!parsed.success) {
    throw new AgentGrantRefused('Send Idempotency-Key with 8 to 120 letters, digits or . _ : -', 400, 'INVALID_INPUT', parsed.error.issues);
  }
  return parsed.data;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const input = value as Record<string, unknown>;
    return `{${Object.keys(input).sort((a, b) => a.localeCompare(b)).filter(key => input[key] !== undefined).map(key => `${JSON.stringify(key)}:${canonicalJson(input[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

// ── Capabilities ─────────────────────────────────────────────────────────────────────────────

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
      id: context.grant.id, operations: context.operations, fields: context.fields, sources: context.sources,
      purpose: context.purpose, budget: context.budget,
      usage: context.grant.usage ?? { day: new Date().toISOString().slice(0, 10), requests: 0, evidence: 0, proposals: 0 },
      expiresAt: context.grant.expiresAt, plan: context.plan, schedules: context.grant.schedules ?? [],
    },
    reports: [...PARTNER_REPORTS],
    operations,
    limits: {
      pageSizeMax: PARTNER_PAGE_SIZE_MAX,
      maxRequestBytes: 1_000_000,
      rateLimitPerMinute: Number(process.env.LF_AGENT_RATE_LIMIT_PER_MIN || PARTNER_RATE_LIMIT_DEFAULT_PER_MINUTE),
    },
    mcp: { endpoint: PARTNER_MCP_ENDPOINT, transport: 'streamable-http', supportedProtocolVersions: ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] },
    prohibited: PARTNER_PROHIBITED_OPERATIONS,
  };
}

// ── Run one partner operation through the shared boundary ────────────────────────────────────

export async function runPartnerOperation<T>(
  db: Firestore,
  context: AgentGrantContext,
  operation: Parameters<typeof requireAgentOperation>[1],
  fn: () => Promise<T>,
  options: { budgetKind?: 'request' | 'evidence' | 'proposal'; now?: number; recordErrors?: boolean } = {},
): Promise<T> {
  const now = options.now ?? Date.now();
  // Re-check live grant state before any work: a request that started before revocation must stop.
  await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  requireAgentOperation(context, operation);
  await consumeAgentGrantBudget(db, { grantId: context.grant.id, workspaceId: context.workspaceId, kind: options.budgetKind ?? 'request', now });
  try {
    return await fn();
  } catch (error) {
    if (options.recordErrors !== false) {
      const code = error instanceof AgentGrantRefused ? error.code : 'INTERNAL_ERROR';
      const message = error instanceof Error ? error.message : String(error);
      await recordAgentGrantError(db, context.grant.id, context.workspaceId, code, message, now);
    }
    throw error;
  }
}

// ── One report: profit-and-loss through C's tool surface ────────────────────────────────────

function projectReport(reportName: PartnerReportName, body: Record<string, unknown>, fields: PartnerReportField[]): Record<string, unknown> {
  const definition = partnerReportDefinition(reportName);
  const effectiveFields = fields.filter(field => (definition.fields as readonly string[]).includes(field));
  const selected = effectiveFields.length ? effectiveFields : ['totals' as PartnerReportField];
  const out: Record<string, unknown> = {
    report: reportName,
    amountUnit: 'minor-units-of-workspace-currency',
    fields: selected,
  };
  const totalsWanted = selected.includes('totals') || selected.length === 0;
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
  if (typeof context.workspace.currency !== 'string' || !context.workspace.currency.trim()) {
    throw new AgentGrantRefused('The workspace currency is not set', 409, 'INVALID_INPUT', { reason: 'WORKSPACE_CURRENCY_MISSING' });
  }
  const caller = {
    user: { uid: context.personId, ...(context.grant.personEmail ? { email: context.grant.personEmail } : {}), admin: false, agentGrantId: context.grant.id, agentGrantVersion: context.grant.tokenVersion },
    workspaceId: context.workspaceId,
    workspace: context.workspace,
    policy: 'partner' as const,
    issuedRole: context.role,
    plan: context.plan,
    effectivePolicy: `partner:${context.grant.id}:v${context.grant.tokenVersion}:${context.role}:${context.plan}`,
  };
  // Cache scope only: booksVersion casts the sandbox scope to uuid, so derive a stable uuid from
  // the grant id. It is not a real sandbox binding and grants no sandbox rights.
  const cacheScopeId = sha256(`partner-read:${context.grant.id}`);
  const cacheSandboxId = `${cacheScopeId.slice(0, 8)}-${cacheScopeId.slice(8, 12)}-${cacheScopeId.slice(12, 16)}-${cacheScopeId.slice(16, 20)}-${cacheScopeId.slice(20, 32)}`;
  const handle = { live: db, books: db, workspaceId: context.workspaceId, sandboxId: cacheSandboxId };
  let result: { status: number; body: unknown; cached: boolean };
  try {
    result = await executeAgentRead(caller, handle, 'run_report', {
      report: definition.name, source: 'reports', params: query,
    }, {
      namespace: 'partner',
      client: `partner:${context.grant.clientId}`,
      timeZone: typeof context.workspace.timezone === 'string' ? context.workspace.timezone : 'UTC',
    });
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
  return {
    report: {
      ...projectReport(definition.name, body, context.fields),
      books: figureScopeOf(body)?.books ?? null,
      period: {
        startDate: params.startDate ?? null, endDate: params.endDate ?? params.asOfDate ?? null,
        asOfDate: params.asOfDate ?? params.endDate ?? null, basis: params.basis ?? 'accrual',
      },
      currency: String(context.workspace.currency).toUpperCase(),
    },
    cached: result.cached,
  };
}

// ── Evidence submission ──────────────────────────────────────────────────────────────────────

export async function submitPartnerEvidence(
  db: Firestore,
  context: AgentGrantContext,
  rawInput: unknown,
  idempotencyKeyHeader: unknown,
  now = Date.now(),
): Promise<{ evidence: AgentEvidenceRecord; created: boolean; duplicateStatus: 'new' | 'duplicate'; statusUrl: string }> {
  requireAgentOperation(context, 'evidence.submit');
  requirePartnerWriter(context, 'This person’s role cannot submit evidence for this grant');
  const parsed = partnerEvidenceSchema.safeParse(rawInput);
  if (!parsed.success) throw new AgentGrantRefused('Invalid evidence input', 400, 'INVALID_INPUT', parsed.error.issues);
  const input: PartnerEvidenceInput = parsed.data;
  if (!context.sources.includes(input.source)) {
    throw new AgentGrantRefused('This source is not allowed by the grant', 403, 'FORBIDDEN', { allowedSources: context.sources });
  }
  const idempotencyKey = parseIdempotencyKey(idempotencyKeyHeader);
  const requestHash = sha256(canonicalJson(input));
  const contentHash = sha256(canonicalJson({
    source: input.source, externalId: input.sourceRef.externalId, version: input.sourceRef.version ?? null,
    sourceContentHash: input.sourceRef.contentHash ?? null, vendorName: input.vendorName, invoiceNumber: input.invoiceNumber ?? null,
    date: input.date, dueDate: input.dueDate ?? null, amountCents: input.amountCents, currency: input.currency,
  }));
  const canonicalSourceId = `${context.grant.clientId}:${input.source}:${input.sourceRef.externalId}:${input.sourceRef.version ?? 'v1'}`;
  const recordId = `ev_${sha256(`${context.workspaceId}\u001f${context.grant.id}\u001f${idempotencyKey}`).slice(0, 40)}`;
  const at = new Date(now).toISOString();
  const retainUntil = new Date(now + PARTNER_EVIDENCE_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const collection = db.collection(AGENT_EVIDENCE_COLLECTION);

  // Claim the idempotency key and run duplicate detection in one serializable transaction, so two
  // concurrent deliveries cannot both create evidence or bypass the canonical-source scan.
  const result = await db.runTransaction(async tx => {
    const existingByKey = (await tx.get(collection.doc(recordId))).data() as AgentEvidenceRecord | undefined;
    if (existingByKey) {
      if (existingByKey.requestHash !== requestHash) {
        throw new AgentGrantRefused('That Idempotency-Key was already used with different evidence', 409, 'IDEMPOTENCY_CONFLICT');
      }
      return { evidence: existingByKey, created: false, duplicateStatus: existingByKey.duplicateStatus };
    }

    // Duplicate detection across deliveries and grants in this workspace: one canonical evidence record
    // for the same partner source+version or the same content digest. Never a second bill.
    const all = await tx.get(collection.where('workspaceId', '==', context.workspaceId));
    const records = all.docs.map(doc => doc.data() as AgentEvidenceRecord);
    const duplicate = records.find(record => record.id !== recordId
      && (record.canonicalSourceId === canonicalSourceId
        || (input.sourceRef.contentHash !== undefined && record.contentHash === contentHash)));
    if (duplicate) {
      if (duplicate.contentHash !== contentHash) {
        throw new AgentGrantRefused('This source id was already submitted with different content', 409, 'EVIDENCE_CONFLICT', {
          existingEvidenceId: duplicate.id, statusUrl: `${PARTNER_API_BASE}/status/${duplicate.id}`,
        });
      }
      const evidence: AgentEvidenceRecord = {
        ...duplicate, duplicateStatus: 'duplicate', duplicateOfId: duplicate.id,
      };
      return { evidence, created: false, duplicateStatus: 'duplicate' as const };
    }

    const evidence: AgentEvidenceRecord = {
      id: recordId, workspaceId: context.workspaceId, grantId: context.grant.id, clientId: context.grant.clientId,
      source: input.source, sourceRef: input.sourceRef, vendorName: input.vendorName,
      ...(input.invoiceNumber ? { invoiceNumber: input.invoiceNumber } : {}),
      date: input.date, ...(input.dueDate ? { dueDate: input.dueDate } : {}),
      amountCents: input.amountCents, currency: input.currency, ...(input.memo ? { memo: input.memo } : {}),
      idempotencyKey, requestHash, contentHash, canonicalSourceId, duplicateStatus: 'new', duplicateOfId: null,
      status: 'submitted', createdBy: context.personId, createdAt: at, updatedAt: at, retainUntil, proposal: null,
      ...(input.accountId ? { accountId: input.accountId } : {}),
    };
    tx.set(collection.doc(recordId), evidence);
    return { evidence, created: true, duplicateStatus: 'new' as const };
  });
  await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  return { ...result, statusUrl: `${PARTNER_API_BASE}/status/${result.evidence.id}` };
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

function requirePartnerWriter(context: AgentGrantContext, roleMessage: string): void {
  if (!LEDGER_WRITER_ROLES.includes(context.role)) {
    throw new AgentGrantRefused(roleMessage, 403, 'ROLE_REQUIRED');
  }
  if (context.workspace.requireTwoStep === true) {
    throw new AgentGrantRefused('This workspace requires fresh two-step sign-in for drafts; a partner cannot provide it', 403, 'TWO_STEP_REQUIRED');
  }
}

function findOpenSandboxId(grant: { openSandboxId?: string | null }): string | null {
  return typeof grant.openSandboxId === 'string' && grant.openSandboxId ? grant.openSandboxId : null;
}

/** Save where the draft is and answer with it: the same link and shape whether the step is new or was found again. */
async function recordProposal(db: Firestore, context: AgentGrantContext, evidence: AgentEvidenceRecord, sandboxId: string, step: StoredStep, at: string): Promise<AgentEvidenceRecord> {
  const stepId = step.id;
  const reviewUrl = `/?sandboxId=${encodeURIComponent(sandboxId)}&workspaceId=${encodeURIComponent(context.workspaceId)}#sandbox-review`;
  const saved: AgentEvidenceRecord = { ...evidence, status: 'proposed', proposal: { proposalId: stepId, sandboxId, stepId, reviewUrl, createdAt: at }, proposalClaim: null, updatedAt: at };
  await db.collection(AGENT_EVIDENCE_COLLECTION).doc(evidence.id).set(saved);
  await tellPerson(db, context, sandboxId, step);
  return saved;
}

/**
 * #1470 B02: the person is told, once per step however often this runs, and only while it waits for them; the
 * notice opens this draft. The amount and the supplier stay inside the app: a notice may also go out by email.
 * `notify` never fails the proposal.
 */
async function tellPerson(db: Firestore, context: AgentGrantContext, sandboxId: string, step: StoredStep | undefined): Promise<void> {
  if (step && isUnresolved(step)) await notify(db, {
    workspaceId: context.workspaceId, workspace: context.workspace, kind: 'draft.ready', onlyUids: [context.personId],
    title: `${context.grant.clientName} prepared a bill for you to check`, message: 'Nothing is recorded until you accept it.',
    eventKey: `draft:${step.id}`, recordId: sandboxId,
  });
}

async function proposalStatusWithHandoff(db: Firestore, proposal: { sandboxId: string; stepId: string }, evidence?: { handoff?: { status?: string; expiresAt?: string; decision?: { outcome?: string } } | null } | null): Promise<string> {
  const handoff = evidence?.handoff;
  if (handoff?.decision?.outcome) return handoff.decision.outcome === 'applied' ? 'accepted' : 'rejected';
  if (handoff?.status === 'active' && (!handoff.expiresAt || Date.parse(handoff.expiresAt) > Date.now())) return 'awaiting_accountant_review';
  return proposalReviewStatus(db, proposal);
}

async function proposalAnswer(db: Firestore, evidence: AgentEvidenceRecord, created = false): Promise<PartnerProposalResult> {
  const { proposalId, sandboxId, stepId, reviewUrl } = evidence.proposal!;
  return { proposalId, sandboxId, stepId, reviewUrl, proposalStatus: await proposalStatusWithHandoff(db, evidence.proposal!, evidence as unknown as { handoff?: { status?: string; expiresAt?: string; decision?: { outcome?: string } } }), evidenceId: evidence.id, created };
}

function isBillStepForEvidence(step: StoredStep, evidenceId: string): boolean {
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
    const started = current ? Date.parse(current.at) : NaN;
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
async function chooseProposalSandbox(
  db: Firestore, context: AgentGrantContext, liveGrant: AgentGrantRecord, personReq: express.Request, at: string,
): Promise<string> {
  const grantRef = db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id);
  const initialOpen = (await listOpenSandboxes(db.pool, context.workspaceId, context.personId)).map(row => row.id);
  const preferred = findOpenSandboxId(liveGrant);
  if (preferred && initialOpen.includes(preferred)) return preferred;
  const claimId = crypto.randomUUID();
  const deadline = Date.now() + PROPOSAL_SANDBOX_WAIT_MS;
  while (true) {
    const openIds = (await listOpenSandboxes(db.pool, context.workspaceId, context.personId)).map(row => row.id);
    const decision: { outcome: 'use' | 'claim' | 'wait'; chosen: string | null } = { outcome: 'wait', chosen: null };
    await db.runTransaction(async tx => {
      const grant = (await tx.get(grantRef)).data() as AgentGrantRecord | undefined;
      if (!grant || grant.workspaceId !== context.workspaceId) {
        throw new AgentGrantRefused('This grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
      }
      const saved = findOpenSandboxId(grant);
      if (saved) { decision.chosen = saved; decision.outcome = 'use'; return; }
      const current = grant.openSandboxClaim;
      const started = current ? Date.parse(current.at) : NaN;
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
        const opened = await openSandbox(personReq, context.workspaceId, db);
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
      if (openIds.length) return openIds[0];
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

export async function proposePartnerBill(
  db: Firestore,
  context: AgentGrantContext,
  rawInput: unknown,
  idempotencyKeyHeader: unknown,
  now = Date.now(),
): Promise<PartnerProposalResult> {
  requireAgentOperation(context, 'bills.propose');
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
    const { sandboxId, stepId } = claim.existing.proposal!;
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
    const openIds = (await listOpenSandboxes(db.pool, context.workspaceId, context.personId)).map(row => row.id);
    const preferred = findOpenSandboxId(liveGrant);
    const candidateIds = preferred && openIds.includes(preferred)
      ? [preferred, ...openIds.filter(id => id !== preferred)] : openIds;
    // Recover a step whose draft committed before the evidence write could finish, and never add a
    // second step for the same evidence. Grant.openSandboxId is saved before drafting to make this cheap.
    for (const candidateSandboxId of candidateIds) {
      const existingStep = (await stepsOf(db.pool, candidateSandboxId)).find(step => isBillStepForEvidence(step, evidence.id));
      if (!existingStep) continue;
      const found = await recordProposal(db, context, evidence, candidateSandboxId, existingStep, at);
      await db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id).update({ openSandboxId: candidateSandboxId, updatedAt: at });
      return proposalAnswer(db, found);
    }

    const personReq = {
      user: { uid: context.personId, ...(context.grant.personEmail ? { email: context.grant.personEmail } : {}), admin: false },
      headers: {},
    } as unknown as express.Request;
    const sandboxId = await chooseProposalSandbox(db, context, liveGrant, personReq, at);
    const partnerReq = { user: agentRequestUser(context), headers: {} } as unknown as express.Request;
    const sourceRef = `${context.grant.clientId}:${evidence.source}:${evidence.sourceRef.externalId}:${evidence.sourceRef.version ?? 'v1'}`;
    const billInput = {
      bill: {
        vendorId: `unverified:${context.grant.clientId}:${evidence.sourceRef.externalId}`.slice(0, 200),
        vendorName: evidence.vendorName,
        ...(evidence.invoiceNumber ? { number: evidence.invoiceNumber } : {}),
        date: evidence.date, dueDate: evidence.dueDate, status: 'draft', currency: evidence.currency,
        amountCents: evidence.amountCents, taxAmountCents: 0,
        splits: [{ accountId: account.id, amountCents: evidence.amountCents, description: evidence.memo || `Partner evidence ${evidence.id}` }],
        metadata: {
          sourceRef, evidenceRef: evidence.id, evidenceId: evidence.id,
          partnerGrantId: context.grant.id, partnerClientId: context.grant.clientId, partnerSourceVersion: evidence.sourceRef.version ?? null,
        },
      },
    };
    const review = await reviewSandbox(partnerReq, { workspaceId: context.workspaceId, sandboxId }, { kind: 'add', command: 'bill.create', input: billInput }, db);
    const step = review.steps.find(candidate => isBillStepForEvidence(candidate, evidence.id));
    if (!step) throw new Error('The bill proposal step was not drafted');
    const saved = await recordProposal(db, context, evidence, sandboxId, step, at);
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

// ── Work requests and schedules (E03 / E07) ─────────────────────────────────────────────────

export interface PartnerWorkRequestRecord extends PartnerWorkRequestView {
  idempotencyKey: string;
  requestHash: string;
  accountId?: string;
}

export function publicWorkRequest(record: PartnerWorkRequestView): PartnerWorkRequestView {
  return {
    id: record.id, kind: record.kind, status: record.status, evidenceId: record.evidenceId,
    ...(record.proposalId ? { proposalId: record.proposalId } : {}), ...(record.sandboxId ? { sandboxId: record.sandboxId } : {}),
    ...(record.reviewUrl ? { reviewUrl: record.reviewUrl } : {}), ...(record.note ? { note: record.note } : {}),
    ...(record.scheduleId ? { scheduleId: record.scheduleId } : {}),
    createdAt: record.createdAt, updatedAt: record.updatedAt,
  };
}

export const partnerWorkRequestSchema = z.object({
  kind: z.enum(['review_evidence', 'draft_bill']),
  evidenceId: z.string().trim().min(1).max(240),
  accountId: z.string().trim().min(1).max(200).optional(),
  note: z.string().trim().max(500).optional(),
  schedule: z.object({
    frequency: z.enum(['daily', 'weekly', 'monthly']),
    timeUtc: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM in UTC'),
  }).strict().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.kind === 'draft_bill' && !value.accountId) ctx.addIssue({ code: 'custom', path: ['accountId'], message: 'draft_bill needs accountId' });
});

const DAY_MS = 86_400_000;
const pad2 = (value: number) => String(value).padStart(2, '0');
function addDaysYmd(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}
function daysInMonth(year: number, month: number): number {
  const next = month === 12 ? Date.UTC(year + 1, 0, 1) : Date.UTC(year, month, 1);
  return Math.round((next - Date.UTC(year, month - 1, 1)) / DAY_MS);
}
/** Next UTC run at or after `nowMs`, using date-string/epoch arithmetic (no local-time getters). */
export function nextPartnerScheduleRun(frequency: PartnerSchedule['frequency'], timeUtc: string, nowMs = Date.now()): string {
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const [hour, minute] = timeUtc.split(':').map(Number);
  const at = (date: string) => Date.parse(`${date}T${pad2(hour)}:${pad2(minute)}:00.000Z`);
  if (frequency === 'daily') {
    const candidate = at(today);
    return new Date(candidate > nowMs ? candidate : candidate + DAY_MS).toISOString();
  }
  if (frequency === 'weekly') {
    const candidate = at(today);
    return new Date(candidate > nowMs ? candidate : candidate + 7 * DAY_MS).toISOString();
  }
  const year = Number(today.slice(0, 4)); const month = Number(today.slice(5, 7)); const day = Number(today.slice(8, 10));
  const candidate = at(today);
  if (candidate > nowMs) return new Date(candidate).toISOString();
  const nextYear = month === 12 ? year + 1 : year; const nextMonth = month === 12 ? 1 : month + 1;
  const nextDay = Math.min(day, daysInMonth(nextYear, nextMonth));
  return new Date(at(`${nextYear}-${pad2(nextMonth)}-${pad2(nextDay)}`)).toISOString();
}

function scheduleIdFor(grantId: string, workRequestId: string): string {
  return `sch_${sha256(`${grantId}\u001f${workRequestId}`).slice(0, 24)}`;
}

async function updateWorkRequest(db: Firestore, grantId: string, workRequestId: string, patch: Partial<PartnerWorkRequestRecord>, now: number): Promise<PartnerWorkRequestRecord | null> {
  let updated: PartnerWorkRequestRecord | null = null;
  await db.runTransaction(async tx => {
    const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant) return;
    const records = (grant.workRequests ?? []) as unknown as PartnerWorkRequestRecord[];
    const index = records.findIndex(record => record.id === workRequestId);
    if (index < 0) return;
    const next = { ...records[index], ...patch, updatedAt: new Date(now).toISOString() };
    updated = next;
    const workRequests = [...records]; workRequests[index] = next;
    tx.set(ref, { ...grant, workRequests: workRequests as unknown as PartnerWorkRequestView[] }, { merge: false });
  });
  return updated;
}

export async function createPartnerWorkRequest(
  db: Firestore,
  context: AgentGrantContext,
  rawInput: unknown,
  idempotencyKeyHeader: unknown,
  now = Date.now(),
): Promise<{ workRequest: PartnerWorkRequestView; schedule?: PartnerSchedule; created: boolean }> {
  requireAgentOperation(context, 'work.request');
  const parsed = partnerWorkRequestSchema.safeParse(rawInput);
  if (!parsed.success) throw new AgentGrantRefused('Invalid work request', 400, 'INVALID_INPUT', parsed.error.issues);
  const input = parsed.data;
  if (input.kind === 'draft_bill') requireAgentOperation(context, 'bills.propose');
  requirePartnerWriter(context, 'This person’s role cannot request or draft work for this grant');
  const idempotencyKey = parseIdempotencyKey(idempotencyKeyHeader);
  const requestHash = sha256(canonicalJson(input));
  const recordId = `wr_${sha256(`${context.workspaceId}\u001f${context.grant.id}\u001f${idempotencyKey}`).slice(0, 40)}`;
  const at = new Date(now).toISOString();
  const grantRef = db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id);
  let outcome: { record: PartnerWorkRequestRecord; schedule?: PartnerSchedule; created: boolean } | undefined;
  await db.runTransaction(async tx => {
    const grant = (await tx.get(grantRef)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== context.workspaceId) throw new AgentGrantRefused('This grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
    const status = grantEffectiveStatusOf(grant, now);
    if (status === 'revoked') throw new AgentGrantRefused('This grant was revoked', 401, 'AGENT_GRANT_REVOKED');
    if (status === 'expired') throw new AgentGrantRefused('This grant has expired', 401, 'AGENT_GRANT_EXPIRED');
    const records = (grant.workRequests ?? []) as unknown as PartnerWorkRequestRecord[];
    const existing = records.find(record => record.id === recordId || record.idempotencyKey === idempotencyKey);
    if (existing) {
      if (existing.requestHash !== requestHash) throw new AgentGrantRefused('That Idempotency-Key was already used with a different work request', 409, 'IDEMPOTENCY_CONFLICT');
      const existingSchedule = (grant.schedules ?? []).find(schedule => schedule.workRequestId === existing.id);
      outcome = { record: existing, ...(existingSchedule ? { schedule: existingSchedule } : {}), created: false };
      return;
    }
    const evidence = (await tx.get(db.collection(AGENT_EVIDENCE_COLLECTION).doc(input.evidenceId))).data() as AgentEvidenceRecord | undefined;
    if (!evidence || evidence.workspaceId !== context.workspaceId || evidence.grantId !== context.grant.id) {
      throw new AgentGrantRefused('Evidence not found for this grant', 404, 'EVIDENCE_NOT_FOUND');
    }
    if (records.length >= PARTNER_MAX_WORK_REQUESTS) {
      throw new AgentGrantRefused('This grant has reached its saved work request limit', 409, 'WORK_REQUEST_LIMIT', { limit: PARTNER_MAX_WORK_REQUESTS });
    }
    let schedule: PartnerSchedule | undefined;
    if (input.schedule) {
      const scheduleId = scheduleIdFor(context.grant.id, recordId);
      schedule = {
        id: scheduleId, workRequestId: recordId, kind: input.kind, frequency: input.schedule.frequency,
        timeUtc: input.schedule.timeUtc, enabled: true, createdAt: at, updatedAt: at, lastRunAt: null,
        nextRunAt: nextPartnerScheduleRun(input.schedule.frequency, input.schedule.timeUtc, now),
      };
    }
    const record: PartnerWorkRequestRecord = {
      id: recordId, kind: input.kind, status: 'requested', evidenceId: input.evidenceId,
      ...(input.accountId ? { accountId: input.accountId } : {}), ...(input.note ? { note: input.note } : {}),
      ...(schedule ? { scheduleId: schedule.id } : {}), createdAt: at, updatedAt: at,
      idempotencyKey, requestHash,
    };
    tx.set(grantRef, {
      ...grant,
      workRequests: [...records, record] as unknown as PartnerWorkRequestView[],
      schedules: schedule ? [...(grant.schedules ?? []), schedule] : (grant.schedules ?? []),
      updatedAt: at,
    }, { merge: false });
    outcome = { record, ...(schedule ? { schedule } : {}), created: true };
  });
  const result = outcome!;
  if (!result.created) return { workRequest: publicWorkRequest(result.record), ...(result.schedule ? { schedule: result.schedule } : {}), created: false };

  if (input.kind === 'review_evidence') {
    await notify(db, {
      workspaceId: context.workspaceId, workspace: context.workspace, kind: 'draft.ready', onlyUids: [context.personId],
      title: `${context.grant.clientName} asked you to review evidence`, message: input.note || 'Nothing is recorded until you review it.',
      eventKey: `work:${recordId}`, recordId: input.evidenceId,
    });
    return { workRequest: publicWorkRequest(result.record), ...(result.schedule ? { schedule: result.schedule } : {}), created: true };
  }
  try {
    const proposal = await proposePartnerBill(db, context, { evidenceId: input.evidenceId, accountId: input.accountId! }, idempotencyKey, now);
    const updated = await updateWorkRequest(db, context.grant.id, recordId, {
      status: proposal.proposalStatus as PartnerWorkRequestView['status'], proposalId: proposal.proposalId,
      sandboxId: proposal.sandboxId, reviewUrl: proposal.reviewUrl,
    }, now);
    return { workRequest: publicWorkRequest(updated ?? { ...result.record, proposalId: proposal.proposalId, sandboxId: proposal.sandboxId, reviewUrl: proposal.reviewUrl }), ...(result.schedule ? { schedule: result.schedule } : {}), created: true };
  } catch (error) {
    await updateWorkRequest(db, context.grant.id, recordId, { status: 'failed' }, now).catch(() => { /* keep the original refusal */ });
    throw error;
  }
}

function grantEffectiveStatusOf(grant: AgentGrantRecord, now: number): 'active' | 'revoked' | 'expired' {
  if (grant.revokedAt || grant.status === 'revoked') return 'revoked';
  if (grant.status === 'expired' || Date.parse(grant.expiresAt) <= now) return 'expired';
  return 'active';
}

export async function partnerListWorkRequests(
  db: Firestore,
  context: AgentGrantContext,
  input: { limit?: number } = {},
  now = Date.now(),
): Promise<{ items: PartnerWorkRequestView[] }> {
  requireAgentOperation(context, 'status.read');
  const grant = await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  const limit = Math.min(Math.max(input.limit ?? PARTNER_PAGE_SIZE_DEFAULT, 1), PARTNER_PAGE_SIZE_MAX);
  const records = ((grant.workRequests ?? []) as unknown as PartnerWorkRequestRecord[]).slice(0, limit);
  const views: PartnerWorkRequestView[] = [];
  for (const record of records) {
    const view = publicWorkRequest(record);
    if (record.kind === 'draft_bill' && record.sandboxId) {
      const evidence = (await db.collection(AGENT_EVIDENCE_COLLECTION).doc(record.evidenceId).get()).data() as AgentEvidenceRecord | undefined;
      const status = await proposalStatusWithHandoff(db, { sandboxId: record.sandboxId, stepId: record.proposalId || '' }, evidence as unknown as { handoff?: { status?: string; expiresAt?: string; decision?: { outcome?: string } } });
      view.status = (status === 'accepted' || status === 'rejected' ? 'completed' : status) as PartnerWorkRequestView['status'];
    }
    views.push(view);
  }
  return { items: views };
}

/** Owner settings: pause or resume a connected app's schedule. */
export async function setPartnerScheduleEnabled(
  db: Firestore, workspaceId: string, grantId: string, scheduleId: string, enabled: boolean, now = Date.now(),
): Promise<PartnerGrantPublic> {
  let updated: AgentGrantRecord | undefined;
  await db.runTransaction(async tx => {
    const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== workspaceId) throw new AgentGrantRefused('Connected app not found', 404, 'NOT_FOUND');
    const schedules = grant.schedules ?? [];
    const index = schedules.findIndex(schedule => schedule.id === scheduleId);
    if (index < 0) throw new AgentGrantRefused('Schedule not found', 404, 'NOT_FOUND');
    const at = new Date(now).toISOString();
    const next = { ...schedules[index], enabled, updatedAt: at,
      ...(enabled ? { nextRunAt: nextPartnerScheduleRun(schedules[index].frequency, schedules[index].timeUtc, now) } : {}) };
    const nextSchedules = [...schedules]; nextSchedules[index] = next;
    updated = { ...grant, schedules: nextSchedules, updatedAt: at };
    tx.set(ref, updated, { merge: false });
  });
  return publicGrantView(updated!, now);
}

/** Owner settings: remove a schedule; the saved work request remains as history. */
export async function removePartnerSchedule(
  db: Firestore, workspaceId: string, grantId: string, scheduleId: string, now = Date.now(),
): Promise<PartnerGrantPublic> {
  let updated: AgentGrantRecord | undefined;
  await db.runTransaction(async tx => {
    const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== workspaceId) throw new AgentGrantRefused('Connected app not found', 404, 'NOT_FOUND');
    const schedules = grant.schedules ?? [];
    if (!schedules.some(schedule => schedule.id === scheduleId)) throw new AgentGrantRefused('Schedule not found', 404, 'NOT_FOUND');
    const at = new Date(now).toISOString();
    const workRequests = ((grant.workRequests ?? []) as unknown as PartnerWorkRequestRecord[]).map(record =>
      record.scheduleId === scheduleId ? (({ scheduleId: _removed, ...rest }) => rest)(record) : record);
    updated = { ...grant, schedules: schedules.filter(schedule => schedule.id !== scheduleId), workRequests: workRequests as unknown as PartnerWorkRequestView[], updatedAt: at };
    tx.set(ref, updated, { merge: false });
  });
  return publicGrantView(updated!, now);
}

/** Run every due schedule once per slot. Revoked grants and disabled schedules never run. */
export async function runDuePartnerWorkRequests(db: Firestore, now = Date.now()): Promise<Array<{ grantId: string; scheduleId: string; workRequestId: string; outcome: string }>> {
  const nowIso = new Date(now).toISOString();
  const dueGrants = await db.collection(AGENT_GRANTS_COLLECTION).where('status', '==', 'active').get();
  const results: Array<{ grantId: string; scheduleId: string; workRequestId: string; outcome: string }> = [];
  for (const doc of dueGrants.docs) {
    const grant = doc.data() as AgentGrantRecord;
    const schedules = (grant.schedules ?? []).filter(schedule => schedule.enabled && schedule.nextRunAt <= nowIso);
    for (const schedule of schedules) {
      let claimed: { slot: string; record?: PartnerWorkRequestRecord } | null = null;
      await db.runTransaction(async tx => {
        const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(grant.id);
        const fresh = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
        if (!fresh || grantEffectiveStatusOf(fresh, now) !== 'active') return;
        const currentSchedules = fresh.schedules ?? [];
        const index = currentSchedules.findIndex(row => row.id === schedule.id && row.enabled && row.nextRunAt <= nowIso);
        if (index < 0) return;
        const slot = currentSchedules[index].nextRunAt;
        const nextSchedule = { ...currentSchedules[index], lastRunAt: nowIso, nextRunAt: nextPartnerScheduleRun(currentSchedules[index].frequency, currentSchedules[index].timeUtc, now), updatedAt: nowIso };
        const nextSchedules = [...currentSchedules]; nextSchedules[index] = nextSchedule;
        const records = (fresh.workRequests ?? []) as unknown as PartnerWorkRequestRecord[];
        const record = records.find(row => row.id === nextSchedule.workRequestId);
        tx.set(ref, { ...fresh, schedules: nextSchedules }, { merge: false });
        claimed = { slot, ...(record ? { record } : {}) };
      });
      const run = claimed as { slot: string; record?: PartnerWorkRequestRecord } | null;
      if (!run?.record) continue;
      const record = run.record;
      try {
        const claims: AgentAccessClaims = {
          grantId: grant.id, clientId: grant.clientId, personId: grant.personId, workspaceId: grant.workspaceId,
          tokenVersion: grant.tokenVersion, scope: grant.operations, aud: PARTNER_AUDIENCE, iss: PARTNER_ISSUER,
          iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 60,
        };
        const context = await resolveAgentGrantContext(db, claims, now);
        if (record.kind === 'review_evidence') {
          await notify(db, {
            workspaceId: grant.workspaceId, workspace: context.workspace, kind: 'draft.ready', onlyUids: [grant.personId],
            title: `${grant.clientName} asked you to review evidence`, message: record.note || 'Nothing is recorded until you review it.',
            eventKey: `work:${schedule.id}:${run.slot}`, recordId: record.evidenceId,
          });
          await updateWorkRequest(db, grant.id, record.id, { status: 'requested' }, now);
          results.push({ grantId: grant.id, scheduleId: schedule.id, workRequestId: record.id, outcome: 'reminded' });
        } else {
          const key = `sched-${schedule.id}-${run.slot.replace(/[^0-9]/g, '').slice(0, 24)}`;
          const proposal = await proposePartnerBill(db, context, { evidenceId: record.evidenceId, accountId: record.accountId! }, key, now);
          await updateWorkRequest(db, grant.id, record.id, {
            status: proposal.proposalStatus as PartnerWorkRequestView['status'], proposalId: proposal.proposalId,
            sandboxId: proposal.sandboxId, reviewUrl: proposal.reviewUrl,
          }, now);
          results.push({ grantId: grant.id, scheduleId: schedule.id, workRequestId: record.id, outcome: proposal.created ? 'drafted' : 'existing' });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await recordAgentGrantError(db, grant.id, grant.workspaceId, 'SCHEDULE_RUN_FAILED', message, now);
        await updateWorkRequest(db, grant.id, record.id, { status: 'failed' }, now).catch(() => { /* run already recorded */ });
        results.push({ grantId: grant.id, scheduleId: schedule.id, workRequestId: record.id, outcome: `failed:${message.slice(0, 80)}` });
      }
    }
  }
  return results;
}

/** Row helper used by status lookup so a work request id resolves to its own view. */
export async function partnerGetWorkRequest(db: Firestore, context: AgentGrantContext, id: string, now = Date.now()): Promise<PartnerWorkRequestView> {
  const grant = await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  const record = ((grant.workRequests ?? []) as unknown as PartnerWorkRequestRecord[]).find(row => row.id === id);
  if (!record) throw new AgentGrantRefused('Status link not found for this grant', 404, 'NOT_FOUND');
  const view = publicWorkRequest(record);
  if (record.kind === 'draft_bill' && record.sandboxId) {
    const evidence = (await db.collection(AGENT_EVIDENCE_COLLECTION).doc(record.evidenceId).get()).data() as AgentEvidenceRecord | undefined;
    const status = await proposalStatusWithHandoff(db, { sandboxId: record.sandboxId, stepId: record.proposalId || '' }, evidence as unknown as { handoff?: { status?: string; expiresAt?: string; decision?: { outcome?: string } } });
    view.status = (status === 'accepted' || status === 'rejected' ? 'completed' : status) as PartnerWorkRequestView['status'];
  }
  return view;
}

export async function partnerListStatus(
  db: Firestore,
  context: AgentGrantContext,
  input: { cursor?: string; limit?: number },
  now = Date.now(),
): Promise<{ items: PartnerStatusView[]; nextCursor: string | null }> {
  requireAgentOperation(context, 'status.read');
  const limit = Math.min(Math.max(input.limit ?? PARTNER_PAGE_SIZE_DEFAULT, 1), PARTNER_PAGE_SIZE_MAX);
  const offset = input.cursor ? decodeAgentCursor(input.cursor, context.grant.id) : 0;
  const all = await db.collection(AGENT_EVIDENCE_COLLECTION).where('workspaceId', '==', context.workspaceId).get();
  const rows = all.docs.map(doc => doc.data() as AgentEvidenceRecord)
    .filter(record => record.grantId === context.grant.id)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id.localeCompare(b.id)));
  const page = rows.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  // Re-check the live grant before releasing the page: revocation stops status links too.
  await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  return {
    items: await Promise.all(page.map(record => statusViewOf(db, record))),
    nextCursor: nextOffset < rows.length ? encodeAgentCursor(context.grant.id, nextOffset) : null,
  };
}

export async function partnerGetStatus(db: Firestore, context: AgentGrantContext, id: string, now = Date.now()): Promise<PartnerStatusView> {
  requireAgentOperation(context, 'status.read');
  const workRequest = ((context.grant.workRequests ?? []) as unknown as PartnerWorkRequestRecord[]).find(row => row.id === id);
  if (workRequest) {
    const view = await partnerGetWorkRequest(db, context, id, now);
    return {
      id: view.id, kind: 'work_request', status: view.status, evidenceId: view.evidenceId,
      ...(view.proposalId ? { proposalId: view.proposalId } : {}), ...(view.sandboxId ? { sandboxId: view.sandboxId } : {}),
      ...(view.reviewUrl ? { reviewUrl: view.reviewUrl } : {}), workRequestId: view.id,
      createdAt: view.createdAt, updatedAt: view.updatedAt,
    };
  }
  const all = await db.collection(AGENT_EVIDENCE_COLLECTION).where('workspaceId', '==', context.workspaceId).get();
  const record = all.docs.map(doc => doc.data() as AgentEvidenceRecord)
    .filter(row => row.grantId === context.grant.id)
    .find(row => row.id === id || row.proposal?.proposalId === id || row.proposal?.stepId === id || row.proposal?.sandboxId === id);
  await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  if (!record) throw new AgentGrantRefused('Status link not found for this grant', 404, 'NOT_FOUND');
  return statusViewOf(db, record);
}

export function partnerLimits() {
  return {
    pageSizeDefault: PARTNER_PAGE_SIZE_DEFAULT, pageSizeMax: PARTNER_PAGE_SIZE_MAX,
    reportNames: PARTNER_REPORT_NAMES, supportedVersions: PARTNER_SUPPORTED_CONTRACT_VERSIONS,
    budget: PARTNER_BUDGET, contractVersion: PARTNER_CONTRACT_VERSION, policyVersion: PARTNER_POLICY_VERSION,
  };
}

export { agentGrantContext, type AgentGrantContext };
