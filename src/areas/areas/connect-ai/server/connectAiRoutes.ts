import express from 'express';
import { z } from 'zod';
import type { Firestore } from '../../../server/db/firestore';
import { requestUser } from '../../../server/auth/requestUser';
import { recordConnectAiEvent } from './funnel';
import { listAgentGrants } from '../../../server/auth/agentGrant';
import { normalizeAgentError } from '../../../server/services/agentPartnerErrors';
import { getTrustedAppUrl } from '../../../server/utils/urlHelper';
import { oauthProtectedResourceMetadata } from '../../../server/auth/agentOAuth';
import { PARTNER_CONTRACT_VERSION } from '../../../lib/agentPartnerContract';

/** The address a person gives an assistant: the one the sign-in page names. */
function assistantAddress(req: express.Request): string | undefined {
  try { return oauthProtectedResourceMetadata(getTrustedAppUrl(req)).resource; } catch { return undefined; }
}

export interface ConnectAiRouteGuards {
  authenticate: express.RequestHandler;
  requireEventRole: express.RequestHandler;
  requireOwner: express.RequestHandler;
}

/**
 * The Connect your AI routes, shared by the real server and the browser tests' small server:
 *  - funnel counts on the plain-language page and setup step (seen, started only; the server
 *    writes finished when a connection is really made);
 *  - the owner's connected-apps list the page and reminder read.
 */
export function registerConnectAiRoutes(app: express.Express, db: Firestore, guards: ConnectAiRouteGuards): void {
  const { authenticate, requireEventRole, requireOwner } = guards;

  app.post('/api/v1/workspaces/:workspaceId/connect-ai/events', authenticate, requireEventRole, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const parsed = z.object({ stage: z.enum(['seen', 'started']) }).strict().safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ status: 'error', code: 'INVALID_INPUT', message: 'Invalid event stage' });
      const user = requestUser(req);
      await recordConnectAiEvent(db, String(req.params.workspaceId), user.uid, parsed.data.stage);
      res.json({ status: 'success' });
    } catch (error) {
      const normalized = normalizeAgentError(error);
      res.status(normalized.status).json({ status: 'error', code: normalized.code, message: normalized.message });
    }
  });

  app.get('/api/v1/workspaces/:workspaceId/connected-apps', authenticate, requireOwner, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const grants = await listAgentGrants(db, String(req.params.workspaceId));
      res.json({ status: 'success', grants, contractVersion: PARTNER_CONTRACT_VERSION, assistantAddress: assistantAddress(req) });
    } catch (error) {
      const normalized = normalizeAgentError(error);
      res.status(normalized.status).json({ status: 'error', code: normalized.code, message: normalized.message });
    }
  });
}
