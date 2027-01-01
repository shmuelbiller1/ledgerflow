import express from 'express';
import { errorMessage } from '../auth/requestUser';
import { verifyIdToken } from '../auth/supabaseAuth';
import { assertWorkspaceAccess, getDb } from '../db/firestore';
import { brainRateLimiter } from '../middleware/rateLimiters';
import { z } from '../../lib/validation';
import { markupFor } from '../../lib/aiCredits';
import { AIBackendService } from '../services/aiBackendService';
import { allowedPayload, type AiCallTrace } from '../services/aiGateway';
import { recordAssistantTurn, turnMetric } from '../services/assistantTurn';
import { publicAssistantUsage, reserveAssistantModelTurn } from '../middleware/planCapacity';

export const aiRouter = express.Router();
type VerifiedAiRequest = express.Request & { user?: Awaited<ReturnType<typeof verifyIdToken>> };

const OcrTask = z.enum(['parse-receipt', 'read-document']);
const AiProcessSchema = z.object({
  task: z.string().min(1).max(100),
  payload: z.record(z.string(), z.any()).optional().default({}),
});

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

/**
 * Receipt and invoice reading is the first legacy task moved onto the configured OCR provider.
 * The other direct-Gemini tasks remain unavailable; in particular this route never falls back to
 * their hard-coded model names. The reservation and settlement are the same workspace-scoped AI
 * meter used by the in-app assistant, rather than the retired fixed-weight compute-credit charge.
 */
aiRouter.post('/process', requireAiUser, brainRateLimiter, async (req: express.Request, res: express.Response) => {
  const parsed = AiProcessSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ status: 'error', message: 'Invalid AI task specification', errors: parsed.error.issues });
  const rawPayload = parsed.data.payload;
  const bodyId = rawPayload.workspaceId;
  const headerId = req.headers['x-workspace-id'];
  const workspaceId = typeof bodyId === 'string' && bodyId.trim() ? bodyId.trim()
    : typeof headerId === 'string' && headerId.trim() ? headerId.trim() : null;
  if (!workspaceId) return res.status(400).json({ status: 'error', message: 'workspaceId is required.' });

  const db = getDb();
  let wsData: Record<string, unknown>;
  let currentUser: NonNullable<VerifiedAiRequest['user']> | undefined;
  try {
    const access = await assertWorkspaceAccess(db, workspaceId, (req as VerifiedAiRequest).user!);
    wsData = access.data;
    currentUser = access.user;
    (req as VerifiedAiRequest).user = currentUser;
  } catch (err) {
    return res.status(403).json({ status: 'error', message: errorMessage(err) || 'Forbidden' });
  }

  const task = OcrTask.safeParse(parsed.data.task);
  if (!task.success) return res.status(503).json({ status: 'error', code: 'LEGACY_AI_UNAVAILABLE', message: 'This legacy AI feature is unavailable while it is migrated to the configured provider. No credits were charged.' });

  const uid = String(currentUser?.uid || '');
  const reserved = await reserveAssistantModelTurn(db, workspaceId, uid, wsData);
  if ('refusal' in reserved) return res.status(402).json({ status: 'error', ...reserved.refusal, usage: publicAssistantUsage(reserved.refusal.usage) });

  const traces: AiCallTrace[] = [];
  const started = performance.now();
  let result: unknown;
  try {
    result = await AIBackendService.processTask(task.data, allowedPayload(task.data, rawPayload), traces);
  } catch (err) {
    console.error('[AI] task processing failed:', err);
    const metric = turnMetric({ path: 'model', traces, toolsOffered: 0, toolsCalled: [], answerMs: performance.now() - started, totalMs: performance.now() - started, ok: false });
    await recordAssistantTurn(db, workspaceId, uid, metric, reserved.id, markupFor(wsData), undefined, traces);
    return res.status(503).json({ status: 'error', message: 'AI task processing failed. Service Unavailable.' });
  }

  const ended = performance.now();
  const ok = !(result && typeof result === 'object' && (result as { degraded?: unknown }).degraded === true);
  const metric = turnMetric({ path: 'model', traces, toolsOffered: 0, toolsCalled: [], answerMs: ended - started, totalMs: ended - started, ok });
  await recordAssistantTurn(db, workspaceId, uid, metric, reserved.id, markupFor(wsData), undefined, traces);
  return res.json(result);
});
