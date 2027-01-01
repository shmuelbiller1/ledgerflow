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

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function id(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The role a person has in a workspace, or viewer when they have no current membership. */
export function workspaceRole(workspace: WorkspaceMembership | null | undefined, uid: string): string {
  if (!workspace || !uid) return 'viewer';
  if (workspace.uid === uid) return 'owner';
  if (record(workspace.admins)?.[uid] === true) return 'owner';
  const members = Array.isArray(workspace.members) ? workspace.members : undefined;
  if (members && !members.includes(uid)) return 'viewer';
  const role = record(workspace.roles)?.[uid];
  return typeof role === 'string' && role ? role : 'viewer';
}

/** Whether the workspace row itself names this person as a member or an additional owner. */
export function isWorkspaceMember(workspace: WorkspaceMembership | null | undefined, uid: string): boolean {
  if (!workspace || !uid) return false;
  if (workspace.uid === uid || record(workspace.admins)?.[uid] === true) return true;
  if (Array.isArray(workspace.members)) return workspace.members.includes(uid);
  const role = record(workspace.roles)?.[uid];
  return typeof role === 'string' && Boolean(role);
}

/** Whether an explicit `members` array currently lists this person. This is intentionally narrower
 * than `isWorkspaceMember`: legacy role fallback and additional-owner grants are not roster entries. */
export function isExplicitWorkspaceMember(workspace: WorkspaceMembership | null | undefined, uid: string): boolean {
  return Boolean(uid && Array.isArray(workspace?.members) && workspace.members.includes(uid));
}

/** The people named by the workspace row, once each and in stable display order. */
export function workspaceMemberIds(workspace: WorkspaceMembership | null | undefined): string[] {
  if (!workspace) return [];
  const seen = new Set<string>();
  const people: string[] = [];
  const add = (value: unknown) => {
    const uid = id(value);
    if (!uid || seen.has(uid)) return;
    seen.add(uid);
    people.push(uid);
  };
  add(workspace.uid);
  if (Array.isArray(workspace.members)) {
    for (const uid of workspace.members) add(uid);
  } else {
    for (const [uid, role] of Object.entries(record(workspace.roles) || {})) {
      if (typeof role === 'string' && role) add(uid);
    }
  }
  for (const [uid, owner] of Object.entries(record(workspace.admins) || {})) {
    if (owner === true) add(uid);
  }
  return people;
}

/** Effective roles for the current roster, including viewers and explicit additional owners. */
export function workspaceRoleMap(workspace: WorkspaceMembership | null | undefined): Record<string, string> {
  const roles: Record<string, string> = {};
  for (const uid of workspaceMemberIds(workspace)) roles[uid] = workspaceRole(workspace, uid);
  return roles;
}

/** Every current owner, including an explicit additional owner, but never a stale role key. */
export function workspaceOwnerIds(workspace: WorkspaceMembership | null | undefined): string[] {
  return workspaceMemberIds(workspace).filter(uid => workspaceRole(workspace, uid) === 'owner');
}
