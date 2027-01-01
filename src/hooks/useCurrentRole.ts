import { workspaceActor } from '../lib/guestActor';
import { useAuthStore } from '../stores/useAuthStore';
import { workspaceRole } from '../areas/platform/domain/workspaceMembership';

export type WorkspaceRole = 'owner' | 'accountant' | 'bookkeeper' | 'viewer';

export const ROLE_HIERARCHY: Record<WorkspaceRole, number> = {
  owner: 4,
  accountant: 3,
  bookkeeper: 2,
  viewer: 1
};

export function useCurrentRole(): WorkspaceRole {
  const currentWorkspace = useAuthStore(s => s.getCurrentWorkspace());
  const user = useAuthStore(workspaceActor);

  if (!currentWorkspace || !user) return 'viewer';
  const role = workspaceRole(currentWorkspace, user.uid);
  return role && role in ROLE_HIERARCHY ? role as WorkspaceRole : 'viewer';
}

export function hasRoleAtLeast(currentRole: WorkspaceRole, requiredRole: WorkspaceRole): boolean {
  return (ROLE_HIERARCHY[currentRole] || 1) >= (ROLE_HIERARCHY[requiredRole] || 1);
}
