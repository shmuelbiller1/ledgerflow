import express from 'express';
import { z } from '../../../lib/validation';
import { getDb } from '../../../server/db/firestore';
import { searchWorkspace, type SearchAnswer, type SearchActor } from './searchWorkspace';
import type { SearchRole } from './searchFields';

export const searchRouter = express.Router({ mergeParams: true });

const SearchBody = z.object({ query: z.string().trim().min(1).max(200) }).strict();
const ROLES: readonly SearchRole[] = ['owner', 'accountant', 'bookkeeper', 'viewer'];

export function parseSearchRequest(body: unknown): { ok: true; query: string } | { ok: false; message: string } {
  return SearchBody.safeParse(body).success
    ? { ok: true, query: SearchBody.parse(body).query }
    : { ok: false, message: 'Search needs a few words' };
}

/**
 * POST, not GET: the typed words stay out of URLs and out of request logs.
 * Members of the workspace only; every role gets role-filtered fields from the same code.
 */
searchRouter.post('/', async (req, res) => {
  const request = parseSearchRequest(req.body);
  if (!request.ok) {
    res.status(400).json({ status: 'error', message: request.message });
    return;
  }
  const workspaceId = String((req.params as Record<string, string>).workspaceId || '');
  const authReq = req as unknown as { userRole?: string; user?: { uid?: string; aal?: unknown; admin?: boolean; role?: string; platformAdminDirectoryChecked?: boolean } };
  const role = String(authReq.userRole || '');
  const userId = String(authReq.user?.uid || '');
  if (!workspaceId || !userId || !ROLES.includes(role as SearchRole)) {
    res.status(403).json({ status: 'error', message: 'Forbidden' });
    return;
  }
  const actor: SearchActor = {
    userId,
    role: role as SearchRole,
    ...(typeof authReq.user?.aal === 'string' ? { aal: authReq.user.aal } : {}),
    ...(authReq.user?.admin ? { admin: true } : {}),
    ...(authReq.user?.platformAdminDirectoryChecked !== undefined ? { platformAdminDirectoryChecked: authReq.user.platformAdminDirectoryChecked } : {}),
  };
  try {
    const answer: SearchAnswer = await searchWorkspace(getDb(), workspaceId, actor, request.query);
    res.json({ status: 'success', ...answer });
  } catch {
    res.status(500).json({ status: 'error', message: 'Search is not available right now' });
  }
});
