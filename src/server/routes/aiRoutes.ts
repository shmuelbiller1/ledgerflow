import express from 'express';
import { errorMessage } from '../auth/requestUser';
import { verifyIdToken } from '../auth/supabaseAuth';
import { assertWorkspaceAccess, getDb } from '../db/firestore';
import { brainRateLimiter } from '../middleware/rateLimiters';

export const aiRouter = express.Router();
type VerifiedAiRequest = express.Request & { user?: Awaited<ReturnType<typeof verifyIdToken>> };

/** Authentication still precedes the rate limiter and any workspace access. */
async function requireAiUser(req: express.Request, res: express.Response, next: express.NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) return res.status(401).json({ status: 'error', message: 'Unauthenticated: No token provided' });
  try {
    (req as VerifiedAiRequest).user = await verifyIdToken(authHeader.split(' ')[1]);
  } catch {
    return res.status(401).json({ status: 'error', message: 'Unauthenticated: Invalid token' });
  }
  next();
}

// The legacy endpoint calls Gemini directly, bypassing the configured assistant model. It is
// deliberately unavailable until its tasks (including receipt OCR) are migrated to that provider.
// No model is called and no credits are deducted on this path.
aiRouter.post("/process", requireAiUser, brainRateLimiter, async (req: express.Request, res: express.Response) => {
  const rawPayload = req.body?.payload;
  const bodyId = rawPayload && typeof rawPayload === 'object' ? rawPayload.workspaceId : undefined;
  const headerId = req.headers['x-workspace-id'];
  const workspaceId = typeof bodyId === 'string' && bodyId.trim() ? bodyId.trim()
    : typeof headerId === 'string' && headerId.trim() ? headerId.trim() : null;
  if (!workspaceId) return res.status(400).json({ status: 'error', message: 'workspaceId is required.' });
  try {
    await assertWorkspaceAccess(getDb(), workspaceId, (req as VerifiedAiRequest).user!);
  } catch (err) {
    return res.status(403).json({ status: 'error', message: errorMessage(err) || 'Forbidden' });
  }
  return res.status(503).json({ status: 'error', code: 'LEGACY_AI_UNAVAILABLE', message: 'This legacy AI feature is unavailable while it is migrated to the configured provider. No credits were charged.' });
});
