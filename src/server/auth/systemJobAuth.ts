import crypto from 'crypto';
import type express from 'express';
import { verifyIdToken, type DecodedIdToken } from './supabaseAuth';
import { requireAdmin } from '../http/serverKit';
import { requireAdminStepUp } from '../services/adminStepUpService';
import { hasPlatformAdminOverride } from '../../areas/platform/server/platformAdminDirectory';

export function isSystemJobAuthorized(
  decodedToken?: Record<string, unknown> | null,
  providedSecret?: string,
  cronSecret?: string
): boolean {
  if (cronSecret && providedSecret) {
    const a = Buffer.from(cronSecret);
    const b = Buffer.from(providedSecret);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return true;
    }
  }
  if (decodedToken && hasPlatformAdminOverride(decodedToken as { admin?: boolean; role?: string; platformAdminDirectoryChecked?: boolean })) {
    return true;
  }
  return false;
}

/**
 * Shared route middleware for scheduled/system endpoints that accept either
 * X-Cron-Secret (CRON_SECRET) or a platform-admin Bearer token. The cron path is a system job.
 * A person using a Bearer token must pass the same directory-backed `requireAdmin` and fresh
 * MFA `requireAdminStepUp` guards as every other platform-admin write.
 */
export async function requireSystemJobOrAdmin(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): Promise<void> {
  const cronSecret = process.env.CRON_SECRET;
  const providedSecret = req.headers['x-cron-secret'] as string | undefined;
  const authHeader = req.headers.authorization;

  let decodedToken: DecodedIdToken | null = null;
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.split('Bearer ')[1];
    try {
      decodedToken = await verifyIdToken(token);
    } catch {
      decodedToken = null;
    }
  }

  // A valid cron secret is a system job and does not need an admin session.
  if (isSystemJobAuthorized(null, providedSecret, cronSecret)) {
    next();
    return;
  }
  if (!decodedToken) {
    res.status(403).json({
      status: 'error',
      message: 'Forbidden: Requires admin authorization or valid cron secret.',
    });
    return;
  }

  // Let requireAdmin make the directory decision. A token decoded before a grant was added must
  // not be rejected by a stale claim, and a revoked grant must not pass this preliminary check.
  (req as express.Request & { user?: DecodedIdToken }).user = decodedToken;
  void requireAdmin(req, res, (err?: unknown) => {
    if (err) {
      next(err);
      return;
    }
    void requireAdminStepUp(req, res, next);
  }).catch((err: unknown) => next(err));
}
