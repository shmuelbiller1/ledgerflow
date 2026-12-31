import express from 'express';
import { trimmedNonempty, z } from '../../lib/validation';
import { errorMessage, requestUser } from '../auth/requestUser';
import { LabelExpressionError } from '../../lib/labelExpression';
import type { ReportReadScope } from '../reports/readScope';
import { BASE_LANGUAGE, isLanguage, type Language } from '../../locales/config';
import { serverProvenance } from '../../lib/reportProvenance';
import { formatRegisteredReportCsv, type ReportOutput } from '../reports/registry';
import { formatRegisteredReportXlsx } from '../reports/registry/xlsxWriter';
import { alertLargeExport } from '../services/securityAlertService';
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
  ): Promise<{ key: string | null; hit?: { data: ReportOutput; at: number } }>;
  write(key: string | null, workspaceId: string, output: ReportOutput): void;
}

const listQuerySchema = z.object({ workspaceId: trimmedNonempty.max(200) });
const RESERVED_KEYS = new Set(['workspaceId', 'format', 'locale', '_read']);

function mapRegistryError(res: express.Response, err: unknown): void {
  if (err instanceof ReportRegistryError) {
    res.status(err.status).json({ status: 'error', code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) });
    return;
  }
  // RCC-1: a label value found ambiguous while a report scopes its entries is refused like any label problem
  if (err instanceof LabelExpressionError) {
    res.status(400).json({ status: 'error', code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) });
    return;
  }
  const msg = errorMessage(err);
  if (/not a member|Unauthorized|FORBIDDEN/i.test(msg)) {
    res.status(403).json({ status: 'error', code: 'FORBIDDEN', message: 'Forbidden' });
    return;
  }
  if (msg.includes('NOT_FOUND')) {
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
      return res.status(400).json({ status: 'error', code: 'INVALID_INPUT', message: 'workspaceId is required', details: parsed.error.issues });
    }
    try {
      const user = requestUser(req);
      if (!user) return res.status(401).json({ status: 'error', code: 'UNAUTHENTICATED', message: 'Authentication required' });
      await scope.authorize(parsed.data.workspaceId, user);
      return res.json({ reports: listRegisteredReportsMetadata() });
    } catch (err) {
      mapRegistryError(res, err);
    }
  });

  router.get('/registry/:reportId', async (req, res) => {
    // RCC-1: a repeated or nested parameter (?labels=a&labels=b, ?basis[x]=1) is refused, never dropped
    const repeated = Object.entries(req.query).filter(([, v]) => typeof v !== 'string').map(([k]) => k);
    if (repeated.length > 0) {
      return res.status(400).json({ status: 'error', code: 'INVALID_INPUT', message: `Give each parameter once, as text: ${repeated.join(', ')}` });
    }
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : '';
    if (!workspaceId || workspaceId.length > 200) {
      return res.status(400).json({ status: 'error', code: 'INVALID_INPUT', message: 'workspaceId is required' });
    }
    const fmt = typeof req.query.format === 'string' ? req.query.format : 'json';
    if (fmt !== 'json' && fmt !== 'csv' && fmt !== 'xlsx') {
      return res.status(400).json({ status: 'error', code: 'INVALID_INPUT', message: 'format must be json, csv, or xlsx' });
    }
    const locale: Language = isLanguage(req.query.locale) ? req.query.locale : BASE_LANGUAGE;
    const params: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(req.query)) {
      if (!RESERVED_KEYS.has(k)) params[k] = v;
    }

    try {
      const user = requestUser(req);
      if (!user) return res.status(401).json({ status: 'error', code: 'UNAUTHENTICATED', message: 'Authentication required' });
      const reportId = String(req.params.reportId || '');
      await scope.authorize(workspaceId, user);

      const lookup = !scope.db.sandboxId && cache ? await cache.read(req, workspaceId, reportId, params) : { key: null };
      let output: ReportOutput;
      if (lookup.hit) {
        output = { ...lookup.hit.data, provenance: serverProvenance(lookup.hit.at) };
      } else {
        output = await executeRegisteredReport(scope, user, workspaceId, reportId, params);
        if (lookup.key && cache) cache.write(lookup.key, workspaceId, output);
      }

      if (fmt === 'csv' || fmt === 'xlsx') {
        // SEC-12: a report file of more than 1,000 rows tells the owners (and is audited)
        await alertLargeExport(scope.db, { workspaceId, uid: user.uid, email: user.email, what: `the report "${output.reportId}"`, rows: Array.isArray(output.rows) ? output.rows.length : 0, format: fmt.toUpperCase() });
        const base = `${output.reportId.replace(/[^a-z0-9-]/gi, '-')}-${output.generatedAt.slice(0, 10)}`;
        // RCC-1: the label filter travels with the file (its scope sheet, its last row, and this header)
        if (output.scope.labelFilter) res.setHeader('X-Report-Label-Filter', encodeURIComponent(output.scope.labelFilter.expression));
        if (fmt === 'csv') {
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="${base}.csv"`);
          return res.send(formatRegisteredReportCsv(output, locale));
        }
        const buf = formatRegisteredReportXlsx(output, locale);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${base}.xlsx"`);
        res.setHeader('Content-Length', String(buf.length));
        return res.send(buf);
      }
      return res.json(output);
    } catch (err) {
      mapRegistryError(res, err);
    }
  });

  return router;
}
