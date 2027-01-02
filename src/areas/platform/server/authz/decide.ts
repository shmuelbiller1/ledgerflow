import type { Firestore, Transaction } from '../../../../server/db/firestore';
import type { ActionDeclaration } from '../../domain/authz/definition';
import { evaluateAction, type EvaluationFacts, type FieldCheck } from '../../domain/authz/evaluate';
import { fieldActionsFor } from '../../domain/authz/sensitiveFields';
import type { Runtime } from '../../domain/authz/runtimePorts';
import type { ActionId, AllowDecision, AuthzRequest, Decision, Role } from '../../domain/authz/types';
import { refusal } from '../../domain/authz/types';
import { personIsSuspended } from '../personSuspension';
import { supportSessionId, isSupportSessionOpen } from '../../domain/admin/supportSession';
import { isWorkspaceMember, workspaceRole } from '../../domain/workspaceMembership';
import { recordAuthzDecision } from './audit';
import { getDeclaredAction, loadSensitiveFieldRegistry } from './declarations';
import { AuthzRefusal } from './errors';

export interface DecideContext {
  db: Firestore;
  tx?: Transaction;
  /** Epoch ms. Never read Date.now() inside decide(): pass now or runtime.clock. */
  now?: number;
  runtime?: Runtime;
  /** Door id for authzDecisions, e.g. 'command:vendor.update'. */
  door?: string;
  /** Internal: sub-decisions for field actions and rechecks write no row. */
  record?: boolean;
  /** Internal: field-action recursion guard. */
  visited?: ReadonlySet<string>;
  /** Internal: field-action sub-decision checks only the field group, not a target record. */
  fieldCheck?: boolean;
  /** Optional facts already read by the caller (action-specific checks). */
  actionFacts?: EvaluationFacts['actionFacts'];
}

interface SnapshotLike {
  exists?: boolean;
  data(): Record<string, unknown> | undefined;
}

const PERSON_BACKED = new Set(['person', 'flo', 'partner_app', 'connection_key', 'api_key']);
const CREDENTIAL_COLLECTION: Record<string, string> = {
  api_key: 'apiKeys',
  partner_app: 'agentGrants',
  connection_key: 'agentGrants',
};
const VALID_ROLES = new Set(['owner', 'accountant', 'bookkeeper', 'viewer']);
const decisionTraces = new WeakMap<AllowDecision, { req: AuthzRequest; ctx: DecideContext }>();

async function readDoc(ctx: DecideContext, collection: string, id: string): Promise<SnapshotLike> {
  const ref = ctx.db.collection(collection).doc(id);
  const snap = ctx.tx ? await ctx.tx.get(ref) : await ref.get();
  return snap as unknown as SnapshotLike;
}

function dataOf(snapshot: SnapshotLike | undefined): Record<string, unknown> | undefined {
  return snapshot?.exists === false ? undefined : snapshot?.data();
}

function roleOf(value: unknown): Role | undefined {
  return typeof value === 'string' && VALID_ROLES.has(value) ? value as Role : undefined;
}

function credentialFacts(kind: string, data: Record<string, unknown> | undefined, now: number): Pick<EvaluationFacts, 'credential'> {
  if (!CREDENTIAL_COLLECTION[kind]) return {};
  if (!data) return { credential: { revoked: true } };
  const revoked = data.revoked === true || data.status === 'revoked' || data.active === false;
  const expiresAt = typeof data.expiresAt === 'number'
    ? data.expiresAt
    : typeof data.expiresAt === 'string' && data.expiresAt ? Date.parse(data.expiresAt) : Number.NaN;
  const expired = Number.isFinite(expiresAt) && expiresAt <= now;
  return { credential: { revoked, expired } };
}

function clockOf(ctx: DecideContext): number {
  const now = ctx.now ?? ctx.runtime?.clock.now();
  if (typeof now !== 'number' || !Number.isFinite(now)) {
    throw new Error('decide() requires a clock: pass ctx.now or ctx.runtime.clock');
  }
  return now;
}

/**
 * The one decision function (spec "Decision function"). It never throws for a refusal; it returns
 * one. It throws only on a programming error. A failed read of a fact returns AUTHZ_UNAVAILABLE.
 */
export async function decide(req: AuthzRequest, ctx: DecideContext): Promise<Decision> {
  const now = clockOf(ctx);
  const declaration = getDeclaredAction(req.action);
  // Load the pinned registry before the fail-closed catch: a broken registry is a programming
  // error and must not be reported as AUTHZ_UNAVAILABLE.
  const registry = loadSensitiveFieldRegistry();
  let decision: Decision;
  try {
    decision = await decideWithFacts(req, ctx, declaration, now, registry);
  } catch {
    decision = refusal(req.action, 'AUTHZ_UNAVAILABLE', 'Authorization facts could not be read');
  }
  if (ctx.record !== false) {
    await recordAuthzDecision(ctx.db, req, decision, declaration, now, ctx.door ?? 'direct');
  }
  if (decision.allow) decisionTraces.set(decision, { req, ctx });
  return decision;
}

async function decideWithFacts(
  req: AuthzRequest,
  ctx: DecideContext,
  declaration: ActionDeclaration | undefined,
  now: number,
  registry: ReturnType<typeof loadSensitiveFieldRegistry>,
): Promise<Decision> {
  // A missing or proposed action is refused before any database read.
  if (!declaration || declaration.status === 'proposed') {
    return evaluateAction(declaration, req, { now });
  }
  const { principal } = req;
  const personBacked = PERSON_BACKED.has(principal.kind);
  const personUid = personBacked ? principal.actingFor ?? principal.id : undefined;
  const facts: EvaluationFacts = { now, actionFacts: ctx.actionFacts, ...(ctx.fieldCheck ? { skipTargetCheck: true } : {}) };

  // Workspace and membership are read live, never from a role-only shortcut.
  const boundWorkspace = declaration.tenant === 'signed_sender' || declaration.tenant === 'link_bound'
    ? principal.boundWorkspaceId
      ?? (typeof req.facts?.boundWorkspaceId === 'string' ? req.facts.boundWorkspaceId : null)
    : null;
  const resolvedWorkspaceId = declaration.tenant === 'person' || declaration.tenant === 'none'
    ? null
    : declaration.tenant === 'workspace'
      ? req.workspaceId
      : boundWorkspace;
  facts.resolvedWorkspaceId = resolvedWorkspaceId;
  let workspaceData: Record<string, unknown> | undefined;
  if (resolvedWorkspaceId) {
    const snapshot = await readDoc(ctx, 'workspaces', resolvedWorkspaceId);
    workspaceData = dataOf(snapshot);
    const member = personUid ? isWorkspaceMember(workspaceData, personUid) : false;
    const liveRole = member && personUid ? roleOf(workspaceRole(workspaceData, personUid)) ?? 'viewer' : undefined;
    facts.workspace = {
      exists: Boolean(workspaceData),
      member,
      ...(liveRole ? { role: liveRole } : {}),
      active: !(workspaceData?.status === 'frozen' || workspaceData?.status === 'deleting' || workspaceData?.frozen === true),
      automationStop: workspaceData?.automationStop === true,
    };
  }

  // Credential state for key and grant kinds.
  if (CREDENTIAL_COLLECTION[principal.kind]) {
    const snapshot = await readDoc(ctx, CREDENTIAL_COLLECTION[principal.kind], principal.credentialId);
    Object.assign(facts, credentialFacts(principal.kind, dataOf(snapshot), now));
  }

  // A platform admin is never a workspace member. Reread the directory grant through the
  // transaction for every platform action.
  if (principal.kind === 'platform_admin' && declaration.id.startsWith('platform.')) {
    const grant = dataOf(await readDoc(ctx, 'admins', principal.id));
    facts.adminDirectoryGrant = grant?.isAdmin === true || grant?.admin === true;
  }

  // Support session: deterministic per admin and workspace, checked at the decision clock.
  if (principal.kind === 'platform_admin' && declaration.supportSession && req.workspaceId) {
    const sessionDoc = dataOf(await readDoc(ctx, 'supportSessions', supportSessionId(principal.id, req.workspaceId)));
    facts.supportSessionOpen = isSupportSessionOpen(sessionDoc, principal.id, req.workspaceId, now);
  } else if (principal.kind === 'platform_admin' && declaration.id === 'platform.workspace.owner.restore' && req.workspaceId) {
    const activeOwners: string[] = [];
    const roles = (workspaceData?.roles && typeof workspaceData.roles === 'object') ? workspaceData.roles as Record<string, unknown> : {};
    const members = Array.isArray(workspaceData?.members) ? workspaceData.members.filter((uid): uid is string => typeof uid === 'string') : Object.keys(roles);
    for (const uid of members) {
      const role = roles[uid];
      const ownerLike = role === 'owner';
      if (!ownerLike) continue;
      const ownerProfile = dataOf(await readDoc(ctx, 'users', uid));
      const gone = !ownerProfile || ownerProfile.accountStatus === 'suspended' || ownerProfile.accountStatus === 'deleted' || ownerProfile.deleted === true;
      if (!gone) activeOwners.push(uid);
    }
    facts.actionFacts = activeOwners.length > 0
      ? { ok: false, code: 'ROLE_REQUIRED', reason: 'This workspace still has an active owner' }
      : ctx.actionFacts ?? { ok: true };
  }

  // Person suspension and deletion.
  if (personUid) {
    const profile = dataOf(await readDoc(ctx, 'users', personUid));
    const suspended = await personIsSuspended(ctx.db, personUid, ctx.tx);
    facts.person = {
      suspended,
      deleted: profile?.accountStatus === 'deleted' || profile?.deleted === true,
    };
  }

  // Target workspace and existence, loaded by the caller. A request may cover several records
  // (for example every bill in a payout run); each one is read and checked.
  const targetRefs = req.targets && req.targets.length > 0 ? req.targets : req.target ? [req.target] : [];
  if (declaration.target && targetRefs.length > 0 && !ctx.fieldCheck) {
    const targetFacts: Array<{ exists: boolean; workspaceId: string | null }> = [];
    for (const target of targetRefs) {
      const targetData = dataOf(await readDoc(ctx, declaration.target.table, target.id));
      targetFacts.push({
        exists: Boolean(targetData),
        // A stored record with no workspace is refused (TARGET_NOT_FOUND); never fall back to the
        // caller-supplied TargetRef.workspaceId.
        workspaceId: typeof targetData?.workspaceId === 'string' ? targetData.workspaceId : null,
      });
    }
    facts.targets = targetFacts;
    if (!req.targets || req.targets.length === 0) facts.target = targetFacts[0];
  }

  // Field checks: sensitive paths in input need their own field action allowed.
  if (req.fields && req.fields.length > 0) {
    const effect = declaration.effect === 'read' ? 'read' : 'write';
    const fieldChecks: FieldCheck[] = [];
    for (const path of req.fields) {
      for (const found of fieldActionsFor(registry, path, effect)) {
        fieldChecks.push({ path, group: found.group, action: found.action });
      }
    }
    facts.fieldChecks = fieldChecks;
    const allowed = new Set<string>();
    const visited = new Set(ctx.visited ?? []);
    visited.add(req.action);
    for (const check of fieldChecks) {
      if (check.action === req.action) {
        allowed.add(check.action);
        continue;
      }
      if (visited.has(check.action)) continue;
      const sub = await decide(
        { ...req, action: check.action, fields: undefined, target: undefined },
        { ...ctx, record: false, visited, actionFacts: undefined, fieldCheck: true },
      );
      if (sub.allow) allowed.add(check.action);
    }
    facts.allowedFieldActions = [...allowed];
  }

  if (declaration.limits?.plan) {
    const plan = declaration.limits.plan;
    facts.planAllowed = workspaceData?.plan === plan
      || (workspaceData?.features as Record<string, unknown> | undefined)?.[plan] === true;
  }
  if (personUid && (principal.kind === 'connection_key' || principal.kind === 'api_key')) {
    facts.issuerIsOwner = workspaceData ? workspaceRole(workspaceData, personUid) === 'owner' : false;
  }
  if (typeof req.facts?.amountMinor === 'number') facts.amountMinor = req.facts.amountMinor;
  if (typeof req.facts?.reason === 'string') facts.reason = req.facts.reason;
  if (principal.kind === 'platform_admin' && declaration.id === 'platform.ledger.correction.post') {
    const kind = req.facts?.correctionKind;
    if (kind !== undefined && kind !== 'reversal' && kind !== 'adjustment') {
      facts.actionFacts = { ok: false, code: 'FIELD_NOT_ALLOWED', reason: 'A correction must be a reversing or adjusting entry' };
    }
    if (req.facts?.inPlace === true) {
      facts.actionFacts = { ok: false, code: 'FIELD_NOT_ALLOWED', reason: 'A correction never edits an entry in place' };
    }
  }

  return evaluateAction(declaration, req, facts);
}

/**
 * Re-check the same request inside the write transaction (spec "The rule"). The membership,
 * suspension and credential facts are read again through the transaction, never from a snapshot.
 */
export async function recheckInTransaction(decision: Decision, tx: Transaction): Promise<void> {
  if (!decision.allow) throw new AuthzRefusal(decision);
  const trace = decisionTraces.get(decision);
  if (!trace) throw new Error('recheckInTransaction requires a decision returned by decide()');
  const next = await decide(trace.req, {
    ...trace.ctx,
    tx,
    record: false,
    visited: undefined,
  });
  if (!next.allow) throw new AuthzRefusal(next);
}

export function decisionActionOf(decision: Decision): ActionId {
  return decision.action;
}
