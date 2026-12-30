/**
 * Adding a fixed asset (item 10), mounted at /api/v1/workspaces/:workspaceId/assets (workspaceRoutes.ts,
 * writers). POST records the asset and posts its purchase in one entry.
 */
import express from 'express';
import { assetCreateCommand } from '../commands/assets';
import { executeCommand } from '../../../server/utils/commandExecutor';
import { assetAnswer } from '../server/assetCommandRoute';

export const assetCreateRouter = express.Router({ mergeParams: true });

assetCreateRouter.post('/', async (req, res) => {
  const params = req.params as Record<string, string>;
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  await executeCommand(req, res, {
    definition: assetCreateCommand,
    workspaceId: String(params.workspaceId || ''),
    input: { ...body, workspaceId: String(params.workspaceId || '') },
    formatResponse: assetAnswer('Enter the asset name, cost, asset account, date, useful life and where the money came from', 'The asset could not be added'),
  });
});
