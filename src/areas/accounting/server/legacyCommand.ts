import { carriesPlatformAdminClaim, refreshDirectoryAdminAuthority } from '../../platform/server';
import { randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { errorMessage, HttpError, requestUser, type RequestUser, type UserRequest } from '../../../server/auth/requestUser';
import { getDb, isWorkspaceMemberData, type Firestore, type Transaction as FirestoreTransaction } from '../../../server/db/firestore';
import { withResponseRequestId } from '../../../server/utils/commandExecutor';
import {
  deriveScopedOperationKey, executeIdempotent, extractCanonicalOperationId, IMPLICIT_REPLAY_WINDOW_MS, requestPayloadHash,
} from '../../../server/utils/idempotency';
import { logSafe, logSafeDetail } from '../../../server/utils/logSafe';
import { pendingEntries, quotaFailureBody, withMonthlyQuota } from '../../../server/quotaMeter';
import { mayPostEntries } from '../../../server/http/ledgerWriter';

interface CommandContext {
  actor: string;
  workspaceId: string;
  operationType: string;
  operationId?: string;
  /** The complete effective identity for this transaction, not a partially refreshed shared object. */
  user: RequestUser;
}

/**
 * Saves entries for the two old addresses that are not a registered command yet (POST /transactions and /batch-create):
 * one transaction, one saved answer for a repeated operation id, the quota slot taken in the same save. Everything else runs
 * through `executeCommand` with a command definition.
 */
export async function executeLegacyCommand<T>(
  req: Request,
  res: Response,
  workspaceId: string,
  operationType: string,
  action: (ctx: CommandContext, t: FirestoreTransaction) => Promise<T>,
  /** EG-4: fields added to a successful answer beside `data` (e.g. budgetWarnings), read after the action ran */
  extra: () => Record<string, unknown> = () => ({}),
  /**
   * `implicitIdempotency` (ID-01): a money-creating route opts in to an implicit content-scoped operation id.
   * `capacity`: the route's writes are metered by the API transaction quota, so the slot is taken here, inside the
   * save's own transaction (the middleware before the route is only the early refusal).
   * `getDb`: the same injection point `runRegisteredCommand`'s dependencies offer, for tests to supply a database.
   */
  options: { implicitIdempotency?: boolean; capacity?: 'transactions'; getDb?: () => Firestore } = {},
) {
  if (!workspaceId || typeof workspaceId !== 'string' || !workspaceId.trim()) {
    return res.status(400).json(withResponseRequestId(res, {
      status: 'error',
      message: 'Workspace ID is required for command execution'
    }));
  }

  const user = requestUser(req);
  const rawOperationId = extractCanonicalOperationId(req);
  // ID-01: an opted-in route gives a request with no explicit id an implicit, content-derived one,
  // so a headerless retry of the same content replays the stored result instead of executing the
  // money movement a second time. The record carries the actor: a different user repeating the same
  // content is refused (409), never replayed.
  const operationId = rawOperationId || (options.implicitIdempotency ? `implicit_${requestPayloadHash(req.body)}` : undefined);

  const ctx: CommandContext = {
    actor: user?.uid || 'anonymous',
    workspaceId: workspaceId.trim(),
    operationType,
    operationId,
    user,
  };

  const db = options.getDb ? options.getDb() : getDb();
  const refreshUser = async (t?: FirestoreTransaction) => {
    const effective = await refreshDirectoryAdminAuthority(db, user, t);
    // Replace the request's identity reference. The route callback receives this complete object
    // through ctx; no security field is left behind by a partial Object.assign.
    ctx.user = effective;
    (req as UserRequest).user = effective;
    return effective;
  };
  // QT1 (#1337): a legacy route that the API quota gates takes its slot inside the same transaction that saves
  // the entry — the middleware before the route is only the friendly early refusal. A batch counts in full.
  const actionInTransaction = async (t: FirestoreTransaction) => {
    const currentUser = await refreshUser(t);
    if (options.capacity !== 'transactions') return action(ctx, t);
    const snap = await t.get(db.collection('workspaces').doc(ctx.workspaceId));
    const latest = snap.data();
    // A workspace that is gone is refused as before (the route's own membership check: 403), never saved
    // unmetered; a present document whose policy cannot be read is refused inside withMonthlyQuota (D5BW1).
    if (!snap.exists || (!isWorkspaceMemberData(latest, currentUser, ctx.workspaceId) && !carriesPlatformAdminClaim(currentUser))) {
      throw new HttpError('Not a member', 403);
    }
    return withMonthlyQuota(t as never, db, ctx.workspaceId, latest, pendingEntries(req.body), () => action(ctx, t));
  };

  if (!operationId) {
    // No operation ID and the route did not opt into an implicit one: execute within a single
    // Firestore transaction, exactly as before ID-01.
    try {
      const result = await db.runTransaction(async (t) => {
        return await actionInTransaction(t);
      });
      return res.json({ status: 'success', data: result, ...extra() });
    } catch (error) {
      const quotaBody = quotaFailureBody(error);
      if (quotaBody) {
        return res.status((error as { status: number }).status).json(withResponseRequestId(res, quotaBody));
      }
      const status = (error as { status?: number }).status || 500;
      if (status >= 500) {
        const correlationId = `err_${Date.now()}_${randomBytes(4).toString('hex')}`;
        console.error('[CommandExecutor:%s] %s failed:', correlationId, operationType, error);
        return res.status(status).json(withResponseRequestId(res, {
          status: 'error',
          message: 'An internal server error occurred.',
          correlationId
        }));
      }
      console.error('[CommandExecutor] Operation %s failed:', operationType, error);
      const code = (error as { code?: unknown }).code;
      return res.status(status).json(withResponseRequestId(res,
        { status: 'error', message: errorMessage(error), ...(typeof code === 'string' ? { code } : {}), details: (error as { details?: unknown }).details }));
    }
  }

  // Canonical namespaced key: workspaceId:operationType:operationId
  const scopedKey = deriveScopedOperationKey(ctx.workspaceId, operationType, operationId);

  try {
    const implicit = !rawOperationId;
    const result = await executeIdempotent(scopedKey, {
      ...ctx,
      db,
      payloadHash: requestPayloadHash(req.body),
      ...(implicit ? { replayWindowMs: IMPLICIT_REPLAY_WINDOW_MS } : {}),
      shouldReplay: async (t) => {
        // A stored success is authorized here; a new write is authorized again by
        // actionInTransaction below. These are not two checks on the same write.
        const currentUser = await refreshUser(t);
        const snap = await t.get(db.collection('workspaces').doc(ctx.workspaceId));
        if (!snap.exists || !mayPostEntries(snap.data(), currentUser, ctx.workspaceId)) {
          throw new HttpError('Not a member or no longer allowed to post entries', 403);
        }
        return true;
      },
    }, actionInTransaction);
    return res.json({ status: 'success', data: result, ...extra() });
  } catch (error) {
    const failureCode = (error as { code?: unknown }).code;
    if ((error as { status?: number }).status === 409 || errorMessage(error).includes('already in progress')) {
      return res.status(409).json(withResponseRequestId(res, { status: 'error', message: errorMessage(error), ...(typeof failureCode === 'string' ? { code: failureCode } : {}) }));
    }
    const quotaBody = quotaFailureBody(error);
    if (quotaBody) {
      return res.status((error as { status: number }).status).json(withResponseRequestId(res, quotaBody));
    }
    const status = (error as { status?: number }).status || 500;
    if (status >= 500) {
      const correlationId = `err_${Date.now()}_${randomBytes(4).toString('hex')}`;
      console.error('[CommandExecutor:%s] Idempotent operation %s failed:', correlationId, logSafe(scopedKey), logSafeDetail(error));
      return res.status(status).json(withResponseRequestId(res, {
        status: 'error',
        message: 'An internal server error occurred.',
        correlationId
      }));
    }
    console.error('[CommandExecutor] Idempotent operation %s failed:', logSafe(scopedKey), logSafeDetail(error));
    return res.status(status).json(withResponseRequestId(res,
      { status: 'error', message: errorMessage(error), ...(typeof failureCode === 'string' ? { code: failureCode } : {}), details: (error as { details?: unknown }).details }));
  }
}
