import express from 'express';
import { getDb } from '../db/firestore';
import { SignError, signEstimate, signView } from '../services/estimateSignService';
import { signLinkCreateCommand } from '../commands/workspaceHousekeeping';
import { executeCommand } from '../utils/commandExecutor';
import { legacyAnswer, workspaceInvocation } from '../utils/legacyCommandRoute';
import { formatTzDate } from '../../lib/calendarDate';

/**
 * Signing an estimate online (Y-20). `signLinkRouter`: make the private link, mounted at
 * /api/v1/workspaces/:workspaceId/estimates/:estimateId/sign-link (writers; checked in the service).
 * `publicEstimateRouter`: what the customer sees and signs, at /api/v1/invoices/public/estimate
 * (publicInvoiceRoutes.ts: no sign-in, the invoice pages' rate limit).
 */
export const signLinkRouter = express.Router({ mergeParams: true });

const today = () => formatTzDate(new Date(), 'UTC');
const fail = (res: express.Response, err: unknown, what: string) => {
  if (err instanceof SignError) return res.status(err.status).json({ status: 'error', message: err.message });
  console.error('[Estimate signing]', what, err);
  res.status(500).json({ status: 'error', message: what });
};

signLinkRouter.post('/', async (req, res) => {
  const params = req.params as Record<string, string>;
  await executeCommand(req, res, {
    ...workspaceInvocation(req, signLinkCreateCommand, { estimateId: params.estimateId }),
    formatResponse: legacyAnswer({ badBody: 'Check the estimate', failed: 'The signing link could not be made' }),
  });
});

export const publicEstimateRouter = express.Router();

publicEstimateRouter.get('/:token', async (req, res) => {
  try {
    const view = await signView(getDb(), String(req.params.token || ''), today());
    if (!view) return res.status(404).json({ status: 'error', message: 'This link is not valid any more. Ask for a new one.' });
    res.set('Cache-Control', 'no-store');
    res.json({ status: 'success', estimate: view });
  } catch (err) { fail(res, err, 'The estimate could not be shown'); }
});

publicEstimateRouter.post('/:token/sign', async (req, res) => {
  try {
    const signed = await signEstimate(getDb(), String(req.params.token || ''), { name: req.body?.name, agree: req.body?.agree, extras: req.body?.extras, totalCents: req.body?.totalCents, terms: req.body?.terms }, { ip: req.ip, userAgent: req.get('user-agent') || undefined }, today());
    res.json({ status: 'success', ...signed });
  } catch (err) { fail(res, err, 'The signature could not be saved'); }
});
