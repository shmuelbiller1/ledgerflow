import express from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate, handleApiError, requireAdmin, type AuthenticatedRequest } from '../http/serverKit';
import { writeServerAuditLog } from '../services/auditLogService';
import { CSP_REPORT_PATH, cspRollout } from '../http/contentSecurityPolicy';
import { cspViolationSummary, parseCspReport, recordCspViolation, restoreCspViolations, takeCspViolations } from '../http/cspViolations';


const reportLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => { res.status(204).end(); },
});

const summaryLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 'error', code: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests. Try again later.' },
});

const reportBody = express.json({
  type: ['application/csp-report', 'application/reports+json', 'application/json'],
  limit: '16kb',
  strict: false,
});

const acceptUnreadableBody: express.ErrorRequestHandler = (_error, _req, res, _next) => {
  if (!res.headersSent) res.status(204).end();
};

function reportsIn(body: unknown): unknown[] {
  return Array.isArray(body) ? body.slice(0, 20) : [body];
}

export function registerCspReportRoutes(app: express.Express): void {
  app.post(CSP_REPORT_PATH, reportLimiter, reportBody, acceptUnreadableBody, (req: express.Request, res: express.Response) => {
    // 204 whatever happens: a report is one-way, and telling a prober which bodies parse is free help.
    res.status(204).end();
    if (cspRollout() === 'off') return;
    for (const entry of reportsIn(req.body)) {
      const violation = parseCspReport(entry);
      if (violation) recordCspViolation(violation);
    }
  });

  app.get(`${CSP_REPORT_PATH}/summary`, summaryLimiter, authenticate, requireAdmin, (_req, res) => {
    res.json({ rollout: cspRollout(), ...cspViolationSummary() });
  });

  app.delete(`${CSP_REPORT_PATH}/summary`, summaryLimiter, authenticate, requireAdmin, async (req, res) => {
    // #943: clearing the evidence is an admin action, recorded first; if it cannot be recorded, nothing is cleared
    const user = (req as AuthenticatedRequest).user;
    // take the batch first: reports arriving during the write are kept, and the record lists exactly what was removed
    const taken = takeCspViolations();
    try {
      await writeServerAuditLog({ workspaceId: 'system', uid: user.uid, email: user.email ?? '', action: 'ADMIN_CSP_REPORTS_CLEARED',
        entityType: 'system', entityId: 'system', details: { description: 'Cleared the CSP violation summary', before: taken, after: null } });
    } catch (err) {
      restoreCspViolations(taken);
      return handleApiError(res, err);
    }
    res.json({ status: 'ok', ...cspViolationSummary() });
  });
}
