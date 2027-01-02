/** What the platform area offers other server code (docs/design/STRUCTURE.md). */
export { grantScopeFor, setGrantLaterBooks } from './server/grantLaterBooks';
export * from './server/notificationDigestStore';
export {
  apiKeyWorkspaceMatches, assertPlatformAdminAuthority, carriesPlatformAdminClaim, directoryAuthorityOf, hasPlatformAdminOverride,
  isApiKeyIdentity, isDirectoryPlatformAdmin, refreshDirectoryAdminAuthority, withoutRevokedDirectoryAdmin,
  type DirectoryAdminUser,
} from './server/platformAdminDirectory';
export * from './server/authz/index';
export * from './server/admin/adminActions';
export * from './domain/authz/index';
export * from './domain/admin/supportSession';
export * from './domain/admin/adminPolicy';
export * from './domain/lifecycles';
export * from './domain/tenantClosure';
export * from './server/lifecycles/lifecycleRunner';
export { createSystemRuntime, systemRuntime } from './server/systemRuntime';
