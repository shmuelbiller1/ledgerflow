import { workspaceRole } from '../../lib/periodLock';
import { apiKeyWorkspaceMatches, type DirectoryAdminUser } from '../../areas/platform/server/platformAdminDirectory';
import { hasFreshPlatformAdminOverride } from '../services/adminStepUpService';

/** Roles that may post an entry (AUD-09): a viewer is a member but may not. */
export const LEDGER_WRITERS: readonly string[] = ['owner', 'accountant', 'bookkeeper'];

/**
 * True when this user may post an entry in the workspace: a current platform admin, or a member
 * with a posting role. The caller must refresh the directory authority first when it has a database;
 * verified tokens carry the marker so a stale role claim cannot be mistaken for a grant.
 */
export function mayPostEntries(ws: unknown, user: DirectoryAdminUser, workspaceId: string): boolean {
  if (!apiKeyWorkspaceMatches(user, workspaceId)) return false;
  return hasFreshPlatformAdminOverride(user) || LEDGER_WRITERS.includes(workspaceRole(ws as never, user.uid));
}
