import { createHash, randomUUID } from 'node:crypto';
import { withCommandOrigin, isRecordedAlone } from './entryOriginContext';
import { errorMessage, requestUser } from '../auth/requestUser';
import { Request, Response } from 'express';
import type { Firestore, Transaction as CommandTransaction } from '../db/firestore';
import { getDb, isWorkspaceMemberData } from '../db/firestore';
import { apiKeyWorkspaceMatches, carriesPlatformAdminClaim, isApiKeyIdentity, withoutRevokedDirectoryAdmin } from '../../areas/platform/server/platformAdminDirectory';
import { hasFreshPlatformAdminOverride } from '../services/adminStepUpService';
import { commandStageId } from '../db/pg/commandStage';
import { roleInWorkspace } from '../middleware/requireLedgerWriter';
import { requirePlanCapacity } from '../middleware/planCapacity';
import { PENDING_DELETION_ALLOWED, worksInMovedBooks } from './movedBooks';
import { commandWorlds, lockMessage, MOVED_BOOKS, postingLock, WORLDS_UNKNOWN, type PostingWorlds } from '../../lib/periodLock';
import { writeServerAuditLog } from '../services/auditLogService';
import { deriveCommandDomainEvents } from '../events/domainEvents';
import { evictReportCaches, recordDomainEventEffectIntents } from '../events/internalSubscribers';
import { publishCommandOutbox } from '../events/outboxDispatcher';
import { extensionRegistry } from '../../extensions/loader';
import { ensureExtensionPostingBridge } from '../extensions/postingBridge';
import type { AnyCommandDefinition, CommandAuditResult, CommandContext as RegisteredContext, CommandDefinition, CommandExecutionOutcome, CommandInvocation, CommandPreviewOutcome, CommandRole } from '../commands/types';
import {
  requestPayloadHash,
  executeIdempotent,
  extractCanonicalOperationId,
  deriveScopedOperationKey,
  assertSameRequest,
  implicitKeyExpired,
  replayStoredIdempotencyChain,
  IMPLICIT_REPLAY_WINDOW_MS,
} from './idempotency';
import { logSafeDetail } from './logSafe';
import { responseRequestId } from '../http/serverKit';
import { pendingEntries, QuotaPolicyUnavailable, withMonthlyQuota } from '../quotaMeter';
import { ZodError, type ZodType } from 'zod';
import { checkCommandAuthz, type ShadowDecisionRow } from '../../areas/platform/server/authz/commandAuthz';
import { authzMode } from '../../areas/platform/server/authz/modes';

/**
 * Legacy routes can assemble command input from both the request body and URL parameters. Hash the
 * validated input so reusing an operation ID for another path target is rejected instead of replayed.
 */
export function withLegacyInputIdempotencyHash<Schema extends ZodType, Result, Prepared, Audit extends CommandAuditResult>(
  definition: CommandDefinition<Schema, Result, Prepared, Audit>,
): CommandDefinition<Schema, Result, Prepared, Audit> {
  const customHash = definition.idempotencyHash;
  return {
    ...definition,
    idempotencyHash(ctx, input, prepared, req) {
      const commandSpecificHash = customHash?.(ctx, input, prepared, req);
      return commandSpecificHash === undefined
        ? requestPayloadHash(input)
        : requestPayloadHash({ input, commandSpecificHash });
    },
  };
}

/** The response's request id on a JSON body that does not carry one yet (K3: one reader, serverKit's). */
export function withResponseRequestId<T>(res: Response, body: T): T {
  if (!isRecord(body) || typeof body.requestId === 'string') return body;
  const requestId = responseRequestId(res);
  return requestId ? ({ ...body, requestId } as T) : body;
}

export interface CommandRunnerDependencies {
  getDb?(): Firestore;
  auditWriter?: typeof writeServerAuditLog;
  outboxWriter?: typeof publishCommandOutbox | false;
  checkCapacity?(req: Request, workspaceId: string, resource: Parameters<typeof requirePlanCapacity>[0], db: Firestore, input: unknown): Promise<void>;
  /** Test seam for the phase 1 shadow check (for example a decide() that throws). */
  authzCheck?: typeof checkCommandAuthz;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function valueAtPath(value: unknown, path: string): unknown {
  let current = value;
  for (const part of path.split('.')) {
    if (!isRecord(current)) return undefined;
    current = current[part];
  }
  return current;
}

/** #941: a sign-in time (seconds) no older than `windowSec`; a missing time is never recent. */
export function signedInWithin(authTime: number | undefined, windowSec: number, nowMs = Date.now()): boolean {
  return typeof authTime === 'number' && authTime > 0 && nowMs / 1000 - authTime <= windowSec;
}

export class CommandRefusal extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly details?: unknown) {
    super(message);
    this.name = 'CommandRefusal';
  }
}

/** Exported for the sandbox: accepting a plan-metered step checks capacity again, against the live books. */
export async function enforcePlanCapacity(
  req: Request,
  workspaceId: string,
  resource: Parameters<typeof requirePlanCapacity>[0],
  db: Firestore,
  input: unknown,
): Promise<void> {
  const capacityReq = Object.create(req) as Request;
  capacityReq.params = { ...req.params, workspaceId };
  capacityReq.body = { ...(isRecord(req.body) ? req.body : {}), ...(isRecord(input) ? input : {}), workspaceId };
  let completed = false;
  let refusal: { status: number; body: unknown } | undefined;
  await new Promise<void>((resolve, reject) => {
    const response = {
      status(code: number) {
        refusal = { status: code, body: undefined };
        return this;
      },
      json(body: unknown) {
        if (refusal) refusal.body = body;
        completed = true;
        resolve();
        return this;
      },
    } as unknown as Response;
    void requirePlanCapacity(resource, db)(capacityReq, response, error => {
      if (error) reject(error);
      else {
        completed = true;
        resolve();
      }
    });
  });
  if (!completed) return;
  if (refusal) {
    const body = isRecord(refusal.body) ? refusal.body : {};
    throw new CommandRefusal(String(body.message || body.error || 'Plan capacity check refused this command'), refusal.status, typeof body.code === 'string' ? body.code : 'PLAN_CAPACITY_EXCEEDED', body);
  }
}

function defaultResponse(outcome: CommandExecutionOutcome): { status: number; body: unknown } {
  if (outcome.ok) {
    return { status: outcome.status, body: { status: 'success', command: outcome.command, data: outcome.data, replayed: outcome.replayed } };
  }
  return {
    status: outcome.status,
    body: {
      status: 'error',
      command: outcome.command,
      message: outcome.message,
      ...(outcome.code ? { code: outcome.code } : {}),
      ...(outcome.details !== undefined ? { details: outcome.details } : {}),
    },
  };
}

export function errorOutcome(error: unknown, command: string): CommandExecutionOutcome {
  // D5BW1: a metered save refused because its workspace policy could not be read keeps its own answer (503,
  // QUOTA_POLICY_UNAVAILABLE) instead of being reported as an unexplained internal failure.
  if (error instanceof QuotaPolicyUnavailable) {
    return { ok: false, status: error.status, command, message: error.message, code: error.code, error };
  }
  if (error instanceof ZodError) {
    return { ok: false, status: 400, command, message: 'Invalid command input', code: 'INVALID_INPUT', details: error.issues, error };
  }
  // AUP-25: a closed period reaches the runner as a plain "Period Locked" error (assertPostingOpen, the
  // transaction validator) from many services; it is a refusal the person can act on, never a 500
  const periodLocked = (error as { reason?: unknown } | null)?.reason === 'PERIOD_LOCKED' || /^Period Locked\b/i.test(errorMessage(error));
  const status = Number((error as { status?: unknown } | null)?.status) || (periodLocked ? 409 : 500);
  const body = (error as { body?: unknown } | null)?.body;
  const code = typeof (error as { code?: unknown } | null)?.code === 'string'
    ? String((error as { code: string }).code)
    : periodLocked ? 'PERIOD_LOCKED' : status === 409 ? 'CONFLICT' : status === 403 ? 'FORBIDDEN' : (error as { reason?: unknown } | null)?.reason === 'INVALID_INPUT' ? 'INVALID_INPUT' : undefined;
  const message = status >= 500 ? 'An internal server error occurred.' : errorMessage(error);
  return {
    ok: false,
    status,
    command,
    message,
    ...(code ? { code } : {}),
    ...((error as { details?: unknown } | null)?.details !== undefined ? { details: (error as { details?: unknown }).details } : {}),
    ...(body !== undefined ? { details: body } : {}),
    error,
  };
}

function previewErrorOutcome(error: unknown, command: string): Exclude<CommandPreviewOutcome, { ok: true }> {
  const outcome = errorOutcome(error, command);
  return outcome.ok
    ? { ok: false, status: 500, command, message: 'Command preview failed', code: 'PREVIEW_FAILED' }
    : outcome;
}

/**
 * Commands a workspace scheduled for deletion still accepts: cancelling the deletion, and retention
 * (a legal hold or a longer grace period), which must stay possible until the purge runs.
 */
export function assertWorkspaceActiveForCommand(workspace: Record<string, unknown>, commandName: string): void {
  ensureExtensionPostingBridge();
  // Finishing usage accounting is not a write to the books. The legacy meter also accepts a
  // completed sample after the workspace has been frozen or scheduled for deletion.
  if (commandName === 'billing.recordcompute') return;
  if (workspace.concurrentUserLimit === 0) {
    throw new CommandRefusal('Forbidden: This workspace is administratively suspended/frozen by Systems Administration.', 403, 'WORKSPACE_FROZEN');
  }
  if (workspace.status === 'pending_deletion' && !PENDING_DELETION_ALLOWED.has(commandName)) {
    throw new CommandRefusal('This workspace is scheduled for deletion and cannot accept changes. Restore it first.', 409, 'WORKSPACE_PENDING_DELETION');
  }
  if (workspace.movedTo && !worksInMovedBooks(commandName)) throw new CommandRefusal(MOVED_BOOKS, 409, 'BOOKS_MOVED');
  const owningExtension = extensionRegistry.ownerOfCommand(commandName);
  if (owningExtension && !extensionRegistry.isEnabledForWorkspace(workspace, owningExtension.id)) {
    throw new CommandRefusal(
      `${owningExtension.meta.label.en} is turned off for this workspace. Enable it in Settings → Modules.`,
      409,
      'EXTENSION_DISABLED',
    );
  }
}

/** The idempotency and audit scope of a person-scoped command (no workspace gates it). */
export function personCommandScope(uid: string): string {
  return `person:${uid}`;
}

/** Best-effort observation rows: a separate transaction, never the command's, and never changes a refusal. */
async function recordShadowObservation(db: ReturnType<typeof getDb>, rows: ShadowDecisionRow[]): Promise<void> {
  if (rows.length === 0) return;
  try {
    await db.runTransaction(async tx => {
      for (const row of rows) tx.set(db.collection('authzDecisions').doc(), { ...row });
    });
  } catch {
    // Best-effort shadow decision log: a failed observation write never changes the command outcome.
  }
}

type CommandAccessRefusal = Extract<CommandExecutionOutcome, { ok: false }>;

interface CommandAccess {
  user: NonNullable<ReturnType<typeof requestUser>>;
  personScope: boolean;
  workspaceId: string;
  db: ReturnType<typeof getDb>;
  workspace: Record<string, unknown>;
  role: CommandRole;
  shadowRows: ShadowDecisionRow[];
}

/**
 * The gates every command call passes before its own input is read: a signed-in person, a workspace
 * the caller may see (and, for a person-scoped command, their own scope), a role the command allows,
 * and — when the caller asks — a workspace that is still open for changes. Execution and preview ask
 * the same questions here, so a preview can never answer for a command the runner would refuse.
 */
async function commandAccess(
  req: Request,
  invocation: CommandInvocation,
  dependencies: CommandRunnerDependencies,
  options: { assertActive: boolean },
): Promise<CommandAccess | { refusal: CommandAccessRefusal } | { refused: unknown }> {
  const command = invocation.definition;
  let user = requestUser(req);
  if (!user?.uid) return { refusal: { ok: false, status: 401, command: command.name, message: 'Sign in required', code: 'UNAUTHENTICATED' } };
  const personScope = command.scope === 'person';
  const workspaceId = personScope
    ? personCommandScope(user.uid)
    : (typeof invocation.workspaceId === 'string' ? invocation.workspaceId.trim() : '');
  if (!workspaceId) return { refusal: { ok: false, status: 400, command: command.name, message: 'Workspace ID is required', code: 'WORKSPACE_REQUIRED' } };
  if (!personScope && user.developerWorkspaceId && user.developerWorkspaceId !== workspaceId) {
    return { refusal: { ok: false, status: 403, command: command.name, message: `Forbidden: API key is scoped strictly to workspace ${user.developerWorkspaceId}`, code: 'WORKSPACE_SCOPE' } };
  }
  if (command.denyWorkspaceApiKey && isApiKeyIdentity(user)) {
    return { refusal: { ok: false, status: 403, command: command.name, message: 'Forbidden: Workspace-scoped API keys cannot create workspaces', code: 'WORKSPACE_SCOPE' } };
  }
  // A command that mints or revokes access is a person's to run: an API key holding a broad scope
  // must not be able to grant itself another key, or a wider one, by calling the command router.
  if ((command.peopleOnly || (personScope && !command.apiKeyAllowed)) && isApiKeyIdentity(user)) {
    return { refusal: { ok: false, status: 403, command: command.name, message: 'Forbidden: this command is for a signed-in person, not an API key', code: 'PERSON_ONLY' } };
  }
  // An incomplete key identity has no safe workspace to infer. Keep the person-only refusal above
  // intact, but never let a marker-only key act as a member of an arbitrary workspace.
  if (!personScope && !apiKeyWorkspaceMatches(user, workspaceId)) {
    return { refusal: { ok: false, status: 403, command: command.name, message: 'Forbidden: API key is not scoped to this workspace', code: 'WORKSPACE_SCOPE' } };
  }

  const db = (dependencies.getDb || getDb)();
  if (db.sandboxId) return { refused: new CommandRefusal('This command entry point requires the live database', 409, 'LIVE_DB_REQUIRED') };
  const shadowRows: ShadowDecisionRow[] = [];
  // Re-read a verified directory grant before even an idempotent replay or preview can use it.
  user = await withoutRevokedDirectoryAdmin(db, user);
  let workspace: Record<string, unknown> = {};
  let role: CommandRole = 'owner';
  if (!personScope) {
    try {
      const snapshot = await db.collection('workspaces').doc(workspaceId).get();
      if (!snapshot.exists) throw new CommandRefusal('Workspace not found', 404, 'WORKSPACE_NOT_FOUND');
      const data = snapshot.data() || {};
      const platformAdminOverride = command.allowPlatformAdmin === true && hasFreshPlatformAdminOverride(user) && !user.developerWorkspaceId;
      if (!isWorkspaceMemberData(data, user, workspaceId) && !platformAdminOverride) {
        // Keep the established role refusal for a stale admin claim carried by a key; either way
        // the caller is denied and no admin override can make this membership check pass.
        const adminClaim = carriesPlatformAdminClaim(user) || (isApiKeyIdentity(user) && (user as { admin?: unknown }).admin === true);
        throw new CommandRefusal('Not a member of this workspace', 403, adminClaim ? 'ROLE_REQUIRED' : 'NOT_A_MEMBER');
      }
      const workspaceRole = roleInWorkspace(data, user.uid) as CommandRole;
      if (!command.roles.includes(workspaceRole) && !platformAdminOverride) {
        throw new CommandRefusal(`Forbidden: command ${command.name} requires one of [${command.roles.join(', ')}]`, 403, 'ROLE_REQUIRED');
      }
      if (options.assertActive) assertWorkspaceActiveForCommand(data, command.name);
      role = workspaceRole;
      workspace = data;
    } catch (error) {
      // Shadow decision log: when the old guard refuses, still ask the new decision once so an
      // "old refuses, new allows" disagreement is written with both answers.
      if (error instanceof CommandRefusal && authzMode('commands') !== 'enforce') {
        try {
          const observed = await (dependencies.authzCheck ?? checkCommandAuthz)(command, user, {
            db,
            workspaceId: personScope ? null : workspaceId,
            role,
            input: invocation.input,
            now: Date.now(),
            oldRefusal: { allowed: false, code: error.code ?? 'REFUSED' },
          });
          await recordShadowObservation(db, observed.shadowRows);
        } catch {
          // Best-effort shadow observation: the old guard refusal stands.
        }
      }
      return { refused: error };
    }
  }
  try {
    const authz = await (dependencies.authzCheck ?? checkCommandAuthz)(command, user, {
      db,
      workspaceId: personScope ? null : workspaceId,
      role,
      input: invocation.input,
      now: Date.now(),
    });
    shadowRows.push(...authz.shadowRows);
  } catch (error) {
    return { refused: error };
  }
  return { user, personScope, workspaceId, db, workspace, role, shadowRows };
}

const OPERATION_ID_SHAPE = /^[A-Za-z0-9_.:-]{1,128}$/;

/**
 * #824: an id the server derives from the input (a contract id and period, a lease name) is the caller's own
 * text, so it can hold spaces, slashes or accents. One that already has the safe shape is used as it is (it
 * then matches the record the old route wrote); any other is replaced by a stable hash of itself, so the
 * repeated call still finds the same record instead of being refused or naming an unsafe record id.
 */
function safeDerivedOperationId(derived: string | undefined): string | undefined {
  if (!derived) return undefined;
  if (OPERATION_ID_SHAPE.test(derived)) return derived;
  return `derived_${createHash('sha256').update(derived, 'utf8').digest('hex').slice(0, 48)}`;
}

/** Shared commit policy for a direct command and for each explicitly accepted draft step. */
export function assertCommandCommitAccess(command: AnyCommandDefinition, workspace: Record<string, unknown> | undefined,
  user: RegisteredContext['user'], workspaceId: string, date?: string, worlds: PostingWorlds = WORLDS_UNKNOWN): CommandRole {
  const platformAdminOverride = command.allowPlatformAdmin === true && hasFreshPlatformAdminOverride(user) && !user.developerWorkspaceId;
  if (!workspace || (!isWorkspaceMemberData(workspace, user, workspaceId) && !platformAdminOverride)) {
    throw new CommandRefusal('Workspace membership changed before the command committed', 403, 'NOT_A_MEMBER');
  }
  const role = workspace ? roleInWorkspace(workspace, user.uid) as CommandRole : 'viewer';
  if (!command.roles.includes(role) && !platformAdminOverride) {
    throw new CommandRefusal('Your workspace role changed before the command committed', 403, 'ROLE_REQUIRED');
  }
  assertWorkspaceActiveForCommand(workspace, command.name);
  const lock = date && postingLock(date, workspace, user.uid, worlds);
  if (lock) throw new CommandRefusal(lockMessage(date, lock), 400, 'PERIOD_LOCKED', { lockDate: lock.through });
  return role;
}

export function resolveCommandDate(command: AnyCommandDefinition, ctx: Omit<RegisteredContext, 'prepared' | 'afterCommit'>, input: unknown) {
  const date = command.dated ? valueAtPath(input, command.dated) : undefined;
  return (typeof date === 'string' ? date : undefined) || command.resolveDate?.(ctx, input);
}

export function parseCommandInput(command: AnyCommandDefinition, proposed: unknown, workspaceId: string): unknown {
  const input = command.input.parse(proposed);
  if (isRecord(input) && typeof input.workspaceId === 'string' && input.workspaceId !== workspaceId) {
    throw new CommandRefusal('Input workspaceId must match the command workspace', 400, 'WORKSPACE_MISMATCH');
  }
  return input;
}

export type CommandAfterCommit = Parameters<RegisteredContext['afterCommit']>[0];

export async function handlePreparedCommand(command: AnyCommandDefinition, ctx: RegisteredContext, tx: CommandTransaction,
  input: unknown, auditWriter: typeof writeServerAuditLog | false = writeServerAuditLog,
  outboxWriter: typeof publishCommandOutbox | false = publishCommandOutbox,
  allocateEventId?: (index: number) => string) {
  const result = await withCommandOrigin(ctx.user, command.name, () => command.handler(ctx, tx, input));
  const audit = command.audit(input, result);
  const summaries = Array.isArray(audit) ? audit : audit ? [audit] : [];
  if (auditWriter) {
    const breakGlass = ctx.user.platformAdminDirectoryChecked === true
      && carriesPlatformAdminClaim(ctx.user)
      && !ctx.workspaceId.startsWith('person:')
      && (!isWorkspaceMemberData(ctx.workspace, ctx.user, ctx.workspaceId) || !command.roles.includes(ctx.role));
    for (const summary of summaries) {
      await auditWriter({
        workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email,
        action: summary.action, entityType: summary.entityType, entityId: summary.entityId,
        details: {
          description: summary.description,
          ...(breakGlass ? { platformAdminBreakGlass: true } : {}),
          ...(summary.details || {}),
        },
      }, { db: ctx.db, tx });
    }
  }
  const effectiveAllocator = allocateEventId
    ?? ((ctx.db.sandboxId || !outboxWriter) ? (index: number) => `sandbox_evt_${index}` : undefined);
  const envelopes = deriveCommandDomainEvents(
    command,
    { ...(effectiveAllocator ? { ...ctx, allocateEventId: effectiveAllocator } : ctx), ...(isRecordedAlone() ? { recordedAlone: true } : {}) },
    input,
    result,
    summaries,
  );
  recordDomainEventEffectIntents(ctx.db, ctx.workspace, envelopes, input, result);
  if (outboxWriter && !ctx.db.sandboxId && envelopes.length > 0) {
    outboxWriter(ctx, tx, envelopes);
  }
  // The sandbox uses the first summary to label a step; every summary goes to the live audit chain.
  return { result, summary: summaries[0] ?? null };
}

/** The runner behind both the command router and the legacy wrappers (exported so a test can hold each to its gate). */
export async function runRegisteredCommand(
  req: Request,
  invocation: CommandInvocation,
  dependencies: CommandRunnerDependencies = {},
): Promise<CommandExecutionOutcome> {
  const command = invocation.definition;
  const access = await commandAccess(req, invocation, dependencies, { assertActive: true });
  if ('refusal' in access) return access.refusal;
  if ('refused' in access) return errorOutcome(access.refused, command.name);
  const { user, personScope, workspaceId, db, role, workspace, shadowRows } = access;
  const pendingShadowRows: ShadowDecisionRow[] = [...shadowRows];

  if (command.risk === 'high' && (user.developerWorkspaceId || user.aal !== 'aal2')) {
    return { ok: false, status: 403, command: command.name, message: 'High-risk commands require a person signed in with two-step verification; API keys cannot confirm this step.', code: 'TWO_STEP_REQUIRED' };
  }
  if (command.recentSignInSec && !signedInWithin(user.auth_time, command.recentSignInSec)) {
    return { ok: false, status: 403, command: command.name, message: 'For your security, sign out and sign in again, then try this once more.', code: 'RECENT_SIGN_IN_REQUIRED' };
  }

  let input: unknown;
  try { input = parseCommandInput(command, invocation.input, workspaceId); }
  catch (error) { return errorOutcome(error, command.name); }
  const explicitOperationId = invocation.legacyRoute && invocation.legacyOperationId === 'ignore'
    ? undefined : extractCanonicalOperationId(req);
  if (explicitOperationId && !OPERATION_ID_SHAPE.test(explicitOperationId)) {
    return { ok: false, status: 400, command: command.name, message: 'Invalid operation ID', code: 'INVALID_OPERATION_ID' };
  }
  const derivedOperationId = explicitOperationId ? undefined : safeDerivedOperationId(command.defaultOperationId?.(input));
  // ID-01: when neither an explicit nor a command-derived id exists, an implicit content-derived
  // id is attached below, once the record's payload hash is known.
  let operationId = explicitOperationId || derivedOperationId;
  // #824: a derived id stands for the thing posted (a contract's period, a lease), not for one person's request,
  // so its record carries no actor, as the old route's did: a teammate repeating the same contract and period
  // gets the replay rather than an "already used by another user" refusal. An implicit id (ID-01) is bound to
  // the request content, so its record does carry the actor: a different user repeating the same content is
  // refused, never replayed.
  const idempotencyActor = derivedOperationId ? '' : user.uid;

  const operationType = command.operationType || command.name;
  const initialContext = {
    actor: user.uid,
    email: user.email,
    workspaceId,
    role,
    user,
    db,
    workspace,
    ...(operationId ? { operationId } : {}),
  };
  try { await command.authorizeInput?.(initialContext, input); }
  catch (error) { return errorOutcome(error, command.name); }
  let date: string | undefined;
  try {
    date = resolveCommandDate(command, initialContext, input);
  } catch (error) {
    return errorOutcome(error, command.name);
  }
  // ID-01: a money-creating command that opts in (command.implicitIdempotency) gives a request
  // with neither an explicit nor a command-derived id an implicit, content-derived one, so a
  // headerless retry of the same content replays the stored result instead of executing the
  // money movement again. The key is derived from the very hash the record stores (the command's
  // own idempotency hash when it has one), so a retry always finds its record regardless of how
  // the command fingerprints its input. Commands that do not opt in keep the old behavior: no
  // key, no replay lookup, one execution per request.
  let payloadHash: string | undefined;
  // ID-01: implicit keys expire after the retry window so later identical content is a new event.
  let implicitKey = false;
  const implicitOptIn = command.implicitIdempotency === true || command.implicitIdempotencyFor?.(input) === true;
  if (operationId || implicitOptIn) {
    try {
      const hashContext = { ...initialContext, ...(date ? { effectiveDate: date } : {}) };
      payloadHash = command.idempotencyHash?.(hashContext, input, undefined, req) ?? requestPayloadHash(req.body);
      if (!operationId && implicitOptIn) {
        implicitKey = true;
        operationId = `implicit_${payloadHash}`;
        // #1151 (Codex): the services keep their own operation log by this id and replay it with no age limit, so
        // the same content after the window (a second identical installment) silently applied nothing. The
        // executor's record already replays a retry inside the window and serializes concurrent copies, so the
        // service gets an id of its own for this one execution.
        initialContext.operationId = `${operationId}_${Date.now().toString(36)}`;
      }
    } catch (error) {
      return errorOutcome(error, command.name);
    }
  }
  let replayContext = initialContext;
  // A replay can decline and then execute a new write in the same transaction. Both decisions
  // must use the same authority snapshot; a transaction retry gets a fresh transaction object and
  // therefore a fresh directory read.
  const authorityByTransaction = new WeakMap<CommandTransaction, typeof user>();
  const currentAuthority = async (tx?: CommandTransaction) => {
    if (!tx) return withoutRevokedDirectoryAdmin(db, user);
    const cached = authorityByTransaction.get(tx);
    if (cached) return cached;
    const current = await withoutRevokedDirectoryAdmin(db, user, tx);
    authorityByTransaction.set(tx, current);
    return current;
  };
  const reauthorizeReplay = async (tx?: CommandTransaction) => {
    // Replay is not a new write: do not reapply capacity or period-lock gates. Refresh the
    // directory identity and repeat only the command's read-only input/target authorization.
    const currentUser = await currentAuthority(tx);
    let currentWorkspace = initialContext.workspace;
    let currentRole = initialContext.role;
    if (!personScope) {
      const latest = tx
        ? await tx.get(db.collection('workspaces').doc(workspaceId))
        : await db.collection('workspaces').doc(workspaceId).get();
      currentWorkspace = latest.data() || {};
      const platformAdminOverride = command.allowPlatformAdmin === true && hasFreshPlatformAdminOverride(currentUser) && !currentUser.developerWorkspaceId;
      if (!isWorkspaceMemberData(currentWorkspace, currentUser, workspaceId) && !platformAdminOverride) {
        throw new CommandRefusal('Workspace membership changed before the command replayed', 403, 'NOT_A_MEMBER');
      }
      currentRole = roleInWorkspace(currentWorkspace, currentUser.uid) as CommandRole;
      if (!command.roles.includes(currentRole) && !platformAdminOverride) {
        throw new CommandRefusal('Your workspace role changed before the command replayed', 403, 'ROLE_REQUIRED');
      }
    }
    replayContext = { ...initialContext, user: currentUser, workspace: currentWorkspace, role: currentRole, ...(tx ? { transaction: tx } : {}) };
    await command.authorizeInput?.(replayContext, input);
    return replayContext;
  };
  if (operationId) {
    try {
      const scopedKey = deriveScopedOperationKey(workspaceId, operationType, operationId);
      const previous = await db.collection('idempotencyKeys').doc(scopedKey).get();
      const record = previous.data();
      if (record?.status === 'success' && !implicitKeyExpired(record, implicitKey ? IMPLICIT_REPLAY_WINDOW_MS : undefined)) {
        if (!command.idempotencyReplay) {
          assertSameRequest(record, idempotencyActor, payloadHash);
          await reauthorizeReplay();
          return { ok: true, status: 200, command: command.name, data: record.result, replayed: true };
        }
        // The chain transaction reauthorizes before every replay decision. Doing it here as well
        // would add a directory read and a target read without making the decision safer.
        const replay = await replayStoredIdempotencyChain(db, scopedKey, idempotencyActor, payloadHash, implicitKey ? IMPLICIT_REPLAY_WINDOW_MS : undefined,
          async (tx, result) => {
            await reauthorizeReplay(tx);
            return command.idempotencyReplay!(replayContext, tx, input, result);
          },
          (key, result) => command.idempotencyReplacementKey?.(key, input, result));
        if (replay !== undefined) return { ok: true, status: 200, command: command.name, data: replay, replayed: true };
      }
    } catch (error) {
      return errorOutcome(error, command.name);
    }
  }
  const baseContext = { ...initialContext, ...(date ? { effectiveDate: date } : {}) };
  if (date) {
    const lock = postingLock(date, workspace, user.uid, commandWorlds(command, input, workspace));
    if (lock) return { ok: false, status: 400, command: command.name, message: lockMessage(date, lock), code: 'PERIOD_LOCKED', details: { lockDate: lock.through } };
  }
  if (command.capacity) {
    try {
      await (dependencies.checkCapacity || enforcePlanCapacity)(req, workspaceId, command.capacity, db, input);
    } catch (error) {
      return errorOutcome(error, command.name);
    }
  }
  const afterCommitCallbacks: CommandAfterCommit[] = [];
  let prepared: unknown;
  if (command.prepare) {
    try {
      prepared = await command.prepare(baseContext, input);
    } catch (error) {
      return errorOutcome(error, command.name);
    }
  }
  const context = {
    ...baseContext,
    prepared,
    afterCommit(callback: CommandAfterCommit) { afterCommitCallbacks.push(callback); },
  };
  const executionEventIds: string[] = [];
  const allocateEventId = (index: number) => {
    executionEventIds[index] ??= commandStageId(db, 'outboxEvents', () => `evt_${randomUUID().replace(/-/g, '')}`);
    return executionEventIds[index];
  };
  let didRunHandler = false;

  const handlerInTransaction = async (tx: CommandTransaction) => {
    // Idempotency may invoke this callback more than once on a serializable retry. Only side effects
    // registered by the final successful attempt are run after commit.
    afterCommitCallbacks.length = 0;
    didRunHandler = false;
    // Refresh even a person-scoped context: support replies and other person commands can
    // independently require the platform-admin author role.
    const committedUser = await currentAuthority(tx);
    context.user = committedUser;
    if (!personScope) {
      const latest = await tx.get(db.collection('workspaces').doc(workspaceId));
      const latestWorkspace = latest.data();
      // The workspace can change after authentication; a verified platform grant must still exist at commit.
      context.role = assertCommandCommitAccess(command, latestWorkspace, committedUser, workspaceId, date, commandWorlds(command, input, latestWorkspace as never));
      // The permission redesign repeats the same decision inside the write transaction, with the
      // workspace and identity read again through it. In enforce mode it uses the transaction;
      // in shadow mode the pre-transaction decision already recorded disagreements, and reading
      // through the pool while the transaction holds its connection exhausts the pool.
      if (authzMode('commands') === 'enforce') {
        const txAuthz = await (dependencies.authzCheck ?? checkCommandAuthz)(command, committedUser, {
          db, tx, workspaceId, role: context.role, input, now: Date.now(),
        });
        pendingShadowRows.push(...txAuthz.shadowRows);
      }
      context.workspace = latestWorkspace || {};
    }
    if (command.authorizeInput) {
      // The admission hook is also the command's input/target authorization. Repeat it for every
      // command with the refreshed identity and latest workspace before any write; a revoked
      // override or a changed target may no longer satisfy it.
      await command.authorizeInput({ ...context, user: committedUser, transaction: tx }, input);
    }
    const run = async () => {
      const { result } = await handlePreparedCommand(
        command,
        context,
        tx,
        input,
        dependencies.auditWriter,
        dependencies.outboxWriter,
        allocateEventId,
      );
      return result;
    };
    // QT1 (#1337): the transaction quota's slot is taken in the same serialized transaction as the save, so
    // two requests holding the last slot cannot both pass; a refusal here writes nothing. The admission check
    // before the transaction stays as the friendly early refusal; this is the one that holds.
    const result = command.capacity === 'transactions'
      ? await withMonthlyQuota(tx as never, db, workspaceId, context.workspace, pendingEntries(input), run)
      : await run();
    // Shadow rows are written in the command transaction, only for a command that actually runs,
    // so a refused or rolled-back command leaves no rows and never writes outside a transaction.
    const seen = new Set<string>();
    for (const row of pendingShadowRows) {
      const key = [row.action, row.oldAnswer, row.oldCode ?? '', row.newAnswer, row.code ?? ''].join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        tx.set(db.collection('authzDecisions').doc(), { ...row });
      } catch {
        // Best-effort shadow decision log: a failed write never changes the command outcome.
      }
    }
    didRunHandler = true;
    return result;
  };

  try {
    let result: unknown;
    if (operationId) {
      const scopedKey = deriveScopedOperationKey(workspaceId, operationType, operationId);
      result = await executeIdempotent(scopedKey, {
        actor: idempotencyActor,
        workspaceId,
        operationType,
        payloadHash,
        db,
        // an implicit key never had a pre-upgrade legacy record, and one would replay with no age limit
        ...(command.legacyKey && !implicitKey ? { legacyKey: command.legacyKey(workspaceId, operationId) } : {}),
        ...(implicitKey ? { replayWindowMs: IMPLICIT_REPLAY_WINDOW_MS } : {}), maxAttempts: command.maxAttempts, mayTakeTurn: true,
        shouldReplay: async (tx, storedResult) => {
          await reauthorizeReplay(tx);
          return command.idempotencyReplay
            ? command.idempotencyReplay(replayContext, tx, input, storedResult)
            : true;
        },
        ...(command.idempotencyReplacementKey ? { replacementKey: (scopedKey, storedResult) => command.idempotencyReplacementKey!(scopedKey, input, storedResult) } : {}),
      }, handlerInTransaction, () => {
        afterCommitCallbacks.length = 0;
        didRunHandler = false;
      });
    } else {
      result = await db.runTransaction(handlerInTransaction, { maxAttempts: command.maxAttempts, mayTakeTurn: true });
    }
    if (didRunHandler) {
      const fields = await runCommandAfterCommit(db.sandboxId ? afterCommitCallbacks : [() => evictReportCaches(workspaceId), ...afterCommitCallbacks]);
      if (Object.keys(fields).length > 0 && isRecord(result)) result = { ...result, ...fields };
    }
    return { ok: true, status: 200, command: command.name, data: result, replayed: Boolean(operationId && !didRunHandler) };
  } catch (error) {
    return errorOutcome(error, command.name);
  }
}

/** Do not call until the owning transaction has committed. */
export async function runCommandAfterCommit(callbacks: readonly CommandAfterCommit[]): Promise<Record<string, unknown>> {
  const responseFields: Record<string, unknown> = {};
  for (const callback of callbacks) {
    try {
      const fields = await callback();
      if (isRecord(fields)) Object.assign(responseFields, fields);
    } catch (error) {
      console.error('[CommandExecutor] Post-commit callback failed:', logSafeDetail(error));
    }
  }
  return responseFields;
}

/** Run the definition's preview hook after the same authentication and authorization gates as execution. */
export async function previewCommand(
  req: Request,
  invocation: CommandInvocation,
  dependencies: CommandRunnerDependencies = {},
): Promise<CommandPreviewOutcome> {
  const command = invocation.definition;
  const access = await commandAccess(req, invocation, dependencies, { assertActive: false });
  if ('refusal' in access) return access.refusal;
  if ('refused' in access) return previewErrorOutcome(access.refused, command.name);
  const { user, workspaceId, db, role, workspace } = access;

  if (command.risk === 'high' && (user.developerWorkspaceId || user.aal !== 'aal2')) {
    return { ok: false, status: 403, command: command.name, message: 'High-risk commands require a person signed in with two-step verification; API keys cannot confirm this step.', code: 'TWO_STEP_REQUIRED' };
  }

  const parsed = command.input.safeParse(invocation.input);
  if (!parsed.success) return previewErrorOutcome(parsed.error, command.name);
  if (isRecord(parsed.data) && typeof parsed.data.workspaceId === 'string' && parsed.data.workspaceId !== workspaceId) {
    return { ok: false, status: 400, command: command.name, message: 'Input workspaceId must match the command workspace', code: 'WORKSPACE_MISMATCH' };
  }
  const input = parsed.data;
  const initialContext = {
    actor: user.uid,
    email: user.email,
    workspaceId,
    role,
    user,
    db,
    workspace,
  };
  try { await command.authorizeInput?.(initialContext, input); }
  catch (error) { return previewErrorOutcome(error, command.name); }
  const datedValue = command.dated ? valueAtPath(input, command.dated) : undefined;
  let date: string | undefined;
  try {
    date = (typeof datedValue === 'string' ? datedValue : undefined) || command.resolveDate?.(initialContext, input);
  } catch (error) {
    return previewErrorOutcome(error, command.name);
  }
  const context = { ...initialContext, ...(date ? { effectiveDate: date } : {}) };
  if (date) {
    const lock = postingLock(date, workspace, user.uid, commandWorlds(command, input, workspace));
    if (lock) return previewErrorOutcome(new CommandRefusal(lockMessage(date, lock), 400, 'PERIOD_LOCKED', { lockDate: lock.through }), command.name);
  }
  if (command.capacity) {
    try {
      await (dependencies.checkCapacity || enforcePlanCapacity)(req, workspaceId, command.capacity, db, input);
    } catch (error) {
      return previewErrorOutcome(error, command.name);
    }
  }
  try {
    return { ok: true, status: 200, command: command.name, preview: await command.preview(context, input) };
  } catch (error) {
    return previewErrorOutcome(error, command.name);
  }
}

export async function executeCommand(req: Request, res: Response, invocation: CommandInvocation, dependencies?: CommandRunnerDependencies): Promise<CommandExecutionOutcome> {
  const outcome = await runRegisteredCommand(req, invocation, dependencies);
  // AUP-25: a closed period is 409 PERIOD_LOCKED for the command API; a legacy address keeps the answer it has
  // always given, so its formatter still sees the status it saw before (each maps that one in its own way)
  const formatted = invocation.legacyRoute && !outcome.ok && outcome.code === 'PERIOD_LOCKED'
    && !(outcome.error as { status?: unknown } | undefined)?.status ? { ...outcome, status: 500 } : outcome;
  const response = invocation.formatResponse?.(formatted) || defaultResponse(outcome);
  res.status(response.status).json(outcome.ok ? response.body : withResponseRequestId(res, response.body));
  return outcome;
}
