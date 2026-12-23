import express from 'express';
import { z } from '../../lib/validation';
import { getDb, type Firestore } from '../db/firestore';
import { CommandRefusal, errorOutcome } from '../utils/commandExecutor';
import { approveNamedWorkspaceManifests, freezeNamedWorkspaceManifests } from '../services/namedWorkspaceApproval';

const freezeBody = z.object({
  groupId: z.string().trim().min(1).max(160).optional(),
  workspaces: z.array(z.object({
    workspaceId: z.string().trim().min(1).max(200),
    sandboxId: z.string().trim().min(1).max(200),
    stepIds: z.array(z.string().uuid()).min(1).max(200).optional(),
  }).strict()).min(1).max(50),
  preparer: z.string().trim().min(1).max(200).optional(),
  reviewerUid: z.string().trim().min(1).max(200).nullable().optional(),
  clientId: z.string().trim().min(1).max(200).nullable().optional(),
  ruleVersion: z.string().trim().min(1).max(120).optional(),
  policyVersion: z.string().trim().min(1).max(120).optional(),
  sourceByStep: z.record(z.string(), z.unknown()).optional(),
  ttlSeconds: z.number().int().min(60).max(86400).optional(),
}).strict();

const approveBody = z.object({
  decisions: z.array(z.object({
    workspaceId: z.string().trim().min(1).max(200),
    manifestId: z.string().trim().min(1).max(200),
    groupId: z.string().trim().min(1).max(300),
    confirmRechecked: z.array(z.string().uuid()).max(200).optional(),
    confirmHighRisk: z.string().uuid().optional(),
  }).strict()).min(1).max(50),
  confirmNamedWorkspaces: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
}).strict();

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw new CommandRefusal('Invalid request body', 400, 'INVALID_INPUT', parsed.error.issues);
  return parsed.data;
}

/** #1470 F09: person-only named-workspace freeze and separately confirmed approval. */
export function createNamedApprovalRouter(live: Firestore = getDb()): express.Router {
  const router = express.Router();
  const guarded = (handler: (req: express.Request, res: express.Response) => Promise<unknown>): express.RequestHandler =>
    async (req, res) => {
      try { await handler(req, res); }
      catch (err) {
        const outcome = errorOutcome(err, 'sandbox');
        if (outcome.ok) return;
        if (outcome.status >= 500) console.error('[named-approvals]', err);
        res.status(outcome.status).json({ status: 'error', message: outcome.message, ...(outcome.code ? { code: outcome.code } : {}), ...(outcome.details !== undefined ? { details: outcome.details } : {}) });
      }
    };
  router.post('/freeze', guarded(async (req, res) => {
    const body = parse(freezeBody, req.body);
    res.status(201).json(await freezeNamedWorkspaceManifests(req, body as never, live));
  }));
  router.post('/approve', guarded(async (req, res) => {
    const body = parse(approveBody, req.body);
    res.json(await approveNamedWorkspaceManifests(req, body, live));
  }));
  return router;
}

/** Mounted in server.ts behind the verified apiAuthenticate middleware. */
export function registerNamedApprovalRoutes(app: express.Express, signIn: express.RequestHandler, live: Firestore = getDb()): void {
  app.use('/api/v1/named-approvals', signIn, createNamedApprovalRouter(live));
}
