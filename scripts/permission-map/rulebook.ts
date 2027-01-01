/**
 * Permission map rulebook. Every rule reads the declarations, the sensitive-field registry and
 * the generated baseline; it never keeps a list of open gaps. Phase 0 runs at warn.
 */
import type { ActionDeclaration } from '../../src/areas/platform/domain/authz/definition';
import { actionNameProblem, commandActionNameProblem } from '../../src/areas/platform/domain/authz/definition';
import type { SensitiveFieldRegistry } from '../../src/areas/platform/domain/authz/sensitiveFields';
import type { PermissionMapBaseline } from './collect';

export type RuleSeverity = 'warn' | 'error';

export interface PolicyRule {
  id: string;
  severity: RuleSeverity;
  description: string;
}

export interface PermissionPolicy {
  schemaVersion: number;
  phase: number;
  rules: PolicyRule[];
}

export interface InvariantCatalog {
  invariants: Array<{ id: string; rule: string; enforcedBy: string; provedBy: string }>;
}

export interface RuleFinding {
  ruleId: string;
  severity: RuleSeverity;
  message: string;
  actionId?: string;
  doorId?: string;
}

export interface RulebookInput {
  actions: readonly ActionDeclaration[];
  registry: SensitiveFieldRegistry;
  invariants: InvariantCatalog;
  policy: PermissionPolicy;
  baseline: PermissionMapBaseline;
}

/** Check every rule and return findings with the severity the policy file gives. */
export function evaluateRulebook(input: RulebookInput): RuleFinding[] {
  const severityOf = new Map(input.policy.rules.map(rule => [rule.id, rule.severity]));
  const emit = (findings: RuleFinding[], ruleId: string, message: string, extra: Partial<RuleFinding> = {}) => {
    findings.push({ ruleId, severity: severityOf.get(ruleId) ?? 'warn', message, ...extra });
  };
  const findings: RuleFinding[] = [];
  const ids = new Set<string>();
  const invariantIds = new Set(input.invariants.invariants.map(entry => entry.id));
  const registryPaths = new Set(input.registry.entries.flatMap(entry => entry.paths));
  const declaredIds = new Set(input.actions.map(action => action.id));
  const commandActionIds = new Set(input.baseline.doors.filter(door => door.kind === 'command').flatMap(door => door.actions));

  for (const action of input.actions) {
    if (ids.has(action.id)) emit(findings, 'action-declared-once', `Action ${action.id} is declared more than once`, { actionId: action.id });
    ids.add(action.id);
    const naming = commandActionIds.has(action.id) ? commandActionNameProblem(action.id) : actionNameProblem(action.id);
    if (naming) emit(findings, 'action-naming', naming, { actionId: action.id });
    if (action.effect !== 'read' && action.recheckInTransaction !== true) {
      emit(findings, 'action-recheck-in-transaction', `Action ${action.id} does not recheck inside the transaction`, { actionId: action.id });
    }
    if (!action.effects) {
      const required = input.policy.phase >= 1 && (commandActionIds.has(action.id) || action.effect === 'money_out');
      emit(findings, 'effects-declared', `Action ${action.id} has no declared effects yet (${required ? 'required in phase 1 for commands and money actions' : 'optional for this action'})`, { actionId: action.id });
    } else {
      for (const invariant of action.effects.invariants) {
        if (!invariantIds.has(invariant)) {
          emit(findings, 'effects-invariants-exist', `Action ${action.id} lists unknown invariant ${invariant}`, { actionId: action.id });
        }
      }
    }
    for (const path of action.fields?.registry ?? []) {
      if (!registryPaths.has(path)) {
        emit(findings, 'field-registry-valid', `Action ${action.id} names field path ${path} that is not in the pinned registry`, { actionId: action.id });
      }
    }
    if (action.id === 'workspace.backup.export' && action.principals.api_key) {
      emit(findings, 'keys-no-backup-export', 'workspace.backup.export must not allow api_key', { actionId: action.id });
    }
    if (action.principals.api_key) {
      const scopes = action.principals.api_key.scopes ?? [];
      if (scopes.length === 0) {
        emit(findings, 'key-scope-declared', `Action ${action.id} allows api_key without declaring scopes`, { actionId: action.id });
      }
    }
    if (action.principals.flo || action.principals.partner_app || action.principals.connection_key) {
      if (action.principals.person === undefined) {
        emit(findings, 'delegated-ceiling', `Delegated action ${action.id} has no person authority ceiling`, { actionId: action.id });
      }
    }
  }

  for (const entry of input.registry.entries) {
    if (!declaredIds.has(entry.writeAction)) {
      emit(findings, 'field-registry-valid', `Field group ${entry.group} names undeclared write action ${entry.writeAction}`);
    }
    if (entry.readAction !== null && !declaredIds.has(entry.readAction)) {
      emit(findings, 'field-registry-valid', `Field group ${entry.group} names undeclared read action ${entry.readAction}`);
    }
    if (entry.readAction === null && entry.group !== 'invoice_payment_instructions' && entry.group !== 'member_role') {
      emit(findings, 'sensitive-reads-declared', `Field group ${entry.group} has no unmasked read action`);
    }
  }

  for (const door of input.baseline.doors) {
    if (!['keep', 'known_wrong', 'open_question'].includes(door.classification)) {
      emit(findings, 'declared-door-refused', `Door ${door.id} has no classification`, { doorId: door.id });
    }
    if (door.actions.length === 0) {
      emit(findings, 'declared-door-refused', `Door ${door.id} has no declared action yet (baseline row kept for phase review)`, { doorId: door.id });
    }
    for (const actionId of door.actions) {
      const action = input.actions.find(candidate => candidate.id === actionId);
      if (!action) emit(findings, 'declared-covers-reach', `Door ${door.id} names undeclared action ${actionId}`, { doorId: door.id });
    }
  }

  // Rules that are structural and verified by unit tests (membership before role, audit rows).
  if (!input.policy.rules.some(rule => rule.id === 'membership-before-role')) {
    emit(findings, 'membership-before-role', 'Policy must keep the membership-before-role rule');
  }
  if (!input.policy.rules.some(rule => rule.id === 'authz-decisions-refusals-only')) {
    emit(findings, 'authz-decisions-refusals-only', 'Policy must keep the authzDecisions rule');
  }
  return findings;
}

export function rulebookSummary(findings: readonly RuleFinding[]): Record<RuleSeverity, number> {
  return {
    warn: findings.filter(finding => finding.severity === 'warn').length,
    error: findings.filter(finding => finding.severity === 'error').length,
  };
}
