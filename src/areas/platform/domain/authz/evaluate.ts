/**
 * The pure evaluator over facts already read (spec "Decision function").
 * It never throws for a refusal and never reads the clock or the database.
 * The check order is fixed so two agents report the same refusal for the same case.
 */
import type { ActionDeclaration, PrincipalKindKey } from './definition';
import {
  lowerRole, refusal, type AuthzRequest, type Decision, type DecisionFacts,
  type PrincipalKind, type RefusalCode, type RefusalStatus, type Role,
} from './types';

const PERSON_BACKED: ReadonlySet<PrincipalKind> = new Set([
  'person', 'flo', 'partner_app', 'connection_key', 'api_key',
]);

export interface FieldCheck {
  path: string;
  group: string;
  action: string;
}

export interface EvaluationFacts {
  now: number;
  credential?: { revoked?: boolean; expired?: boolean };
  person?: { suspended?: boolean; deleted?: boolean };
  resolvedWorkspaceId?: string | null;
  workspace?: { exists?: boolean; member?: boolean; role?: Role; active?: boolean; automationStop?: boolean };
  target?: { exists?: boolean; workspaceId?: string | null };
  targets?: Array<{ exists?: boolean; workspaceId?: string | null }>;
  planAllowed?: boolean;
  /** Field actions decide() already allowed for this principal. */
  allowedFieldActions?: string[];
  fieldChecks?: FieldCheck[];
  issuerIsOwner?: boolean;
  amountMinor?: number;
  actionFacts?: { ok: boolean; code?: RefusalCode; status?: RefusalStatus; reason?: string };
  /** Reread platform directory grant for a platform_admin principal. */
  adminDirectoryGrant?: boolean;
  /** Open support session for this admin and workspace at facts.now. */
  supportSessionOpen?: boolean;
  /** Written reason provided with the request. */
  reason?: string;
  /** Internal: a field-action sub-decision checks the field group without loading a target record. */
  skipTargetCheck?: boolean;
}

function onlyPerson(principals: ActionDeclaration['principals']): boolean {
  const keys = Object.keys(principals);
  return keys.length === 1 && keys[0] === 'person';
}

/** Evaluate one action for one request against facts already read. */
export function evaluateAction(
  declaration: ActionDeclaration | undefined,
  req: AuthzRequest,
  facts: EvaluationFacts,
): Decision {
  const { action, principal } = req;
  // 1. Action declared and status is not proposed.
  if (!declaration || declaration.status === 'proposed') {
    return refusal(action, 'ACTION_UNDECLARED', 'This action has no approved declaration');
  }
  // 2. Principal kind listed. A declared refusal is refused for every caller.
  if (declaration.refused) {
    return refusal(action, 'PRINCIPAL_NOT_ALLOWED', 'This kind of caller may not perform this action');
  }
  const rule = declaration.principals[principal.kind as PrincipalKindKey];
  if (!rule) {
    return onlyPerson(declaration.principals)
      ? refusal(action, 'PERSON_ONLY', 'This action can be done only by a signed-in person')
      : refusal(action, 'PRINCIPAL_NOT_ALLOWED', 'This kind of caller may not perform this action');
  }
  if (principal.kind === 'platform_admin' && facts.adminDirectoryGrant !== true) {
    return refusal(action, 'PRINCIPAL_NOT_ALLOWED', 'This kind of caller may not perform this action');
  }
  // 3. Credential live.
  if (facts.credential?.revoked) return refusal(action, 'CREDENTIAL_REVOKED', 'This credential is no longer active');
  if (facts.credential?.expired) return refusal(action, 'CREDENTIAL_EXPIRED', 'This credential has expired');
  // 4. Person behind the credential not suspended or deleted.
  if (facts.person?.deleted) return refusal(action, 'ACCOUNT_SUSPENDED', 'This account is no longer active');
  if (facts.person?.suspended) return refusal(action, 'ACCOUNT_SUSPENDED', 'This account is suspended');

  // 5. Tenant.
  let decidedWorkspace: string | null = null;
  if (declaration.tenant === 'workspace') {
    if (!req.workspaceId) return refusal(action, 'WORKSPACE_NOT_FOUND', 'A workspace is required');
    if (principal.boundWorkspaceId && principal.boundWorkspaceId !== req.workspaceId) {
      return refusal(action, 'WORKSPACE_SCOPE', 'This credential belongs to another workspace');
    }
    decidedWorkspace = req.workspaceId;
    if (facts.workspace?.exists === false) return refusal(action, 'WORKSPACE_NOT_FOUND', 'Workspace not found');
  } else if (declaration.tenant === 'signed_sender' || declaration.tenant === 'link_bound') {
    const bound = facts.resolvedWorkspaceId ?? principal.boundWorkspaceId ?? null;
    if (!bound) {
      return declaration.tenant === 'signed_sender'
        ? refusal(action, 'SENDER_NOT_BOUND', 'The signed sender is not bound to a workspace')
        : refusal(action, 'LINK_INVALID', 'This link is not valid');
    }
    if (req.workspaceId && req.workspaceId !== bound) {
      return refusal(action, 'WORKSPACE_SCOPE', 'This credential belongs to another workspace');
    }
    decidedWorkspace = bound;
    if (facts.workspace?.exists === false) return refusal(action, 'WORKSPACE_NOT_FOUND', 'Workspace not found');
  } else if (declaration.tenant === 'person') {
    if (req.workspaceId) return refusal(action, 'WORKSPACE_SCOPE', 'This action is not scoped to a workspace');
  }

  // 6. Membership first, before role. A non-member is never read as a viewer.
  const personBacked = PERSON_BACKED.has(principal.kind);
  if (personBacked && declaration.tenant === 'workspace') {
    if (facts.workspace?.member !== true) {
      return refusal(action, 'NOT_A_MEMBER', 'You are not a member of this workspace');
    }
  }

  // 7. Role, capped by the credential ceiling.
  let effectiveRole: Role | undefined;
  if (rule.roles && rule.roles.length > 0 && personBacked) {
    const live = facts.workspace?.role ?? 'viewer';
    effectiveRole = lowerRole(live, principal.ceiling?.role);
    if (!rule.roles.includes(effectiveRole)) {
      return refusal(action, 'ROLE_REQUIRED', 'Your role in this workspace may not perform this action');
    }
  }

  // 8. Scope or operation.
  if (rule.scopes && rule.scopes.length > 0) {
    const granted = new Set([
      ...(principal.ceiling?.scopes ?? []),
      ...(principal.ceiling?.operations ?? []),
    ]);
    if (rule.scopes.some(scope => !granted.has(scope))) {
      return refusal(action, 'SCOPE_REQUIRED', 'This credential does not hold the required scope');
    }
  }
  if (rule.ownerOnlyIssuer && facts.issuerIsOwner !== true) {
    return refusal(action, 'SCOPE_REQUIRED', 'This credential was not issued by a current owner');
  }
  if (rule.maxAmountMinor !== undefined && typeof facts.amountMinor === 'number' && facts.amountMinor > rule.maxAmountMinor) {
    return refusal(action, 'SCOPE_REQUIRED', 'The amount is above the limit granted to this credential');
  }

  // 9. Fields: every sensitive path in fields has its field action allowed.
  const requested = new Set(req.fields ?? []);
  const allowedFields = new Set(facts.allowedFieldActions ?? []);
  const fieldGroups: string[] = [];
  for (const check of facts.fieldChecks ?? []) {
    if (!requested.has(check.path)) continue;
    fieldGroups.push(check.group);
    if (check.action !== action && !allowedFields.has(check.action)) {
      return refusal(action, 'FIELD_NOT_ALLOWED', `Field group ${check.group} needs its own permission`);
    }
  }

  // 10. Target: every loaded target's workspace equals the decided workspace. An action whose
  // target lives outside a workspace tenant states the owner on the record; only that person (or
  // the principal acting for them) may use it.
  if (declaration.target && !facts.skipTargetCheck) {
    const targets = req.targets && req.targets.length > 0 ? req.targets : req.target ? [req.target] : [];
    if (targets.length === 0) return refusal(action, 'TARGET_NOT_FOUND', 'Target record not found');
    for (const [index, target] of targets.entries()) {
      if (decidedWorkspace !== null && target.workspaceId !== decidedWorkspace) {
        return refusal(action, 'TARGET_NOT_FOUND', 'Target record not found');
      }
      if (decidedWorkspace === null) {
        const actor = principal.actingFor ?? principal.id;
        if (typeof target.ownerUid !== 'string' || !target.ownerUid || actor !== target.ownerUid) {
          return refusal(action, 'TARGET_NOT_FOUND', 'Target record not found');
        }
      }
      const fact = facts.targets?.[index] ?? (index === 0 ? facts.target : undefined);
      if (fact?.exists === false) return refusal(action, 'TARGET_NOT_FOUND', 'Target record not found');
      if (fact && decidedWorkspace !== null && fact.workspaceId !== decidedWorkspace) {
        return refusal(action, 'TARGET_NOT_FOUND', 'Target record not found');
      }
    }
  }

  // 11. Assurance: aal2, recent sign-in, admin step-up.
  const assurance = declaration.assurance;
  if (assurance?.aal2 && principal.assurance.aal !== 'aal2') {
    return refusal(action, 'TWO_STEP_REQUIRED', 'Two-step sign-in is required for this action');
  }
  if (assurance?.recentSignInSec !== undefined) {
    const authTime = principal.assurance.authTime;
    if (typeof authTime !== 'number' || facts.now - authTime > assurance.recentSignInSec * 1000) {
      return refusal(action, 'RECENT_SIGN_IN_REQUIRED', 'Sign in again to perform this action');
    }
  }
  if (assurance?.adminStepUpSec !== undefined) {
    const stepUpAt = principal.assurance.stepUpAt;
    if (typeof stepUpAt !== 'number' || facts.now - stepUpAt > assurance.adminStepUpSec * 1000) {
      return refusal(action, 'ADMIN_STEP_UP_REQUIRED', 'A fresh admin two-step check is required');
    }
  }

  if (declaration.supportSession && facts.supportSessionOpen !== true) {
    return refusal(action, 'PRINCIPAL_NOT_ALLOWED', 'Reading tenant books needs an open support session');
  }
  if (declaration.reasonMinLength) {
    const reason = typeof facts.reason === 'string' ? facts.reason.trim() : '';
    if (reason.length < declaration.reasonMinLength) {
      return refusal(action, 'FIELD_NOT_ALLOWED', `A written reason of at least ${declaration.reasonMinLength} characters is required`);
    }
  }

  // 12. Limits.
  if (declaration.limits?.workspaceActive && facts.workspace?.active === false) {
    return refusal(action, 'WORKSPACE_FROZEN', 'This workspace is frozen');
  }
  if (declaration.limits?.automationStop && facts.workspace?.automationStop === true) {
    return refusal(action, 'AUTOMATION_STOPPED', 'Automation is stopped for this workspace');
  }
  if (declaration.limits?.plan && facts.planAllowed === false) {
    return refusal(action, 'PLAN_LIMIT', 'The plan does not include this action');
  }

  // 13. Action-specific facts.
  if (facts.actionFacts && facts.actionFacts.ok === false) {
    const code = facts.actionFacts.code ?? 'PLAN_LIMIT';
    return refusal(action, code, facts.actionFacts.reason ?? 'This action was refused', facts.actionFacts.status);
  }

  const decisionFacts: DecisionFacts = { workspaceId: decidedWorkspace };
  if (effectiveRole) decisionFacts.role = effectiveRole;
  if (fieldGroups.length > 0) decisionFacts.fieldGroups = [...new Set(fieldGroups)];
  return {
    allow: true,
    action,
    ...(effectiveRole ? { role: effectiveRole } : {}),
    checkedAt: facts.now,
    facts: decisionFacts,
  };
}
