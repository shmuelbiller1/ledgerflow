/**
 * EG-6 (BF-04): landed cost (src/server/services/landedCostService.ts), mounted on the inventory router.
 * POST /api/v1/inventory/landed-cost  { workspaceId, charge, receiptBillIds, basis, weights?, date?, inventoryAccountId?, dryRun? }
 *   owners and accountants; `dryRun` answers what would post (with its planHash) and writes nothing; a retry posts nothing
 *   (`replayed`); with expectedPlanHash, a plan that changed since the review is refused (409 with `plan`).
 * POST /api/v1/inventory/landed-cost/:entryId/undo  { workspaceId }: reverses the entry and its stock moves together.
 */
import { commandRunner } from '../utils/commandRunner';
import express from 'express';
import { getDb } from '../db/firestore';
import { passMember } from '../auth/memberGate';
import { inventoryLandedCostCommand, inventoryLandedCostInput, inventoryLandedCostUndoCommand, inventoryLandedCostUndoInput } from '../../areas/stock/commands/inventory';

export const landedCostRouter = express.Router();

/** The legacy gate before the body is read: a non-member answers 403 (the command runner checks again). */
const membersGate = (roles: readonly string[]): express.RequestHandler => async (req, res, next) => {
  const workspaceId = String((req.body as { workspaceId?: unknown } | undefined)?.workspaceId || '');
  if (!workspaceId) return void res.status(400).json({ error: 'Workspace ID required' });
  await passMember(getDb, workspaceId, roles, req, res, next);
};

landedCostRouter.post('/', membersGate(['owner', 'accountant']), async (req, res) => {
  const parsed = inventoryLandedCostInput.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Check the fields', details: parsed.error.issues });
  // Import lazily to avoid the executor's existing workspaceRoutes role-helper cycle during router setup.
  const { executeCommand, withLegacyInputIdempotencyHash } = await commandRunner();
  await executeCommand(req, res, {
    definition: withLegacyInputIdempotencyHash(inventoryLandedCostCommand),
    workspaceId: String((req.body as { workspaceId?: unknown } | undefined)?.workspaceId || ''),
    input: parsed.data,
    formatResponse: outcome => (outcome.ok
      ? { status: 200, body: { status: 'ok', ...(outcome.data as Record<string, unknown>) } }
      : {
        status: outcome.status,
        body: { error: outcome.message, ...((outcome.error as { plan?: unknown } | undefined)?.plan ? { plan: (outcome.error as { plan?: unknown }).plan } : {}) },
      }),
  });
});

landedCostRouter.post('/:entryId/undo', membersGate(['owner', 'accountant']), async (req, res) => {
  const workspaceId = String((req.body as { workspaceId?: unknown } | undefined)?.workspaceId || '');
  if (!workspaceId) return res.status(400).json({ error: 'Workspace ID required' });
  const parsed = inventoryLandedCostUndoInput.safeParse({ entryId: String((req.params as Record<string, string>).entryId || '') });
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Check the fields' });
  const { executeCommand, withLegacyInputIdempotencyHash } = await commandRunner();
  await executeCommand(req, res, {
    definition: withLegacyInputIdempotencyHash(inventoryLandedCostUndoCommand),
    workspaceId,
    input: parsed.data,
    formatResponse: outcome => (outcome.ok
      ? { status: 200, body: { status: 'ok', ...(outcome.data as Record<string, unknown>) } }
      : {
        status: outcome.status,
        body: { error: outcome.message, ...((outcome.error as { plan?: unknown } | undefined)?.plan ? { plan: (outcome.error as { plan?: unknown }).plan } : {}) },
      }),
  });
});
