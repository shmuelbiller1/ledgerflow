/**
 * Section E (#1470): versioned external-assistant HTTP surface, OAuth-style token endpoint,
 * MCP mount and owner consent/revocation settings routes.
 *
 * Person-only consent and revocation live beside the existing settings API under
 * /api/v1/workspaces/:workspaceId/connected-apps and use the signed-in person middleware. The
 * partner surface lives under /api/v1/agent/v1 and accepts only an `lfp_` grant token or an `lfk_` connection key. Approval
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
import type { Firestore } from '../db/firestore';
import { requireWorkspaceRole } from './workspaceRoutes';
import { LEDGER_WRITER_ROLES } from '../middleware/requireLedgerWriter';
import { getDb } from '../db/firestore';
import {
  AgentGrantRefused, agentConsentSchema, agentGrantContext, consentAgentGrant, createAgentAuthenticate,
  exchangeAgentGrantCode, recordAgentGrantError, refreshAgentGrantToken, revokeAgentGrant,
  type AgentGrantContext, type AgentRequest,
} from '../auth/agentGrant';
import { connectionKeyRequest, createConnectionKey } from '../auth/connectionKey';
import { signedInWithin } from '../utils/commandExecutor';
import { agentRecordingSchema, setAgentRecording } from '../services/partnerRecording';
import {
  parsePartnerReportQuery,
  partnerReadReport, partnerReportDefinition, partnerReportParamsFor, proposePartnerBill, runPartnerOperation, submitPartnerEvidence,
} from '../services/agentPartner';
import { agentPermissionsRequest, changeAgentPermissions } from '../services/agentPermissions';
import { partnerReadBooks } from '../services/agentBooks';
import { BOOK_TOOL_NAMES, BOOK_TOOLS, runBookTool } from '../../areas/assistant/server/bookToolsService';
import { partnerFindAction, partnerPrepareDrafts, partnerRecordDraft, triesOut } from '../services/agentPrepare';
import { partnerOverview, partnerStatusByKey } from '../services/agentOverview';
import { savePartnerRun } from '../services/agentRunsOfApps';
import { partnerReportToSupport } from '../services/agentSupportReports';
import { answerQuestions, partnerAskQuestions, waitingQuestions } from '../services/agentQuestions';
import {
  partnerGetStatus, partnerListStatus, partnerListWorkRequests, createPartnerWorkRequest, workRequestBudget, setPartnerScheduleEnabled, removePartnerSchedule,
} from '../services/agentWorkRequests';
import {
  authorizeOAuthClient, getOAuthClient, oauthAuthorizationServerMetadata, oauthClientMetadata,
  oauthProtectedResourceMetadata, registerOAuthClient,
} from '../auth/agentOAuth';
import {
  claimHandoffItem, createAccountantHandoff, listAccountantHandoffs, releaseHandoffClaim, revokeAccountantHandoff,
  revokeHandoffsForGrant,
} from '../services/agentHandoff';
import { handoffDesk } from '../services/agentHandoffDesk';
import { registerConnectAiRoutes } from '../../areas/connect-ai/server/connectAiRoutes';
import { getTrustedAppUrl } from '../utils/urlHelper';
import { errorEnvelope, normalizeAgentError } from '../services/agentPartnerErrors';
import { createMcpHandler } from '../integrations/mcpAdapter';
import { preparePendingSetupPlan, readSetupState, setupPlanPreviewShape } from '../../areas/setup/server/setupPlanSave';
import { setupOldAccountsSchema, setupPlanSchema, setupSampleLinesSchema, type OldAccount } from '../../lib/setupPlan';
import { SETUP_INSTRUCTIONS } from '../../areas/setup/domain/setupInstructions';
import { requestPartnerFileUpload, uploadPartnerFile } from '../../areas/connect-ai/server';
import { importPartnerBankStatement } from '../../areas/banking/server/partnerBankImport';
import {
  AGENT_PARTNER_ERROR_HEADER, AGENT_PARTNER_VERSION_HEADER, PARTNER_API_BASE, PARTNER_AUTHORIZATION_SERVER_METADATA_PATH, PARTNER_CONTRACT_VERSION, PARTNER_FILE_UPLOAD_MAX_BYTES,
  PARTNER_BOOK_READS, PARTNER_OAUTH_CLIENT_INFO_ENDPOINT, PARTNER_OAUTH_REGISTER_ENDPOINT, PARTNER_PROTECTED_RESOURCE_METADATA_PATH,
  PARTNER_RATE_LIMIT_DEFAULT_PER_MINUTE, PARTNER_REPORT_NAMES, PARTNER_SUPPORTED_CONTRACT_VERSIONS,
  type PartnerBookRead,
} from '../../lib/agentPartnerContract';
import { floRecordingInput, setFloRecording } from '../services/floRecordingService';
import { runRoundForWorkspace } from '../../areas/assistant/server/dailyRound';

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

/** RFC 9728 section 5.1: a 401 says where to sign in, which is how an assistant starts connecting by itself. */
function signInChallenge(req: express.Request): string | undefined {
  try {
    return `Bearer resource_metadata="${getTrustedAppUrl(req)}${PARTNER_PROTECTED_RESOURCE_METADATA_PATH}${PARTNER_API_BASE}/mcp"`;
  } catch { return undefined; }
}

function sendAgentError(req: express.Request, res: express.Response, error: ReturnType<typeof normalizeAgentError>): void {
  const correlationId = correlationFor(req);
  const challenge = error.status === 401 ? signInChallenge(req) : undefined;
  if (challenge) res.setHeader('WWW-Authenticate', challenge);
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
  if (grant) await recordAgentGrantError(getDb(), grant.grant.id, grant.workspaceId, normalized.code, normalized.message);
  if (normalized.status >= 500) console.error('[agent] request failed', correlationFor(req), error instanceof Error ? error.message : error);
  sendAgentError(req, res, normalized);
}

/** The token address answers in OAuth's words too (RFC 6749 section 5.2), so an app knows to ask the person again. */
function sendTokenError(req: express.Request, res: express.Response, error: ReturnType<typeof normalizeAgentError>): void {
  const oauthCode = error.status >= 500 ? 'server_error' : error.code === 'INVALID_INPUT' ? 'invalid_request'
    : error.code === 'UNSUPPORTED_GRANT_TYPE' ? 'unsupported_grant_type' : 'invalid_grant';
  res.setHeader('Cache-Control', 'no-store');
  res.status(error.status).json({ ...errorEnvelope(error, correlationFor(req)), error: oauthCode, error_description: error.message });
}

const tokenRequestSchema = z.discriminatedUnion('grant_type', [
  z.object({
    grant_type: z.literal('authorization_code'), grant_id: z.string().trim().min(1).max(240).optional(),
    client_id: z.string().trim().min(3).max(80).optional(), code: z.string().trim().min(8).max(500),
    code_verifier: z.string().trim().min(43).max(128).optional(),
    redirect_uri: z.string().trim().max(500).optional(),
  }),
  z.object({
    grant_type: z.literal('refresh_token'), grant_id: z.string().trim().min(1).max(240).optional(),
    client_id: z.string().trim().min(3).max(80).optional(), refresh_token: z.string().trim().min(16).max(500),
  }),
]);

const statusQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional(),
  cursor: z.string().max(4000).optional(),
}).strict();

const schedulePatchSchema = z.object({ enabled: z.boolean() }).strict();

export interface PartnerFileUploadRouteOptions {
  contextFor: (req: express.Request) => AgentGrantContext;
  originFor: (req: express.Request) => string;
}

/** The hand-in routes, exported so the HTTP body-parser skip is tested over a real server. */
export function registerPartnerFileUploadRoutes(surface: express.Router, db: Firestore, options: PartnerFileUploadRouteOptions): void {
  surface.post('/files/uploads', async (req, res) => {
    const context = options.contextFor(req);
    const result = await runPartnerOperation(db, context, 'files.upload', () => requestPartnerFileUpload(db, context, req.body));
    const origin = options.originFor(req);
    res.status(201).json({
      status: 'success', ...result,
      uploadUrl: `${origin}${PARTNER_API_BASE}${result.uploadPath.slice(PARTNER_API_BASE.length)}`,
      correlationId: correlationFor(req),
    });
  });

  const rawFileBody = express.raw({ type: () => true, limit: PARTNER_FILE_UPLOAD_MAX_BYTES });
  surface.post('/files/uploads/:uploadId/content', (req, res, next) => {
    rawFileBody(req, res, (error?: unknown) => {
      if (error) {
        next(new AgentGrantRefused('The file is too large or could not be read. One file may hold up to 4.4 MB.', 413, 'INVALID_INPUT'));
        return;
      }
      next();
    });
  }, async (req, res) => {
    const context = options.contextFor(req);
    const headerName = req.headers['x-file-name'];
    const rawName = Array.isArray(headerName) ? headerName[0] : headerName;
    let name: string | undefined;
    if (typeof rawName === 'string' && rawName.trim()) {
      try { name = decodeURIComponent(rawName); } catch { name = rawName; }
    }
    if (!name && typeof req.query.name === 'string') name = req.query.name;
    const headerType = req.headers['x-file-type'];
    const contentType = req.headers['content-type'];
    const typeHeader = (Array.isArray(headerType) ? headerType[0] : headerType) || contentType || '';
    const mimeType = typeHeader && !/^application\/octet-stream$/i.test(typeHeader) && !/^application\/json\b/i.test(typeHeader)
      ? typeHeader.split(';')[0] : undefined;
    const bytes = Buffer.isBuffer(req.body) ? req.body : undefined;
    const result = await runPartnerOperation(db, context, 'files.upload', () => uploadPartnerFile(db, context, String(req.params.uploadId || ''), bytes, {
      ...(name ? { name } : {}), ...(mimeType ? { mimeType } : {}),
    }), { budgetKind: 'evidence' });
    res.status(201).json({ status: 'success', ...result, correlationId: correlationFor(req) });
  });

  surface.post('/bank-import', async (req, res) => {
    const context = options.contextFor(req);
    const key = req.headers['idempotency-key'];
    const result = await runPartnerOperation(db, context, 'bank.import', () => importPartnerBankStatement(db, context, req.body, key));
    res.json({ status: 'success', ...result, correlationId: correlationFor(req) });
  });
}

export function registerAgentRoutes(app: express.Express, _ctx?: ServerContext): void {
  const db = getDb();
  const getDbFn = () => getDb();
  const agentAuthenticate = createAgentAuthenticate(getDbFn);
  const mcpHandler = createMcpHandler(getDbFn);
  const registerLimiter = rateLimit({
    windowMs: 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ status: 'error', code: 'RATE_LIMITED', message: 'Too many client registrations. Please slow down.', retryable: true, correlationId: crypto.randomUUID() }),
  });
  const sendSettingsError = (res: express.Response, error: unknown) => {
    const normalized = normalizeAgentError(error);
    res.status(normalized.status).json({ status: 'error', code: normalized.code, message: normalized.message, retryable: normalized.retryable, correlationId: crypto.randomUUID() });
  };

  // ── OAuth discovery (RFC 8414 / RFC 9728): no credentials, static metadata for this origin ──
  const protectedResourcePaths = [
    PARTNER_PROTECTED_RESOURCE_METADATA_PATH,
    `${PARTNER_PROTECTED_RESOURCE_METADATA_PATH}/api/v1/agent/v1/mcp`,
    '/api/v1/agent/v1/.well-known/oauth-protected-resource',
  ];
  app.get(protectedResourcePaths, (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(oauthProtectedResourceMetadata(getTrustedAppUrl(req)));
  });
  const serverMetadataPaths = [
    PARTNER_AUTHORIZATION_SERVER_METADATA_PATH,
    `${PARTNER_AUTHORIZATION_SERVER_METADATA_PATH}/api/v1/agent/v1`,
    '/api/v1/agent/v1/.well-known/oauth-authorization-server',
  ];
  app.get(serverMetadataPaths, (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(oauthAuthorizationServerMetadata(getTrustedAppUrl(req)));
  });

  // ── Dynamic client registration (RFC 7591): cookie-less, public clients, validated redirects ──
  app.post(PARTNER_OAUTH_REGISTER_ENDPOINT, registerLimiter, agentCorrelation, agentVersion, async (req, res) => {
    try {
      const record = await registerOAuthClient(db, req.body);
      res.status(201).setHeader('Cache-Control', 'no-store');
      res.json(oauthClientMetadata(record));
    } catch (error) {
      const normalized = normalizeAgentError(error);
      res.status(normalized.status).json({ ...errorEnvelope(normalized, correlationFor(req)), error: normalized.status >= 500 ? 'server_error' : 'invalid_client_metadata', error_description: normalized.message });
    }
  });

  app.get(PARTNER_OAUTH_CLIENT_INFO_ENDPOINT, async (req, res) => {
    try {
      const clientId = typeof req.query.client_id === 'string' ? req.query.client_id : '';
      const redirectUri = typeof req.query.redirect_uri === 'string' ? req.query.redirect_uri : undefined;
      const record = await getOAuthClient(db, clientId, redirectUri);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ status: 'success', client: oauthClientMetadata(record) });
    } catch (error) {
      const normalized = normalizeAgentError(error);
      res.status(normalized.status).json({ status: 'error', code: normalized.code, message: normalized.message, retryable: normalized.retryable, correlationId: correlationFor(req) });
    }
  });

  // ── Standard authorization decision, called by the signed-in consent page after the person approves ──
  app.post('/api/v1/agent/v1/oauth/authorize', authenticate, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const user = requestUser(req);
      const result = await authorizeOAuthClient(db, { uid: user.uid, aal: user.aal, ...(user.email ? { email: user.email } : {}) }, req.body);
      res.json({ status: 'success', ...result });
    } catch (error) { sendSettingsError(res, error); }
  });

  // ── OAuth-style token endpoint (no bearer grant token; takes a one-time code or refresh token) ──
  app.post('/api/v1/agent/v1/oauth/token', express.urlencoded({ extended: false, limit: '64kb' }), agentCorrelation, agentVersion, async (req, res) => {
    try {
      const parsed = tokenRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        const type = (req.body as { grant_type?: unknown } | undefined)?.grant_type;
        const unsupported = typeof type === 'string' && type !== 'authorization_code' && type !== 'refresh_token';
        sendTokenError(req, res, { status: 400, code: unsupported ? 'UNSUPPORTED_GRANT_TYPE' : 'INVALID_INPUT', message: unsupported ? 'Unsupported grant type' : 'Invalid token request', details: parsed.error.issues, retryable: false });
        return;
      }
      const input = parsed.data;
      const tokens = input.grant_type === 'authorization_code'
        ? await exchangeAgentGrantCode(db, { ...(input.grant_id ? { grantId: input.grant_id } : {}), ...(input.client_id ? { clientId: input.client_id } : {}), code: input.code, codeVerifier: input.code_verifier, ...(input.redirect_uri ? { redirectUri: input.redirect_uri } : {}) })
        : await refreshAgentGrantToken(db, { ...(input.grant_id ? { grantId: input.grant_id } : {}), ...(input.client_id ? { clientId: input.client_id } : {}), refreshToken: input.refresh_token });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Pragma', 'no-cache');
      res.json(tokens);
    } catch (error) {
      const normalized = normalizeAgentError(error);
      if (normalized.status >= 500) console.error('[agent] token endpoint failed', correlationFor(req), error instanceof Error ? error.message : error);
      sendTokenError(req, res, normalized);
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
    const body = await runPartnerOperation(db, context, 'capabilities.read', () => partnerOverview(db, context));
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
    const definition = partnerReportDefinition(reportName);
    const allowed = new Set<string>(definition.parameters);
    const extraParams = Object.keys(req.query).filter(key => !allowed.has(key));
    if (extraParams.length) throw new AgentGrantRefused(`Only ${definition.parameters.join(', ')} are allowed for this report`, 400, 'INVALID_INPUT', { parameters: extraParams });
    const params = parsePartnerReportQuery(req.query);
    partnerReportParamsFor(reportName, params);
    const result = await runPartnerOperation(db, context, 'reports.read', async () => partnerReadReport(db, context, reportName, params));
    res.json({
      status: 'success', contractVersion: PARTNER_CONTRACT_VERSION, ...result.report,
      cached: result.cached, correlationId: correlationFor(req),
    });
  });

  surface.post('/books/:read', async (req, res) => {
    const context = agentGrantContext(req);
    const read = String(req.params.read || '') as PartnerBookRead;
    if (!PARTNER_BOOK_READS.includes(read)) throw new AgentGrantRefused('No such read', 404, 'NOT_FOUND', { reads: PARTNER_BOOK_READS });
    const result = await runPartnerOperation(db, context, 'books.read', async () => partnerReadBooks(db, context, read, req.body));
    res.json({ status: 'success', result, correlationId: correlationFor(req) });
  });

  surface.get('/setup', async (req, res) => {
    const context = agentGrantContext(req);
    const result = await runPartnerOperation(db, context, 'setup.prepare', async () => ({ ...await readSetupState(db, context.workspaceId, { grantId: context.grant.id, clientName: context.client.name }), instructions: SETUP_INSTRUCTIONS }));
    res.json({ status: 'success', ...result, correlationId: correlationFor(req) });
  });

  const setupBody = z.object({
    plan: setupPlanSchema,
    sampleLines: setupSampleLinesSchema,
    oldAccounts: setupOldAccountsSchema,
    keep: z.boolean().optional(),
    pendingId: z.string().trim().min(1).max(200).optional(),
  }).strict();
  surface.post('/setup', async (req, res) => {
    const context = agentGrantContext(req);
    const parsed = setupBody.safeParse(req.body ?? {});
    if (!parsed.success) throw new AgentGrantRefused('Send a setup plan in the plan shape', 400, 'INVALID_INPUT', parsed.error.issues);
    const { plan, sampleLines = [], oldAccounts = [], keep, pendingId } = parsed.data;
    const result = await runPartnerOperation(db, context, 'setup.prepare', async () => {
      const preview = setupPlanPreviewShape(plan, sampleLines, oldAccounts as OldAccount[]);
      if (!preview.ready || keep === false) return { ready: preview.ready, problems: preview.problems, preview, pending: false };
      const pending = await preparePendingSetupPlan(db, { workspaceId: context.workspaceId, uid: context.personId, clientName: context.client.name, grantId: context.grant.id, ...(pendingId ? { pendingId } : {}), plan, sampleLines: [...sampleLines], oldAccounts: oldAccounts as OldAccount[] });
      return { ready: true, ...pending };
    });
    res.status(result.pending ? 201 : 200).json({ status: 'success', ...result, correlationId: correlationFor(req) });
  });

  // The six explain-the-books tools: the same answers MCP gives, under the same grant and the same envelope.
  // The path takes either the internal name (explain-figure) or the tool's advertised name (ledgerflow_explain_figure).
  surface.post('/books/tools/:tool', async (req, res) => {
    const context = agentGrantContext(req);
    const given = String(req.params.tool || '');
    const tool = BOOK_TOOL_NAMES.find(name => name === given || BOOK_TOOLS[name].mcpName === given);
    if (!tool) throw new AgentGrantRefused('No such tool', 404, 'NOT_FOUND', { tools: BOOK_TOOL_NAMES.map(name => ({ tool: name, mcpName: BOOK_TOOLS[name].mcpName })) });
    const result = await runPartnerOperation(db, context, 'books.read', async () => runBookTool(db, context, tool, req.body));
    res.json({ status: 'success', result, correlationId: correlationFor(req) });
  });

  surface.post('/actions/find', async (req, res) => {
    const context = agentGrantContext(req);
    const result = await runPartnerOperation(db, context, 'drafts.prepare', async () => partnerFindAction(context, req.body));
    res.json({ status: 'success', ...result, correlationId: correlationFor(req) });
  });

  surface.post('/daily-round', async (req, res) => {
    const context = agentGrantContext(req);
    const result = await runPartnerOperation(db, context, 'drafts.prepare', async () => {
      const outcome = await runRoundForWorkspace(db, context.workspaceId, {
        trigger: 'connected-ai', actorUid: context.personId, now: new Date(),
      });
      if (outcome.status === 'skipped') throw new AgentGrantRefused(outcome.message, 409, outcome.reason === 'stopped' ? 'AUTOMATION_STOPPED' : 'INVALID_INPUT');
      if (outcome.status === 'stopped') throw new AgentGrantRefused(outcome.message, 409, 'AUTOMATION_STOPPED');
      return {
        roundId: outcome.summary.roundId, since: outcome.summary.since, message: outcome.summary.message,
        questions: outcome.summary.questions, failures: outcome.summary.failures, steps: outcome.summary.steps,
      };
    }, { requires: ['books.read'], allowWorldScoped: true });
    res.json({ status: 'success', ...result, correlationId: correlationFor(req) });
  });

  surface.post('/drafts', async (req, res) => {
    const context = agentGrantContext(req);
    const key = req.headers['idempotency-key'];
    const result = await runPartnerOperation(db, context, 'drafts.prepare', async () => partnerPrepareDrafts(db, context, req.body, key), triesOut(req.body) ? {} : { budgetKind: 'proposal' });
    res.status('created' in result && result.created ? 201 : 200).json({ status: 'success', ...result, correlationId: correlationFor(req) });
  });

  // E16: record that same prepared work by its number; refused and shown again if anything changed in between.
  surface.post('/drafts/:draftId/record', async (req, res) => {
    const context = agentGrantContext(req);
    const result = await runPartnerOperation(db, context, 'drafts.record', async () => partnerRecordDraft(db, context, req.params.draftId, req.body), { budgetKind: 'proposal' });
    res.json({ status: 'success', ...result, correlationId: correlationFor(req) });
  });

  surface.post('/questions', async (req, res) => {
    const context = agentGrantContext(req);
    const result = await runPartnerOperation(db, context, 'drafts.prepare', async () => partnerAskQuestions(db, context, req.body));
    res.json({ status: 'success', ...result, correlationId: correlationFor(req) });
  });

  surface.post('/evidence', async (req, res) => {
    const context = agentGrantContext(req);
    const key = req.headers['idempotency-key'];
    const body = req.body as { fileNumber?: unknown; sourceRef?: { fileNumber?: unknown } } | undefined;
    const namedFile = Boolean(body?.fileNumber || body?.sourceRef?.fileNumber);
    // A handed-in file already counted as the paper when its bytes arrived; naming it is one request.
    const result = await runPartnerOperation(db, context, 'evidence.submit', async () => submitPartnerEvidence(db, context, req.body, key), namedFile ? { budgetKind: 'request' } : { budgetKind: 'evidence' });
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

  surface.post('/work-requests', async (req, res) => {
    const context = agentGrantContext(req);
    const key = req.headers['idempotency-key'];
    const result = await runPartnerOperation(db, context, 'work.request', async () => createPartnerWorkRequest(db, context, req.body, key), { budgetKind: workRequestBudget(req.body) });
    res.status(result.created ? 201 : 200).json({ status: 'success', ...result, correlationId: correlationFor(req) });
  });

  surface.post('/support-reports', async (req, res) => {
    const context = agentGrantContext(req);
    const result = await runPartnerOperation(db, context, 'support.report', () => partnerReportToSupport(db, context, req.body));
    res.status(result.created ? 201 : 200).json({ status: 'success', ...result, correlationId: correlationFor(req) });
  });

  surface.post('/runs', async (req, res) => {
    const context = agentGrantContext(req);
    const result = await runPartnerOperation(db, context, 'status.read', () => savePartnerRun(db, context, req.body));
    res.status(result.created ? 201 : 200).json({ status: 'success', ...result, correlationId: correlationFor(req) });
  });

  surface.get('/work-requests', async (req, res) => {
    const context = agentGrantContext(req);
    const parsed = z.object({ limit: z.coerce.number().int().min(1).max(50).optional() }).strict().safeParse(req.query);
    if (!parsed.success) throw new AgentGrantRefused('Invalid work request query', 400, 'INVALID_INPUT', parsed.error.issues);
    const result = await runPartnerOperation(db, context, 'status.read', async () => partnerListWorkRequests(db, context, parsed.data));
    res.json({ status: 'success', items: result.items, correlationId: correlationFor(req) });
  });

  surface.get('/status', async (req, res) => {
    const context = agentGrantContext(req);
    const parsed = statusQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new AgentGrantRefused('Invalid status query', 400, 'INVALID_INPUT', parsed.error.issues);
    const result = await runPartnerOperation(db, context, 'status.read', async () => partnerListStatus(db, context, parsed.data));
    res.json({ status: 'success', items: result.items, nextCursor: result.nextCursor, correlationId: correlationFor(req) });
  });

  // After a lost answer: the work is found again by the Idempotency-Key it was sent with.
  surface.get('/status/by-key', async (req, res) => {
    const context = agentGrantContext(req);
    const view = await runPartnerOperation(db, context, 'status.read', () => partnerStatusByKey(db, context, req.headers['idempotency-key']));
    res.json({ ok: true, ...view, correlationId: correlationFor(req) });
  });

  surface.get('/status/:id', async (req, res) => {
    const context = agentGrantContext(req);
    const id = String(req.params.id || '').trim();
    if (!id) throw new AgentGrantRefused('Status id is required', 400, 'INVALID_INPUT');
    const view = await runPartnerOperation(db, context, 'status.read', async () => partnerGetStatus(db, context, id, Date.now()));
    res.json({ ok: true, ...view, correlationId: correlationFor(req) });
  });

  // ── Handing real files in: ask for a one-time place, send the bytes there, get a file number ─────
  registerPartnerFileUploadRoutes(surface, db, { contextFor: agentGrantContext, originFor: getTrustedAppUrl });

  surface.all('/mcp', mcpHandler);

  app.use('/api/v1/agent/v1', agentCorrelation, agentVersion, agentAuthenticate, agentRateLimiter, surface);
  app.use('/api/v1/agent/v1', agentErrorHandler);

  /** What a connected app may do, changed without connecting it again. A person only, as for making the connection. */
  const changePermissions = async (req: express.Request, res: express.Response): Promise<void> => {
    const user = requestUser(req);
    if (user.usedApiKeyId || user.developerWorkspaceId || user.assistantSandboxId || user.agentGrantId) {
      return sendSettingsError(res, new AgentGrantRefused('Only the owner can change this', 403, 'PERSON_ONLY'));
    }
    const parsed = agentPermissionsRequest.safeParse(req.body);
    if (!parsed.success) return sendSettingsError(res, new AgentGrantRefused('Choose what the app may do', 400, 'INVALID_INPUT', parsed.error.issues));
    const grant = await changeAgentPermissions(db, String(req.params.workspaceId),
      { uid: user.uid, ...(user.email ? { email: user.email } : {}), signedInLately: signedInWithin(user.auth_time, 30 * 60) }, parsed.data.permissions);
    res.json({ status: 'success', grant });
  };

  /** A key for an app that cannot open the sign-in page. As for an API key: a person, and one who signed in lately. */
  const makeConnectionKey = async (req: express.Request, res: express.Response): Promise<void> => {
    const user = requestUser(req);
    if (user.usedApiKeyId || user.developerWorkspaceId || user.assistantSandboxId || user.agentGrantId) {
      return sendSettingsError(res, new AgentGrantRefused('Only the owner can change this', 403, 'PERSON_ONLY'));
    }
    if (!signedInWithin(user.auth_time, 30 * 60)) {
      return sendSettingsError(res, new AgentGrantRefused('For your security, sign out and sign in again, then try this once more.', 403, 'RECENT_SIGN_IN_REQUIRED'));
    }
    const parsed = connectionKeyRequest.safeParse(req.body);
    if (!parsed.success) return sendSettingsError(res, new AgentGrantRefused('Give the key a name and choose what it may do', 400, 'INVALID_INPUT', parsed.error.issues));
    const made = await createConnectionKey(db, String(req.params.workspaceId), { uid: user.uid, aal: user.aal, ...(user.email ? { email: user.email } : {}) }, parsed.data.connectionKey);
    res.status(201).json({ status: 'success', ...made });
  };

  // ── Connect your AI funnel counts and connected-apps list (shared with the browser test server) ──
  registerConnectAiRoutes(app, db, {
    authenticate,
    requireEventRole: requireWorkspaceRole(['owner', 'accountant', 'bookkeeper', 'viewer']),
    requireOwner: requireWorkspaceRole(['owner']),
  });

  // ── Owner consent and revocation inside existing settings ────────────────────────────────────

  app.post('/api/v1/workspaces/:workspaceId/connected-apps', authenticate, requireWorkspaceRole(['owner']), async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      if ((req.body as { connectionKey?: unknown } | undefined)?.connectionKey !== undefined) return await makeConnectionKey(req, res);
      if ((req.body as { permissions?: unknown } | undefined)?.permissions !== undefined) return await changePermissions(req, res);
      const parsed = agentConsentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ status: 'error', code: 'INVALID_INPUT', message: 'Invalid consent request', details: parsed.error.issues });
        return;
      }
      const user = requestUser(req);
      const result = await consentAgentGrant(db, String(req.params.workspaceId), { uid: user.uid, email: user.email, aal: user.aal }, parsed.data);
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
      const workspaceId = String(req.params.workspaceId);
      const grant = await revokeAgentGrant(db, workspaceId, String(req.params.grantId), { uid: user.uid, ...(user.email ? { email: user.email } : {}) });
      // E07/E10: revocation also stops saved schedules, workers and active accountant handoffs.
      await revokeHandoffsForGrant(db, workspaceId, String(req.params.grantId), { uid: user.uid });
      res.json({ status: 'success', grant });
    } catch (error) {
      const normalized = normalizeAgentError(error);
      res.status(normalized.status).json({ status: 'error', code: normalized.code, message: normalized.message });
    }
  });

  app.patch('/api/v1/workspaces/:workspaceId/connected-apps/:grantId/recording', authenticate, requireWorkspaceRole(['owner']), async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const parsed = agentRecordingSchema.safeParse(req.body);
      if (!parsed.success) return sendSettingsError(res, new AgentGrantRefused('Invalid recording setting', 400, 'INVALID_INPUT', parsed.error.issues));
      const user = requestUser(req);
      const grant = await setAgentRecording(db, String(req.params.workspaceId), String(req.params.grantId),
        { uid: user.uid, ...(user.email ? { email: user.email } : {}) }, parsed.data);
      res.json({ status: 'success', grant });
    } catch (error) { sendSettingsError(res, error); }
  });

  // E18: Flo's own switch. A person who owns the books only: never an API key, an assistant or a connected app.
  app.patch('/api/v1/workspaces/:workspaceId/flo/recording', authenticate, requireWorkspaceRole(['owner']), async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const user = requestUser(req);
      if (user.usedApiKeyId || user.developerWorkspaceId || user.assistantSandboxId || user.agentGrantId) {
        return sendSettingsError(res, new AgentGrantRefused('Only the owner can change this', 403, 'PERSON_ONLY'));
      }
      const parsed = floRecordingInput.safeParse(req.body);
      if (!parsed.success) return sendSettingsError(res, new AgentGrantRefused('Invalid recording setting', 400, 'INVALID_INPUT', parsed.error.issues));
      const recording = await setFloRecording(db, String(req.params.workspaceId), { uid: user.uid, ...(user.email ? { email: user.email } : {}) }, parsed.data);
      res.json({ status: 'success', recording });
    } catch (error) { sendSettingsError(res, error); }
  });

  app.patch('/api/v1/workspaces/:workspaceId/connected-apps/:grantId/schedules/:scheduleId', authenticate, requireWorkspaceRole(['owner']), async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const parsed = schedulePatchSchema.safeParse(req.body);
      if (!parsed.success) return sendSettingsError(res, new AgentGrantRefused('Invalid schedule update', 400, 'INVALID_INPUT', parsed.error.issues));
      const grant = await setPartnerScheduleEnabled(db, String(req.params.workspaceId), String(req.params.grantId), String(req.params.scheduleId), parsed.data.enabled);
      res.json({ status: 'success', grant });
    } catch (error) { sendSettingsError(res, error); }
  });

  app.delete('/api/v1/workspaces/:workspaceId/connected-apps/:grantId/schedules/:scheduleId', authenticate, requireWorkspaceRole(['owner']), async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const grant = await removePartnerSchedule(db, String(req.params.workspaceId), String(req.params.grantId), String(req.params.scheduleId));
      res.json({ status: 'success', grant });
    } catch (error) { sendSettingsError(res, error); }
  });

  // ── E17: the questions of connected apps, answered together by the person ─────────────────────
  app.get('/api/v1/workspaces/:workspaceId/agent-questions', authenticate, requireWorkspaceRole(LEDGER_WRITER_ROLES), async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const workspaceId = String(req.params.workspaceId);
      const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() ?? {};
      res.json({ status: 'success', apps: await waitingQuestions(db, workspace, workspaceId, requestUser(req).uid) });
    } catch (error) { sendSettingsError(res, error); }
  });

  app.post('/api/v1/workspaces/:workspaceId/agent-questions/answers', authenticate, requireWorkspaceRole(LEDGER_WRITER_ROLES), async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const user = requestUser(req);
      const workspaceId = String(req.params.workspaceId);
      const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() ?? {};
      const result = await answerQuestions(db, workspace, workspaceId, { uid: user.uid, ...(user.email ? { email: user.email } : {}) }, req.body);
      res.json({ status: 'success', ...result });
    } catch (error) { sendSettingsError(res, error); }
  });

  // The Settings screen and Flo use the same round function as the connected-AI door.
  app.post('/api/v1/workspaces/:workspaceId/daily-round/run', authenticate, requireWorkspaceRole(LEDGER_WRITER_ROLES), async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const user = requestUser(req);
      const requestedTrigger = req.body && typeof req.body === 'object' ? (req.body as { trigger?: unknown }).trigger : undefined;
      const outcome = await runRoundForWorkspace(db, String(req.params.workspaceId), {
        trigger: requestedTrigger === 'flo' ? 'flo' : 'screen', actorUid: user.uid, now: new Date(),
      });
      if (outcome.status === 'skipped') {
        res.status(outcome.reason === 'stopped' ? 409 : 400).json({ status: 'error', code: outcome.reason === 'stopped' ? 'AUTOMATION_STOPPED' : 'INVALID_INPUT', message: outcome.message });
        return;
      }
      if (outcome.status === 'stopped') {
        res.status(409).json({ status: 'error', code: 'AUTOMATION_STOPPED', message: outcome.message });
        return;
      }
      res.json({ status: 'success', ...outcome.summary });
    } catch (error) { sendSettingsError(res, error); }
  });

  // ── E10 accountant handoff: explicit authority, separate projections, one decision claim ──────
  app.post('/api/v1/workspaces/:workspaceId/accountant-handoffs', authenticate, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const user = requestUser(req);
      const handoff = await createAccountantHandoff(db, String(req.params.workspaceId), { uid: user.uid, ...(user.email ? { email: user.email } : {}) }, req.body);
      res.status(201).json({ status: 'success', handoff });
    } catch (error) { sendSettingsError(res, error); }
  });

  app.get('/api/v1/workspaces/:workspaceId/accountant-handoffs', authenticate, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const user = requestUser(req);
      const handoffs = await listAccountantHandoffs(db, String(req.params.workspaceId), { uid: user.uid });
      res.json({ status: 'success', handoffs });
    } catch (error) { sendSettingsError(res, error); }
  });

  /** The same for the drafts page: with the bills themselves, those that can still be handed over, and to whom. */
  app.get('/api/v1/workspaces/:workspaceId/accountant-desk', authenticate, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      res.json({ status: 'success', ...await handoffDesk(db, String(req.params.workspaceId), { uid: requestUser(req).uid }) });
    } catch (error) { sendSettingsError(res, error); }
  });

  app.delete('/api/v1/workspaces/:workspaceId/accountant-handoffs/:handoffId', authenticate, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const user = requestUser(req);
      const handoff = await revokeAccountantHandoff(db, String(req.params.workspaceId), { uid: user.uid }, String(req.params.handoffId));
      res.json({ status: 'success', handoff });
    } catch (error) { sendSettingsError(res, error); }
  });

  app.post('/api/v1/workspaces/:workspaceId/accountant-handoffs/:handoffId/items/:evidenceId/claim', authenticate, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const user = requestUser(req);
      const claim = await claimHandoffItem(db, String(req.params.workspaceId), String(req.params.handoffId), String(req.params.evidenceId), { uid: user.uid });
      res.json({ status: 'success', claim });
    } catch (error) { sendSettingsError(res, error); }
  });

  app.delete('/api/v1/workspaces/:workspaceId/accountant-handoffs/:handoffId/items/:evidenceId/claim', authenticate, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const user = requestUser(req);
      await releaseHandoffClaim(db, String(req.params.workspaceId), String(req.params.handoffId), String(req.params.evidenceId), { uid: user.uid });
      res.json({ status: 'success' });
    } catch (error) { sendSettingsError(res, error); }
  });
}

