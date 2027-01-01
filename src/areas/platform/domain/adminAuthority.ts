export interface DirectoryAdminUser {
  uid: string;
  admin?: boolean;
  role?: string;
  /** Set by token verification for every external bearer token, including a failed directory read. */
  platformAdminDirectoryChecked?: boolean;
  /** API keys never receive the person's platform-admin override, even when their owner is an admin. */
  developerWorkspaceId?: string;
  usedApiKeyId?: string;
  assistantSandboxId?: string;
  agentGrantId?: string;
}

/**
 * The small authority projection used by command services. It deliberately excludes profile,
 * session and token metadata; the fields retained here are exactly those consulted by the
 * directory override and API-key/sandbox scope checks.
 */
export function directoryAuthorityOf<T extends DirectoryAdminUser & { email?: string }>(user: T): DirectoryAdminUser & { email?: string } {
  const projected: DirectoryAdminUser & { email?: string } = { uid: user.uid };
  for (const key of ['admin', 'role', 'platformAdminDirectoryChecked', 'developerWorkspaceId', 'usedApiKeyId', 'assistantSandboxId', 'agentGrantId'] as const) {
    if (user[key] !== undefined) projected[key] = user[key] as never;
  }
  // Audit rows use the email when it is present; it is not an authority input.
  if (user.email !== undefined) projected.email = user.email;
  return projected;
}
