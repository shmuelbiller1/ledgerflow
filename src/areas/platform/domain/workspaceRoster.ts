import { workspaceRole, type WorkspaceMembership } from './workspaceMembership';

/** Whether an explicit `members` array currently lists this person. This is intentionally narrower
 * than `isWorkspaceMember`: legacy role fallback and additional-owner grants are not roster entries. */
export function isExplicitWorkspaceMember(workspace: WorkspaceMembership | null | undefined, uid: string): boolean {
  return Boolean(uid && Array.isArray(workspace?.members) && workspace.members.includes(uid));
}

/** The people named by the workspace row, once each and in stable display order. */
export function workspaceMemberIds(workspace: WorkspaceMembership | null | undefined): string[] {
  if (!workspace) return [];
  const people: string[] = [];
  const add = (value: unknown) => {
    const uid = typeof value === 'string' ? value.trim() : '';
    if (uid && !people.includes(uid)) people.push(uid);
  };
  add(workspace.uid);
  if (Array.isArray(workspace.members)) for (const uid of workspace.members) add(uid);
  else for (const [uid, role] of Object.entries((workspace.roles as Record<string, unknown> | null | undefined) || {})) if (typeof role === 'string' && role) add(uid);
  for (const [uid, owner] of Object.entries((workspace.admins as Record<string, unknown> | null | undefined) || {})) if (owner === true) add(uid);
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
