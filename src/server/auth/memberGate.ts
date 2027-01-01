import type express from 'express';
import { validateWorkspaceMember, type Firestore } from '../db/firestore';
import { errorMessage, type RequestUser } from './requestUser';
import { getWorkspaceUserRole } from './workspaceRole';

/** Lets a member with one of the roles through; anyone else gets the stock routes' established 403, 404 or 500. */
export async function passMember(db: () => Firestore, workspaceId: string, roles: readonly string[], req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> {
  try {
    const { user } = req as unknown as { user: RequestUser };
    const { user: currentUser } = await validateWorkspaceMember(db(), workspaceId, user);
    (req as unknown as { user: RequestUser }).user = currentUser;
    const role = await getWorkspaceUserRole(db(), workspaceId, currentUser.uid);
    if (!roles.includes(role)) return void res.status(403).json({ error: `Forbidden: requires one of roles [${roles.join(', ')}]` });
    next();
  } catch (error) {
    if (/Unauthorized|not a member|FORBIDDEN/i.test(errorMessage(error))) return void res.status(403).json({ error: 'Forbidden' });
    if (errorMessage(error) === 'NOT_FOUND' || /Workspace not found/i.test(errorMessage(error))) return void res.status(404).json({ error: 'Workspace not found' });
    res.status(500).json({ error: 'Role Authorization Error', details: errorMessage(error) });
  }
}
