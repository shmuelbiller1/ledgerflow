import type { Firestore } from '../../../../server/db/firestore';
import type { ActionDeclaration } from '../../domain/authz/definition';
import { AUTHZ_DECISIONS_RETENTION_DAYS, DAY_MS } from '../../domain/authz/runtimePorts';
import type { AuthzRequest, Decision } from '../../domain/authz/types';
import type { WorkspaceId } from '../../../../kernel/brands';

/** Process-local counters used by tests and the phase 0 performance baseline. */
export const authzCounters = {
  decisions: 0,
  refusals: 0,
  allowRows: 0,
  ordinaryAllows: 0,
  auditWrites: 0,
  auditWriteFailures: 0,
};

export function resetAuthzCounters(): void {
  authzCounters.decisions = 0;
  authzCounters.refusals = 0;
  authzCounters.allowRows = 0;
  authzCounters.ordinaryAllows = 0;
  authzCounters.auditWrites = 0;
  authzCounters.auditWriteFailures = 0;
}

/** Allows are logged only for ownerNotice actions and money_out, credential or admin effects. */
export function authzAllowRowRequired(declaration: ActionDeclaration | undefined): boolean {
  if (!declaration) return false;
  if (declaration.ownerNotice) return true;
  return declaration.effect === 'money_out' || declaration.effect === 'credential' || declaration.effect === 'admin';
}

export function authzRowFor(
  req: AuthzRequest,
  decision: Decision,
  declaration: ActionDeclaration | undefined,
  now: number,
  door: string,
): Record<string, unknown> {
  return {
    action: req.action,
    principalKind: req.principal.kind,
    principalId: req.principal.id,
    workspaceId: req.workspaceId as WorkspaceId | null,
    allowed: decision.allow,
    ...(decision.allow ? {} : { code: decision.code }),
    door,
    at: now,
    expiresAt: now + AUTHZ_DECISIONS_RETENTION_DAYS * DAY_MS,
    ...(declaration ? { effect: declaration.effect } : {}),
    ...(typeof req.facts?.reason === 'string' && req.facts.reason.trim() ? { reason: req.facts.reason.trim() } : {}),
  };
}

/**
 * Write one authzDecisions row for a refusal or a listed allow. An ordinary allowed read writes
 * nothing: it only increments the counter. A logging failure never changes a decision.
 */
export async function recordAuthzDecision(
  db: Firestore,
  req: AuthzRequest,
  decision: Decision,
  declaration: ActionDeclaration | undefined,
  now: number,
  door: string,
): Promise<boolean> {
  authzCounters.decisions += 1;
  if (decision.allow) {
    if (!authzAllowRowRequired(declaration)) {
      authzCounters.ordinaryAllows += 1;
      return false;
    }
    authzCounters.allowRows += 1;
  } else {
    authzCounters.refusals += 1;
  }
  try {
    await db.collection('authzDecisions').add(authzRowFor(req, decision, declaration, now, door));
    authzCounters.auditWrites += 1;
    return true;
  } catch {
    authzCounters.auditWriteFailures += 1;
    return false;
  }
}
