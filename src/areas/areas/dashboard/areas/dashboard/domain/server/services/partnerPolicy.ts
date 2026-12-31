/**
 * C02 (#1470): one derivation for what an outside assistant may do right now.
 *
 * Every operation comes from the partner command definitions (PARTNER_OPERATIONS), then is
 * intersected with the grant, the token scope, the person's current workspace role, the partner
 * policy, the workspace's effective plan and sandbox admission (drafting is refused when the
 * workspace requires two-step sign-in and the owner connected the app without it). It never adds permission.
 *
 * Owner decision continued from #1523: no plan gate is enforced in this section. The plan table
 * below is explicit and evaluated on every call; every current plan maps to the same operation set,
 * so no price or entitlement changes, but a later plan change has one owner to edit.
 */
import { automationStopped } from '../../lib/scheduledWork';
import type { PlanId } from '../../lib/plans';
import { planFor } from '../../lib/plans';
import { LEDGER_WRITER_ROLES, roleInWorkspace } from '../middleware/requireLedgerWriter';
import {
  PARTNER_OPERATIONS, PARTNER_OPERATION_NAMES, PARTNER_PROHIBITED_OPERATIONS,
  type PartnerOperation,
} from '../../lib/agentPartnerContract';

/** The outside-assistant operations each plan allows. No billing gate is introduced here. */
export const PARTNER_PLAN_OPERATIONS: Readonly<Record<PlanId, readonly PartnerOperation[]>> = {
  free: PARTNER_OPERATION_NAMES,
  growth: PARTNER_OPERATION_NAMES,
  pro: PARTNER_OPERATION_NAMES,
  enterprise: PARTNER_OPERATION_NAMES,
};

const WRITE_OPERATIONS: ReadonlySet<PartnerOperation> = new Set(
  PARTNER_OPERATIONS.filter(operation => operation.write).map(operation => operation.name),
);

export function isPartnerWriteOperation(operation: PartnerOperation): boolean {
  return WRITE_OPERATIONS.has(operation);
}

/** Reading every record needs what the books' own screens need from someone who works in them. */
export function needsWriterRole(operation: PartnerOperation): boolean {
  return operation === 'books.read' || isPartnerWriteOperation(operation);
}

export function isPartnerOperationDeclared(operation: string): operation is PartnerOperation {
  return (PARTNER_OPERATION_NAMES as readonly string[]).includes(operation)
    && !(PARTNER_PROHIBITED_OPERATIONS as readonly string[]).includes(operation);
}

export interface PartnerOperationDerivationInput {
  workspace: Record<string, unknown>;
  plan: string;
  role?: string;
  grantOperations: readonly PartnerOperation[];
  tokenScope: readonly PartnerOperation[];
  policy: 'partner';
  sandboxAdmitted?: boolean;
}

export function derivePartnerAllowedOperations(input: PartnerOperationDerivationInput): PartnerOperation[] {
  const role = input.role ?? roleInWorkspace(input.workspace, '');
  const plan = planFor(input.plan);
  const planAllowed = new Set(PARTNER_PLAN_OPERATIONS[plan.id]);
  const sandboxAllowed = input.sandboxAdmitted ?? input.workspace.requireTwoStep !== true;
  const granted = new Set(input.grantOperations);
  const scoped = new Set(input.tokenScope);
  return PARTNER_OPERATION_NAMES.filter(operation => {
    if (!isPartnerOperationDeclared(operation)) return false;
    if (input.policy !== 'partner') return false;
    if (!granted.has(operation) || !scoped.has(operation)) return false;
    if (!planAllowed.has(operation)) return false;
    if (needsWriterRole(operation) && !LEDGER_WRITER_ROLES.includes(role)) return false;
    return !isPartnerWriteOperation(operation) || (sandboxAllowed && !automationStopped(input.workspace));
  });
}

/** Why an operation that is in the grant is not allowed right now; used for a precise refusal. */
export function partnerOperationRefusalReason(
  input: PartnerOperationDerivationInput,
  operation: PartnerOperation,
): 'OPERATION_NOT_GRANTED' | 'ROLE_REQUIRED' | 'AUTOMATION_STOPPED' | 'TWO_STEP_REQUIRED' | 'PLAN_OPERATION_NOT_AVAILABLE' {
  if (!input.grantOperations.includes(operation) || !input.tokenScope.includes(operation)) return 'OPERATION_NOT_GRANTED';
  if (needsWriterRole(operation) && !LEDGER_WRITER_ROLES.includes(input.role ?? roleInWorkspace(input.workspace, ''))) return 'ROLE_REQUIRED';
  if (isPartnerWriteOperation(operation)) {
    if (automationStopped(input.workspace)) return 'AUTOMATION_STOPPED';
    if (!(input.sandboxAdmitted ?? input.workspace.requireTwoStep !== true)) return 'TWO_STEP_REQUIRED';
  }
  if (!PARTNER_PLAN_OPERATIONS[planFor(input.plan).id].includes(operation)) return 'PLAN_OPERATION_NOT_AVAILABLE';
  return 'OPERATION_NOT_GRANTED';
}
