/**
 * Section E (#1470): external-assistant ("partner") grant credential.
 *
 * This module owns the partner grant lifecycle and its deliberately limited request context:
 * owner consent creates a scoped grant and one-time authorization code; the token endpoint turns
 * it into a short-lived `lfp_` bearer token (with PKCE when the client sent a challenge) and a
 * rotating refresh token. Every request re-reads the live grant, workspace membership and client
 * record, so revocation, re-consent, expiry, removed membership or a disabled client refuses the
 * request immediately. The grant is never a sandbox or assistant token, and no grant operation can
 * accept, approve, post or move money.
 *
 * The credential schemes stay apart by construction: `assistantToken.ts` accepts only `lfa_`,
 * `apiAuthenticate.ts` only `lf_`/Supabase, `authenticate` only Supabase, and this module only
 * `lfp_`. Each rejects the others before any lookup.
 */
import crypto from 'node:crypto';
import type express from 'express';
import { z } from 'zod';
import { isWorkspaceMemberData, type DocumentReference, type Firestore } from '../db/firestore';
import { LEDGER_WRITER_ROLES, roleInWorkspace } from '../middleware/requireLedgerWriter';
import { writeServerAuditLog } from '../services/auditLogService';
import type { RequestUser } from './requestUser';
import {
  PARTNER_AUDIENCE, PARTNER_BUDGET, PARTNER_CODE_TTL_SECONDS, PARTNER_CONTRACT_VERSION, PARTNER_DEFAULT_OPERATIONS, PARTNER_DEFAULT_FIELDS,
  PARTNER_DEFAULT_BUDGET, PARTNER_GRANT_DEFAULT_DAYS, PARTNER_GRANT_MAX_DAYS, PARTNER_ISSUER, PARTNER_OPERATION_NAMES, PARTNER_WORK_KINDS, type PartnerWorkKind,
  PARTNER_POLICY_VERSION, PARTNER_REFRESH_TTL_SECONDS, PARTNER_REPORT_FIELDS, PARTNER_SOURCE_PATTERN,
  PARTNER_SOURCES_DEFAULT, PARTNER_TOKEN_PREFIX, PARTNER_TOKEN_TTL_SECONDS, type PartnerBudget, type PartnerGrantPublic,
  type PartnerOperation, type PartnerQuestion, type PartnerReportField, type PartnerSchedule, type PartnerTokenResponse, type PartnerWorkRequestView,
} from '../../lib/agentPartnerContract';
import { effectivePlanLimits } from '../services/planLimitEnforcement';
import { derivePartnerAllowedOperations, isPartnerOperationDeclared, needsWriterRole } from '../services/partnerPolicy';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import type { RecordMatchesSwitch } from '../../lib/scheduledWork';

export const AGENT_GRANTS_COLLECTION = 'agentGrants';
export const AGENT_CLIENTS_COLLECTION = 'agentClients';
export const AGENT_EVIDENCE_COLLECTION = 'agentEvidence';

export class AgentGrantRefused extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly retryable: boolean;
  readonly retryAfter?: number;
  constructor(message: string, status: number, code: string, details?: unknown, options: { retryable?: boolean; retryAfter?: number } = {}) {
    super(message);
    this.name = 'AgentGrantRefused';
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryable = options.retryable ?? false;
    this.retryAfter = options.retryAfter;
  }
}

export interface AgentClientRecord {
  id: string;
  workspaceId: string;
  clientId: string;
  name: string;
  version?: string;
  redirectUri?: string;
  grantId?: string;
  status: 'active' | 'disabled';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentGrantUsage { day: string; requests: number; evidence: number; proposals: number }

/** E12: one call that prepared drafts. The steps themselves live in the person's review sandbox and carry this id. */
export interface AgentPreparedDraft {
  id: string; requestHash: string; sandboxId: string; createdAt: string;
  /** E16: the exact effect the app showed the person; a change in between refuses the record and shows it again */
  effectHash?: string;
}

export interface AgentGrantRecord {
  id: string;
  workspaceId: string;
  clientId: string;
  clientName: string;
  clientVersion?: string;
  redirectUri?: string;
  personId: string;
  personEmail?: string;
  operations: PartnerOperation[];
  /** E12: the kinds of work it may prepare; missing = all */
  work?: PartnerWorkKind[];
  fields: PartnerReportField[];
  sources: string[];
  purpose: string;
  budget: PartnerBudget;
  status: 'active' | 'revoked' | 'expired';
  policyVersion: string;
  oauthFlow: 'authorization_code_pkce' | 'authorization_code';
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
  revokedBy?: string | null;
  tokenVersion: number;
  codeHash: string | null;
  codeChallenge: string | null;
  codeChallengeMethod: 'S256' | null;
  codeExpiresAt: string | null;
  codeUsedAt: string | null;
  refreshHash: string | null;
  refreshExpiresAt: string | null;
  openSandboxId?: string | null;
  openSandboxClaim?: { id: string; at: string } | null;
  usage: AgentGrantUsage;
  lastAccessAt: string | null;
  lastError?: { code: string; message: string; at: string } | null;
  schedules: PartnerSchedule[];
  workRequests?: PartnerWorkRequestView[];
  /** the latest prepared drafts, newest last */
  drafts?: AgentPreparedDraft[];
  /** E17: what it asked, oldest first */
  questions?: PartnerQuestion[];
  /** E14: record alone inside the owner's limits (off unless set here with an amount) */
  recordAlone?: RecordMatchesSwitch;
  /** E16: record what the person approved on the app's screen, in two steps (off unless set here with an amount) */
  throughApp?: RecordMatchesSwitch;
  /** the day (in the books' time zone) on which work arrived after that day's notice */
  untoldSince?: string | null;
  createdAtBy?: string;
}

export interface AgentAccessClaims {
  grantId: string;
  clientId: string;
  personId: string;
  workspaceId: string;
  tokenVersion: number;
  scope: PartnerOperation[];
  aud: string;
  iss: string;
  iat: number;
  exp: number;
}

export interface AgentGrantContext {
  grant: AgentGrantRecord;
  client: AgentClientRecord;
  workspace: Record<string, unknown>;
  workspaceId: string;
  personId: string;
  role: string;
  plan: string;
  grantOperations: PartnerOperation[];
  tokenScope: PartnerOperation[];
  operations: PartnerOperation[];
  fields: PartnerReportField[];
  sources: string[];
  purpose: string;
  budget: PartnerBudget;
  claims: AgentAccessClaims;
}

// ── Signing and token helpers ────────────────────────────────────────────────────────────────

export function agentGrantKey(label: string): Buffer {
  const value = process.env.AGENT_GRANT_SECRET || process.env.SESSION_SECRET;
  if (!value || value.length < 16) throw new Error('SESSION_SECRET (or AGENT_GRANT_SECRET) is required to sign agent grant material');
  return crypto.createHmac('sha256', value).update(`ledgerflow:agent-grant:v1:${label}`).digest();
}

const sign = (payload: string) => crypto.createHmac('sha256', agentGrantKey('token')).update(payload).digest('base64url');
const secretDigest = (value: string) => crypto.createHmac('sha256', agentGrantKey('secret')).update(value).digest('hex');

function constantTimeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

export function isAgentToken(token: string | undefined): boolean {
  return typeof token === 'string' && token.startsWith(PARTNER_TOKEN_PREFIX);
}

export function issueAgentAccessToken(claims: Omit<AgentAccessClaims, 'iat' | 'exp' | 'aud' | 'iss'>, now = Date.now()): { token: string; expiresIn: number } {
  const iat = Math.floor(now / 1000);
  const exp = iat + PARTNER_TOKEN_TTL_SECONDS;
  const full: AgentAccessClaims = { ...claims, aud: PARTNER_AUDIENCE, iss: PARTNER_ISSUER, iat, exp };
  const payload = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  return { token: `${PARTNER_TOKEN_PREFIX}${payload}.${sign(payload)}`, expiresIn: PARTNER_TOKEN_TTL_SECONDS };
}

/** Verify the signature, issuer, audience, required claims and short lifetime. Never throws on bad input. */
export function verifyAgentAccessToken(token: string, now = Date.now()): AgentAccessClaims | null {
  if (!isAgentToken(token)) return null;
  const [payload, signature, ...rest] = token.slice(PARTNER_TOKEN_PREFIX.length).split('.');
  if (!payload || !signature || rest.length) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const c = parsed as Record<string, unknown>;
  const nowSeconds = Math.floor(now / 1000);
  if (typeof c.grantId !== 'string' || typeof c.clientId !== 'string' || typeof c.personId !== 'string'
    || typeof c.workspaceId !== 'string' || typeof c.tokenVersion !== 'number' || !Number.isInteger(c.tokenVersion)
    || !Array.isArray(c.scope) || !c.scope.every(scope => typeof scope === 'string' && (PARTNER_OPERATION_NAMES as string[]).includes(scope))
    || c.aud !== PARTNER_AUDIENCE || c.iss !== PARTNER_ISSUER || typeof c.iat !== 'number' || typeof c.exp !== 'number'
    || c.exp <= nowSeconds || c.exp - nowSeconds > PARTNER_TOKEN_TTL_SECONDS || c.iat > nowSeconds + 60) return null;
  return {
    grantId: c.grantId, clientId: c.clientId, personId: c.personId, workspaceId: c.workspaceId,
    tokenVersion: c.tokenVersion, scope: c.scope as PartnerOperation[], aud: c.aud as string, iss: c.iss as string,
    iat: c.iat, exp: c.exp,
  };
}

export function bearerCredential(req: express.Request): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return undefined;
  const token = header.slice('Bearer '.length).trim();
  return token || undefined;
}

export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const computed = crypto.createHash('sha256').update(verifier).digest('base64url');
  const left = Buffer.from(computed);
  const right = Buffer.from(challenge);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const codeHash = (code: string) => secretDigest(code);

// ── Consent input and public views ────────────────────────────────────────────────────────────

const operationSchema = z.enum(PARTNER_OPERATION_NAMES as [PartnerOperation, ...PartnerOperation[]]);
const fieldSchema = z.enum(PARTNER_REPORT_FIELDS as unknown as [PartnerReportField, ...PartnerReportField[]]);

export const partnerWorkSchema = z.array(z.enum(PARTNER_WORK_KINDS)).min(1).max(PARTNER_WORK_KINDS.length);

export const agentConsentSchema = z.object({
  clientId: z.string().trim().min(3).max(64).regex(/^[a-z0-9][a-z0-9._-]{2,63}$/),
  clientName: z.string().trim().min(1).max(80),
  clientVersion: z.string().trim().min(1).max(40).optional(),
  redirectUri: z.string().trim().url().max(500).optional(),
  purpose: z.string().trim().min(3).max(200),
  operations: z.array(operationSchema).max(10).optional(),
  work: partnerWorkSchema.optional(),
  fields: z.array(fieldSchema).max(10).optional(),
  sources: z.array(z.string().regex(PARTNER_SOURCE_PATTERN)).min(1).max(10).optional(),
  budget: z.object({
    requestsPerDay: z.number().int().min(PARTNER_BUDGET.requestsPerDay.min).max(PARTNER_BUDGET.requestsPerDay.max).optional(),
    evidencePerDay: z.number().int().min(PARTNER_BUDGET.evidencePerDay.min).max(PARTNER_BUDGET.evidencePerDay.max).optional(),
    proposalsPerDay: z.number().int().min(PARTNER_BUDGET.proposalsPerDay.min).max(PARTNER_BUDGET.proposalsPerDay.max).optional(),
  }).strict().optional(),
  expiresInDays: z.number().int().min(1).max(PARTNER_GRANT_MAX_DAYS).optional(),
  codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/, 'Use a base64url S256 PKCE challenge').optional(),
  codeChallengeMethod: z.literal('S256').optional(),
}).strict().superRefine((value, ctx) => {
  const operations = value.operations ?? PARTNER_DEFAULT_OPERATIONS;
  if (new Set(operations).size !== operations.length) ctx.addIssue({ code: 'custom', path: ['operations'], message: 'List each operation once' });
  if (operations.includes('bills.propose') && !operations.includes('evidence.submit')) {
    ctx.addIssue({ code: 'custom', path: ['operations'], message: 'bills.propose requires evidence.submit' });
  }
  const fields = value.fields ?? PARTNER_DEFAULT_FIELDS;
  if (new Set(fields).size !== fields.length) ctx.addIssue({ code: 'custom', path: ['fields'], message: 'List each field once' });
  const sources = value.sources ?? PARTNER_SOURCES_DEFAULT;
  if (new Set(sources).size !== sources.length) ctx.addIssue({ code: 'custom', path: ['sources'], message: 'List each source once' });
  if (value.codeChallenge && value.codeChallengeMethod !== 'S256') {
    ctx.addIssue({ code: 'custom', path: ['codeChallengeMethod'], message: 'A PKCE challenge must use S256' });
  }
});
export type AgentConsentInput = z.infer<typeof agentConsentSchema>;

const emptyUsage = (now: Date): AgentGrantUsage => ({ day: now.toISOString().slice(0, 10), requests: 0, evidence: 0, proposals: 0 });

export function grantEffectiveStatus(grant: AgentGrantRecord, now = Date.now()): 'active' | 'revoked' | 'expired' {
  if (grant.revokedAt || grant.status === 'revoked') return 'revoked';
  if (grant.status === 'expired' || Date.parse(grant.expiresAt) <= now) return 'expired';
  return 'active';
}

export function publicGrantView(grant: AgentGrantRecord, now = Date.now()): PartnerGrantPublic {
  return {
    id: grant.id, clientId: grant.clientId, clientName: grant.clientName, clientVersion: grant.clientVersion,
    personId: grant.personId, workspaceId: grant.workspaceId, operations: grant.operations, ...(grant.work ? { work: grant.work } : {}), fields: grant.fields,
    sources: grant.sources, purpose: grant.purpose, budget: grant.budget, status: grantEffectiveStatus(grant, now),
    policyVersion: grant.policyVersion, oauthFlow: grant.oauthFlow, expiresAt: grant.expiresAt,
    createdAt: grant.createdAt, updatedAt: grant.updatedAt, revokedAt: grant.revokedAt ?? null,
    lastAccessAt: grant.lastAccessAt ?? null, lastError: grant.lastError ?? null,
    usage: grant.usage ?? emptyUsage(new Date(now)), schedules: grant.schedules ?? [],
    recording: { recordAlone: grant.recordAlone ?? null, throughApp: grant.throughApp ?? null },
    workRequests: (grant.workRequests ?? []).map(record => ({
      id: record.id, kind: record.kind, status: record.status, evidenceId: record.evidenceId,
      ...(record.proposalId ? { proposalId: record.proposalId } : {}), ...(record.sandboxId ? { sandboxId: record.sandboxId } : {}),
      ...(record.reviewUrl ? { reviewUrl: record.reviewUrl } : {}), ...(record.note ? { note: record.note } : {}),
      ...(record.scheduleId ? { scheduleId: record.scheduleId } : {}), createdAt: record.createdAt, updatedAt: record.updatedAt,
    })), tokenVersion: grant.tokenVersion,
  };
}

const idPart = (value: string) => Buffer.from(value, 'utf8').toString('base64url');
export const agentClientIdFor = (workspaceId: string, clientId: string) =>
  `client_${idPart(`${workspaceId}\u001f${clientId}`)}`;

type FindIn = (collection: string) => Promise<Record<string, unknown> | undefined>;

/** Looked up by the app itself, not by the record's id: apps connected before contract 1.1 were saved under other ids. */
async function findAgentClient(find: FindIn): Promise<{ id: string; grantId?: string; record: AgentClientRecord } | null> {
  const record = await find(AGENT_CLIENTS_COLLECTION) as AgentClientRecord | undefined;
  if (!record) return null;
  return { id: record.id, grantId: record.grantId ?? (await find(AGENT_GRANTS_COLLECTION) as AgentGrantRecord | undefined)?.id, record };
}

const appIn = (db: Firestore, collection: string, workspaceId: string, clientId: string) =>
  db.collection(collection).where('workspaceId', '==', workspaceId).where('clientId', '==', clientId);

async function requireWorkspaceOwner(db: Firestore, workspaceId: string, actorUid: string): Promise<Record<string, unknown>> {
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() as Record<string, unknown> | undefined;
  if (!workspace || !isWorkspaceMemberData(workspace, { uid: actorUid }, workspaceId)) {
    throw new AgentGrantRefused('Workspace not found', 404, 'NOT_FOUND');
  }
  if (roleInWorkspace(workspace, actorUid) !== 'owner') {
    throw new AgentGrantRefused('Only a workspace owner can manage an external assistant', 403, 'ROLE_REQUIRED');
  }
  return workspace;
}

/** Owner registers (or updates) a client and gives explicit, expiring consent for it. */
export async function consentAgentGrant(
  db: Firestore,
  workspaceId: string,
  actor: { uid: string; email?: string },
  input: AgentConsentInput,
  now = Date.now(),
): Promise<{ grant: PartnerGrantPublic; authorizationCode: string; codeExpiresAt: string; codeChallengeRequired: boolean; tokenEndpoint: string; mcpEndpoint: string }> {
  await requireWorkspaceOwner(db, workspaceId, actor.uid);
  const at = new Date(now).toISOString();
  const candidateGrantId = `grant_${randomToken(16)}`;
  let grantId = candidateGrantId;
  // The code carries its grant id so a standard OAuth client that only sends `code` (not our
  // grant_id extension) can still exchange it. The stored hash covers the whole value.
  let code = '';
  const expiresAt = new Date(now + (input.expiresInDays ?? PARTNER_GRANT_DEFAULT_DAYS) * 24 * 60 * 60 * 1000).toISOString();
  const codeExpiresAt = new Date(now + PARTNER_CODE_TTL_SECONDS * 1000).toISOString();
  const operations = [...new Set<PartnerOperation>([
    ...(input.operations ?? PARTNER_DEFAULT_OPERATIONS), 'capabilities.read', 'status.read',
  ])].sort((a, b) => PARTNER_OPERATION_NAMES.indexOf(a) - PARTNER_OPERATION_NAMES.indexOf(b));
  const budget: PartnerBudget = {
    requestsPerDay: input.budget?.requestsPerDay ?? PARTNER_DEFAULT_BUDGET.requestsPerDay,
    evidencePerDay: input.budget?.evidencePerDay ?? PARTNER_DEFAULT_BUDGET.evidencePerDay,
    proposalsPerDay: input.budget?.proposalsPerDay ?? PARTNER_DEFAULT_BUDGET.proposalsPerDay,
  };
  let grant: AgentGrantRecord | undefined;
  await db.runTransaction(async tx => {
    const existing = await findAgentClient(async collection => (await tx.get(appIn(db, collection, workspaceId, input.clientId))).docs[0]?.data());
    const clientId = existing?.id ?? agentClientIdFor(workspaceId, input.clientId);
    const clientRef = db.collection(AGENT_CLIENTS_COLLECTION).doc(clientId);
    grantId = existing?.grantId ?? candidateGrantId;
    const grantRef = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
    code = `${grantId}.${randomToken(24)}`;
    const previous = (await tx.get(grantRef)).data() as AgentGrantRecord | undefined;
    const reconsent = Boolean(previous);
    const client: AgentClientRecord = {
      id: clientId, workspaceId, clientId: input.clientId, name: input.clientName,
      ...(input.clientVersion ? { version: input.clientVersion } : {}),
      ...(input.redirectUri ? { redirectUri: input.redirectUri } : {}),
      grantId, status: 'active', createdBy: actor.uid,
      createdAt: at, updatedAt: at,
    };
    tx.set(clientRef, client, { merge: true });
    const tokenVersion = (previous?.tokenVersion ?? 0) + 1;
    const nextGrant: AgentGrantRecord = {
      id: grantId, workspaceId, clientId: input.clientId, clientName: input.clientName,
      ...(input.clientVersion ? { clientVersion: input.clientVersion } : {}),
      ...(input.redirectUri ? { redirectUri: input.redirectUri } : {}),
      personId: actor.uid, ...(actor.email ? { personEmail: actor.email } : {}),
      operations, ...(input.work && operations.includes('drafts.prepare') ? { work: PARTNER_WORK_KINDS.filter(kind => input.work!.includes(kind)) } : {}),
      fields: [...new Set(input.fields ?? PARTNER_DEFAULT_FIELDS)], sources: [...new Set(input.sources ?? PARTNER_SOURCES_DEFAULT)],
      purpose: input.purpose, budget, status: 'active', policyVersion: PARTNER_POLICY_VERSION,
      oauthFlow: input.codeChallenge ? 'authorization_code_pkce' : 'authorization_code',
      expiresAt, createdAt: previous?.createdAt ?? at, updatedAt: at, revokedAt: null, revokedBy: null,
      tokenVersion, codeHash: codeHash(code), codeChallenge: input.codeChallenge ?? null,
      codeChallengeMethod: input.codeChallenge ? 'S256' : null, codeExpiresAt, codeUsedAt: null,
      refreshHash: null, refreshExpiresAt: null, openSandboxId: previous?.openSandboxId ?? null,
      usage: emptyUsage(new Date(now)), lastAccessAt: previous?.lastAccessAt ?? null, lastError: null,
      // Allowing the app again without work requests also stops the work it had scheduled.
      schedules: (previous?.schedules ?? []).map(schedule => operations.includes('work.request') ? schedule : { ...schedule, enabled: false, updatedAt: at }), workRequests: previous?.workRequests ?? [],
      drafts: previous?.drafts ?? [], questions: previous?.questions ?? [], untoldSince: previous?.untoldSince ?? null,
      // recording alone or through the app needs both operations; taking one away turns it off
      ...(previous?.recordAlone && operations.includes('drafts.prepare') && operations.includes('drafts.record') ? { recordAlone: previous.recordAlone } : {}),
      ...(previous?.throughApp && operations.includes('drafts.prepare') && operations.includes('drafts.record') ? { throughApp: previous.throughApp } : {}),
      createdAtBy: previous?.createdAtBy ?? actor.uid,
    };
    grant = nextGrant;
    tx.set(grantRef, nextGrant, { merge: false });
    await writeServerAuditLog({
      workspaceId, uid: actor.uid, ...(actor.email ? { email: actor.email } : {}),
      action: reconsent ? 'AGENT_GRANT_RECONSENTED' : 'AGENT_GRANT_CONSENTED',
      entityType: 'agentGrant', entityId: grantId,
      details: {
        description: `${reconsent ? 'Re-consented' : 'Consented'} external assistant "${input.clientName}" (${input.clientId})`,
        clientId: input.clientId, clientName: input.clientName, operations: nextGrant.operations, ...(nextGrant.work ? { work: nextGrant.work } : {}),
        fields: nextGrant.fields, sources: nextGrant.sources, expiresAt: nextGrant.expiresAt,
        tokenVersion: nextGrant.tokenVersion, reconsent,
      },
    }, { db, tx });
  });
  return {
    grant: publicGrantView(grant!, now), authorizationCode: code, codeExpiresAt,
    codeChallengeRequired: Boolean(input.codeChallenge), tokenEndpoint: '/api/v1/agent/v1/oauth/token',
    mcpEndpoint: '/api/v1/agent/v1/mcp',
  };
}

export async function listAgentGrants(db: Firestore, workspaceId: string, now = Date.now()): Promise<PartnerGrantPublic[]> {
  const snap = await db.collection(AGENT_GRANTS_COLLECTION).where('workspaceId', '==', workspaceId).get();
  const grants = snap.docs.map(doc => publicGrantView(doc.data() as AgentGrantRecord, now));
  if (grants.some(grant => grant.workRequests.length)) {
    // The owner is asked to look at a document: say which one, not only its number.
    const evidence = new Map((await db.collection(AGENT_EVIDENCE_COLLECTION).where('workspaceId', '==', workspaceId).get()).docs
      .map(doc => [doc.id, doc.data() as NonNullable<PartnerWorkRequestView['about']>]));
    for (const grant of grants) grant.workRequests = grant.workRequests.map(request => {
      const row = evidence.get(request.evidenceId);
      return row ? { ...request, about: { vendorName: row.vendorName, date: row.date, amountCents: row.amountCents, currency: row.currency, ...(row.invoiceNumber ? { invoiceNumber: row.invoiceNumber } : {}) } } : request;
    });
  }
  return grants
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.clientId.localeCompare(b.clientId)));
}

export async function revokeAgentGrant(
  db: Firestore,
  workspaceId: string,
  grantId: string,
  actor: { uid: string; email?: string },
  now = Date.now(),
): Promise<PartnerGrantPublic> {
  await requireWorkspaceOwner(db, workspaceId, actor.uid);
  const grantRef = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
  const at = new Date(now).toISOString();
  let revoked: AgentGrantRecord | undefined;
  await db.runTransaction(async tx => {
    const snap = await tx.get(grantRef);
    const grant = snap.data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== workspaceId) throw new AgentGrantRefused('Connected app not found', 404, 'NOT_FOUND');
    if (grant.revokedAt) { revoked = grant; return; }
    const nextRevoked: AgentGrantRecord = {
      ...grant, status: 'revoked', revokedAt: at, revokedBy: actor.uid, updatedAt: at,
      tokenVersion: grant.tokenVersion + 1, codeHash: null, codeChallenge: null, codeChallengeMethod: null,
      codeExpiresAt: null, codeUsedAt: grant.codeUsedAt ?? null, refreshHash: null, refreshExpiresAt: null,
      ...(grant.recordAlone ? { recordAlone: { ...grant.recordAlone, enabled: false } } : {}),
      ...(grant.throughApp ? { throughApp: { ...grant.throughApp, enabled: false } } : {}),
      schedules: (grant.schedules ?? []).map(schedule => ({ ...schedule, enabled: false, updatedAt: at })),
      workRequests: (grant.workRequests ?? []).map(request => request.status === 'requested' || request.status === 'in_progress'
        ? { ...request, status: 'cancelled', updatedAt: at } : request),
    };
    revoked = nextRevoked;
    tx.set(grantRef, nextRevoked, { merge: false });
    await writeServerAuditLog({
      workspaceId, uid: actor.uid, ...(actor.email ? { email: actor.email } : {}),
      action: 'AGENT_GRANT_REVOKED', entityType: 'agentGrant', entityId: grantId,
      details: {
        description: `Revoked external assistant "${grant.clientName}" (${grant.clientId})`,
        clientId: grant.clientId, clientName: grant.clientName, operations: grant.operations,
        fields: grant.fields, sources: grant.sources, tokenVersion: nextRevoked.tokenVersion, revokedAt: at,
      },
    }, { db, tx });
  });
  return publicGrantView(revoked!, now);
}

export const agentRecordingSchema = z.object({
  mode: z.enum(['record_alone', 'through_app']),
  enabled: z.boolean(),
  /** required when turning on: the amount above which LedgerFlow always asks, in the books' own currency's smallest unit */
  askAboveCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.enabled && value.askAboveCents === undefined) ctx.addIssue({ code: 'custom', path: ['askAboveCents'], message: 'Give the amount above which it always asks' });
});
export type AgentRecordingInput = z.infer<typeof agentRecordingSchema>;

/**
 * E14/E16 (docs/PLAN.md §21, §22): the owner sets, changes or turns off recording for one connection. Off at the start;
 * turning it on asks for one amount, with no built-in one. The same rule and limits as §20 step 3 (`recordingLimitOn`).
 */
export async function setAgentRecording(
  db: Firestore,
  workspaceId: string,
  grantId: string,
  actor: { uid: string; email?: string },
  input: AgentRecordingInput,
  now = Date.now(),
): Promise<PartnerGrantPublic> {
  const workspace = await requireWorkspaceOwner(db, workspaceId, actor.uid);
  const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
  const at = new Date(now).toISOString();
  let saved: AgentGrantRecord | undefined;
  await db.runTransaction(async tx => {
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== workspaceId) throw new AgentGrantRefused('Connected app not found', 404, 'NOT_FOUND');
    if (grantEffectiveStatus(grant, now) === 'revoked') throw new AgentGrantRefused('This grant was revoked', 409, 'AGENT_GRANT_REVOKED');
    const currency = bookCurrencyFrom(workspace as never) ?? '';
    const key = input.mode === 'record_alone' ? 'recordAlone' : 'throughApp';
    if (input.enabled && !currency) throw new AgentGrantRefused('Set the currency of these books first', 409, 'CURRENCY_REQUIRED');
    if (input.enabled && (!grant.operations.includes('drafts.prepare') || !grant.operations.includes('drafts.record'))) {
      throw new AgentGrantRefused('Allow this connection to prepare and record drafts first', 409, 'OPERATION_NOT_GRANTED', { required: ['drafts.prepare', 'drafts.record'] });
    }
    const previous = grant[key];
    const next: RecordMatchesSwitch = { ...(previous ?? {}), enabled: input.enabled, byUid: actor.uid, at,
      ...(input.enabled ? { askAboveCents: input.askAboveCents!, currency } : {}) };
    const nextGrant: AgentGrantRecord = { ...grant, [key]: next, updatedAt: at };
    saved = nextGrant;
    tx.set(ref, nextGrant, { merge: false });
    await writeServerAuditLog({
      workspaceId, uid: actor.uid, ...(actor.email ? { email: actor.email } : {}),
      action: 'AGENT_RECORDING_CHANGED', entityType: 'agentGrant', entityId: grantId,
      details: {
        description: `${input.enabled ? 'Turned on' : 'Turned off'} recording ${input.mode === 'record_alone' ? 'alone' : 'through the app'} for "${grant.clientName}"${input.enabled ? `, always asking above ${input.askAboveCents} ${currency}` : ''}`,
        mode: input.mode, enabled: input.enabled, askAboveCents: input.enabled ? input.askAboveCents : previous?.askAboveCents ?? null,
        currency: input.enabled ? currency : previous?.currency ?? null, clientId: grant.clientId, clientName: grant.clientName,
      },
    }, { db, tx });
  });
  return publicGrantView(saved!, now);
}

interface TokenExchangeInput { grantId?: string; clientId?: string; code?: string; refreshToken?: string; codeVerifier?: string; redirectUri?: string }

/** Our credentials carry the grant id before the first dot, so a standard OAuth client need not send grant_id. */
function grantIdFromCredential(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const dot = value.indexOf('.');
  return dot > 0 ? value.slice(0, dot) : undefined;
}
type TokenGrantRecord = AgentGrantRecord;

async function issueTokensForGrant(db: Firestore, grantRef: DocumentReference,
  grant: AgentGrantRecord, now: number, scope: PartnerOperation[],
  expected: { refreshHash?: string | null; requireRefresh?: boolean } = {}): Promise<PartnerTokenResponse> {
  const refreshToken = `${grant.id}.${randomToken(32)}`;
  const refreshExpiresAt = new Date(now + PARTNER_REFRESH_TTL_SECONDS * 1000).toISOString();
  const updatedAt = new Date(now).toISOString();
  await db.runTransaction(async tx => {
    const fresh = (await tx.get(grantRef)).data() as AgentGrantRecord | undefined;
    if (!fresh || grantEffectiveStatus(fresh, now) !== 'active') {
      throw new AgentGrantRefused('This grant is no longer active', 401, 'AGENT_GRANT_REVOKED');
    }
    // Bind issuance to the same consent version and (for refresh) the same refresh credential that
    // was validated before the transaction. Re-consent or another rotation must not be overwritten.
    if (fresh.tokenVersion !== grant.tokenVersion) {
      throw new AgentGrantRefused('This grant changed; obtain a new consent code', 401, 'INVALID_GRANT');
    }
    if (expected.requireRefresh && fresh.refreshHash !== expected.refreshHash) {
      throw new AgentGrantRefused('The refresh token is invalid or expired', 400, 'INVALID_GRANT');
    }
    tx.set(grantRef, { ...fresh, refreshHash: secretDigest(refreshToken), refreshExpiresAt, updatedAt }, { merge: false });
  });
  const access = issueAgentAccessToken({
    grantId: grant.id, clientId: grant.clientId, personId: grant.personId, workspaceId: grant.workspaceId,
    tokenVersion: grant.tokenVersion, scope,
  }, now);
  return {
    token_type: 'Bearer', access_token: access.token, expires_in: access.expiresIn, refresh_token: refreshToken,
    scope: scope.join(' '), grant_id: grant.id, workspace_id: grant.workspaceId, contract_version: PARTNER_CONTRACT_VERSION,
  };
}

/** Exchange a one-time consent code (and PKCE verifier when the grant requires one) for tokens. */
export async function exchangeAgentGrantCode(db: Firestore, input: TokenExchangeInput, now = Date.now()): Promise<PartnerTokenResponse> {
  const grantId = input.grantId || grantIdFromCredential(input.code);
  if (!grantId) throw new AgentGrantRefused('Unknown grant or client', 401, 'INVALID_GRANT');
  const grantRef = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
  const pre = (await grantRef.get()).data() as TokenGrantRecord | undefined;
  if (!pre || (input.clientId !== undefined && pre.clientId !== input.clientId)) throw new AgentGrantRefused('Unknown grant or client', 401, 'INVALID_GRANT');
  const status = grantEffectiveStatus(pre, now);
  if (status === 'revoked') throw new AgentGrantRefused('This grant was revoked', 401, 'AGENT_GRANT_REVOKED');
  if (status === 'expired') throw new AgentGrantRefused('This grant has expired', 401, 'AGENT_GRANT_EXPIRED');
  if (!input.code || !pre.codeHash || pre.codeUsedAt || !pre.codeExpiresAt || Date.parse(pre.codeExpiresAt) <= now) {
    throw new AgentGrantRefused('The authorization code is invalid, expired or already used', 400, 'INVALID_GRANT');
  }
  if (!constantTimeEqualHex(codeHash(input.code), pre.codeHash)) {
    throw new AgentGrantRefused('The authorization code is invalid', 400, 'INVALID_GRANT');
  }
  // RFC 6749 section 4.1.3: the code belongs to the address it was sent to.
  if (input.redirectUri !== undefined && pre.redirectUri && pre.redirectUri !== input.redirectUri) {
    throw new AgentGrantRefused('The redirect address does not match the one that was approved', 400, 'INVALID_GRANT');
  }
  if (pre.oauthFlow === 'authorization_code_pkce') {
    if (!pre.codeChallenge || !input.codeVerifier || !verifyPkceS256(input.codeVerifier, pre.codeChallenge)) {
      throw new AgentGrantRefused('The PKCE verifier does not match the authorization challenge', 400, 'INVALID_CODE_VERIFIER');
    }
  }
  const refreshToken = `${pre.id}.${randomToken(32)}`;
  const refreshExpiresAt = new Date(now + PARTNER_REFRESH_TTL_SECONDS * 1000).toISOString();
  const updatedAt = new Date(now).toISOString();
  let issuedFrom: AgentGrantRecord | undefined;
  await db.runTransaction(async tx => {
    const fresh = (await tx.get(grantRef)).data() as AgentGrantRecord | undefined;
    if (!fresh || (input.clientId !== undefined && fresh.clientId !== input.clientId)) throw new AgentGrantRefused('Unknown grant or client', 401, 'INVALID_GRANT');
    const freshStatus = grantEffectiveStatus(fresh, now);
    if (freshStatus === 'revoked') throw new AgentGrantRefused('This grant was revoked', 401, 'AGENT_GRANT_REVOKED');
    if (freshStatus === 'expired') throw new AgentGrantRefused('This grant has expired', 401, 'AGENT_GRANT_EXPIRED');
    if (!input.code || !fresh.codeHash || fresh.codeUsedAt || !fresh.codeExpiresAt || Date.parse(fresh.codeExpiresAt) <= now) {
      throw new AgentGrantRefused('The authorization code is invalid, expired or already used', 400, 'INVALID_GRANT');
    }
    if (!constantTimeEqualHex(codeHash(input.code), fresh.codeHash)) {
      throw new AgentGrantRefused('The authorization code is invalid', 400, 'INVALID_GRANT');
    }
    if (fresh.oauthFlow === 'authorization_code_pkce') {
      if (!fresh.codeChallenge || !input.codeVerifier || !verifyPkceS256(input.codeVerifier, fresh.codeChallenge)) {
        throw new AgentGrantRefused('The PKCE verifier does not match the authorization challenge', 400, 'INVALID_CODE_VERIFIER');
      }
    }
    // Mark the code used and install the new refresh hash in one transaction, from the same row
    // that is read here. A re-consent either replaces the code before this runs (refused) or after
    // it commits (this token version is already obsolete).
    issuedFrom = fresh;
    tx.set(grantRef, {
      ...fresh, codeUsedAt: updatedAt, codeHash: null, codeChallenge: null, codeChallengeMethod: null,
      refreshHash: secretDigest(refreshToken), refreshExpiresAt, updatedAt,
    }, { merge: false });
  });
  const grant = issuedFrom!;
  const access = issueAgentAccessToken({
    grantId: grant.id, clientId: grant.clientId, personId: grant.personId, workspaceId: grant.workspaceId,
    tokenVersion: grant.tokenVersion, scope: grant.operations,
  }, now);
  return {
    token_type: 'Bearer', access_token: access.token, expires_in: access.expiresIn, refresh_token: refreshToken,
    scope: grant.operations.join(' '), grant_id: grant.id, workspace_id: grant.workspaceId, contract_version: PARTNER_CONTRACT_VERSION,
  };
}

/** A refresh token given out before contract 1.1 was saved as a plain hash; it is replaced on its first use. */
function refreshTokenMatches(token: string, saved: string): boolean {
  return constantTimeEqualHex(secretDigest(token), saved)
    || constantTimeEqualHex(crypto.createHash('sha256').update(token).digest('hex'), saved);
}

export async function refreshAgentGrantToken(db: Firestore, input: { grantId?: string; clientId?: string; refreshToken: string }, now = Date.now()): Promise<PartnerTokenResponse> {
  const grantId = input.grantId || grantIdFromCredential(input.refreshToken);
  if (!grantId) throw new AgentGrantRefused('The refresh token is invalid or expired', 400, 'INVALID_GRANT');
  const grantRef = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
  const grant = (await grantRef.get()).data() as AgentGrantRecord | undefined;
  if (!grant || (input.clientId !== undefined && grant.clientId !== input.clientId)) throw new AgentGrantRefused('Unknown grant or client', 401, 'INVALID_GRANT');
  const status = grantEffectiveStatus(grant, now);
  if (status === 'revoked') throw new AgentGrantRefused('This grant was revoked', 401, 'AGENT_GRANT_REVOKED');
  if (status === 'expired') throw new AgentGrantRefused('This grant has expired', 401, 'AGENT_GRANT_EXPIRED');
  if (!grant.refreshHash || !grant.refreshExpiresAt || Date.parse(grant.refreshExpiresAt) <= now
    || !input.refreshToken || !refreshTokenMatches(input.refreshToken, grant.refreshHash)) {
    throw new AgentGrantRefused('The refresh token is invalid or expired', 400, 'INVALID_GRANT');
  }
  return issueTokensForGrant(db, grantRef, grant, now, grant.operations, { requireRefresh: true, refreshHash: grant.refreshHash });
}

// ── Live resolution and authorization used by every request, cache hit and job ─────────────────

export async function assertAgentGrantUsable(
  db: Firestore,
  input: { grantId: string; workspaceId: string; personId: string; tokenVersion: number; now?: number },
): Promise<AgentGrantRecord> {
  const now = input.now ?? Date.now();
  const grant = (await db.collection(AGENT_GRANTS_COLLECTION).doc(input.grantId).get()).data() as AgentGrantRecord | undefined;
  if (!grant) throw new AgentGrantRefused('This grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
  if (grant.workspaceId !== input.workspaceId || grant.personId !== input.personId) {
    throw new AgentGrantRefused('This grant belongs to another workspace or person', 401, 'AGENT_GRANT_MISMATCH');
  }
  if (grant.revokedAt || grant.status === 'revoked' || grant.tokenVersion !== input.tokenVersion) {
    throw new AgentGrantRefused('This grant was revoked', 401, 'AGENT_GRANT_REVOKED');
  }
  if (grantEffectiveStatus(grant, now) !== 'active') throw new AgentGrantRefused('This grant has expired', 401, 'AGENT_GRANT_EXPIRED');
  return grant;
}

/** Resolve a verified bearer token into the live, limited context. Re-checks everything on every call. */
export async function resolveAgentGrantContext(db: Firestore, claims: AgentAccessClaims, now = Date.now()): Promise<AgentGrantContext> {
  const grant = await assertAgentGrantUsable(db, {
    grantId: claims.grantId, workspaceId: claims.workspaceId, personId: claims.personId, tokenVersion: claims.tokenVersion, now,
  });
  if (grant.clientId !== claims.clientId) throw new AgentGrantRefused('This grant belongs to another client', 401, 'AGENT_GRANT_MISMATCH');
  const client = (await findAgentClient(async collection => (await appIn(db, collection, grant.workspaceId, grant.clientId).get()).docs[0]?.data()))?.record;
  if (!client || client.workspaceId !== grant.workspaceId || client.clientId !== grant.clientId || client.status !== 'active') {
    throw new AgentGrantRefused('The connected client is disabled', 401, 'AGENT_GRANT_REVOKED');
  }
  const workspace = (await db.collection('workspaces').doc(grant.workspaceId).get()).data() as Record<string, unknown> | undefined;
  if (!workspace || !isWorkspaceMemberData(workspace, { uid: grant.personId }, grant.workspaceId)) {
    throw new AgentGrantRefused('The consenting person is no longer a member of this workspace', 403, 'FORBIDDEN');
  }
  const role = roleInWorkspace(workspace, grant.personId);
  // C02: derive every call from command definitions, token scope, grant, current role, policy and
  // the workspace's effective plan (the plan table currently maps every plan to the same set).
  const plan = await effectivePlanLimits(db, grant.workspaceId, workspace, new Date(now));
  const grantOperations = grant.operations.filter(isPartnerOperationDeclared);
  const tokenScope = claims.scope.filter(isPartnerOperationDeclared);
  const operations = derivePartnerAllowedOperations({
    workspace, plan: plan.plan, role, grantOperations, tokenScope, policy: 'partner',
  });
  return {
    grant, client, workspace, workspaceId: grant.workspaceId, personId: grant.personId, role, plan: plan.plan,
    grantOperations, tokenScope, operations,
    // the full read includes every figure of the main reports
    fields: operations.includes('books.read') ? [...PARTNER_REPORT_FIELDS] : grant.fields, sources: grant.sources, purpose: grant.purpose, budget: grant.budget, claims,
  };
}

export function agentRequestUser(context: AgentGrantContext): RequestUser {
  return {
    uid: context.personId, ...(context.grant.personEmail ? { email: context.grant.personEmail } : {}),
    admin: false, agentGrantId: context.grant.id, agentGrantVersion: context.grant.tokenVersion,
  };
}

export function requireAgentOperation(context: AgentGrantContext, operation: PartnerOperation): void {
  if (!isPartnerOperationDeclared(operation)) {
    throw new AgentGrantRefused(`This operation is not permitted: ${operation}`, 403, 'OPERATION_NOT_GRANTED', { required: operation });
  }
  if (!context.grantOperations.includes(operation) || !context.tokenScope.includes(operation)) {
    throw new AgentGrantRefused(`This grant does not include ${operation}`, 403, 'OPERATION_NOT_GRANTED', { required: operation });
  }
  if (!needsWriterRole(operation) && !context.operations.includes(operation)) {
    // A read refused by the plan/policy derivation has no narrower reason to hide.
    throw new AgentGrantRefused(`This grant does not include ${operation}`, 403, 'PLAN_OPERATION_NOT_AVAILABLE', { required: operation, plan: context.plan });
  }
  if (!context.operations.includes(operation)) {
    if (!LEDGER_WRITER_ROLES.includes(context.role)) {
      throw new AgentGrantRefused('This person’s current role cannot perform this operation for the grant', 403, 'ROLE_REQUIRED', { required: operation });
    }
    if (context.workspace.requireTwoStep === true) {
      throw new AgentGrantRefused('This workspace requires fresh two-step sign-in for drafts; a partner cannot provide it', 403, 'TWO_STEP_REQUIRED');
    }
    throw new AgentGrantRefused(`This grant’s plan does not include ${operation}`, 403, 'PLAN_OPERATION_NOT_AVAILABLE', { required: operation, plan: context.plan });
  }
}

/** Enforce daily request/operation budgets and record last access in one serial transaction. */
export async function consumeAgentGrantBudget(
  db: Firestore,
  input: { grantId: string; workspaceId: string; kind: 'request' | 'evidence' | 'proposal'; now?: number },
): Promise<AgentGrantUsage> {
  const now = input.now ?? Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const grantRef = db.collection(AGENT_GRANTS_COLLECTION).doc(input.grantId);
  let usage: AgentGrantUsage | undefined;
  await db.runTransaction(async tx => {
    const grant = (await tx.get(grantRef)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== input.workspaceId) throw new AgentGrantRefused('This grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
    const status = grantEffectiveStatus(grant, now);
    if (status === 'revoked') throw new AgentGrantRefused('This grant was revoked', 401, 'AGENT_GRANT_REVOKED');
    if (status === 'expired') throw new AgentGrantRefused('This grant has expired', 401, 'AGENT_GRANT_EXPIRED');
    const current = !grant.usage || grant.usage.day !== day ? { day, requests: 0, evidence: 0, proposals: 0 } : { ...grant.usage };
    if (current.requests + 1 > grant.budget.requestsPerDay) {
      throw new AgentGrantRefused('This grant reached its daily request budget', 429, 'GRANT_BUDGET_EXCEEDED', { limit: grant.budget.requestsPerDay, kind: 'requestsPerDay' }, { retryable: true, retryAfter: secondsUntilUtcMidnight(now) });
    }
    if (input.kind === 'evidence' && current.evidence + 1 > grant.budget.evidencePerDay) {
      throw new AgentGrantRefused('This grant reached its daily evidence budget', 429, 'GRANT_BUDGET_EXCEEDED', { limit: grant.budget.evidencePerDay, kind: 'evidencePerDay' }, { retryable: true, retryAfter: secondsUntilUtcMidnight(now) });
    }
    if (input.kind === 'proposal' && current.proposals + 1 > grant.budget.proposalsPerDay) {
      throw new AgentGrantRefused('This grant reached its daily proposal budget', 429, 'GRANT_BUDGET_EXCEEDED', { limit: grant.budget.proposalsPerDay, kind: 'proposalsPerDay' }, { retryable: true, retryAfter: secondsUntilUtcMidnight(now) });
    }
    current.requests += 1;
    if (input.kind === 'evidence') current.evidence += 1;
    if (input.kind === 'proposal') current.proposals += 1;
    usage = current;
    tx.set(grantRef, { ...grant, usage: current, lastAccessAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() }, { merge: false });
  });
  return usage!;
}

function secondsUntilUtcMidnight(now: number): number {
  // Epoch-day arithmetic avoids UTC getters (A-231) and still lands on the next UTC midnight.
  const next = (Math.floor(now / 86_400_000) + 1) * 86_400_000;
  return Math.max(1, Math.ceil((next - now) / 1000));
}

export async function recordAgentGrantError(db: Firestore, grantId: string, workspaceId: string, code: string, message: string, now = Date.now()): Promise<void> {
  try {
    const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
    const grant = (await ref.get()).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== workspaceId) return;
    await ref.update({ lastError: { code, message: message.slice(0, 200), at: new Date(now).toISOString() } });
  } catch { /* error reporting must never hide the original refusal */ }
}

export function canDraftProposal(context: AgentGrantContext): boolean {
  return LEDGER_WRITER_ROLES.includes(context.role) && context.workspace.requireTwoStep !== true;
}

// ── Middleware and request attachment ────────────────────────────────────────────────────────

export type AgentRequest = express.Request & { agentGrant?: AgentGrantContext; correlationId?: string; user: RequestUser };

export function agentGrantContext(req: express.Request): AgentGrantContext {
  const context = (req as AgentRequest).agentGrant;
  if (!context) throw new AgentGrantRefused('Agent grant credential required', 401, 'AGENT_CREDENTIAL_REQUIRED');
  return context;
}

/**
 * Accept only an `lfp_` partner token. A sandbox assistant token (`lfa_`), API key (`lf_`) or
 * person sign-in JWT is refused before any lookup; this middleware is mounted on the partner
 * surface and nowhere else.
 */
export function createAgentAuthenticate(getDb: () => Firestore): express.RequestHandler {
  return async (req, _res, next) => {
    try {
      const token = bearerCredential(req);
      if (!isAgentToken(token)) {
        throw new AgentGrantRefused('This address takes an agent grant token (lfp_)', 401, 'AGENT_CREDENTIAL_REQUIRED');
      }
      const claims = verifyAgentAccessToken(token!);
      if (!claims) throw new AgentGrantRefused('The agent grant token is invalid or has expired', 401, 'AGENT_TOKEN_INVALID');
      const context = await resolveAgentGrantContext(getDb(), claims);
      (req as AgentRequest).agentGrant = context;
      (req as AgentRequest).user = agentRequestUser(context);
      next();
    } catch (error) { next(error); }
  };
}

/** Signing key digest helper shared by the status cursor in the partner service. */
export const agentDigest = secretDigest;
