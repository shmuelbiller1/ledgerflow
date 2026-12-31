/**
 * T-10 / T-11, mounted at /api/v1/workspaces/:workspaceId/eu-reports (workspaceRoutes.ts, members).
 * Read-only: GET /ec-sales-list?period=2026-Q3 and GET /intrastat?month=2026-07 answer
 * `{ status: 'success', report }`; a refused period or missing currency is a 4xx with its words.
 */
import express from 'express';
import { getDb } from '../db/firestore';
import { ecSalesListFor, intrastatFor, EuTradeReportError } from '../services/euTradeReportService';

export const euTradeReportRouter = express.Router({ mergeParams: true });

function fail(res: express.Response, err: unknown) {
  if (err instanceof EuTradeReportError) return res.status(err.status).json({ status: 'error', message: err.message });
  return res.status(500).json({ status: 'error', message: 'The report could not be prepared' });
}

const workspaceOf = (req: express.Request) => String((req.params as Record<string, string>).workspaceId);

euTradeReportRouter.get('/ec-sales-list', async (req, res) => {
  try {
    res.json({ status: 'success', report: await ecSalesListFor(getDb(), workspaceOf(req), String(req.query.period ?? '')) });
  } catch (err) {
    fail(res, err);
  }
});

euTradeReportRouter.get('/intrastat', async (req, res) => {
  try {
    res.json({ status: 'success', report: await intrastatFor(getDb(), workspaceOf(req), String(req.query.month ?? '')) });
  } catch (err) {
    fail(res, err);
  }
});
