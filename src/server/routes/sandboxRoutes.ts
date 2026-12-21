import express from 'express';
import { id200, z } from '../../lib/validation';
import { assistantAuthenticate, assistantClaims, issueAssistantToken } from '../auth/assistantToken';
import { requestUser } from '../auth/requestUser';
import { openSandbox, previewSandboxSelection, reviewSandbox, undoSandboxStep } from '../commands/sandboxReview';
import { stepRisk } from '../commands/sandboxStepCommands';
import { getDb, isWorkspaceMemberData, type Firestore } from '../db/firestore';
import { requireBookCurrency } from '../../lib/bookCurrency';
import { validateSandboxId } from '../db/pg/sandbox';
import { listOpenSandboxes, ownsOpenSandbox } from '../db/pg/sandboxReviewStore';
import { LEDGER_WRITER_ROLES, roleInWorkspace } from '../middleware/requireLedgerWriter';
import { answerCents, calculate, explainNumberInput, getRecord, listRecords, readBooksQuestion, runReportInput, searchRecords } from '../services/sandboxTools';
import { defaultAssistantTools, draftableCommands, findAssistantCommands } from '../services/assistantCatalog';
import { ASSISTANT_READ_TOOL_NAMES, accountMergePreviewInput, findCommandInput, listProposalsInput, lookupUsSalesTaxInput, planMyDayInput, reportSchedulePreviewInput, previewProposalInput, rememberedChoicesInput } from '../services/assistantToolDefinitions';
import { AccountMergeError, previewAccountMerge } from '../services/accountMergeService';
import { ScheduledReportError, previewSchedule } from '../services/scheduledReportService';
import { lookupUsSalesTaxFor } from '../services/usTaxLive';
import { lookupUsSalesTaxForTool } from '../services/customerTaxAddress';
import { planMyDay } from '../services/floDayPlan';
import { formatTzDate } from '../utils/formatTzDate';
import { memoryCostRange } from '../services/conversationMemory';
import { countMessages, exportMessages, MEMORY_RETENTION_DAYS, readMemorySettings } from '../services/conversationStore';
import { listRemembered, suggestFor, suggestionFrom } from '../services/rememberedDecisions';
import { storedSandboxProposal } from '../services/storedSandboxProposal';
import { sandboxToolCache, type ToolCache } from '../services/assistantReadCache';
import { CommandRefusal, errorOutcome } from '../utils/commandExecutor';
import { createBalanceRouter } from './balanceRoutes';
import { createReportRouter } from './reportRoutes';
import { assistantTurnHandler, assistantTurnResultHandler, type TurnDependencies } from '../services/assistantTurnHandler';
import { recordProposalOutcome } from '../services/floQualityService';
import { proposalInputFingerprint } from '../../lib/floQuality/fingerprint';
import { brainRateLimiter, floRouteLimiter } from '../middleware/rateLimiters';

/**
 * SBX-1 "What the assistant can call" and "What the person can do", as HTTP.
 *
 * Two routers share one service (`commands/sandboxReview.ts`) and one data handle per sandbox
 * (`live.forSandbox(id)`, the sandbox-scoped `getDb`):
 *
 * - `createSandboxPersonRouter` is mounted under `/api/v1/workspaces/:workspaceId/sandboxes` behind
 *   the ordinary sign-in. The person opens a sandbox (and receives the assistant's token for it),
 *   reviews, accepts all or some steps, edits, reorders, rejects, undoes an accepted step, and reads
 *   "the books with this applied": every list, record, report or balance through the sandbox handle.
 * - `createSandboxAssistantRouter` is mounted under `/api/v1/sandboxes` behind `assistantAuthenticate`
 *   and nothing else accepts that token. It offers `add_step`, `edit_step`, `remove_step`, `reorder`,
 *   the review state, and the read tools. Every write it can reach lands in the overlay; the service
 *   refuses `accept`, `undo` and closing from an assistant principal.
 *
 * Reports and balances are the real routers bound to the sandbox handle (the same code as the live
 * mounts, no second implementation), built per request and dropped. They check the sandbox's person
 * and the live membership themselves (`reports/readScope.ts`).
 */

const revision = id200;
const stepIds = z.array(z.string().uuid()).min(1).max(200);
const addBody = z.object({ command: z.string().min(3).max(120), input: z.unknown() }).strict();
/** FLO-12: a whole batch in one call; the review service drafts each entry as its own step. */
const batchBody = z.object({
  steps: z.array(z.object({ command: z.string().min(3).max(120), input: z.unknown() }).strict()).min(1).max(50),
}).strict();
const editBody = z.object({ input: z.unknown(), revision }).strict();
const editManyBody = z.object({ stepIds, patch: z.object({ projectId: z.string().max(200).optional(), accountId: z.string().max(200).optional() }).strict(), revision }).strict();
const planBody = z.object({ stepIds: stepIds.optional(), confirmRechecked: z.array(z.string().uuid()).max(200).optional(), revision: revision.optional() }).strict();
const orderBody = z.object({ stepIds, revision }).strict();
const rejectBody = z.object({ stepIds: stepIds.optional(), revision }).strict();
const removeBody = z.object({ revision }).strict();
const acceptBody = z.object({ stepIds: stepIds.optional(), confirmRechecked: z.array(z.string().uuid()).max(200).optional(), confirmHighRisk: z.string().uuid().optional(), revision }).strict();

type Handler = (req: express.Request, res: express.Response) => Promise<unknown>;

function sendRefusal(res: express.Response, err: unknown) {
  const outcome = errorOutcome(err, 'sandbox');
  if (outcome.ok) return;
  if (outcome.status >= 500) console.error('[sandbox]', err);
  res.status(outcome.status).json({ status: 'error', message: outcome.message, ...(outcome.code ? { code: outcome.code } : {}), ...(outcome.details !== undefined ? { details: outcome.details } : {}) });
}

const guarded = (handler: Handler): express.RequestHandler => async (req, res) => {
  try { await handler(req, res); }
  catch (err) { sendRefusal(res, err); }
};

const param = (req: express.Request, name: string) => String((req.params as Record<string, string>)[name] ?? '');

/**
 * FLO-Q Phase 3: a step that came from a claimed turn carries that turn's `attemptId`. Once the person
 * accepts or rejects it, the quality record learns the outcome. A failure here never affects the review.
 *
 * Only the transitions this action committed are emitted (`committed`): a decision already recorded is
 * not re-sent by a later accept, and the individual DELETE is not silent about the step it removed. The
 * input is passed to the service as a fingerprint, and the service compares it with the drafted one, so
 * "accepted unchanged" and "edited" are told apart without the input ever reaching a quality record.
 */
async function recordStepOutcomes(live: Firestore, workspaceId: string,
  steps: ReadonlyArray<{ id: string; attemptId?: string | null; state: string; input?: unknown }>,
  committed?: ReadonlySet<string>): Promise<void> {
  for (const step of steps) {
    if (!step.attemptId || (committed && !committed.has(step.id))) continue;
    const outcome = step.state === 'accepted' ? 'accepted_unchanged' : step.state === 'rejected' ? 'rejected' : null;
    if (!outcome) continue;
    await recordProposalOutcome(live, {
      workspaceId, executionId: step.attemptId, stepId: step.id, outcome,
      ...(outcome === 'accepted_unchanged' && step.input !== undefined ? { acceptedInputHash: proposalInputFingerprint(step.input) } : {}),
    }).catch(() => {});
  }
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new CommandRefusal('Invalid request body', 400, 'INVALID_INPUT', parsed.error.issues);
  return parsed.data;
}

function sandboxScope(req: express.Request) {
  let sandboxId: string;
  try { sandboxId = validateSandboxId(param(req, 'sandboxId')); }
  catch { throw new CommandRefusal('Expected a sandbox id', 400, 'INVALID_SANDBOX_ID'); }
  const claims = assistantClaims(req);
  const workspaceId = claims?.workspaceId ?? param(req, 'workspaceId');
  if (!workspaceId) throw new CommandRefusal('Workspace ID is required', 400, 'WORKSPACE_REQUIRED');
  return { workspaceId, sandboxId };
}

/** A sandbox the caller may read: it belongs to them, is open, and they are a live member. */
export async function readableSandbox(live: Firestore, req: express.Request) {
  const scope = sandboxScope(req);
  const user = requestUser(req);
  if (!user?.uid || user.usedApiKeyId || user.developerWorkspaceId) throw new CommandRefusal('Only a signed-in person or their assistant can read a sandbox', 403, 'PERSON_ONLY');
  if (user.assistantSandboxId && user.assistantSandboxId !== scope.sandboxId) throw new CommandRefusal('This assistant token belongs to another sandbox', 403, 'ASSISTANT_SANDBOX_MISMATCH');
  if (!await ownsOpenSandbox(live.pool, { id: scope.sandboxId, workspaceId: scope.workspaceId, personId: user.uid })) throw new CommandRefusal('No open sandbox belongs to you in this workspace', 404, 'SANDBOX_NOT_FOUND');
  const workspace = (await live.collection('workspaces').doc(scope.workspaceId).get()).data();
  if (!workspace || !isWorkspaceMemberData(workspace, { uid: user.uid }, scope.workspaceId)) throw new CommandRefusal('You are not a member of these books', 403, 'FORBIDDEN');
  if (workspace.requireTwoStep === true && user.aal !== 'aal2') throw new CommandRefusal('Sign in with two-step verification for these books', 403, 'TWO_STEP_REQUIRED');
  const books = live.forSandbox(scope.sandboxId);
  return { ...scope, user, workspace, books };
}

/** Live books for a signed-in member: no sandbox binding or model-controlled scope. */
export async function readableLiveBooks(live: Firestore, req: express.Request): Promise<ReadableSandbox> {
  const workspaceId = param(req, 'workspaceId');
  const user = requestUser(req);
  if (!user?.uid) throw new CommandRefusal('Sign in required', 401, 'UNAUTHENTICATED');
  if (user.usedApiKeyId || user.developerWorkspaceId || user.assistantSandboxId) throw new CommandRefusal('Only a signed-in person can ask about these books', 403, 'PERSON_ONLY');
  const workspace = (await live.collection('workspaces').doc(workspaceId).get()).data();
  if (!workspace || !isWorkspaceMemberData(workspace, { uid: user.uid }, workspaceId)) throw new CommandRefusal('You are not a member of these books', 403, 'FORBIDDEN');
  if (workspace.requireTwoStep === true && user.aal !== 'aal2') throw new CommandRefusal('Sign in with two-step verification for these books', 403, 'TWO_STEP_REQUIRED');
  return { workspaceId, sandboxId: '', workspace, user: { ...user, admin: false }, books: live };
}

/** Sends `req` through a router bound to the sandbox handle, at `url`, and answers with its response. */
function dispatch(router: express.Router, req: express.Request, res: express.Response, method: string, url: string, body?: unknown) {
  req.method = method;
  req.url = url;
  if (body !== undefined) req.body = body;
  router(req, res, err => {
    if (err) return sendRefusal(res, err);
    res.status(404).json({ status: 'error', code: 'REPORT_NOT_FOUND', message: `No such report: ${url.split('?')[0]}` });
  });
}

function boundRouters(live: Firestore, books: Firestore) {
  return { reports: createReportRouter(live, books), balances: createBalanceRouter(live, books) };
}

function configuredAssistantWorldScope(workspace: Record<string, unknown>): string | undefined {
  const value = workspace.assistantWorldScope;
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !value.trim()) {
    throw new CommandRefusal('The assistant world boundary is invalid. Ask a workspace owner to correct it.', 403, 'ASSISTANT_WORLD_SCOPE');
  }
  return value.trim();
}

function toolRoutes(router: express.Router, live: Firestore) {
  // Reports and balances with the sandbox applied: the same routers, bound to the sandbox handle.
  for (const source of ['reports', 'balances'] as const) {
    router.use(`/:sandboxId/${source}`, guarded(async (req, res) => {
      const { books, workspaceId, workspace } = await readableSandbox(live, req);
      if (configuredAssistantWorldScope(workspace)) {
        throw new CommandRefusal('Reports are unavailable because this workspace has an assistant world boundary; report routes cannot guarantee a world-only result.', 403, 'ASSISTANT_WORLD_SCOPE');
      }
      const search = new URLSearchParams(req.url.split('?')[1] ?? '');
      if (!search.has('workspaceId')) search.set('workspaceId', workspaceId);
      if (req.method === 'POST' && req.body && typeof req.body === 'object' && !Array.isArray(req.body)) req.body = { ...req.body, workspaceId };
      dispatch(boundRouters(live, books)[source], req, res, req.method, `${req.path}?${search.toString()}`);
    }));
  }

  router.get('/:sandboxId/records/:collection', guarded(async (req, res) => {
    const { books, workspaceId, workspace } = await readableSandbox(live, req);
    const q = req.query as Record<string, unknown>;
    let where: unknown;
    if (typeof q.where === 'string') {
      try { where = JSON.parse(q.where); }
      catch { throw new CommandRefusal('`where` must be JSON', 400, 'INVALID_INPUT'); }
    }
    const orderBy = typeof q.orderBy === 'string' ? { field: q.orderBy, direction: q.direction === 'desc' ? 'desc' : 'asc' } : undefined;
    const worldScope = configuredAssistantWorldScope(workspace);
    res.json(await listRecords(books, workspaceId, {
      collection: param(req, 'collection'), ...(where ? { where } : {}), ...(orderBy ? { orderBy } : {}),
      ...(q.limit ? { limit: Number(q.limit) } : {}), ...(typeof q.cursor === 'string' ? { cursor: q.cursor } : {}),
      ...(typeof q.fields === 'string' ? { fields: q.fields.split(',').filter(Boolean) } : {}), count: q.count === '1' || q.count === 'true',
    }, worldScope ? 'live-assistant' : 'sandbox', worldScope));
  }));

  router.get('/:sandboxId/records/:collection/:recordId', guarded(async (req, res) => {
    const { books, workspaceId, workspace } = await readableSandbox(live, req);
    const worldScope = configuredAssistantWorldScope(workspace);
    res.json(await getRecord(books, workspaceId, { collection: param(req, 'collection'), id: param(req, 'recordId') }, worldScope ? 'live-assistant' : 'sandbox', worldScope));
  }));

  router.get('/:sandboxId/tools', guarded(async (req, res) => {
    const { user, workspace } = await readableSandbox(live, req);
    const commands = draftableCommands(workspace, user, assistantClaims(req)?.role);
    res.json({ tools: defaultAssistantTools(commands), workspaceCurrency: typeof workspace.currency === 'string' ? workspace.currency : null });
  }));

  router.post('/:sandboxId/tools/:tool', guarded(async (req, res) => {
    const tool = param(req, 'tool');
    if (!(ASSISTANT_READ_TOOL_NAMES as readonly string[]).includes(tool)) {
      throw new CommandRefusal(`Unknown tool: ${tool}`, 404, 'TOOL_NOT_FOUND', { tools: ASSISTANT_READ_TOOL_NAMES });
    }
    const sandbox = await readableSandbox(live, req);
    const input = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
    const policy = configuredAssistantWorldScope(sandbox.workspace) ? 'live-assistant' : 'sandbox';
    const { status, body, cached } = await runReadTool(live, req, res, sandbox, tool, input, undefined, policy);
    if (cached) res.setHeader('X-Assistant-Cache', 'hit');
    res.status(status).json(body);
  }));
}

type ReadableSandbox = Awaited<ReturnType<typeof readableSandbox>>;

/**
 * Sends `req` through a bound router and returns what it answered instead of sending it, so the
 * caller can cache it or hand it to the model. `req` and `res.json` are put back afterwards.
 */
function captured(router: express.Router, req: express.Request, res: express.Response, method: string, url: string, body?: unknown) {
  const saved = { method: req.method, url: req.url, body: req.body, baseUrl: req.baseUrl, json: res.json };
  return new Promise<{ status: number; body: unknown }>(resolve => {
    res.json = ((payload: unknown) => { resolve({ status: res.statusCode || 200, body: payload }); return res; }) as typeof res.json;
    dispatch(router, req, res, method, url, body);
  }).finally(() => {
    Object.assign(req, { method: saved.method, url: saved.url, body: saved.body, baseUrl: saved.baseUrl });
    res.json = saved.json;
    res.statusCode = 200;
  });
}

/**
 * One read tool on the sandbox handle, answered as `{ status, body }`. Shared by the assistant's tool
 * door and the server-side assistant turn. Reports, explain, ask_books and search go through the
 * SBX-2 read cache (services/assistantReadCache.ts): served only while the books are at the same
 * version, never across workspaces or sandboxes, and refusals are never cached.
 */
export async function runReadTool(live: Firestore, req: express.Request, res: express.Response, sandbox: ReadableSandbox,
  tool: string, input: Record<string, unknown>, cache?: ToolCache,
  policy: 'sandbox' | 'live-assistant' = 'sandbox'): Promise<{ status: number; body: unknown; cached: boolean }> {
  const { books, workspaceId, workspace, sandboxId, user } = sandbox;
  const binding = { id: sandboxId, workspaceId, personId: user.uid };
  const routers = () => boundRouters(live, books);
  const ok = (body: unknown) => ({ status: 200, body });
  const worldScope = policy === 'live-assistant' ? configuredAssistantWorldScope(workspace) : undefined;
  if (worldScope && !['list_records', 'get_record', 'search_records', 'calculate'].includes(tool)) {
    // Enforce before cache lookup: a prior unscoped cached report must never survive a scope change.
    throw new CommandRefusal('This assistant is limited to one world; this read tool cannot guarantee a world-only result.', 403, 'ASSISTANT_WORLD_SCOPE');
  }
  const effectiveCache = cache ?? sandboxToolCache(live.pool, sandbox, 'http', { timeZone: workspace.timezone, worldScope });
  const compute = async (): Promise<{ status: number; body: unknown }> => {
    switch (tool) {
      case 'list_records': return ok(await listRecords(books, workspaceId, input, policy, worldScope));
      case 'get_record': return ok(await getRecord(books, workspaceId, input, policy, worldScope));
      case 'search_records': return ok(await searchRecords(books, workspaceId, input, policy, worldScope));
      case 'calculate': return ok(calculate(input));
      case 'list_proposals': {
        parse(listProposalsInput, input);
        return ok({ proposals: [await storedSandboxProposal(live.pool, binding, false)] });
      }
      case 'preview_proposal': {
        const { proposalId } = parse(previewProposalInput, input);
        if (proposalId !== sandboxId) throw new CommandRefusal('This proposal belongs to another sandbox', 403, 'ASSISTANT_SANDBOX_MISMATCH');
        return ok({ proposal: await storedSandboxProposal(live.pool, binding, true) });
      }
      case 'remembered_choices': {
        // SBX-2 Part 3: not cached (CACHEABLE_TOOLS); remembered decisions are outside the books version
        const body = parse(rememberedChoicesInput, input);
        return ok({ suggestions: suggestFor(body.command, body.input, await listRemembered(live.pool, workspaceId)) });
      }
      case 'lookup_us_sales_tax': {
        // not cached by the books cache: the tax service keeps its own shared cache
        // FLO-6: by customer, the address is read here in these books, never typed by the model
        return ok(await lookupUsSalesTaxForTool(books, workspaceId, parse(lookupUsSalesTaxInput, input), q => lookupUsSalesTaxFor(q, user.uid)));
      }
      case 'plan_my_day': {
        parse(planMyDayInput, input);
        // Fail closed on unknown or malformed roles: bank lines are for the established ledger-writer roles.
        // today in the workspace's own time zone, never a date the model makes up
        return ok(await planMyDay(books, workspaceId, formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC'),
          requireBookCurrency(workspace), { bankLines: LEDGER_WRITER_ROLES.includes(roleInWorkspace(workspace, user.uid)) }));
      }
      case 'find_command': {
        const { words, limit } = parse(findCommandInput, input);
        const commands = draftableCommands(workspace, user, assistantClaims(req)?.role);
        return ok({ matches: findAssistantCommands(commands, words, limit) });
      }
      case 'run_report': {
        const { report, source, params } = parse(runReportInput, input);
        const search = new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));
        search.set('workspaceId', workspaceId);
        // chosen by comparison, never by looking up a caller-supplied name on an object
        const bound = routers();
        let selectedRouter: express.Router;
        if (source === 'reports') selectedRouter = bound.reports;
        else if (source === 'balances') selectedRouter = bound.balances;
        else throw new CommandRefusal('Unknown report source', 404, 'REPORT_SOURCE_NOT_FOUND');
        return captured(selectedRouter, req, res, 'GET', `/${report}?${search.toString()}`);
      }
      case 'explain_number': {
        const explain = parse(explainNumberInput, input);
        return captured(routers().reports, req, res, 'POST', '/explain', { ...explain, workspaceId });
      }
      case 'ask_books': {
        const { question, reading, today } = await readBooksQuestion(books, workspaceId, workspace, input);
        if (!reading.filter) return ok({ question, today, reading, answer: null });
        const { accountIds, startDate, endDate, label, labels } = reading.filter;
        // RCC-1: every label the question named, as one filter (askBooks.ts `labels`), or its one plain value
        const body = { workspaceId, accountIds, startDate, endDate, ...(labels ? { labels } : label ? { labelDimension: label.dimensionId, labelValue: label.value } : {}) };
        const explained = await captured(routers().reports, req, res, 'POST', '/explain', body);
        const explanation = explained.body as { totalCents?: number } | undefined;
        return typeof explanation?.totalCents === 'number'
          ? ok({ question, today, reading, answer: { ...explanation, answerCents: answerCents(explanation.totalCents, reading.sense), sense: reading.sense } })
          : explained;
      }
      case 'account_mergepreview': {
        // FLO-15 read tool: the read-only preview of account.merge (never a draft step). The service
        // enforces the owner/accountant role and refuses a merge that would touch a closed period, so a
        // refusal is surfaced as a CommandRefusal instead of a raw service error.
        const { fromId, intoId } = parse(accountMergePreviewInput, input);
        try {
          return ok(await previewAccountMerge(books, { workspaceId, uid: user.uid, email: user.email, fromId, intoId }));
        } catch (err) {
          if (err instanceof AccountMergeError) throw new CommandRefusal(err.message, err.status, 'ACCOUNT_MERGE_PREVIEW_REFUSED', err.details);
          throw err;
        }
      }
      case 'reportschedule_preview': {
        // FLO-15 read tool: the read-only preview of reportschedule.preview. The schema already restricts
        // report/frequency to the valid values; the service validates again and refuses a missing workspace.
        // Only the period, subject and attachment names are returned: the rendered email body is report
        // content the books tools already expose, and omitting it keeps the tool result bounded.
        const { report, frequency } = parse(reportSchedulePreviewInput, input);
        try {
          const preview = await previewSchedule(books, { workspaceId, report, frequency });
          return ok({ period: preview.period, subject: preview.subject, attachments: preview.attachments });
        } catch (err) {
          if (err instanceof ScheduledReportError) throw new CommandRefusal(err.message, err.status, 'REPORT_SCHEDULE_PREVIEW_REFUSED');
          throw err;
        }
      }
      default: throw new CommandRefusal(`Unknown tool: ${tool}`, 404, 'TOOL_NOT_FOUND');
    }
  };
  const cacheInput = worldScope ? { ...input, __assistantWorldScope: worldScope } : input;
  const { value, hit } = await effectiveCache.read(tool, cacheInput, async () => {
    const result = await compute();
    return { value: result, cache: result.status === 200 };
  });
  const { status, body } = value as { status: number; body: unknown };
  return { status, body, cached: hit };
}

/** Drafting routes, shared by both principals: the person may also draft by hand. */
function draftRoutes(router: express.Router, live: Firestore) {
  router.get('/:sandboxId', guarded(async (req, res) => res.json(await reviewSandbox(req, sandboxScope(req), { kind: 'review' }, live))));
  // Command metadata for this binding. The provider's loadable functions are at /tools.
  router.get('/:sandboxId/commands', guarded(async (req, res) => {
    const { user, workspace } = await readableSandbox(live, req);
    res.json({ commands: draftableCommands(workspace, user, assistantClaims(req)?.role).map(command => {
      return { name: command.name, risk: stepRisk(command.name), ...(command.capacity ? { metered: true } : {}), sentence: command.describe.sentence, example: command.describe.example };
    }) });
  }));
  router.post('/:sandboxId/steps', guarded(async (req, res) => {
    const { command, input } = parse(addBody, req.body);
    res.status(201).json(await reviewSandbox(req, sandboxScope(req), { kind: 'add', command, input }, live));
  }));
  // FLO-12: one batch, many reviewable steps — each accepted, edited or dropped on its own
  router.post('/:sandboxId/steps/batch', guarded(async (req, res) => {
    const { steps } = parse(batchBody, req.body);
    res.status(201).json(await reviewSandbox(req, sandboxScope(req), { kind: 'add-batch', steps }, live));
  }));
  router.put('/:sandboxId/steps/order', guarded(async (req, res) => {
    const body = parse(orderBody, req.body);
    res.json(await reviewSandbox(req, sandboxScope(req), { kind: 'reorder', stepIds: body.stepIds, revision: body.revision }, live));
  }));
  router.put('/:sandboxId/steps/:stepId', guarded(async (req, res) => {
    const body = parse(editBody, req.body);
    res.json(await reviewSandbox(req, sandboxScope(req), { kind: 'edit', stepId: param(req, 'stepId'), input: body.input, revision: body.revision }, live));
  }));
  router.delete('/:sandboxId/steps/:stepId', guarded(async (req, res) => {
    const body = parse(removeBody, req.body);
    const { workspaceId } = sandboxScope(req);
    const review = await reviewSandbox(req, sandboxScope(req), { kind: 'reject', stepIds: [param(req, 'stepId')], revision: body.revision }, live);
    // Removing one step is a rejection of that step, and the quality record hears about it exactly once.
    await recordStepOutcomes(live, workspaceId, review.steps, new Set([param(req, 'stepId')]));
    res.json(review);
  }));
}

async function tokenFor(live: Firestore, req: express.Request, workspaceId: string, sandboxId: string) {
  const user = requestUser(req);
  const workspace = (await live.collection('workspaces').doc(workspaceId).get()).data();
  return issueAssistantToken({ sandboxId, personId: user.uid, workspaceId, role: roleInWorkspace(workspace, user.uid), aal: typeof user.aal === "string" ? user.aal : undefined, email: user.email });
}

export interface SandboxPersonRouterOptions extends TurnDependencies {
  /** The per-person limit on assistant turns (the AI routes' limiter); a test passes its own. */
  turnRateLimit?: express.RequestHandler;
}

/** Mounted under /api/v1/workspaces/:workspaceId/sandboxes behind the ordinary sign-in. */
export function createSandboxPersonRouter(live: Firestore = getDb(), options: SandboxPersonRouterOptions = {}): express.Router {
  const router = express.Router({ mergeParams: true });
  router.use((req, res, next) => {
    if (requestUser(req)?.assistantSandboxId) {
      res.status(403).json({ status: 'error', code: 'ASSISTANT_CANNOT_COMMIT', message: 'Only the person can use this address' });
      return;
    }
    next();
  });
  router.get('/', guarded(async (req, res) => {
    const user = requestUser(req);
    const workspaceId = param(req, 'workspaceId');
    if (!user?.uid) throw new CommandRefusal('Sign in required', 401, 'UNAUTHENTICATED');
    if (user.usedApiKeyId || user.developerWorkspaceId) throw new CommandRefusal('Only a signed-in person can list sandboxes', 403, 'PERSON_ONLY');
    const workspace = (await live.collection('workspaces').doc(workspaceId).get()).data();
    if (!workspace || !isWorkspaceMemberData(workspace, { uid: user.uid }, workspaceId)) throw new CommandRefusal('You are not a member of these books', 403, 'FORBIDDEN');
    res.json({ sandboxes: await listOpenSandboxes(live.pool, workspaceId, user.uid) });
  }));
  // SBX-2 Part 3: a member sees and deletes what this workspace remembers. Person only, one workspace.
  const memberWorkspace = async (req: express.Request) => {
    const user = requestUser(req);
    const workspaceId = param(req, 'workspaceId');
    if (!user?.uid) throw new CommandRefusal('Sign in required', 401, 'UNAUTHENTICATED');
    if (user.usedApiKeyId || user.developerWorkspaceId || user.assistantSandboxId) throw new CommandRefusal('Only a signed-in person can manage remembered decisions', 403, 'PERSON_ONLY');
    const workspace = (await live.collection('workspaces').doc(workspaceId).get()).data();
    if (!workspace || !isWorkspaceMemberData(workspace, { uid: user.uid }, workspaceId)) throw new CommandRefusal('You are not a member of these books', 403, 'FORBIDDEN');
    return workspaceId;
  };
  router.get('/remembered', guarded(async (req, res) => {
    const rows = await listRemembered(live.pool, await memberWorkspace(req));
    res.json({ remembered: rows.map(row => ({ ...row, offered: suggestionFrom(row) ?? null })) });
  }));
  // Flo's optional memory (issue #1067): only the signed-in person, only their own memory in this workspace
  router.get('/memory', floRouteLimiter, guarded(async (req, res) => {
    const workspaceId = await memberWorkspace(req);
    const uid = requestUser(req).uid;
    const settings = await readMemorySettings(live.pool, workspaceId, uid);
    const saved = await countMessages(live.pool, workspaceId, uid);
    res.json({ settings, savedMessages: saved, extraTokensPerQuestion: memoryCostRange(settings), retentionDays: MEMORY_RETENTION_DAYS });
  }));
  // turning memory on/off and deleting saved messages are the commands assistant.setmemory / assistant.forgetmemory
  router.get('/memory/export', floRouteLimiter, guarded(async (req, res) => {
    const workspaceId = await memberWorkspace(req);
    const uid = requestUser(req).uid;
    res.setHeader('Content-Disposition', 'attachment; filename="flo-memory.json"');
    res.json({ workspaceId, exportedAt: new Date().toISOString(), settings: await readMemorySettings(live.pool, workspaceId, uid),
      messages: await exportMessages(live.pool, workspaceId, uid) });
  }));

  // forgetting is the registered command assistant.forgetremembered (POST /api/v1/commands/assistant.forgetremembered)
  router.post('/', guarded(async (req, res) => {
    const workspaceId = param(req, 'workspaceId');
    const sandbox = await openSandbox(req, workspaceId, live);
    const assistant = await tokenFor(live, req, workspaceId, sandbox.id);
    res.status(201).json({ sandbox, assistant });
  }));
  router.post('/:sandboxId/token', guarded(async (req, res) => {
    const { workspaceId, sandboxId } = await readableSandbox(live, req);
    res.json({ assistant: await tokenFor(live, req, workspaceId, sandboxId) });
  }));
  // Server-owned read-only mode uses live readers, never a sandbox or draft capability.
  router.post('/assistant/turn', floRouteLimiter, options.turnRateLimit ?? brainRateLimiter,
    guarded(assistantTurnHandler(live, {
      readableSandbox: readableLiveBooks, runReadTool, readOnly: true,
      draftStep: async () => { throw new CommandRefusal('Read-only assistant cannot create drafts', 403, 'ROLE_REQUIRED'); },
      draftBatch: async () => { throw new CommandRefusal('Read-only assistant cannot create drafts', 403, 'ROLE_REQUIRED'); },
    }, options)));
  // a turn's reply after a dropped connection (sleeping laptop, locked phone): same checks as the turn itself
  router.get('/assistant/turn/:turnId', floRouteLimiter, guarded(assistantTurnResultHandler(live, { readableSandbox: readableLiveBooks, readOnly: true })));
  router.get('/:sandboxId/assistant/turn/:turnId', floRouteLimiter, guarded(assistantTurnResultHandler(live, { readableSandbox })));
  // SBX-2: one assistant turn on the server (the router, read cache, area tools, model rule and plan limit)
  router.post('/:sandboxId/assistant/turn', floRouteLimiter, options.turnRateLimit ?? brainRateLimiter,
    guarded(assistantTurnHandler(live, {
      readableSandbox, runReadTool,
      // drafting goes through the review service's add or atomic add-batch intent only
      draftStep: (req, scope, command, input, execution) => reviewSandbox(req, scope, { kind: 'add', command, input }, live, execution),
      draftBatch: (req, scope, steps, execution) => reviewSandbox(req, scope, { kind: 'add-batch', steps }, live, execution),
    }, options)));
  draftRoutes(router, live);
  toolRoutes(router, live);
  router.post('/:sandboxId/plan', guarded(async (req, res) => {
    const body = parse(planBody, req.body ?? {});
    res.json(await previewSandboxSelection(req, sandboxScope(req), body, live));
  }));
  router.post('/:sandboxId/steps/edit-many', guarded(async (req, res) => {
    const body = parse(editManyBody, req.body);
    res.json(await reviewSandbox(req, sandboxScope(req), { kind: 'edit-many', stepIds: body.stepIds, patch: body.patch, revision: body.revision }, live));
  }));
  router.post('/:sandboxId/accept', guarded(async (req, res) => {
    const body = parse(acceptBody, req.body);
    const { workspaceId } = sandboxScope(req);
    const review = await reviewSandbox(req, sandboxScope(req), { kind: 'accept', ...body }, live);
    await recordStepOutcomes(live, workspaceId, review.steps, new Set(review.accepted));
    res.json(review);
  }));
  router.post('/:sandboxId/reject', guarded(async (req, res) => {
    const body = parse(rejectBody, req.body);
    const { workspaceId } = sandboxScope(req);
    const review = await reviewSandbox(req, sandboxScope(req), { kind: 'reject', ...body }, live);
    // Only the steps this request named (or, for "everything", those it actually rejected).
    await recordStepOutcomes(live, workspaceId, review.steps, body.stepIds ? new Set(body.stepIds) : undefined);
    res.json(review);
  }));
  router.post('/:sandboxId/steps/:stepId/undo', guarded(async (req, res) => {
    const { step, outcome } = await undoSandboxStep(req, sandboxScope(req), param(req, 'stepId'), live);
    res.status(outcome.ok ? 200 : outcome.status).json(outcome.ok
      ? { status: 'success', step, data: outcome.data }
      : { status: 'error', step, message: outcome.message, ...(outcome.code ? { code: outcome.code } : {}) });
  }));
  return router;
}

/** Mounted under /api/v1/sandboxes behind `assistantAuthenticate` only. */
export function createSandboxAssistantRouter(live: Firestore = getDb()): express.Router {
  const router = express.Router();
  router.use(assistantAuthenticate);
  draftRoutes(router, live);
  toolRoutes(router, live);
  return router;
}

/**
 * SBX-1's two doors: the person's sandbox review under the workspace (behind the ordinary sign-in) and the
 * assistant's drafting and read tools (its own token only; see `assistantAuthenticate`). Mounted before
 * `/api/v1/workspaces` so the nested address is not swallowed by the workspace router.
 */
export function registerSandboxRoutes(app: express.Express, signIn: express.RequestHandler, live: Firestore = getDb()): void {
  app.use('/api/v1/workspaces/:workspaceId/sandboxes', signIn, createSandboxPersonRouter(live));
  app.use('/api/v1/sandboxes', createSandboxAssistantRouter(live));
}
