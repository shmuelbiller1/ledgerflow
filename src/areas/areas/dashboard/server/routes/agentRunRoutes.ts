import express from 'express';
import { errorMessage, HttpError, requestUser } from '../auth/requestUser';
import { getDb } from '../db/firestore';
import {
  AgentRunRefused,
  getAgentRun,
  listAgentRuns,
  scheduleBackgroundDrain,
  startEvidenceIntakeRun,
  type PublicAgentRun,
} from '../services/agentRuns';
import { cancelAgentRun, setAgentRunPaused } from '../services/agentRunControl';
import { allStagedMaterialized, materializeStagedRun } from '../services/agentRunStaging';
import { isStalledRun } from '../services/agentRunView';

/** Section D person endpoints: start one evidence-intake run, read its status, pause, resume or cancel it. */
export const agentRunRouter = express.Router({ mergeParams: true });

type WriterRequest = express.Request & { userRole?: string };

function requireWriter(req: express.Request, res: express.Response, next: express.NextFunction) {
  const role = (req as WriterRequest).userRole;
  if (role !== 'owner' && role !== 'accountant' && role !== 'bookkeeper') {
    res.status(403).json({ status: 'error', code: 'ROLE_REQUIRED', message: 'Only an owner, accountant or bookkeeper can prepare bills from files.' });
    return;
  }
  next();
}

function refused(res: express.Response, err: unknown, fallback: string) {
  if (err instanceof AgentRunRefused) {
    res.status(err.status).json({ status: 'error', code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
    return;
  }
  const raw = err as { status?: number; code?: string };
  if (err instanceof HttpError || (raw.status && raw.status >= 400 && raw.status < 500)) {
    res.status(raw.status || 400).json({ status: 'error', ...(raw.code ? { code: raw.code } : {}), message: errorMessage(err) });
    return;
  }
  console.error(`[agentRuns] ${fallback}:`, errorMessage(err));
  res.status(500).json({ status: 'error', message: fallback });
}

agentRunRouter.post('/', requireWriter, async (req, res) => {
  const { workspaceId } = req.params as Record<string, string>;
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  try {
    const result = await startEvidenceIntakeRun(getDb(), {
      workspaceId,
      actorUser: requestUser(req),
      documentIds: body.documentIds,
      idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : undefined,
      staging: body.staging,
    });
    res.status(result.created ? 202 : 200).json({ status: 'success', run: result.run, created: result.created });
  } catch (err) {
    refused(res, err, 'The bills could not be prepared.');
  }
});

agentRunRouter.get('/', async (req, res) => {
  const { workspaceId } = req.params as Record<string, string>;
  try {
    const limit = Number((req.query as Record<string, unknown>).limit);
    res.json({ status: 'success', runs: await listAgentRuns(getDb(), workspaceId, Number.isFinite(limit) ? limit : 20, requestUser(req).uid) });
  } catch (err) {
    refused(res, err, 'The run list could not be read.');
  }
});

agentRunRouter.get('/:runId', async (req, res) => {
  const { workspaceId, runId } = req.params as Record<string, string>;
  try {
    const run = await getAgentRun(getDb(), workspaceId, runId, requestUser(req).uid);
    if (!run) {
      res.status(404).json({ status: 'error', code: 'NOT_FOUND', message: 'That run was not found in this workspace.' });
      return;
    }
    // The timer for late retries runs once a day; somebody watching the run should not wait for it.
    if (isStalledRun(run)) scheduleBackgroundDrain(getDb());
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ status: 'success', run });
  } catch (err) {
    refused(res, err, 'The run status could not be read.');
  }
});

/** One answer for every change to a run: the run as it is now, or 404 when it is not in this workspace. */
async function answerRun(res: express.Response, change: Promise<PublicAgentRun | null>, fallback: string) {
  try {
    const run = await change;
    if (!run) {
      res.status(404).json({ status: 'error', code: 'NOT_FOUND', message: 'That run was not found in this workspace.' });
      return;
    }
    res.json({ status: 'success', run });
  } catch (err) {
    refused(res, err, fallback);
  }
}

const runOf = (req: express.Request) => {
  const { workspaceId, runId } = req.params as Record<string, string>;
  return { workspaceId, runId };
};

agentRunRouter.post('/:runId/cancel', requireWriter, (req, res) =>
  answerRun(res, cancelAgentRun(getDb(), { ...runOf(req), actorUid: requestUser(req).uid }), 'The run could not be cancelled.'));

agentRunRouter.post('/:runId/pause', requireWriter, (req, res) =>
  answerRun(res, setAgentRunPaused(getDb(), { ...runOf(req), actorUid: requestUser(req).uid, paused: true }), 'The run could not be paused.'));

agentRunRouter.post('/:runId/resume', requireWriter, async (req, res) => {
  await answerRun(res, setAgentRunPaused(getDb(), { ...runOf(req), actorUid: requestUser(req).uid, paused: false }), 'The run could not continue.');
  scheduleBackgroundDrain(getDb());
});

/** #1470 D12: materialize staged bills into the signed-in person's review sandbox with fresh access. */
agentRunRouter.post('/:runId/materialize', requireWriter, async (req, res) => {
  const { workspaceId, runId } = req.params as Record<string, string>;
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  try {
    const result = await materializeStagedRun(getDb(), {
      workspaceId, runId, actorUser: requestUser(req),
      documentIds: typeof body.documentId === 'string' && body.documentId.trim() ? [body.documentId.trim()] : undefined,
    });
    if (!result) {
      res.status(404).json({ status: 'error', code: 'NOT_FOUND', message: 'That run was not found in this workspace.' });
      return;
    }
    res.json({ status: 'success', run: result.run, materialized: allStagedMaterialized(result.outcomes), outcomes: result.outcomes });
  } catch (err) {
    refused(res, err, 'The staged bills could not be moved to review.');
  }
});
