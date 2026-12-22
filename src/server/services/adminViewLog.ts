import type express from 'express';
import type { Firestore } from '../db/firestore';
import { requestUser } from '../auth/requestUser';
import { logFloAccess } from './floQualityService';
import type { AccessAction } from '../../lib/floQuality/access';

/**
 * Write one line to the access history before an administrator is shown a customer's data. If the line
 * cannot be written the view fails (503): no unlogged views.
 */
export async function logAdminView(db: Firestore, req: express.Request, action: AccessAction, workspaceId: string, resource: string): Promise<void> {
  const user = requestUser(req);
  await logFloAccess(db, { actorUid: user.uid, actorEmail: user.email ?? '', mode: 'standard', action, workspaceId, resource, purpose: 'platform administration' });
}
