import type express from 'express';
import type { Firestore } from '../db/firestore';
import { requestUser } from '../auth/requestUser';
import { logFloAccess } from './floQualityService';

/** The admin screens refresh themselves; the same person on the same record is one line per this long. */
const SAME_VIEW_MS = 10 * 60_000;
const recent = new Map<string, number>();
export const forgetRecentAdminViews = (): void => recent.clear();
/**
 * The filters written into the history. Anything typed by a person (a search, an email, a cursor) is left out:
 * the history is never deleted, so it must not collect customers' names and addresses.
 */
const SHOWN = new Set(['limit', 'role', 'status', 'grant', 'kind', 'plan', 'includeEnded', 'severity', 'action', 'userId', 'workspaceId', 'startDate', 'endDate']);
const queryOf = (req: express.Request): string => (req.originalUrl || '').split('?')[1] || '';
export const asked = (req: express.Request): string => {
  const parts = [...new URLSearchParams(queryOf(req))].map(([name, value]) => `${name}=${SHOWN.has(name) && !value.includes('@') ? value : '…'}`);
  return parts.length ? ` (${parts.join('&').slice(0, 200)})` : '';
};

/**
 * Write a line to the access history before an administrator or support person is shown customers' records.
 * If the line cannot be written the view fails (503): no unlogged views. It is filed under `system`, with the
 * record in `resource`, so deleting a workspace does not cut lines out of the middle of the chain.
 */
export async function logAdminView(db: Firestore, req: express.Request, resource: string): Promise<void> {
  const user = requestUser(req);
  // in memory only: two different searches are two lines even though the search itself is not written
  const key = `${user.uid}|${resource}|${queryOf(req)}`;
  const now = Date.now();
  if (now - (recent.get(key) ?? 0) < SAME_VIEW_MS) return;
  await logFloAccess(db, { actorUid: user.uid, actorEmail: user.email ?? '', mode: 'standard', action: 'view_customer_records', workspaceId: 'system', resource, purpose: 'platform administration' });
  if (recent.size >= 1000) recent.clear();
  recent.set(key, now);
}
