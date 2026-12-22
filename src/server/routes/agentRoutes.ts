/**
 * Section E (#1470): versioned external-assistant HTTP surface, OAuth-style token endpoint,
 * MCP mount and owner consent/revocation settings routes.
 *
 * Person-only consent and revocation live beside the existing settings API under
 * /api/v1/workspaces/:workspaceId/connected-apps and use the signed-in person middleware. The
 * partner surface lives under /api/v1/agent/v1 and accepts only an `lfp_` grant token. Approval
 * routes (sandbox preview/accept/edit) stay outside this surface and remain person-only; a
 * partner grant cannot call them and its token cannot be exchanged for a person session.
 */
import crypto from 'node:crypto';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { authenticate } from '../http/serverKit';
import { requestUser } from '../auth/requestUser';
import type { ServerContext } from '../http/serverKit';
import { requireWorkspaceRole } from './workspaceRoutes';
import { getDb } from '../db/firestore';
import {
  AgentGrantRefused, agentConsentSchema, agentGrantContext, consentAgentGrant, createAgentAuthenticate,
  exchangeAgentGrantCode, listAgentGrants, recordAgentGrantError, refreshAgentGrantToken, revokeAgentGrant,
  type AgentRequest,
} from '../auth/agentGrant';
import {
  partnerCapabilities, partnerGetStatus, partnerListStatus, parsePartnerReportQuery,
  partnerReadReport, proposePartnerBill, runPartnerOperation, submitPartnerEvidence,
} from '../services/agentPartner';
import { errorEnvelope, normalizeAgentError } from '../services/agentPartnerErrors';
import { createMcpHandler } from '../integrations/mcpAdapter';
import {
  AGENT_PARTNER_ERROR_HEADER, AGENT_PARTNER_VERSION_HEADER, PARTNER_CONTRACT_VERSION, PARTNER_RATE_LIMIT_DEFAULT_PER_MINUTE,
  PARTNER_REPORT_NAMES, PARTNER_SUPPORTED_CONTRACT_VERSIONS,
} from '../../lib/agentPartnerContract';

const CORRELATION_PATTERN = /^[A-Za-z0-9._:-]{1,100}$/;

function correlationFor(req: express.Request): string {
  const existing = (req as AgentRequest).correlationId;
  if (existing) return existing;
  const header = req.headers['x-correlation-id'] || req.headers['x-request-id'];
  const value = Array.isArray(header) ? header[0] : header;
  return typeof value === 'string' && CORRELATION_PATTERN.test(value) ? value : crypto.randomUUID();
}

/** Per-request correlation ID: echo a valid caller ID or generate one; always return it in the header. */
export const agentCorrelation: express.RequestHandler = (req, res, next) => {
  const id = correlationFor(req);
  (req as AgentRequest).correlationId = id;
  res.setHeader(AGENT_PARTNER_ERROR_HEADER, id);
  res.setHeader('Cache-Control', 'private, no-store');
  next();
};

function sendAgentError(req: express.Request, res: express.Response, error: ReturnType<typeof normalizeAgentError>): void {
  const correlationId = correlationFor(req);
  if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
  res.status(error.status).json(errorEnvelope(error, correlationId));
}

/** Negotiate the contract version explicitly. Absent means the current version; unknown is refused. */
export const agentVersion: express.RequestHandler = (req, res, next) => {
  const raw = req.headers[AGENT_PARTNER_VERSION_HEADER.toLowerCase()];
  const value = Array.isArray(raw) ? raw[0] : raw;
  res.setHeader(AGENT_PARTNER_VERSION_HEADER, PARTNER_CONTRACT_VERSION);
  if (typeof value === 'string' && value.trim() && !(PARTNER_SUPPORTED_CONTRACT_VERSIONS as readonly string[]).includes(value.trim())) {
    sendAgentError(req, res, {
      status: 400, code: 'UNSUPPORTED_VERSION', message: 'Unsupported agent contract version',
      details: { supported: PARTNER_SUPPORTED_CONTRACT_VERSIONS, current: PARTNER_CONTRACT_VERSION }, retryable: false,
    });
    return;
  }
  next();
};

/** Structured error handler for the partner surface; also records the error on the grant for settings. */
export async function agentErrorHandler(error: unknown, req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> {
  if (res.headersSent) { next(error); return; }
  const normalized = normalizeAgentError(error);
  const grant = (req as AgentRequest).agentGrant;
  if (grant && !['AGENT_GRANT_REVOKED', 'AGENT_GRANT_EXPIRED', 'AGENT_GRANT_NOT_FOUND'].includes(normalized.code)) {
    await recordAgentGrantError(getDb(), grant.grant.id, grant.workspaceId, normalized.code, normalized.message);
  }
  if (normalized.status >= 500) console.error('[agent] request failed', correlationFor(req), error instanceof Error ? error.message : error);
  sendAgentError(req, res, normalized);
}

const tokenRequestSchema = z.discriminatedUnion('grant_type', [
  z.object({
    grant_type: z.literal('authorization_code'), grant_id: z.string().trim().min(1).max(240),
    client_id: z.string().trim().min(3).max(64), code: z.string().trim().min(8).max(500),
    code_verifier: z.string().trim().min(43).max(128).optional(),
  }).strict(),
  z.object({
    grant_type: z.literal('refresh_token'), grant_id: z.string().trim().min(1).max(240),
    client_id: z.string().trim().min(3).max(64), refresh_token: z.string().trim().min(16).max(500),
  }).strict(),
]);

const statusQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional(),
  cursor: z.string().max(4000).optional(),
}).strict();

export function registerAgentRoutes(app: express.Express, _ctx?: ServerContext): void {
  const db = getDb();
  const getDbFn = () => getDb();
  const agentAuthenticate = createAgentAuthenticate(getDbFn);
  const mcpHandler = createMcpHandler(getDbFn);

  // ── OAuth-style token endpoint (no bearer grant token; takes a one-time code or refresh token) ──
  app.post('/api/v1/agent/v1/oauth/token', agentCorrelation, agentVersion, async (req, res) => {
    try {
      const parsed = tokenRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        sendAgentError(req, res, { status: 400, code: 'INVALID_INPUT', message: 'Invalid token request', details: parsed.error.issues, retryable: false });
        return;
      }
      const input = parsed.data;
      const tokens = input.grant_type === 'authorization_code'
        ? await exchangeAgentGrantCode(db, { grantId: input.grant_id, clientId: input.client_id, code: input.code, codeVerifier: input.code_verifier })
        : await refreshAgentGrantToken(db, { grantId: input.grant_id, clientId: input.client_id, refreshToken: input.refresh_token });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Pragma', 'no-cache');
      res.json(tokens);
    } catch (error) {
      const normalized = normalizeAgentError(error);
      if (normalized.status >= 500) console.error('[agent] token endpoint failed', correlationFor(req), error instanceof Error ? error.message : error);
      sendAgentError(req, res, normalized);
    }
  });

  // ── Rate limiter is per grant (after auth) so one partner cannot consume another's bucket ─────
  const perMinute = Math.max(1, Number(process.env.LF_AGENT_RATE_LIMIT_PER_MIN || PARTNER_RATE_LIMIT_DEFAULT_PER_MINUTE) || PARTNER_RATE_LIMIT_DEFAULT_PER_MINUTE);
  const agentRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: perMinute,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: req => `agent-grant:${String((req as AgentRequest).agentGrant?.grant.id || 'unknown')}`,
    handler: (req, res) => {
      sendAgentError(req as express.Request, res, {
        status: 429, code: 'RATE_LIMITED', message: 'Too many requests for this grant. Please slow down.',
        details: { limitPerMinute: perMinute }, retryable: true, retryAfter: 60,
      });
    },
  });

  const surface = express.Router();

  surface.get('/capabilities', async (req, res) => {
    const context = agentGrantContext(req);
    const body = await runPartnerOperation(db, context, 'capabilities.read', async () => partnerCapabilities(context));
    res.json({
      status: 'success', ...body, correlationId: correlationFor(req),
    });
  });

  surface.get('/reports/:report', async (req, res) => {
    const context = agentGrantContext(req);
    let reportName = String(req.params.report || '');
    while (reportName.endsWith('/')) reportName = reportName.slice(0, -1);
    if (!(PARTNER_REPORT_NAMES as readonly string[]).includes(reportName)) {
      throw new AgentGrantRefused('No such partner report', 404, 'NOT_FOUND', { reports: PARTNER_REPORT_NAMES });
    }
    // Only the three declared parameters are read; an undeclared query key is refused by C's
    // partner read policy if it reaches it, and the service validates the three it uses.
    const extraParams = Object.keys(req.query).filter(key => !['startDate', 'endDate', 'basis'].includes(key));
    if (extraParams.length) throw new AgentGrantRefused('Only startDate, endDate and basis are allowed for this report', 400, 'INVALID_INPUT', { parameters: extraParams });
    const params = parsePartnerReportQuery(req.query);
    const result = await runPartnerOperation(db, context, 'reports.read', async () => partnerReadReport(db, context, params));
    res.json({
      status: 'success', contractVersion: PARTNER_CONTRACT_VERSION, ...result.report,
      cached: result.cached, correlationId: correlationFor(req),
    });
  });

  surface.post('/evidence', async (req, res) => {
    const context = agentGrantContext(req);
    const key = req.headers['idempotency-key'];
    const result = await runPartnerOperation(db, context, 'evidence.submit', async () => submitPartnerEvidence(db, context, req.body, key), { budgetKind: 'evidence' });
    res.status(result.created ? 201 : 200).json({
      status: 'success', evidenceId: result.evidence.id, duplicateStatus: result.duplicateStatus,
      duplicateOfId: result.evidence.duplicateOfId ?? null, statusUrl: result.statusUrl,
      createdAt: result.evidence.createdAt, created: result.created, correlationId: correlationFor(req),
    });
  });

  surface.post('/proposals/bill', async (req, res) => {
    const context = agentGrantContext(req);
    const key = req.headers['idempotency-key'];
    const result = await runPartnerOperation(db, context, 'bills.propose', async () => proposePartnerBill(db, context, req.body, key), { budgetKind: 'proposal' });
    res.status(result.created ? 201 : 200).json({ status: 'success', ...result, correlationId: correlationFor(req) });
  });

  surface.get('/status', async (req, res) => {
    const context = agentGrantContext(req);
    const parsed = statusQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new AgentGrantRefused('Invalid status query', 400, 'INVALID_INPUT', parsed.error.issues);
    const result = await runPartnerOperation(db, context, 'status.read', async () => partnerListStatus(db, context, parsed.data));
    res.json({ status: 'success', items: result.items, nextCursor: result.nextCursor, correlationId: correlationFor(req) });
  });

  surface.get('/status/:id', async (req, res) => {
    const context = agentGrantContext(req);
    const id = String(req.params.id || '').trim();
    if (!id) throw new AgentGrantRefused('Status id is required', 400, 'INVALID_INPUT');
    const view = await runPartnerOperation(db, context, 'status.read', async () => partnerGetStatus(db, context, id, Date.now()));
    res.json({ ok: true, ...view, correlationId: correlationFor(req) });
  });

  surface.all('/mcp', mcpHandler);

  app.use('/api/v1/agent/v1', agentCorrelation, agentVersion, agentAuthenticate, agentRateLimiter, surface);
  app.use('/api/v1/agent/v1', agentErrorHandler);

  // ── Owner consent and revocation inside existing settings ────────────────────────────────────
  app.get('/api/v1/workspaces/:workspaceId/connected-apps', authenticate, requireWorkspaceRole(['owner']), async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const grants = await listAgentGrants(db, String(req.params.workspaceId));
      res.json({ status: 'success', grants, contractVersion: PARTNER_CONTRACT_VERSION });
    } catch (error) {
      const normalized = normalizeAgentError(error);
      res.status(normalized.status).json({ status: 'error', code: normalized.code, message: normalized.message });
    }
  });

  app.post('/api/v1/workspaces/:workspaceId/connected-apps', authenticate, requireWorkspaceRole(['owner']), async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const parsed = agentConsentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ status: 'error', code: 'INVALID_INPUT', message: 'Invalid consent request', details: parsed.error.issues });
        return;
      }
      const user = requestUser(req);
      const result = await consentAgentGrant(db, String(req.params.workspaceId), { uid: user.uid, email: user.email }, parsed.data);
      res.status(201).json({ status: 'success', ...result });
    } catch (error) {
      const normalized = normalizeAgentError(error);
      res.status(normalized.status).json({ status: 'error', code: normalized.code, message: normalized.message });
    }
  });

  app.delete('/api/v1/workspaces/:workspaceId/connected-apps/:grantId', authenticate, requireWorkspaceRole(['owner']), async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const user = requestUser(req);
      const grant = await revokeAgentGrant(db, String(req.params.workspaceId), String(req.params.grantId), { uid: user.uid, ...(user.email ? { email: user.email } : {}) });
      res.json({ status: 'success', grant });
    } catch (error) {
      const normalized = normalizeAgentError(error);
      res.status(normalized.status).json({ status: 'error', code: normalized.code, message: normalized.message });
    }
  });
}

