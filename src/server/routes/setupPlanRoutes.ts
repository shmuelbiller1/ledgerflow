import express from 'express';
import { trimmedNonempty, z } from '../../lib/validation';
import { markupFor } from '../../lib/aiCredits';
import { setupPlanSchema } from '../../lib/setupPlan';
import { getDb, type Firestore } from '../db/firestore';
import { requestUser } from '../auth/requestUser';
import { brainRateLimiter } from '../middleware/rateLimiters';
import { roleInWorkspace } from '../middleware/requireLedgerWriter';
import { tracedClient, withBusyRetry, type AiCallTrace } from '../services/aiGateway';
import { routedSetupModelClient, setupModel } from '../services/assistantModels';
import { recordAssistantTurn, turnMetric, type ModelClient } from '../services/assistantTurn';
import { planBusinessSetup } from '../services/businessSetup';
import { reserveSetupCredit, setupCreditsLeft, setupCreditsUsed } from '../services/setupCredit';
import { errorOutcome, CommandRefusal } from '../utils/commandExecutor';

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
      res.json({ status: 'success', plan: result.plan, creditsLeft: setupCreditsLeft(await setupCreditsUsed(live, user.uid)) });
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
