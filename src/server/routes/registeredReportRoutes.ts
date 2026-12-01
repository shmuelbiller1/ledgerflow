/**
 * HTTP routes for the declarative `ReportRegistry` (`#1073 §6 RPT-1`).
 *
 * Mounted on `createReportRouter(live, db)` under `/registry` so:
 *  - `GET /api/v1/reports/registry?workspaceId=...` returns the typed report catalog
 *  - `GET /api/v1/reports/registry/:reportId?workspaceId=...&format=json|csv` runs any
 *    registered report with `reportReadScope` authorization, bounded `EVT-1`-invalidated
 *    caching on live books, and zero-drift CSV export (`AUD-01`)
 *  - Flo's `run_report` tool (`report: "registry/<reportId>"`) works identically on both
 *    live books and `SBX-1` sandboxes.
 */
import express from 'express';
import { z } from 'zod';
import { errorMessage, requestUser } from '../auth/requestUser';
import type { ReportReadScope } from '../reports/readScope';
import { serverProvenance } from '../../lib/reportProvenance';
import { formatRegisteredReportCsv, type ReportOutput } from '../reports/registry';
import { formatRegisteredReportXlsx } from '../reports/registry/xlsxWriter';
import {
  executeRegisteredReport,
  listRegisteredReportsMetadata,
  ReportRegistryError,
} from '../services/registeredReportsService';

export interface RegisteredReportCacheAdapter {
  read(
    req: express.Request,
    workspaceId: string,
    reportId: string,
    params: Record<string, unknown>,
  ): Promise<{
    key: string | null;
    hit?: { data: ReportOutput; at: number };
  }>;
  write(key: string | null, workspaceId: string, output: ReportOutput): void;
}

const listQuerySchema = z.object({
  workspaceId: z.string().trim().min(1).max(200),
});

const RESERVED_QUERY_KEYS = new Set(['workspaceId', 'format', 'locale', '_read']);

function mapRegistryError(res: express.Response, err: unknown): void {
  if (err instanceof ReportRegistryError) {
    res.status(err.status).json({
      status: 'error',
      code: err.code,
      message: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
    });
    return;
  }
  const msg = errorMessage(err);
  if (/not a member|Unauthorized|FORBIDDEN/i.test(msg)) {
    res.status(403).json({ status: 'error', code: 'FORBIDDEN', message: 'Forbidden' });
    return;
  }
  if (msg === 'NOT_FOUND' || msg.includes('NOT_FOUND')) {
    res.status(404).json({ status: 'error', code: 'NOT_FOUND', message: 'Workspace not found' });
    return;
  }
  res.status(500).json({ status: 'error', code: 'REPORT_EXECUTION_FAILED', message: 'Failed to execute registered report' });
}

export function createRegisteredReportRouter(
  scope: ReportReadScope,
  cache?: RegisteredReportCacheAdapter,
): express.Router {
  const router = express.Router();

  router.get('/registry', async (req, res) => {
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({
        status: 'error',
        code: 'INVALID_INPUT',
        message: 'workspaceId is required',
        details: parsed.error.issues,
      });
    }
    try {
      const user = requestUser(req);
      if (!user) {
        return res.status(401).json({ status: 'error', code: 'UNAUTHENTICATED', message: 'Authentication required' });
      }
      await scope.authorize(parsed.data.workspaceId, user);
      return res.json({ reports: listRegisteredReportsMetadata() });
    } catch (err) {
      mapRegistryError(res, err);
    }
  });

  router.get('/registry/:reportId', async (req, res) => {
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : '';
    if (!workspaceId || workspaceId.length > 200) {
      return res.status(400).json({
        status: 'error',
        code: 'INVALID_INPUT',
        message: 'workspaceId is required',
      });
    }

    const formatRaw = typeof req.query.format === 'string' ? req.query.format : 'json';
    if (formatRaw !== 'json' && formatRaw !== 'csv' && formatRaw !== 'xlsx') {
      return res.status(400).json({
        status: 'error',
        code: 'INVALID_INPUT',
        message: 'format must be json, csv, or xlsx',
      });
    }
    const locale = req.query.locale === 'he' ? 'he' : 'en';

    const reportParams: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(req.query)) {
      if (RESERVED_QUERY_KEYS.has(key) || val === undefined) continue;
      if (typeof val === 'string') {
        reportParams[key] = val;
      }
    }

    try {
      const user = requestUser(req);
      if (!user) {
        return res.status(401).json({ status: 'error', code: 'UNAUTHENTICATED', message: 'Authentication required' });
      }
      const reportId = String(req.params.reportId || '');

      await scope.authorize(workspaceId, user);

      const cacheLookup = !scope.db.sandboxId && cache
        ? await cache.read(req, workspaceId, reportId, reportParams)
        : { key: null };

      let output: ReportOutput;
      if (cacheLookup.hit) {
        output = {
          ...cacheLookup.hit.data,
          provenance: serverProvenance(cacheLookup.hit.at),
        };
      } else {
        output = await executeRegisteredReport(scope, user, workspaceId, reportId, reportParams);
        if (cacheLookup.key && cache) {
          cache.write(cacheLookup.key, workspaceId, output);
        }
      }

      if (formatRaw === 'csv') {
        const safeId = output.reportId.replace(/[^a-z0-9-]/gi, '-');
        const datePart = output.generatedAt.slice(0, 10);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${safeId}-${datePart}.csv"`);
        return res.send(formatRegisteredReportCsv(output, locale));
      }

      if (formatRaw === 'xlsx') {
        const safeId = output.reportId.replace(/[^a-z0-9-]/gi, '-');
        const datePart = output.generatedAt.slice(0, 10);
        const xlsxBuffer = formatRegisteredReportXlsx(output, locale);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${safeId}-${datePart}.xlsx"`);
        res.setHeader('Content-Length', String(xlsxBuffer.length));
        return res.send(xlsxBuffer);
      }

      return res.json(output);
    } catch (err) {
      mapRegistryError(res, err);
    }
  });

  return router;
}
