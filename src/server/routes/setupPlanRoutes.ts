import express from 'express';
import { trimmedNonempty, z } from '../../lib/validation';
import { markupFor } from '../../lib/aiCredits';
import { setupOldAccountsSchema, setupPlanSchema, setupSampleLinesSchema, type OldAccount, type SetupPlan } from '../../lib/setupPlan';
import { SETUP_INSTRUCTIONS } from '../../areas/setup/domain/setupInstructions';
import { getDb, type Firestore } from '../db/firestore';
import { requestUser } from '../auth/requestUser';
import { brainRateLimiter } from '../middleware/rateLimiters';
import { roleInWorkspace } from '../middleware/requireLedgerWriter';
import { tracedClient, withBusyRetry, type AiCallTrace } from '../services/aiGateway';
import { routedSetupModelClient, setupModel } from '../services/assistantModels';
import { recordAssistantTurn, turnMetric, type ModelClient } from '../services/assistantTurn';
import { planBusinessSetup } from '../services/businessSetup';
import { approvePendingSetupPlan, pendingPlanRevision, preparePendingSetupPlan, readSetupState, saveSetupPlan, setupPlanPreviewShape, setupAnswersSchema, type PendingSetupPlan } from '../../areas/setup/server/setupPlanSave';
import { setupPlanAnswersCommand } from '../../areas/setup/server/setupPlanAnswersCommand';
import { previewLabelRepairs, type LabelRepair } from '../../areas/setup/server/setupLabelRepairs';
import { reserveSetupCredit, setupCreditsLeft, setupCreditsUsed } from '../services/setupCredit';
import { errorOutcome, executeCommand, CommandRefusal } from '../utils/commandExecutor';
import type { CommandExecutionOutcome } from '../commands/types';

/**
 * AI-assisted setup of new books: `GET` says whether it is offered and what is left of the person's setup credit; `POST` turns
 * the person's story and files into a plan. Nothing is written to the books here: the person reviews the plan, and the
 * screen saves what they accept through the ordinary commands, with their own role checks and audit lines.
 */
const setupBody = z.object({
  story: trimmedNonempty.max(8_000),
  files: z.array(z.object({ name: trimmedNonempty.max(200), text: z.string().max(120_000) }).strict()).max(6)
    .refine(files => files.reduce((sum, f) => sum + f.text.length, 0) <= 240_000, 'The files are too long together').default([]),
  /** The person's answers to the questions of an earlier plan, and that plan, so nothing already right is changed. */
  answers: z.array(z.object({ ask: trimmedNonempty.max(400), answer: trimmedNonempty.max(1_000) }).strict()).max(12).default([]),
  previous: setupPlanSchema.optional(),
}).strict();

const checkBody = z.object({
  plan: setupPlanSchema,
  sampleLines: setupSampleLinesSchema,
  oldAccounts: setupOldAccountsSchema,
}).strict();
const saveBody = z.object({
  plan: setupPlanSchema,
  sampleLines: setupSampleLinesSchema,
  oldAccounts: setupOldAccountsSchema,
  idempotencyKey: trimmedNonempty.max(120).optional(),
}).strict();
const pendingBody = z.object({ plan: setupPlanSchema, sampleLines: setupSampleLinesSchema, oldAccounts: setupOldAccountsSchema }).strict();
const answersBody = z.object({ answers: setupAnswersSchema, revision: trimmedNonempty.max(200).optional() }).strict();
const approveBody = z.object({ revision: trimmedNonempty.max(200) }).strict();

function setupAnswerResponse(outcome: CommandExecutionOutcome): { status: number; body: unknown } {
  if (outcome.ok) return { status: 200, body: { status: 'success', ...(outcome.data as Record<string, unknown>) } };
  return { status: outcome.status, body: { status: 'error', message: outcome.message, ...(outcome.code ? { code: outcome.code } : {}) } };
}

async function repairPreviewFor(live: Firestore, workspaceId: string, uid: string, plan: SetupPlan) {
  if (!plan.labelRepairs?.length) return undefined;
  return previewLabelRepairs(live, { workspaceId, uid, repairs: plan.labelRepairs as LabelRepair[] });
}

async function setupPerson(live: Firestore, req: express.Request) {
  const user = requestUser(req), workspaceId = String((req.params as Record<string, string>).workspaceId ?? '');
  if (!user?.uid) throw new CommandRefusal('Sign in required', 401, 'UNAUTHENTICATED');
  if (user.usedApiKeyId || user.developerWorkspaceId || user.assistantSandboxId || user.agentGrantId) throw new CommandRefusal('Only a signed-in person can set up books', 403, 'PERSON_ONLY');
  const workspace = (await live.collection('workspaces').doc(workspaceId).get()).data();
  const role = workspace && roleInWorkspace(workspace, user.uid);
  if (!workspace || (role !== 'owner' && role !== 'accountant')) throw new CommandRefusal('Only an owner or accountant can set up these books', 403, 'ROLE_REQUIRED');
  return { user, workspaceId, workspace };
}

export function createSetupPlanRouter(live: Firestore = getDb(), client: () => ModelClient | null = () => routedSetupModelClient(null), rateLimit: express.RequestHandler = brainRateLimiter): express.Router {
  const router = express.Router({ mergeParams: true });
  const guarded = (handler: (req: express.Request, res: express.Response) => Promise<unknown>): express.RequestHandler => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { await handler(req, res); } catch (err) {
      const outcome = errorOutcome(err, 'setup');
      if (outcome.ok) return;
      if (outcome.status >= 500) console.error('[setup plan]', err instanceof Error ? err.name : 'error');
      res.status(outcome.status).json({ status: 'error', message: outcome.message, ...(outcome.code ? { code: outcome.code } : {}) });
    }
  };

  router.get('/', guarded(async (req, res) => {
    const { user, workspace } = await setupPerson(live, req);
    const chosen = setupModel(), offered = Boolean(chosen) && workspace.aiAnswers !== 'off';
    res.json({ status: 'success', offered, seconds: chosen?.seconds ?? 0, creditsLeft: offered ? setupCreditsLeft(await setupCreditsUsed(live, user.uid)) : 0 });
  }));

  // One instruction text for the setup window, Flo and a connected AI. No AI model is called here.
  router.get('/instructions', guarded(async (req, res) => {
    await setupPerson(live, req);
    res.json({ status: 'success', instructions: SETUP_INSTRUCTIONS });
  }));

  /** What is set up already and what is missing, without any model call and without AI credits. */
  router.get('/state', guarded(async (req, res) => {
    const { workspaceId } = await setupPerson(live, req);
    res.json({ status: 'success', ...await readSetupState(live, workspaceId), instructions: SETUP_INSTRUCTIONS });
  }));

  /** Check and try a plan before saving: real lines go where they would go, and one report is cut by the new labels. */
  router.post('/check', guarded(async (req, res) => {
    const parsed = checkBody.safeParse(req.body);
    if (!parsed.success) throw new CommandRefusal('Send a setup plan to check', 400, 'INVALID_INPUT');
    const { user, workspaceId } = await setupPerson(live, req);
    const preview = setupPlanPreviewShape(parsed.data.plan, parsed.data.sampleLines ?? [], parsed.data.oldAccounts ?? []);
    const repairPreview = await repairPreviewFor(live, workspaceId, user.uid, parsed.data.plan);
    res.json({ status: 'success', ...preview, ...(repairPreview ? { repairPreview } : {}), creditsLeft: null });
  }));

  /** The one yes: save the reviewed plan on the server, resuming where it stopped and never twice. */
  router.post('/save', guarded(async (req, res) => {
    const parsed = saveBody.safeParse(req.body);
    if (!parsed.success) throw new CommandRefusal('Send a setup plan to save', 400, 'INVALID_INPUT');
    const { user, workspaceId } = await setupPerson(live, req);
    const result = await saveSetupPlan(live, {
      workspaceId, actor: { uid: user.uid, ...(user.email ? { email: user.email } : {}) }, plan: parsed.data.plan,
      ...(parsed.data.oldAccounts?.length ? { oldAccounts: parsed.data.oldAccounts as OldAccount[] } : {}),
      ...(parsed.data.sampleLines?.length ? { sampleLines: parsed.data.sampleLines } : {}),
    });
    res.json({ status: 'success', ...result });
  }));

  /** Plans a connected AI prepared, waiting for this person's yes. */
  router.get('/pending', guarded(async (req, res) => {
    await setupPerson(live, req);
    const workspaceId = String((req.params as Record<string, string>).workspaceId ?? '');
    const doc = (await live.collection('setupPlanSaves').doc(workspaceId).get()).data() as { pending?: Array<Record<string, unknown> & { id: string; approvedAt?: string; grantId?: string }> } | undefined;
    const pending = (doc?.pending ?? []).filter(p => !p.approvedAt).map(p => {
      const { grantId, ...row } = p;
      return { ...row, revision: pendingPlanRevision(p as unknown as PendingSetupPlan), connectedAi: Boolean(grantId) };
    });
    res.json({ status: 'success', pending });
  }));

  /** One waiting plan with its whole preview, for the review page that asks for the person's yes. */
  router.get('/pending/:pendingId', guarded(async (req, res) => {
    const { user, workspaceId } = await setupPerson(live, req);
    const pendingId = String((req.params as Record<string, string>).pendingId ?? '');
    const doc = (await live.collection('setupPlanSaves').doc(workspaceId).get()).data() as { pending?: Array<{ id: string; approvedAt?: string; grantId?: string; plan: SetupPlan; preview?: Record<string, unknown> }> } | undefined;
    const pending = (doc?.pending ?? []).find(p => p.id === pendingId);
    if (!pending) throw new CommandRefusal('No such setup plan is waiting for approval', 404, 'NOT_FOUND');
    if (pending.approvedAt) throw new CommandRefusal('This setup plan was already approved', 409, 'ALREADY_APPROVED');
    const repairPreview = await repairPreviewFor(live, workspaceId, user.uid, pending.plan);
    const preview = { ...pending.preview, ...(repairPreview ? { repairPreview } : {}) };
    const { grantId, ...visible } = pending;
    res.json({ status: 'success', pending: { ...visible, revision: pendingPlanRevision(pending as PendingSetupPlan), connectedAi: Boolean(grantId), preview, ...(repairPreview ? { repairPreview } : {}) } });
  }));

  /** The person's answers to a connected AI's waiting plan: stored on that same plan by the registered command, with no model call or AI credit. */
  router.post('/pending/:pendingId/answers', guarded(async (req, res) => {
    const parsed = answersBody.safeParse(req.body);
    if (!parsed.success) throw new CommandRefusal('Send answers to the questions in this plan', 400, 'INVALID_INPUT');
    const { workspaceId } = await setupPerson(live, req);
    const pendingId = String((req.params as Record<string, string>).pendingId ?? '');
    await executeCommand(req, res, {
      definition: setupPlanAnswersCommand,
      workspaceId,
      input: { pendingId, answers: parsed.data.answers, ...(parsed.data.revision ? { revision: parsed.data.revision } : {}) },
      formatResponse: setupAnswerResponse,
    }, { getDb: () => live });
  }));

  /** A person with a connected AI can also check and prepare a pending plan on the same server. */
  router.post('/pending', guarded(async (req, res) => {
    const parsed = pendingBody.safeParse(req.body);
    if (!parsed.success) throw new CommandRefusal('Send a setup plan to prepare', 400, 'INVALID_INPUT');
    const { user, workspaceId } = await setupPerson(live, req);
    const result = await preparePendingSetupPlan(live, {
      workspaceId, uid: user.uid, plan: parsed.data.plan,
      ...(parsed.data.sampleLines?.length ? { sampleLines: parsed.data.sampleLines } : {}),
      ...(parsed.data.oldAccounts?.length ? { oldAccounts: parsed.data.oldAccounts as OldAccount[] } : {}),
    });
    res.status(201).json({ status: 'success', ...result });
  }));

  router.post('/pending/:pendingId/approve', guarded(async (req, res) => {
    const parsed = approveBody.safeParse(req.body);
    if (!parsed.success) throw new CommandRefusal('Send the plan revision you reviewed', 400, 'INVALID_INPUT');
    const { user, workspaceId } = await setupPerson(live, req);
    const pendingId = String((req.params as Record<string, string>).pendingId ?? '');
    const result = await approvePendingSetupPlan(live, { uid: user.uid, ...(user.email ? { email: user.email } : {}) }, workspaceId, pendingId, parsed.data.revision);
    res.json({ status: 'success', ...result });
  }));

  router.post('/', rateLimit, guarded(async (req, res) => {
    const began = performance.now();
    const parsed = setupBody.safeParse(req.body);
    if (!parsed.success) throw new CommandRefusal('Tell about your business in up to 8,000 characters, with up to six text files', 400, 'INVALID_INPUT');
    const { user, workspaceId, workspace } = await setupPerson(live, req);
    const chosen = setupModel(), model = client();
    if (workspace.aiAnswers === 'off') throw new CommandRefusal('AI is turned off for these books in Settings', 403, 'AI_OFF');
    if (!chosen || !model) throw new CommandRefusal('Setup with AI is not available now. You can set up the books yourself.', 503, 'SETUP_AI_UNAVAILABLE');
    const hold = await reserveSetupCredit(live, workspaceId, user.uid);
    if (hold === 'too-many-failed') throw new CommandRefusal('Making a plan failed several times today. Try again tomorrow, or set up the books yourself.', 429, 'SETUP_FAILED_TOO_OFTEN');
    if (hold === 'credit-used') throw new CommandRefusal('Your free setup credit is used up. You can finish the setup yourself, or ask Flo.', 402, 'SETUP_CREDIT_USED');

    const { story, files, answers, previous } = parsed.data;
    const traces: AiCallTrace[] = [];
    const settle = (ok: boolean) => {
      const ms = performance.now() - began;
      return recordAssistantTurn(live, workspaceId, user.uid, turnMetric({ path: 'model', traces, toolsOffered: 0, toolsCalled: [], answerMs: ms, totalMs: ms, ok }), hold.id, markupFor(workspace), undefined, traces);
    };
    try {
      const result = await planBusinessSetup(withBusyRetry(tracedClient(model, traces))!, chosen.model, {
        story: [story,
          ...(answers.length ? ['', 'My answers to your questions:', ...answers.map(a => `- ${a.ask}\n  ${a.answer}`)] : []),
          ...(previous ? ['', 'Your plan before these answers. Keep what is still right:', JSON.stringify(previous)] : [])].join('\n'),
        files, today: new Date().toISOString().slice(0, 10),
      }, { thinking: chosen.thinking, until: began + chosen.seconds * 1000 });
      await settle(Boolean(result.plan));
      if (!result.plan) throw new CommandRefusal('No usable plan came back. Nothing was charged. Please try again.', 503, 'SETUP_NO_PLAN');
      const repairPreview = await repairPreviewFor(live, workspaceId, user.uid, result.plan);
      const preview = { ...setupPlanPreviewShape(result.plan), ...(repairPreview ? { repairPreview } : {}) };
      res.json({ status: 'success', plan: result.plan, preview, ...(repairPreview ? { repairPreview } : {}), creditsLeft: setupCreditsLeft(await setupCreditsUsed(live, user.uid)) });
    } catch (error) {
      if (error instanceof CommandRefusal) throw error;
      await settle(false);
      throw new CommandRefusal('The plan could not be made in time. Nothing was charged. Please try again, or with less text.', 503, 'SETUP_NO_PLAN');
    }
  }));
  return router;
}

/** Mounted before `/api/v1/workspaces`, behind the ordinary sign-in. */
export function registerSetupPlanRoutes(app: express.Express, signIn: express.RequestHandler, live: Firestore = getDb()): void {
  app.use('/api/v1/workspaces/:workspaceId/setup-plan', signIn, createSetupPlanRouter(live));
}

