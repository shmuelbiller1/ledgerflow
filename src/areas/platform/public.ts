/** What other areas and screens may use of platform: browser-safe rules only. */
export * from './domain/authz/index';
export { isWorkspaceMember, workspaceRole, type WorkspaceMembership } from './domain/workspaceMembership';
export { isExplicitWorkspaceMember, workspaceMemberIds, workspaceOwnerIds, workspaceRoleMap } from './domain/workspaceRoster';
export { directoryAuthorityOf, type DirectoryAdminUser } from './domain/adminAuthority';
