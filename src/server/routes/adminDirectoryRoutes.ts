import express from 'express';
import { z } from 'zod';
import { authenticate, requireAdmin, handleApiError, sendError } from '../http/serverKit';
import type { AuthenticatedRequest } from '../http/serverKit';
import { getDb } from '../db/firestore';
import { authAdmin } from '../auth/supabaseAuth';
import { deriveScopedOperationKey, extractCanonicalOperationId } from '../utils/idempotency';
import { writeServerAuditLog } from '../services/auditLogService';
import {
  directoryUserDetail,
  listDirectoryUsers,
} from '../services/adminDirectoryService';
import {
  applyPlanOverride,
  createPlatformGrant,
  extendPlatformGrant,
  listPlatformGrants,
  revokePlatformGrant,
} from '../services/platformGrantService';
import { grantPreviewTokenMatches, previewPlatformGrant } from '../services/platformGrantPreview';
import { cancelWaitingGrant, claimIfAccountMade, createWaitingGrant, isWaitingGrantId, nobodyYet, stillWaits } from '../services/waitingGrants';
import { grantScopeFor, setGrantLaterBooks } from '../../areas/platform/server';
import { requireAdminStepUp } from '../services/adminStepUpService';
import { MAX_GRANT_AI_CREDITS } from '../../lib/entitlements';

/** The grant an operation id already committed, if any; an unchanged retry replays it without a new preview. */
async function committedGrant(db: ReturnType<typeof getDb>, operationId: string | undefined): Promise<{ id: string; scope?: 'all_owned_workspaces' | 'selected_workspaces'; workspaceIds?: string[] } | null> {
  const id = operationId?.trim();
  if (!id) return null;
  const snap = await db.collection('idempotencyKeys').doc(deriveScopedOperationKey('system', 'PLATFORM_GRANT_CREATE', id)).get();
  const data = snap.exists ? snap.data() as { status?: string; result?: { id?: string; grant?: { id?: string; scope?: unknown; workspaceIds?: unknown } } } : undefined;
  if (data?.status !== 'success' || !data.result) return null;
  const grant = data.result.grant;
  const scope = grant?.scope === 'all_owned_workspaces' || grant?.scope === 'selected_workspaces' ? grant.scope : undefined;
  const workspaceIds = Array.isArray(grant?.workspaceIds) ? grant.workspaceIds.map(String) : undefined;
  return { id: String(grant?.id ?? data.result.id ?? ''), ...(scope ? { scope } : {}), ...(workspaceIds ? { workspaceIds } : {}) };
}
import {
  adminIdentityStatus,
  reactivatePlatformUser,
  reconcileAdminIdentity,
  suspendPlatformUser,
} from '../services/adminIdentityService';
import { asked, logAdminView } from '../services/adminViewLog';

/**
 * The rest of the one admin directory (#1335 B1–B4, C1, E1–E3, E5, E7, E8): the read side
 * (complete directory with search/filters/keyset paging, per-user detail with drift, identity
 * status) and the reviewed lifecycle/grant operations. Every write goes through the shared
 * services — this file only validates input, resolves the actor/target and shapes responses, so
 * the panel, the routes and the enforcement gates cannot disagree (C1).
 */

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLAN_IDS = ['free', 'growth', 'pro', 'enterprise'] as const;

const reasonField = z.string().trim().min(8, 'A reason of at least 8 characters is required');

const SuspendBody = z.object({ reason: reasonField });
const RevokeSessionsBody = z.object({ reason: reasonField });
const operationIdField = z.string().trim().min(8).max(64).optional();

/** Preserve the verified caller's directory state for transaction-time admin checks. */
function adminActor(req: AuthenticatedRequest) {
  const user = req.user;
  return {
    uid: user.uid,
    email: user.email || '',
    admin: user.admin,
    role: user.role,
    platformAdminDirectoryChecked: user.platformAdminDirectoryChecked,
    developerWorkspaceId: user.developerWorkspaceId,
    usedApiKeyId: user.usedApiKeyId,
    assistantSandboxId: user.assistantSandboxId,
    agentGrantId: user.agentGrantId,
  };
}

const GrantFieldsBase = z.object({
  email: z.string().trim().toLowerCase().email().optional(),
  uid: z.string().trim().optional(),
  kind: z.enum(['tester', 'complimentary']),
  level: z.enum(['full', 'growth', 'pro']).optional(),
  scope: z.enum(['all_owned_workspaces', 'selected_workspaces']).default('all_owned_workspaces'),
  workspaceIds: z.array(z.string().min(1)).optional(),
  /** With all owned workspaces: `false` leaves out the ones the person opens later (#1335 A4). */
  laterBooks: z.boolean().optional(),
  durationDays: z.number().int().min(1).max(3650).optional(),
  expiresAt: z.string().datetime().optional(),
  reason: reasonField,
  purpose: z.string().trim().max(500).optional(),
  /** Explicit AI credits for the grant month; the admin chooses the amount (B3). */
  aiCredits: z.number().int().min(1).max(MAX_GRANT_AI_CREDITS).optional(),
  operationId: operationIdField,
});

/** E15: creation carries the previewId issued by the read-only preview route for the same input. */
const GrantCreateBodyBase = GrantFieldsBase.extend({
  previewId: z.string().trim().min(1, 'Preview the grant effect before creating the grant').max(128),
});

function validateGrantShape(
  val: { email?: string; uid?: string; kind: 'tester' | 'complimentary'; level?: 'full' | 'growth' | 'pro'; scope: 'all_owned_workspaces' | 'selected_workspaces'; workspaceIds?: string[] },
  ctx: z.RefinementCtx,
) {
  if (!val.email && !val.uid) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['email'], message: 'Provide the email or user id of the person' });
  }
  if (val.scope === 'selected_workspaces' && !(val.workspaceIds && val.workspaceIds.length > 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['workspaceIds'], message: 'Select at least one workspace' });
  }
  if (val.kind === 'complimentary' && !val.level) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['level'], message: 'A complimentary grant needs its level (full, growth or pro)' });
  }
  if (val.kind === 'tester' && val.level) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['level'], message: 'A tester grant does not raise the plan meter; omit level' });
  }
}

export const GrantCreateBody = GrantCreateBodyBase.superRefine(validateGrantShape);
export const GrantPreviewBody = GrantFieldsBase.omit({ reason: true, operationId: true }).superRefine(validateGrantShape);

/** A running grant changes in one way at a time: its end, or whether it covers workspaces opened later (#1335 A4). */
export const GrantExtendBody = z.object({
  expiresAt: z.string().datetime().optional(), laterBooks: z.boolean().optional(), reason: reasonField, operationId: operationIdField,
}).refine(body => (body.expiresAt === undefined) !== (body.laterBooks === undefined), 'Give either a new expiry date or whether workspaces opened later are covered');
export const GrantRevokeBody = z.object({ reason: reasonField, operationId: operationIdField });
export const PlanOverrideBody = z.object({
  email: z.string().trim().toLowerCase().email().optional(),
  uid: z.string().trim().optional(),
  level: z.enum(['pro', 'growth', 'none']),
  reason: reasonField,
  operationId: operationIdField,
}).superRefine((val, ctx) => {
  if (!val.email && !val.uid) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['email'], message: 'Provide the email or user id of the person' });
  }
});

export function registerAdminDirectoryRoutes(app: express.Express): void {
  // B1/E1: the complete directory — search, filters, stable keyset paging, counts, orphans listed
  // with an explicit state instead of being silently omitted.
  app.get('/api/v1/admin/users', authenticate, requireAdmin, async (req, res) => {
    try {
      const db = getDb();
      const roleParam = String(req.query.role || '');
      const statusParam = String(req.query.status || '');
      const grantParam = String(req.query.grant || '');
      const kindParam = String(req.query.kind || '');
      const planParam = String(req.query.plan || '');
      if (roleParam && roleParam !== 'admin' && roleParam !== 'client') return sendError(res, 'Invalid role filter', 400);
      if (statusParam && statusParam !== 'active' && statusParam !== 'suspended') return sendError(res, 'Invalid status filter', 400);
      if (grantParam && grantParam !== 'active' && grantParam !== 'none') return sendError(res, 'Invalid grant filter', 400);
      if (kindParam && kindParam !== 'tester' && kindParam !== 'complimentary') return sendError(res, 'Invalid kind filter', 400);
      if (planParam && !(PLAN_IDS as readonly string[]).includes(planParam)) return sendError(res, 'Invalid plan filter', 400);
      const limitRaw = Number(req.query.limit ?? 50);
      if (!Number.isFinite(limitRaw) || limitRaw < 1 || limitRaw > 100) return sendError(res, 'limit must be between 1 and 100', 400);
      const startAfter = typeof req.query.startAfter === 'string' && req.query.startAfter ? req.query.startAfter : undefined;

      const page = await listDirectoryUsers(db, {
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        role: (roleParam || undefined) as 'admin' | 'client' | undefined,
        status: (statusParam || undefined) as 'active' | 'suspended' | undefined,
        grant: (grantParam || undefined) as 'active' | 'none' | undefined,
        grantKind: (kindParam || undefined) as 'tester' | 'complimentary' | undefined,
        plan: (planParam || undefined) as typeof PLAN_IDS[number] | undefined,
        limit: limitRaw,
        startAfter,
      });
      const countRow = await db.pool.query<{ profiles: string }>(
        `select count(*)::text as profiles from ${db.tableSource('users')}`);
      await logAdminView(db, req, `account list${asked(req)}`);
      res.json({
        status: 'success',
        users: page.users,
        orphaned: page.orphaned,
        counts: { profiles: Number(countRow.rows[0]?.profiles || 0), orphaned: page.orphaned.length },
        ...(page.nextStartAfter ? { nextStartAfter: page.nextStartAfter } : {}),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // B2/E7/E8/E9: one person's identity, role, grants, workspaces, effective entitlements and the
  // drift between sources. Deliberately carries no transactions or private customer documents.
  app.get('/api/v1/admin/users/:userId', authenticate, requireAdmin, async (req, res) => {
    try {
      const { userId } = req.params as Record<string, string>;
      if (!USER_ID.test(userId)) return sendError(res, 'Invalid user id', 400);
      const detail = await directoryUserDetail(getDb(), userId);
      if (!detail) return sendError(res, 'No account uses this id', 404);
      await logAdminView(getDb(), req, `account ${userId}`);
      res.json({ status: 'success', data: detail });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // C2: show claims/profile/index agreement; reconcile repairs the claim projection only.
  app.get('/api/v1/admin/users/:userId/identity', authenticate, requireAdmin, async (req, res) => {
    try {
      const { userId } = req.params as Record<string, string>;
      if (!USER_ID.test(userId)) return sendError(res, 'Invalid user id', 400);
      const status = await adminIdentityStatus(getDb(), userId);
      const directoryAdmin = status.role === 'admin' || status.index;
      await logAdminView(getDb(), req, `account ${userId}`);
      res.json({
        status: 'success',
        data: {
          ...status,
          directoryAdmin,
          claimSyncNeeded: status.claim !== directoryAdmin,
          needsReview: !status.consistent,
        },
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/v1/admin/users/:userId/identity/reconcile', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const { userId } = req.params as Record<string, string>;
      if (!USER_ID.test(userId)) return sendError(res, 'Invalid user id', 400);
      const authReq = req as AuthenticatedRequest;
      const result = await reconcileAdminIdentity(getDb(),
        adminActor(authReq), userId);
      res.json({ status: 'success', data: result });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // E3/E5: reviewed suspend/reactivate with session + token enforcement, and standalone session
  // revocation for compromised-account containment. Suspension never touches books or data.
  app.post('/api/v1/admin/users/:userId/suspend', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const { userId } = req.params as Record<string, string>;
      if (!USER_ID.test(userId)) return sendError(res, 'Invalid user id', 400);
      const body = SuspendBody.parse(req.body);
      const authReq = req as AuthenticatedRequest;
      const target = await resolveTarget(userId);
      const result = await suspendPlatformUser(getDb(),
        adminActor(authReq), target, body.reason);
      res.json({ status: 'success', data: result });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/v1/admin/users/:userId/reactivate', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const { userId } = req.params as Record<string, string>;
      if (!USER_ID.test(userId)) return sendError(res, 'Invalid user id', 400);
      const authReq = req as AuthenticatedRequest;
      const target = await resolveTarget(userId);
      const result = await reactivatePlatformUser(getDb(),
        adminActor(authReq), target);
      res.json({ status: 'success', data: result });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/v1/admin/users/:userId/revoke-sessions', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const { userId } = req.params as Record<string, string>;
      if (!USER_ID.test(userId)) return sendError(res, 'Invalid user id', 400);
      const body = RevokeSessionsBody.parse(req.body);
      const authReq = req as AuthenticatedRequest;
      if (userId === authReq.user.uid) return sendError(res, 'You cannot revoke your own sessions from this screen', 400);
      const db = getDb();
      const target = await resolveTarget(userId);
      await authAdmin.revokeRefreshTokens(userId);
      await writeServerAuditLog({
        workspaceId: 'system', uid: authReq.user.uid, email: authReq.user.email || '',
        action: 'AUTH_SESSIONS_REVOKED', entityType: 'user', entityId: userId,
        details: { description: `Revoked all sessions for ${target.email || userId}: ${body.reason}`, before: null, after: null },
      }, { db });
      res.json({ status: 'success', data: { uid: userId, revoked: true } });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // B3/D2: the grant ledger — list, create (explicit scope and expiry), revoke, extend. The
  // service validates scope against ownership at commit and reports zero-workspace outcomes.
  app.get('/api/v1/admin/platform-grants', authenticate, requireAdmin, async (req, res) => {
    try {
      const db = getDb();
      const uid = typeof req.query.uid === 'string' && req.query.uid ? req.query.uid : undefined;
      if (uid && !USER_ID.test(uid)) return sendError(res, 'Invalid user id', 400);
      const includeEnded = String(req.query.includeEnded || '') === 'true';
      let grants = await listPlatformGrants(db, uid);
      if (!includeEnded) grants = grants.filter(g => g.status === 'active' || stillWaits(g));
      await logAdminView(db, req, uid ? `access grants of ${uid}` : 'access grant list');
      // a fixed end that passed while it waited is over, though nothing has touched the row
      res.json({ status: 'success', data: grants.slice(0, 200).map(g => g.status === 'waiting' && !stillWaits(g) ? { ...g, status: 'expired' } : g) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // B3: read-only before/after preview of a proposed grant (no writes, no audit row).
  app.post('/api/v1/admin/platform-grants/preview', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const body = GrantPreviewBody.parse(req.body);
      const target = body.uid
        ? await resolveTarget(body.uid)
        : await resolveTargetByEmail(body.email!, true) || { uid: nobodyYet(body.email!), email: body.email! };
      const scope = await grantScopeFor(getDb(), target.uid, body);
      const result = await previewPlatformGrant(getDb(), {
        uid: target.uid,
        email: target.email || '',
        kind: body.kind,
        ...(body.level ? { level: body.level } : {}),
        ...scope,
        durationDays: body.durationDays ?? null,
        expiresAt: body.expiresAt ? new Date(body.expiresAt).toISOString() : null,
        ...(body.aiCredits !== undefined ? { aiCredits: body.aiCredits } : {}),
      });
      res.json({ status: 'success', data: { ...result, noAccountYet: target.uid === nobodyYet(target.email) } });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/v1/admin/platform-grants', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const body = GrantCreateBody.parse(req.body);
      const authReq = req as AuthenticatedRequest;
      const db = getDb();
      const target = body.uid
        ? await resolveTarget(body.uid)
        : await resolveTargetByEmail(body.email!, true) || { uid: nobodyYet(body.email!), email: body.email! };
      const operationId = extractCanonicalOperationId(req);
      const committed = await committedGrant(db, operationId);
      // A committed retry keeps the workspace snapshot stored with the grant: the person may have
      // opened more workspaces since, and rebuilding the list would change the request fingerprint.
      const scope = committed?.scope
        ? { scope: committed.scope, ...(committed.workspaceIds ? { workspaceIds: committed.workspaceIds } : {}) }
        : await grantScopeFor(db, target.uid, body);
      // a retry of access that waited is answered as that, also when the person has made the account since
      const noAccountYet = target.uid === nobodyYet(target.email) || (Boolean(body.email) && isWaitingGrantId(committed?.id ?? ''));

      let expiresAt: string | null = null;
      if (body.durationDays) {
        // whole days in UTC (the ISO scale) — no calendar arithmetic the quality ratchet forbids
        expiresAt = new Date(Date.now() + body.durationDays * 86_400_000).toISOString();
      } else if (body.expiresAt) {
        expiresAt = new Date(body.expiresAt).toISOString();
      }

      // Stable operation identity (review P2): x-operation-id / idempotency-key header or
      // body.operationId — a retry after a lost response replays the committed grant.
      const previewInput = {
        uid: target.uid,
        email: target.email || '',
        kind: body.kind,
        ...(body.level ? { level: body.level } : {}),
        ...scope,
        durationDays: body.durationDays ?? null,
        expiresAt: body.durationDays ? null : (body.expiresAt ? new Date(body.expiresAt).toISOString() : null),
        ...(body.aiCredits !== undefined ? { aiCredits: body.aiCredits } : {}),
      };
      // E15: the preview gate is enforced here on the server, not only in the browser.
      // One timestamp binds the preview to its UTC credit month so a boundary crossing needs a new preview.
      // An unchanged retry of a committed operation id replays that grant without a new preview: its
      // effects have already been applied, and createPlatformGrant still checks actor and payload.
      let confirmedWorkspaceIds: string[] | undefined;
      if (!committed) {
        const previewNow = new Date();
        const preview = await previewPlatformGrant(db, previewInput, previewNow);
        if (!preview.ok) {
          return sendError(res, preview.blockingReason || 'This grant would change nothing; the preview refused it.', 400);
        }
        if (!grantPreviewTokenMatches(previewInput, true, body.previewId, previewNow.toISOString().slice(0, 7), preview)) {
          return sendError(res, 'The grant preview does not match this request. Preview the grant effect again before creating it.', 409);
        }
        confirmedWorkspaceIds = preview.workspaces.map(w => w.id);
      }
      if (noAccountYet) {
        const grant = await createWaitingGrant(db, adminActor(authReq),
          { ...previewInput, reason: body.reason, purpose: body.purpose, ...(operationId ? { operationId } : {}) });
        const claimed = await claimIfAccountMade(db, target.email);
        if (claimed) return res.json({ status: 'success', data: claimed });
        return res.json({ status: 'success', data: { grant, workspaces: [], coversFutureWorkspaces: true, noAccountYet: true, rejectedWorkspaceIds: [], stillBilled: [] } });
      }

      const result = await createPlatformGrant(db,
        adminActor(authReq),
        {
          uid: target.uid,
          email: target.email || '',
          kind: body.kind,
          ...(body.level ? { level: body.level } : {}),
          ...scope,
          requestedScope: body.scope,
          requestedWorkspaceIds: body.workspaceIds,
          reason: body.reason,
          ...(body.purpose ? { purpose: body.purpose } : {}),
          ...(body.aiCredits !== undefined ? { aiCredits: body.aiCredits } : {}),
          expiresAt,
          // The stable expiry POLICY travels with the computed date (review P2): the
          // idempotency fingerprint hashes this, never the retry-dependent `expiresAt`.
          durationDays: body.durationDays ?? null,
          ...(operationId ? { operationId } : {}),
          ...(confirmedWorkspaceIds ? { confirmedWorkspaceIds } : {}),
        });
      res.json({ status: 'success', data: result });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/v1/admin/platform-grants/:grantId/revoke', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const { grantId } = req.params as Record<string, string>;
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(grantId)) return sendError(res, 'Invalid grant id', 400);
      const body = GrantRevokeBody.parse(req.body);
      const authReq = req as AuthenticatedRequest;
      if (isWaitingGrantId(grantId)) {
        const grant = await cancelWaitingGrant(getDb(), adminActor(authReq), grantId, body.reason, extractCanonicalOperationId(req));
        return res.json({ status: 'success', data: { grant, workspaces: [], stillBypassed: [] } });
      }
      const result = await revokePlatformGrant(getDb(),
        adminActor(authReq), grantId, body.reason,
        extractCanonicalOperationId(req));
      res.json({ status: 'success', data: result });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/v1/admin/platform-grants/:grantId/extend', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const { grantId } = req.params as Record<string, string>;
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(grantId)) return sendError(res, 'Invalid grant id', 400);
      const body = GrantExtendBody.parse(req.body);
      const authReq = req as AuthenticatedRequest;
      const actor = adminActor(authReq);
      const operationId = extractCanonicalOperationId(req);
      const result = body.expiresAt === undefined
        ? await setGrantLaterBooks(getDb(), actor, grantId, body.laterBooks === true, body.reason, operationId)
        : await extendPlatformGrant(getDb(), actor, grantId, new Date(body.expiresAt).toISOString(), body.reason, operationId);
      res.json({ status: 'success', data: result });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // B6/C7: canonical audited commercial plan override (replaces the legacy give-access preset).
  app.post('/api/v1/admin/plan-overrides', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const body = PlanOverrideBody.parse(req.body);
      const authReq = req as AuthenticatedRequest;
      const target = body.uid
        ? await resolveTarget(body.uid)
        : await resolveTargetByEmail(body.email!);
      if (!target) return sendError(res, 'No account uses this email', 404);
      const plan = body.level === 'none' ? 'free' : body.level;
      const result = await applyPlanOverride(getDb(),
        adminActor(authReq), target,
        { bypassBilling: false, plan }, body.reason, extractCanonicalOperationId(req));
      res.json({ status: 'success', data: result });
    } catch (err) {
      handleApiError(res, err);
    }
  });
}

/**
 * Directory identity for a user id: profile first, auth row as the fallback (E1: never invented).
 * An id nobody uses is refused: access, a plan or a suspension must never be recorded for no one.
 */
async function resolveTarget(userId: string): Promise<{ uid: string; email: string }> {
  const db = getDb();
  const profile = await db.collection('users').doc(userId).get();
  const profileEmail = profile.exists ? String(profile.data()?.email || '') : '';
  try {
    const authUser = await authAdmin.getUser(userId);
    return { uid: userId, email: profileEmail || authUser.email || '' };
  } catch (err) {
    if (profile.exists) return { uid: userId, email: profileEmail };
    if ((err as { code?: string })?.code === 'auth/user-not-found') {
      throw Object.assign(new Error('No account uses this user id'), { status: 404 });
    }
    throw err;
  }
}

/** `confirmed`: an address somebody typed but never confirmed is not theirs, so nobody has it yet. */
async function resolveTargetByEmail(email: string, confirmed = false): Promise<{ uid: string; email: string } | null> {
  try {
    const user = await authAdmin.getUserByEmail(email);
    if (confirmed && !user.emailVerified) return null;
    return { uid: user.uid, email };
  } catch (err) {
    if ((err as { code?: string })?.code === 'auth/user-not-found') return null;
    throw err;
  }
}
