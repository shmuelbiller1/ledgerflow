/**
 * FLO-Q (#1456) HTTP surface.
 *
 * Person-facing (under the ordinary sign-in, `/api/v1/workspaces/:workspaceId/flo`):
 *   GET  feedback/options            what the dialog may offer this person in this workspace
 *   POST feedback                    a rating, an optional note, and only the ticked content (cleaned)
 *   POST preferences/diagnostics     free: cleaned by default; paid: metadata unless opted in
 *   POST preferences/content-sharing owner/accountant only: members | managers | off
 *
 * There is deliberately no "what happened to the step" endpoint: an outcome is written by the sandbox
 * route that committed the decision, from the record it just wrote. Accepting the person's word for it
 * would let any member claim an acceptance that never happened, and the real decision would then be
 * ignored as a repeat.
 *
 * Developer-facing (`/api/v1/admin/flo`, admin only): the overview, the execution trace, the queues,
 * the access history and emergency access. Every one of these writes an access-log line *before* it
 * answers; the mode is `standard` (metadata) unless the person explicitly opens a case or an
 * emergency grant, so a page can never quietly widen its own permission.
 */
import express from 'express';
import { z } from '../../lib/validation';
import { requestUser } from '../auth/requestUser';
import { getDb, isWorkspaceMemberData, type Firestore } from '../db/firestore';
import { authenticate, requireAdmin } from '../http/serverKit';
import { requireAdminStepUp } from '../services/adminStepUpService';
import { CommandRefusal } from '../utils/commandExecutor';
import { RETENTION_NOTICE, addDays } from '../../lib/floQuality/retention';
import { LANGUAGES } from '../../locales/config';
import type { FeedbackRatingRow } from '../../lib/floQuality/metrics';
import type { FloSignalCode } from '../../lib/floQuality/types';
import { accountingQuality, floOverview, promptModelComparison } from '../../lib/floQuality/metrics';
import { DEFAULT_SHARE, FEEDBACK_CATEGORIES, contentSharingDecision, sharingExplanation } from '../../lib/floQuality/feedback';
import { verifyAccessLogChain, type AccessLogEntry, type EmergencyMinutes, type EmergencyReason } from '../../lib/floQuality/access';
import { buildRegressionCase, caseIdFromSignal, renderCaseYaml } from '../../lib/floQuality/regression';
import {
  listAccessLog, logFloAccess, previewFloFeedback, readFloContent, recordFloFeedback,
  workspaceQualitySettings, writeContentSharingPolicy, writeDiagnosticsPreference,
} from '../services/floQualityService';
import {
  approveEmergencyGrant, createEmergencyGrant, listEmergencyGrants, revokeEmergencyGrant,
} from '../services/floEmergencyAccess';
import {
  decideOpportunity, getFloExecution, listFloExecutionsWindow, listFloFeedback, listFloFeedbackWindow,
  listFloOpportunities, listProposalOutcomes, opportunitiesFrom,
} from '../services/floQualityReads';
import { auditFloAccess, maskExecutionForDeveloper } from '../services/floQualityInspection';

const feedbackBody = z.object({
  executionId: z.string().min(8).max(200),
  rating: z.enum(['up', 'down']),
  categories: z.array(z.string().max(60)).max(20).optional(),
  note: z.string().max(2000).optional(),
  share: z.object({
    diagnostics: z.boolean().optional(), questionAndAnswer: z.boolean().optional(),
    previousMessages: z.boolean().optional(), selectedAccountingDetails: z.boolean().optional(),
  }).strict().optional(),
  sharedText: z.object({
    questionAndAnswer: z.object({ question: z.string().max(8000), answer: z.string().max(16000) }).strict().optional(),
    previousMessages: z.array(z.object({ role: z.enum(['person', 'flo']), text: z.string().max(8000) }).strict()).max(40).optional(),
    selectedAccountingDetails: z.record(z.string().max(80), z.union([z.string().max(500), z.number(), z.boolean(), z.null()])).optional(),
  }).strict().optional(),
  language: z.enum(LANGUAGES).optional(),
}).strict();

const daysQuery = (value: unknown, fallback = 7): number => {
  const days = Number(value ?? fallback);
  return Number.isFinite(days) ? Math.min(90, Math.max(1, Math.round(days))) : fallback;
};

const daysAgo = (days: number): string => addDays(new Date().toISOString(), -days).toISOString();

const purposeOf = (value: unknown): string => {
  const text = typeof value === 'string' ? value.trim().slice(0, 200) : '';
  return text || 'developer review (no case named)';
};

function statusOf(error: unknown): number {
  const status = (error as { status?: unknown })?.status;
  return typeof status === 'number' ? status : 500;
}

function send(res: express.Response, error: unknown): void {
  const status = statusOf(error);
  const body = {
    status: 'error',
    ...(typeof (error as { code?: unknown })?.code === 'string' ? { code: (error as { code: string }).code } : {}),
    message: status >= 500 ? 'Something went wrong. Try again.' : (error instanceof Error ? error.message : 'Request refused'),
  };
  res.status(status).json(body);
}

/** The signed-in person's workspace, with the workspace row (its own policy and plan live here). */
async function memberWorkspace(db: Firestore, req: express.Request): Promise<{ workspaceId: string; workspace: Record<string, unknown> }> {
  const workspaceId = String(req.params.workspaceId ?? '');
  if (!/^[A-Za-z0-9:_-]{1,128}$/.test(workspaceId)) throw new CommandRefusal('Unknown workspace', 404, 'WORKSPACE_NOT_FOUND');
  const snap = await db.collection('workspaces').doc(workspaceId).get();
  const workspace = snap.data() as Record<string, unknown> | undefined;
  if (!snap.exists || !workspace) throw new CommandRefusal('Unknown workspace', 404, 'WORKSPACE_NOT_FOUND');
  // The shared membership test (M-4), never a hand-written `members.includes`: one place decides who
  // belongs to a workspace, so a rule added there applies to this one too.
  if (!isWorkspaceMemberData(workspace, { uid: requestUser(req).uid }, workspaceId)) {
    throw new CommandRefusal('You are not a member of these books', 403, 'FORBIDDEN');
  }
  return { workspaceId, workspace };
}

export function createFloQualityPersonRouter(live: Firestore = getDb()): express.Router {
  // mergeParams: the workspace address is the mount's, and every handler reads `req.params.workspaceId`
  // from it (the sandbox router is mounted the same way).
  const router = express.Router({ mergeParams: true });

  router.get('/feedback/options', async (req, res) => {
    try {
      const { workspaceId } = await memberWorkspace(live, req);
      const settings = await workspaceQualitySettings(live, workspaceId, requestUser(req).uid);
      const decision = contentSharingDecision(settings.role, settings.policy);
      res.json({
        categories: FEEDBACK_CATEGORIES,
        share: DEFAULT_SHARE,
        decision,
        explanation: Object.fromEntries(LANGUAGES.map(language => [language, sharingExplanation(decision, language)])),
        retention: RETENTION_NOTICE,
        plan: settings.plan,
        diagnosticsPreference: settings.diagnostics,
        role: settings.role,
        policy: settings.policy,
      });
    } catch (error) { send(res, error); }
  });

  router.post('/feedback/preview', async (req, res) => {
    try {
      const parsed = feedbackBody.safeParse(req.body);
      if (!parsed.success) throw new CommandRefusal('Check the rating and the shared details', 400, 'INVALID_INPUT', parsed.error.issues);
      const { workspaceId } = await memberWorkspace(live, req);
      const result = await previewFloFeedback(live, requestUser(req), {
        ...parsed.data,
        workspaceId,
        ...(parsed.data.share ? { share: parsed.data.share } : {}),
        ...(parsed.data.sharedText ? { sharedText: parsed.data.sharedText } : {}),
      });
      res.json({ status: 'success', share: result.share, decision: result.decision, preview: result.preview, cleaned: result.cleaned });
    } catch (error) { send(res, error); }
  });

  router.post('/feedback', async (req, res) => {
    try {
      const parsed = feedbackBody.safeParse(req.body);
      if (!parsed.success) throw new CommandRefusal('Check the rating and the shared details', 400, 'INVALID_INPUT', parsed.error.issues);
      const { workspaceId } = await memberWorkspace(live, req);
      const result = await recordFloFeedback(live, requestUser(req), {
        ...parsed.data,
        workspaceId,
        ...(parsed.data.share ? { share: parsed.data.share } : {}),
        ...(parsed.data.sharedText ? { sharedText: parsed.data.sharedText } : {}),
      });
      res.status(201).json({
        status: 'success', feedbackId: result.feedbackId,
        ...(result.ticketId ? { ticketId: result.ticketId, reference: result.reference } : {}),
        share: result.share,
        shared: result.report.shared,
      });
    } catch (error) { send(res, error); }
  });

  router.post('/preferences/diagnostics', async (req, res) => {
    try {
      const parsed = z.object({ value: z.enum(['on', 'off', 'default']) }).strict().safeParse(req.body);
      if (!parsed.success) throw new CommandRefusal('Choose on, off or default', 400, 'INVALID_INPUT');
      const { workspaceId } = await memberWorkspace(live, req);
      const uid = requestUser(req).uid;
      await writeDiagnosticsPreference(live, workspaceId, uid, parsed.data.value);
      await auditFloAccess(live, {
        actorUid: uid, actorEmail: requestUser(req).email ?? '', action: 'flo.diagnostics_preference',
        workspaceId, details: `Diagnostics preference set to ${parsed.data.value}`,
      }).catch(() => {});
      res.json({ status: 'success', value: parsed.data.value });
    } catch (error) { send(res, error); }
  });

  router.post('/preferences/content-sharing', async (req, res) => {
    try {
      const parsed = z.object({ value: z.enum(['members', 'managers', 'off']) }).strict().safeParse(req.body);
      if (!parsed.success) throw new CommandRefusal('Choose members, managers or off', 400, 'INVALID_INPUT');
      const { workspaceId } = await memberWorkspace(live, req);
      const uid = requestUser(req).uid;
      const settings = await workspaceQualitySettings(live, workspaceId, uid);
      if (settings.role !== 'owner' && settings.role !== 'accountant') {
        throw new CommandRefusal('Only an owner or accountant can change who may share book content.', 403, 'ROLE_REQUIRED');
      }
      await writeContentSharingPolicy(live, workspaceId, parsed.data.value);
      await auditFloAccess(live, {
        actorUid: uid, actorEmail: requestUser(req).email ?? '', action: 'flo.content_sharing_policy',
        workspaceId, details: `Flo content sharing set to ${parsed.data.value}`,
      }).catch(() => {});
      res.json({ status: 'success', value: parsed.data.value });
    } catch (error) { send(res, error); }
  });

  return router;
}

export function registerFloQualityAdminRoutes(app: express.Express, live: Firestore = getDb()): void {
  const actor = (req: express.Request) => ({ actorUid: requestUser(req).uid, actorEmail: requestUser(req).email ?? '' });

  app.get('/api/v1/admin/flo/overview', authenticate, requireAdmin, async (req, res) => {
    try {
      const days = daysQuery(req.query.days);
      const from = daysAgo(days);
      const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : undefined;
      // The window, in pages: the totals below are totals of the period, not of its first page. The queue
      // is read for the same workspace and window, so a filtered page shows only its own opportunities.
      const [executionRead, feedbackRead, stored] = await Promise.all([
        listFloExecutionsWindow(live, { from, ...(workspaceId ? { workspaceId } : {}) }),
        listFloFeedbackWindow(live, { from, ...(workspaceId ? { workspaceId } : {}) }),
        listFloOpportunities(live, { from, ...(workspaceId ? { workspaceId } : {}) }),
      ]);
      const records = executionRead.rows;
      const feedback = feedbackRead.rows;
      const me = actor(req);
      await logFloAccess(live, { ...me, mode: 'standard', action: 'view_overview', workspaceId: workspaceId ?? 'all', purpose: `overview, ${days} days` });
      res.json({
        status: 'success', days, sample: records.length,
        truncated: { executions: executionRead.truncated, feedback: feedbackRead.truncated },
        overview: floOverview(records, feedback as unknown as FeedbackRatingRow[], { from, to: new Date().toISOString(), days }),
        accounting: accountingQuality(records),
        promptModel: promptModelComparison(records, feedback as unknown as FeedbackRatingRow[]),
        opportunities: opportunitiesFrom(records, stored, { storedOnly: !workspaceId, ...(workspaceId ? { workspaceId } : {}) }),
        executions: records.map(maskExecutionForDeveloper),
      });
    } catch (error) { send(res, error); }
  });

  app.get('/api/v1/admin/flo/executions/:executionId', authenticate, requireAdmin, async (req, res) => {
    try {
      const execution = await getFloExecution(live, String(req.params.executionId));
      if (!execution) throw Object.assign(new Error('Execution not found'), { status: 404, code: 'EXECUTION_NOT_FOUND' });
      const proposals = await listProposalOutcomes(live, execution.executionId);
      const me = actor(req);
      await logFloAccess(live, {
        ...me, mode: 'standard', action: 'view_execution', workspaceId: execution.workspaceId,
        executionId: execution.executionId, purpose: purposeOf(req.query.purpose),
      });
      res.json({
        status: 'success', execution: maskExecutionForDeveloper(execution),
        proposals,
        // Has cleaned content but has not asked for it: the page shows that a request is possible.
        diagnosticsAvailable: Boolean(execution.diagnostics),
      });
    } catch (error) { send(res, error); }
  });

  app.get('/api/v1/admin/flo/executions/:executionId/diagnostics', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const grantId = typeof req.query.grantId === 'string' ? req.query.grantId : '';
      if (!grantId) throw Object.assign(new Error('An emergency grant is required for cleaned diagnostics'), { status: 403, code: 'GRANT_REQUIRED' });
      const me = actor(req);
      const result = await readFloContent(live, {
        ...me, executionId: String(req.params.executionId), mode: 'emergency', grantId,
        purpose: purposeOf(req.query.purpose),
      });
      res.json({ status: 'success', mode: 'emergency', diagnostics: result.diagnostics });
    } catch (error) { send(res, error); }
  });

  app.get('/api/v1/admin/flo/feedback', authenticate, requireAdmin, async (req, res) => {
    try {
      const days = daysQuery(req.query.days, 30);
      const rows = await listFloFeedback(live, { from: daysAgo(days) });
      const me = actor(req);
      await logFloAccess(live, { ...me, mode: 'standard', action: 'view_feedback', workspaceId: 'all', purpose: `feedback queue, ${days} days` });
      // Content (`shared`, `note`) is not in the queue response: it needs its own logged read.
      res.json({
        status: 'success',
        feedback: rows.map(row => ({
          feedbackId: row.id, executionId: row.executionId, workspaceId: row.workspaceId, rating: row.rating,
          categories: row.categories, status: row.status, createdAt: row.createdAt, ticketId: row.ticketId,
          closedAt: row.closedAt, contentExpiresAt: row.contentExpiresAt,
          hasSharedContent: Boolean(row.shared && Object.keys(row.shared as object).length),
          sharingReason: row.sharingReason,
        })),
      });
    } catch (error) { send(res, error); }
  });

  app.get('/api/v1/admin/flo/feedback/:feedbackId/content', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const feedbackId = String(req.params.feedbackId);
      const executionId = typeof req.query.executionId === 'string' ? req.query.executionId : '';
      if (!executionId) throw Object.assign(new Error('Choose the answer this case is for'), { status: 400, code: 'INVALID_INPUT' });
      const me = actor(req);
      const result = await readFloContent(live, {
        ...me, executionId, mode: 'shared_case', feedbackId, purpose: purposeOf(req.query.purpose),
      });
      res.json({ status: 'success', mode: 'shared_case', shared: result.shared ?? {} });
    } catch (error) { send(res, error); }
  });

  app.get('/api/v1/admin/flo/access-log', authenticate, requireAdmin, async (req, res) => {
    try {
      // One entry more than we show: when the log is longer than a page, the extra (oldest) entry is the
      // predecessor the rest must link to, so a truncated read proves the page and not the whole history.
      const page = await listAccessLog(live, 501);
      const me = actor(req);
      await logFloAccess(live, { ...me, mode: 'standard', action: 'view_access_history', workspaceId: 'system', purpose: 'access history' });
      const ordered = [...page].reverse() as unknown as AccessLogEntry[];
      const truncated = ordered.length > 500;
      const segment = truncated ? ordered.slice(1) : ordered;
      const chain = verifyAccessLogChain(segment, truncated ? ordered[0].entryHash : undefined);
      res.json({
        status: 'success', entries: page.slice(0, 500),
        chain: { ...chain, entriesVerified: segment.length, fromGenesis: !truncated },
      });
    } catch (error) { send(res, error); }
  });

  app.get('/api/v1/admin/flo/emergency', authenticate, requireAdmin, async (req, res) => {
    try {
      const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : undefined;
      const grants = await listEmergencyGrants(live, workspaceId);
      // Every admin read writes its access-log line first, and refuses the view if the line cannot be
      // written: listing the grants is itself a look at who was given emergency access.
      const me = actor(req);
      await logFloAccess(live, { ...me, mode: 'standard', action: 'view_overview', workspaceId: workspaceId ?? 'all', purpose: 'emergency grants' });
      res.json({ status: 'success', grants });
    } catch (error) { send(res, error); }
  });

  app.post('/api/v1/admin/flo/emergency', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const parsed = z.object({
        workspaceId: z.string().min(1).max(128),
        ticket: z.string().min(3).max(200),
        reason: z.string().min(3).max(40),
        justification: z.string().min(30).max(2000),
        minutes: z.union([z.literal(5), z.literal(15), z.literal(30)]),
        resource: z.string().min(1).max(200).optional(),
      }).strict().safeParse(req.body);
      if (!parsed.success) throw Object.assign(new Error('Check the grant details'), { status: 400, code: 'INVALID_INPUT' });
      const me = actor(req);
      const user = requestUser(req);
      // Freshness and the approver both come from the session, never from the body: a client cannot claim
      // it just signed in, and it cannot name the second admin who is supposed to approve the request.
      const grant = await createEmergencyGrant(live, {
        ...parsed.data,
        reason: parsed.data.reason as EmergencyReason,
        minutes: parsed.data.minutes as EmergencyMinutes,
        actorUid: me.actorUid, actorEmail: me.actorEmail,
        aal: typeof user.aal === 'string' ? user.aal : undefined,
        authenticatedAt: typeof user.auth_time === 'number' ? new Date(user.auth_time * 1000).toISOString() : undefined,
      });
      res.status(201).json({ status: 'success', grant, pendingApproval: true });
    } catch (error) { send(res, error); }
  });

  /**
   * The second signature. Only a *different* signed-in admin can approve, and the approver's identity is
   * their session's — nothing in the body decides it. Until this answers, the grant reveals nothing.
   */
  app.post('/api/v1/admin/flo/emergency/:grantId/approve', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const me = actor(req);
      const grant = await approveEmergencyGrant(live, {
        id: String(req.params.grantId), approverUid: me.actorUid, approverEmail: me.actorEmail,
      });
      res.json({ status: 'success', grant });
    } catch (error) { send(res, error); }
  });

  app.post('/api/v1/admin/flo/emergency/:grantId/revoke', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const me = actor(req);
      await revokeEmergencyGrant(live, {
        id: String(req.params.grantId), actorUid: me.actorUid, actorEmail: me.actorEmail,
        ...(typeof req.body?.reason === 'string' ? { reason: req.body.reason.slice(0, 500) } : {}),
      });
      res.json({ status: 'success' });
    } catch (error) { send(res, error); }
  });

  app.post('/api/v1/admin/flo/opportunities/:id/decision', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const parsed = z.object({
        status: z.enum(['open', 'investigating', 'test_created', 'issue_assigned', 'resolved']),
        issueUrl: z.string().url().max(500).optional(),
        assignee: z.string().max(200).optional(),
        regressionCaseId: z.string().max(200).optional(),
      }).strict().safeParse(req.body);
      if (!parsed.success) throw Object.assign(new Error('Unknown decision'), { status: 400, code: 'INVALID_INPUT' });
      const me = actor(req);
      await decideOpportunity(live, { id: String(req.params.id), actorUid: me.actorUid, ...parsed.data });
      await logFloAccess(live, {
        ...me, mode: 'standard', action: 'decide_opportunity', workspaceId: 'system',
        resource: String(req.params.id), purpose: `opportunity → ${parsed.data.status}`,
      });
      res.json({ status: 'success' });
    } catch (error) { send(res, error); }
  });

  /**
   * Turn an opportunity into a draft regression case. The draft is fictional-data only; it is not
   * approved here, because a person has to review the expected values first.
   */
  app.post('/api/v1/admin/flo/opportunities/:id/regression', authenticate, requireAdmin, requireAdminStepUp, async (req, res) => {
    try {
      const parsed = z.object({
        question: z.string().min(5).max(2000),
        values: z.array(z.string().max(200)).max(20).optional(),
        must: z.array(z.string().max(300)).max(20).optional(),
        mustNot: z.array(z.string().max(300)).max(20).optional(),
      }).strict().safeParse(req.body);
      if (!parsed.success) throw Object.assign(new Error('A question is required'), { status: 400, code: 'INVALID_INPUT' });
      const opportunities = await listFloOpportunities(live);
      const opportunity = opportunities.find(row => row.id === String(req.params.id));
      if (!opportunity) throw Object.assign(new Error('Opportunity not found'), { status: 404 });
      const me = actor(req);
      const built = buildRegressionCase({
        id: caseIdFromSignal(opportunity.code, Date.now().toString(36)),
        title: `Regression for ${String(opportunity.code ?? 'signal')}`,
        createdFrom: { kind: 'opportunity', reference: String(req.params.id) },
        ...(typeof opportunity.code === 'string' ? { signal: opportunity.code as FloSignalCode } : {}),
        severity: (opportunity.severity === 'high' || opportunity.severity === 'low' ? opportunity.severity : 'medium'),
        question: parsed.data.question,
        expected: {
          values: parsed.data.values ?? [], must: parsed.data.must ?? [], mustNot: parsed.data.mustNot ?? [],
        },
        createdBy: me.actorEmail || me.actorUid,
      });
      await live.collection('floRegressionCases').doc(built.id).set({ ...built, workspaceId: 'system' });
      await decideOpportunity(live, {
        id: String(req.params.id), actorUid: me.actorUid, status: 'test_created', regressionCaseId: built.id,
      });
      await logFloAccess(live, {
        ...me, mode: 'standard', action: 'create_regression_test', workspaceId: 'system',
        resource: built.id, purpose: `regression draft for ${String(opportunity.code ?? 'signal')}`,
      });
      res.status(201).json({ status: 'success', case: built, yaml: renderCaseYaml(built) });
    } catch (error) { send(res, error); }
  });

}

/**
 * Mount both routers. The person router sits under the workspace address, so it is registered before the
 * workspace router (as the sandbox routes are) to keep that address from being swallowed.
 */
export function registerFloQualityRoutes(app: express.Express, signIn: express.RequestHandler, live: Firestore = getDb()): void {
  app.use('/api/v1/workspaces/:workspaceId/flo', signIn, createFloQualityPersonRouter(live));
  // The admin half registers its own full addresses, as adminRoutes.ts and adminDirectoryRoutes.ts do:
  // a platform-admin view is not one of a workspace's write routes.
  registerFloQualityAdminRoutes(app, live);
}
