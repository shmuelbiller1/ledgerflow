/**
 * #1335 admin operations routes: E4 invitations, E6 staff capability roles, E7 tester cohort,
 * E9 support timeline, E10 operational overview, E11 read-only billing ops, E12 data rights,
 * E13 admin notes. Every route requires a verified person session plus a platform-admin or
 * least-privilege support capability; sensitive writes also require a fresh MFA step-up and are
 * audited by the services. No endpoint here charges, cancels, refunds or changes a plan.
 */
import express from 'express';
import { z } from 'zod';
import { authenticate, handleApiError, sendError } from '../http/serverKit';
import type { AuthenticatedRequest } from '../http/serverKit';
import { authAdmin } from '../auth/supabaseAuth';
import { getDb } from '../db/firestore';
import { extractCanonicalOperationId } from '../utils/idempotency';
import { requireAdminStepUp } from '../services/adminStepUpService';
import { requireSupportCapability, loadActorAccess, listStaffAssignments, assignSupportRoles, revokeSupportRoles, type StaffAccessRequest } from '../services/supportRolesService';
import { acceptAdminInvitation, createAdminInvitation, listAdminInvitations, revokeAdminInvitation } from '../services/adminInvitationService';
import { addAdminNote, listAdminNotes } from '../services/adminNotesService';
import { addTesterFeedback, listTesterCohort, previewTesterEnvironmentReset, resetTesterEnvironment } from '../services/testerCohortService';
import { createDataRightsRequest, executeDataRightsDeletion, listDataRightsRequests, runDataRightsExport, updateDataRightsRequest } from '../services/dataRightsService';
import { logAdminView } from '../services/adminViewLog';
import { buildBillingOps, buildOperationalOverview, buildSupportTimeline } from '../services/adminOperationsService';
import { SUPPORT_ROLE_MATRIX, supportRoleMatrix } from '../../lib/supportRoles';

const reason = z.string().trim().min(8, 'A reason of at least 8 characters is required').max(500);
const targetId = z.string().trim().min(1).max(200);

const NoteBody = z.object({ targetType: z.enum(['user', 'workspace']), targetId, body: z.string().trim().min(1).max(2000), reason: z.string().trim().min(3).max(200) }).strict();
const FeedbackBody = z.object({
  uid: targetId, outcome: z.enum(['positive', 'neutral', 'issue']), message: z.string().trim().min(1).max(2000),
  workspaceId: targetId.optional(), followUpOptIn: z.boolean().optional(),
}).strict();
const ResetPreviewBody = z.object({ uid: targetId, workspaceId: targetId }).strict();
const ResetBody = z.object({ uid: targetId, workspaceId: targetId, reason, confirmation: z.string().trim().min(1).max(100) }).strict();
const InvitationBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254), role: z.string().trim().min(2).max(40), reason,
  expiresInDays: z.number().int().min(1).max(30).optional(), operationId: z.string().trim().min(8).max(64).optional(),
}).strict();
const RevokeInvitationBody = z.object({ reason }).strict();
const AcceptBody = z.object({ token: z.string().trim().min(8).max(200) }).strict();
const StaffBody = z.object({ roles: z.array(z.string().trim().min(2).max(40)).min(1).max(6), reason }).strict();
const StaffRevokeBody = z.object({ reason }).strict();
const IdentityVerificationBody = z.object({
  method: z.enum(['signed_in_session', 'verified_email', 'support_ticket']),
  reference: z.string().trim().min(1, 'Add a reference for the identity verification').max(200),
}).strict();
const DataRequestCreateBody = z.object({
  subjectUid: targetId, type: z.enum(['access', 'export', 'deletion', 'rectification']), reason, note: z.string().trim().max(2000).optional(),
  identityVerification: IdentityVerificationBody,
}).strict();
const DataRequestUpdateBody = z.object({ status: z.enum(['open', 'in_review', 'completed', 'rejected']), reason, note: z.string().trim().max(2000).optional() }).strict();
const ConfirmBody = z.object({ confirmation: z.string().trim().min(1).max(100) }).strict();

type Handler = (req: express.Request, res: express.Response) => Promise<void>;

function route(handler: Handler) {
  return async (req: express.Request, res: express.Response): Promise<void> => {
    try {
      await handler(req, res);
    } catch (err) {
      if (err instanceof z.ZodError) {
        sendError(res, err.issues[0]?.message || 'Invalid request', 400, err.issues);
        return;
      }
      const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : undefined;
      if (status && status >= 400 && status < 600) {
        sendError(res, err instanceof Error ? err.message : 'Request refused', status);
        return;
      }
      handleApiError(res, err);
    }
  };
}

function actorOf(req: express.Request): { uid: string; email: string; platformAdmin: boolean } {
  const authReq = req as StaffAccessRequest;
  return {
    uid: authReq.user.uid,
    email: authReq.user.email || '',
    platformAdmin: authReq.staffAccess?.platformAdmin === true,
  };
}

export function registerAdminOperationsRoutes(app: express.Express): void {
  const router = express.Router();
  // The caller's own capabilities and the proposed capability matrix (E6).
  router.get('/me', route(async (req, res) => {
    const authReq = req as AuthenticatedRequest;
    const access = await loadActorAccess(getDb(), authReq.user.uid);
    res.json({
      status: 'success',
      data: {
        uid: authReq.user.uid,
        platformAdmin: access.platformAdmin,
        roles: access.roles,
        active: access.active,
        capabilities: access.capabilities,
        matrix: supportRoleMatrix(),
      },
    });
  }));

  // E10 operational overview: explicit null for unavailable source data.
  router.get('/overview', requireSupportCapability('operations.view'), route(async (_req, res) => {
    const overview = await buildOperationalOverview(getDb());
    res.json({ status: 'success', data: overview });
  }));

  // E9 support timeline: bounded chronological merge, no private document content.
  router.get('/timeline', requireSupportCapability('operations.view'), route(async (req, res) => {
    const userId = typeof req.query.userId === 'string' && req.query.userId.trim() ? req.query.userId.trim() : undefined;
    const workspaceId = typeof req.query.workspaceId === 'string' && req.query.workspaceId.trim() ? req.query.workspaceId.trim() : undefined;
    if (!userId && !workspaceId) return sendError(res, 'Provide a userId or a workspaceId', 400);
    const limit = Number(req.query.limit ?? 100);
    const before = typeof req.query.before === 'string' && req.query.before ? req.query.before : undefined;
    const result = await buildSupportTimeline(getDb(), { userId, workspaceId }, { limit, before });
    await logAdminView(getDb(), req, `support timeline of ${[userId, workspaceId].filter(Boolean).join(' and ')}`);
    res.json({ status: 'success', data: result });
  }));

  // E11 read-only billing operations facts (resolved through the one entitlement resolver).
  router.get('/billing', requireSupportCapability('billing.view'), route(async (req, res) => {
    const email = typeof req.query.email === 'string' ? req.query.email.trim().toLowerCase() : '';
    let uid = typeof req.query.uid === 'string' ? req.query.uid.trim() : '';
    if (!uid && email) {
      try {
        uid = (await authAdmin.getUserByEmail(email)).uid;
      } catch (err) {
        if ((err as { code?: string })?.code === 'auth/user-not-found') return sendError(res, 'No account uses this email', 404);
        throw err;
      }
    }
    if (!uid) return sendError(res, 'Provide a uid or an email', 400);
    const view = await buildBillingOps(getDb(), uid);
    await logAdminView(getDb(), req, `billing of ${uid}`);
    res.json({ status: 'success', data: view });
  }));

  // E7 tester cohort lifecycle view.
  router.get('/cohort', requireSupportCapability('operations.view'), route(async (req, res) => {
    const rows = await listTesterCohort(getDb());
    await logAdminView(getDb(), req, 'tester list');
    res.json({ status: 'success', data: rows });
  }));

  router.post('/cohort/feedback', requireSupportCapability('cohort.feedback'), requireAdminStepUp, route(async (req, res) => {
    const body = FeedbackBody.parse(req.body);
    const record = await addTesterFeedback(getDb(), actorOf(req), body);
    res.json({ status: 'success', data: record });
  }));

  router.post('/cohort/reset/preview', requireSupportCapability('cohort.reset'), requireAdminStepUp, route(async (req, res) => {
    const body = ResetPreviewBody.parse(req.body);
    const preview = await previewTesterEnvironmentReset(getDb(), body.uid, body.workspaceId);
    res.json({ status: 'success', data: preview });
  }));

  router.post('/cohort/reset', requireSupportCapability('cohort.reset'), requireAdminStepUp, route(async (req, res) => {
    const body = ResetBody.parse(req.body);
    const result = await resetTesterEnvironment(getDb(), actorOf(req), body);
    res.json({ status: 'success', data: result });
  }));

  // E13 admin notes.
  router.get('/notes', requireSupportCapability('operations.view'), route(async (req, res) => {
    const targetType = typeof req.query.targetType === 'string' ? req.query.targetType : '';
    const id = typeof req.query.targetId === 'string' ? req.query.targetId : '';
    if (!targetType || !id) return sendError(res, 'Provide targetType and targetId', 400);
    const notes = await listAdminNotes(getDb(), targetType, id, Number(req.query.limit ?? 100));
    await logAdminView(getDb(), req, `notes on ${targetType} ${id}`);
    res.json({ status: 'success', data: notes });
  }));

  router.post('/notes', requireSupportCapability('notes.write'), requireAdminStepUp, route(async (req, res) => {
    const body = NoteBody.parse(req.body);
    const note = await addAdminNote(getDb(), actorOf(req), body);
    res.json({ status: 'success', data: note });
  }));

  // E4 admin/support invitations.
  router.get('/invitations', requireSupportCapability('invitations.send'), route(async (_req, res) => {
    const invitations = await listAdminInvitations(getDb());
    res.json({ status: 'success', data: invitations, roles: Object.values(SUPPORT_ROLE_MATRIX).map(r => ({ id: r.id, label: r.label })) });
  }));

  router.post('/invitations', requireSupportCapability('invitations.send'), requireAdminStepUp, route(async (req, res) => {
    const body = InvitationBody.parse(req.body);
    const actor = actorOf(req);
    const operationId = extractCanonicalOperationId(req) ?? body.operationId;
    const result = await createAdminInvitation(getDb(), actor, { ...body, ...(operationId ? { operationId } : {}) });
    res.json({ status: 'success', data: result.invitation, delivered: result.delivered, replayed: result.replayed });
  }));

  router.post('/invitations/:invitationId/revoke', requireSupportCapability('invitations.send'), requireAdminStepUp, route(async (req, res) => {
    const { invitationId } = req.params as Record<string, string>;
    const body = RevokeInvitationBody.parse(req.body);
    const invitation = await revokeAdminInvitation(getDb(), actorOf(req), invitationId, body.reason);
    res.json({ status: 'success', data: invitation });
  }));

  // Invitee acceptance: only a signed-in person whose verified email matches the invitation.
  router.post('/invitations/accept', route(async (req, res) => {
    const authReq = req as AuthenticatedRequest & { user: { email_verified?: boolean; developerWorkspaceId?: string } };
    if (authReq.user.developerWorkspaceId) return sendError(res, 'API keys cannot accept an invitation', 403);
    const body = AcceptBody.parse(req.body);
    const result = await acceptAdminInvitation(getDb(), {
      uid: authReq.user.uid,
      email: authReq.user.email || '',
      emailVerified: authReq.user.email_verified === true,
    }, body.token);
    res.json({ status: 'success', data: result });
  }));

  // E6 staff capability assignments: platform-admin only (staff.assign is never given to support roles).
  router.get('/staff', requireSupportCapability('staff.assign'), route(async (_req, res) => {
    const staff = await listStaffAssignments(getDb());
    res.json({ status: 'success', data: { staff, matrix: supportRoleMatrix() } });
  }));

  router.put('/staff/:uid', requireSupportCapability('staff.assign'), requireAdminStepUp, route(async (req, res) => {
    const { uid } = req.params as Record<string, string>;
    const body = StaffBody.parse(req.body);
    const result = await assignSupportRoles(getDb(), actorOf(req), uid, body.roles, body.reason);
    res.json({ status: 'success', data: result });
  }));

  router.post('/staff/:uid/revoke', requireSupportCapability('staff.assign'), requireAdminStepUp, route(async (req, res) => {
    const { uid } = req.params as Record<string, string>;
    const body = StaffRevokeBody.parse(req.body);
    const result = await revokeSupportRoles(getDb(), actorOf(req), uid, body.reason);
    res.json({ status: 'success', data: result });
  }));

  // E12 data-rights requests, confirmed export, and platform-admin-only account deletion.
  router.get('/data-rights', requireSupportCapability('data_rights.manage'), route(async (req, res) => {
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
    const subjectUid = typeof req.query.subjectUid === 'string' && req.query.subjectUid ? req.query.subjectUid : undefined;
    const rows = await listDataRightsRequests(getDb(), { status, subjectUid, limit: Number(req.query.limit ?? 100) });
    await logAdminView(getDb(), req, subjectUid ? `data requests of ${subjectUid}` : 'data request list');
    res.json({ status: 'success', data: rows });
  }));

  router.post('/data-rights', requireSupportCapability('data_rights.manage'), requireAdminStepUp, route(async (req, res) => {
    const body = DataRequestCreateBody.parse(req.body);
    const record = await createDataRightsRequest(getDb(), actorOf(req), body);
    res.json({ status: 'success', data: record });
  }));

  router.patch('/data-rights/:requestId', requireSupportCapability('data_rights.manage'), requireAdminStepUp, route(async (req, res) => {
    const { requestId } = req.params as Record<string, string>;
    const body = DataRequestUpdateBody.parse(req.body);
    const record = await updateDataRightsRequest(getDb(), actorOf(req), requestId, body);
    res.json({ status: 'success', data: record });
  }));

  router.post('/data-rights/:requestId/export', requireSupportCapability('data_rights.manage'), requireAdminStepUp, route(async (req, res) => {
    const { requestId } = req.params as Record<string, string>;
    const body = ConfirmBody.parse(req.body);
    const result = await runDataRightsExport(getDb(), actorOf(req), requestId, body.confirmation);
    res.json({ status: 'success', data: result });
  }));

  router.post('/data-rights/:requestId/delete-account', requireSupportCapability('data_rights.manage'), requireAdminStepUp, route(async (req, res) => {
    if (actorOf(req).platformAdmin !== true) {
      return sendError(res, 'Only a platform admin can execute an account deletion request', 403);
    }
    const { requestId } = req.params as Record<string, string>;
    const body = ConfirmBody.parse(req.body);
    const result = await executeDataRightsDeletion(getDb(), actorOf(req), requestId, body.confirmation);
    res.json({ status: 'success', data: result });
  }));
  app.use('/api/v1/admin/operations', authenticate, router);
}
