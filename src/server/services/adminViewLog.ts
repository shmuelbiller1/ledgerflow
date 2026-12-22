import type express from 'express';
import type { Firestore } from '../db/firestore';
import { requestUser } from '../auth/requestUser';
import { logFloAccess } from './floQualityService';

/** The admin screens refresh themselves; the same person on the same record is one line per this long. */
const SAME_VIEW_MS = 10 * 60_000;
const recent = new Map<string, number>();
export const forgetRecentAdminViews = (): void => recent.clear();
/** What a list screen was asked for (its search, filters and page), so two different questions are two lines. */
export const asked = (req: express.Request): string => {
  const query = (req.originalUrl || '').split('?')[1];
  return query ? ` (${query.slice(0, 200)})` : '';
};

/**
 * Write a line to the access history before an administrator or support person is shown customers' records.
 * If the line cannot be written the view fails (503): no unlogged views. It is filed under `system`, with the
 * record in `resource`, so deleting a workspace does not cut lines out of the middle of the chain.
 */
export async function logAdminView(db: Firestore, req: express.Request, resource: string): Promise<void> {
  const user = requestUser(req);
  const key = `${user.uid}|${resource}`;
  const now = Date.now();
  if (now - (recent.get(key) ?? 0) < SAME_VIEW_MS) return;
  await logFloAccess(db, { actorUid: user.uid, actorEmail: user.email ?? '', mode: 'standard', action: 'view_customer_records', workspaceId: 'system', resource, purpose: 'platform administration' });
  if (recent.size >= 1000) recent.clear();
  recent.set(key, now);
}
