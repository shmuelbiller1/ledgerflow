/**
 * #1319: read-only group dashboard route. Mount with `registerGroupDashboardRoutes(app)` before
 * the workspace router (or alongside the report router). API keys are refused: a group spans books.
 */
import express from 'express';
import { z, nonempty } from '../../lib/validation';
import { apiAuthenticate } from '../auth/apiAuthenticate';
import { requestUser } from '../auth/requestUser';
import { getDb } from '../db/firestore';
import { GroupReportError, type TranslationRates } from '../reports/groupReport';
import { loadGroupDashboard } from '../services/groupDashboardService';

const QuerySchema = z.object({
  groupId: nonempty.max(100),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reportCurrency: z.string().regex(/^[A-Z]{3}$/).optional(),
  rates: z.string().max(5000).optional(),
});

export function registerGroupDashboardRoutes(app: express.Express): void {
  app.get('/api/v1/reports/group-dashboard', apiAuthenticate, async (req, res) => {
    const user = requestUser(req);
    if (user.developerWorkspaceId) return res.status(403).json({ status: 'error', code: 'API_KEY_NOT_ALLOWED', message: 'Group reports are not available with an API key' });
    const parsed = QuerySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ status: 'error', message: 'Choose a group and the period (YYYY-MM-DD)', details: parsed.error.issues });
    let rates: Record<string, TranslationRates> | undefined;
    if (parsed.data.rates) {
      try {
        rates = z.record(z.string().regex(/^[A-Z]{3}$/), z.object({ closing: z.number().positive(), average: z.number().positive(), historical: z.number().positive() })).parse(JSON.parse(parsed.data.rates)) as Record<string, TranslationRates>;
      } catch {
        return res.status(400).json({ status: 'error', message: 'The rates could not be read' });
      }
    }
    try {
      const dashboard = await loadGroupDashboard(getDb(), {
        uid: user.uid,
        groupId: parsed.data.groupId,
        startDate: parsed.data.startDate,
        endDate: parsed.data.endDate,
        ...(parsed.data.reportCurrency ? { reportCurrency: parsed.data.reportCurrency } : {}),
        ...(rates ? { rates } : {}),
      });
      res.json({ status: 'success', dashboard });
    } catch (error) {
      if (error instanceof GroupReportError) return res.status(error.status).json({ status: 'error', message: error.message });
      console.error('[Group dashboard] build failed:', error);
      res.status(500).json({ status: 'error', message: 'Could not build the group dashboard' });
    }
  });
}
