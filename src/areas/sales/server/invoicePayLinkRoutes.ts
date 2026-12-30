import express from 'express';
import { invoicePayLinkRevokeCommand } from '../../../server/commands/workspaceHousekeeping';
import { executeCommand } from '../../../server/utils/commandExecutor';
import { legacyAnswer, workspaceInvocation } from '../../../server/utils/legacyCommandRoute';

/**
 * The public payment link of an invoice. Mounted at
 * /api/v1/workspaces/:workspaceId/invoices/:invoiceId/pay-link (writers; checked in the service).
 */
export const invoicePayLinkRouter = express.Router({ mergeParams: true });

invoicePayLinkRouter.delete('/', async (req, res) => {
  const params = req.params as Record<string, string>;
  await executeCommand(req, res, {
    ...workspaceInvocation(req, invoicePayLinkRevokeCommand, { invoiceId: params.invoiceId }),
    formatResponse: legacyAnswer({ badBody: 'Check the invoice', failed: 'The payment link could not be turned off' }),
  });
});
