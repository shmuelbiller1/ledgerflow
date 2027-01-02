/** What the platform area offers other server code (docs/design/STRUCTURE.md). */
export { grantScopeFor, setGrantLaterBooks } from './server/grantLaterBooks';
export * from './server/notificationDigestStore';
export {
  apiKeyWorkspaceMatches, assertPlatformAdminAuthority, directoryAuthorityOf, hasPlatformAdminOverride,
  isApiKeyIdentity, isDirectoryPlatformAdmin, refreshDirectoryAdminAuthority, withoutRevokedDirectoryAdmin,
  type DirectoryAdminUser,
} from './server/platformAdminDirectory';
export * from './server/authz/index';
export * from './domain/authz/index';
export * from './domain/lifecycles';
export * from './server/lifecycles/lifecycleRunner';
export { createSystemRuntime, systemRuntime } from './server/systemRuntime';
