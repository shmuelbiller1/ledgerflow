/**
 * #1335 E6: platform support capability roles.
 *
 * These are platform staff capabilities only. They are NOT workspace roles (owner/accountant/
 * bookkeeper/viewer) and they never imply platform-admin privilege. A platform admin
 * (`users.role === 'admin'` or the `admins` index) already has every capability; a staff member
 * gets only the capabilities of the active support roles assigned to them in `platformStaffRoles`.
 *
 * The matrix is least-privilege: support staff cannot read accounting data, cannot change
 * platform-admin roles, cannot change plans, and cannot charge, cancel or refund anything.
 */

export const SUPPORT_ROLE_IDS = [
  'support_viewer',
  'support_agent',
  'billing_manager',
  'access_manager',
  'data_rights_manager',
  'security_operator',
] as const;

export type SupportRole = (typeof SUPPORT_ROLE_IDS)[number];

export const SUPPORT_CAPABILITY_IDS = [
  'operations.view',
  'billing.view',
  'notes.write',
  'cohort.feedback',
  'cohort.reset',
  'invitations.send',
  'data_rights.manage',
  'staff.assign',
] as const;

export type SupportCapability = (typeof SUPPORT_CAPABILITY_IDS)[number];

export interface SupportRoleDefinition {
  id: SupportRole;
  label: string;
  description: string;
  capabilities: readonly SupportCapability[];
}

export const SUPPORT_ROLE_MATRIX: Readonly<Record<SupportRole, SupportRoleDefinition>> = {
  support_viewer: {
    id: 'support_viewer',
    label: 'Support viewer',
    description: 'Read-only: operational overview, support timeline, tester cohort and notes.',
    capabilities: ['operations.view'],
  },
  support_agent: {
    id: 'support_agent',
    label: 'Support agent',
    description: 'Support triage: read views, add audited notes and capture tester feedback.',
    capabilities: ['operations.view', 'notes.write', 'cohort.feedback'],
  },
  billing_manager: {
    id: 'billing_manager',
    label: 'Billing manager (read-only)',
    description: 'Reads billing operations facts and grant/override mirrors. Cannot charge, cancel, refund or change plans.',
    capabilities: ['billing.view'],
  },
  access_manager: {
    id: 'access_manager',
    label: 'Access manager',
    description: 'Invites support staff, resets isolated tester environments and adds notes. Cannot invite platform admins or change plans.',
    capabilities: ['operations.view', 'notes.write', 'cohort.reset', 'invitations.send'],
  },
  data_rights_manager: {
    id: 'data_rights_manager',
    label: 'Data rights manager',
    description: 'Handles data-rights requests and runs an explicit personal-data export. Account deletion stays platform-admin only.',
    capabilities: ['operations.view', 'data_rights.manage'],
  },
  security_operator: {
    id: 'security_operator',
    label: 'Security operator (read and notes)',
    description: 'Reads the support timeline and operational overview and records security notes. Privileged account actions stay platform-admin only.',
    capabilities: ['operations.view', 'notes.write'],
  },
};

export const PLATFORM_ADMIN_CAPABILITIES: readonly SupportCapability[] = SUPPORT_CAPABILITY_IDS;

export function isSupportRole(value: unknown): value is SupportRole {
  return typeof value === 'string' && (SUPPORT_ROLE_IDS as readonly string[]).includes(value);
}

/** Validates and de-duplicates an assignment list; refuses unknown roles or an empty list. */
export function normalizeSupportRoles(input: unknown): SupportRole[] {
  if (!Array.isArray(input) || input.length === 0) throw new Error('Choose at least one support role.');
  const out = new Set<SupportRole>();
  for (const value of input) {
    if (!isSupportRole(value)) throw new Error(`Unknown support role: ${String(value)}`);
    out.add(value);
  }
  if (out.size > SUPPORT_ROLE_IDS.length) throw new Error('Too many support roles.');
  return [...out].sort((a, b) => a.localeCompare(b));
}

/** Effective capabilities for an actor: platform admin gets all; staff get the union of their roles. */
export function capabilitiesFor(
  actor: { platformAdmin?: boolean; roles?: readonly string[] | null; active?: boolean },
): SupportCapability[] {
  if (actor.platformAdmin) return [...PLATFORM_ADMIN_CAPABILITIES].sort((a, b) => a.localeCompare(b));
  if (actor.active === false) return [];
  const caps = new Set<SupportCapability>();
  for (const role of actor.roles || []) {
    if (!isSupportRole(role)) continue;
    for (const cap of SUPPORT_ROLE_MATRIX[role].capabilities) caps.add(cap);
  }
  return [...caps].sort((a, b) => a.localeCompare(b));
}

export function hasSupportCapability(actor: { platformAdmin?: boolean; roles?: readonly string[] | null; active?: boolean }, capability: SupportCapability): boolean {
  return capabilitiesFor(actor).includes(capability);
}

/** The public matrix for the admin UI and docs: one row per role. */
export function supportRoleMatrix(): SupportRoleDefinition[] {
  return SUPPORT_ROLE_IDS.map(id => SUPPORT_ROLE_MATRIX[id]);
}
