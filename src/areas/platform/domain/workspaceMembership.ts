/**
 * The workspace membership contract shared by the server, browser projections and database helpers.
 *
 * `members` is authoritative when it exists. `roles` is only a compatibility source for older
 * workspace rows which predate that array; a stale role beside an explicit member list does not
 * grant access. `admins` is a separate, explicit workspace-owner grant, not the platform-admin
 * directory.
 */
export interface WorkspaceMembership {
  uid?: unknown;
  members?: unknown;
  roles?: unknown;
  admins?: unknown;
}

/** The role a person has in a workspace, or viewer when they have no current membership. */
export function workspaceRole(workspace: WorkspaceMembership | null | undefined, uid: string): string {
  if (!isWorkspaceMember(workspace, uid)) return 'viewer';
  if (workspace!.uid === uid || (workspace!.admins as Record<string, unknown> | null | undefined)?.[uid] === true) return 'owner';
  const role = (workspace!.roles as Record<string, unknown> | null | undefined)?.[uid];
  return typeof role === 'string' && role ? role : 'viewer';
}

/** Whether the workspace row itself names this person as a member or an additional owner. */
export function isWorkspaceMember(workspace: WorkspaceMembership | null | undefined, uid: string): boolean {
  if (!workspace || !uid) return false;
  if (workspace.uid === uid || (workspace.admins as Record<string, unknown> | null | undefined)?.[uid] === true) return true;
  if (Array.isArray(workspace.members)) return workspace.members.includes(uid);
  const role = (workspace.roles as Record<string, unknown> | null | undefined)?.[uid];
  return typeof role === 'string' && Boolean(role);
}
