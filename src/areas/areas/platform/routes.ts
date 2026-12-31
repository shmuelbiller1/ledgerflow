/**
 * OPEN-1209 (BK-02): HTTP routes for connecting QuickBooks Online to a workspace.
 *
 * Registered from `server.ts` by `registerQuickBooksRoutes(app)`:
 * - `POST /api/v1/integrations/quickbooks/start` (owner or accountant of the workspace in the body) → starts Intuit sign-in
 * - `POST /api/v1/integrations/quickbooks/disconnect` (owner or accountant of the workspace in the body) → revokes and disconnects
 * - `GET  /api/v1/integrations/quickbooks/callback` (public: Intuit redirects the signed-in person's browser here; the one-time
 *                      `state` value is the authority, so no session is needed)
 *
 * The actual import is the registered `integration.sync` command (`dryRun: true` previews, a normal
 * run imports through existing commands); no import path exists on these routes.
 */
import crypto from 'node:crypto';
import type express from 'express';
import { handleApiError, authenticate } from '../../server/http/serverKit';
import { getDb } from '../../server/db/firestore';
import { requireWorkspaceRole } from '../../server/routes/workspaceRoutes';
import { nonempty, z } from '../../lib/validation';
import { QuickBooksRequestError } from './server/quickBooksClient';
import { completeQuickBooksConnect, disconnectQuickBooks, startQuickBooksConnect } from './server/quickBooksConnect';

type AuthedRequest = express.Request & { user?: { uid?: string } };

const startSchema = z.object({ workspaceId: nonempty, callbackUrl: nonempty }).strict();
const disconnectSchema = z.object({ workspaceId: nonempty, connectionId: nonempty }).strict();
const integrationAdmins = requireWorkspaceRole(['owner', 'accountant']);

/** Ties the OAuth state to the browser that started the sign-in. Its hash is stored beside the state. */
export const QUICKBOOKS_BINDING_COOKIE = 'lf_qbo_oauth_binding';
const QUICKBOOKS_BINDING_PATH = '/api/v1/integrations/quickbooks';

function bindingCookie(token: string, maxAgeSeconds: number): string {
  return `${QUICKBOOKS_BINDING_COOKIE}=${token}; Path=${QUICKBOOKS_BINDING_PATH}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function readQuickBooksBindingCookie(header: string | undefined): string {
  if (!header) return '';
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 0) continue;
    if (part.slice(0, at).trim() === QUICKBOOKS_BINDING_COOKIE) return part.slice(at + 1).trim();
  }
  return '';
}

export function registerQuickBooksRoutes(app: express.Express): void {
  app.post('/api/v1/integrations/quickbooks/start', authenticate, integrationAdmins, async (req, res) => {
    try {
      const parsed = startSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ status: 'error', code: 'INVALID_INPUT', message: 'workspaceId and callbackUrl are required.' });
      }
      const uid = (req as AuthedRequest).user?.uid || '';
      if (!uid) return res.status(401).json({ status: 'error', code: 'UNAUTHENTICATED', message: 'Sign in to connect QuickBooks.' });
      const browserBindingToken = crypto.randomBytes(32).toString('hex');
      const result = await startQuickBooksConnect(getDb(), {
        workspaceId: parsed.data.workspaceId,
        actorUid: uid,
        callbackUrl: parsed.data.callbackUrl,
        browserBindingToken,
      });
      res.setHeader('Set-Cookie', bindingCookie(browserBindingToken, 10 * 60));
      res.setHeader('Cache-Control', 'no-store');
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/v1/integrations/quickbooks/disconnect', authenticate, integrationAdmins, async (req, res) => {
    try {
      const parsed = disconnectSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ status: 'error', code: 'INVALID_INPUT', message: 'workspaceId and connectionId are required.' });
      }
      const uid = (req as AuthedRequest).user?.uid || '';
      if (!uid) return res.status(401).json({ status: 'error', code: 'UNAUTHENTICATED', message: 'Sign in to disconnect QuickBooks.' });
      const result = await disconnectQuickBooks(getDb(), {
        workspaceId: parsed.data.workspaceId,
        connectionId: parsed.data.connectionId,
        actorUid: uid,
      });
      res.json(result);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get("/api/v1/integrations/quickbooks/callback", async (req, res) => {
    const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
    const state = str(req.query.state);
    const code = str(req.query.code);
    const realmId = str(req.query.realmId);
    const browserBindingToken = readQuickBooksBindingCookie(req.headers.cookie);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Set-Cookie', bindingCookie('', 0));
    try {
      if (str(req.query.error)) {
        throw new QuickBooksRequestError('QuickBooks sign-in was cancelled or refused. Start the connection again from the app.', 400, 'INVALID_STATE');
      }
      const result = await completeQuickBooksConnect(getDb(), { state, code, realmId, browserBindingToken });
      res.redirect(302, result.redirectUrl);
    } catch (err) {
      const status = err instanceof QuickBooksRequestError && [400, 401, 403, 404, 409, 502, 503].includes(err.status) ? err.status : 400;
      const message = err instanceof QuickBooksRequestError ? err.message : 'QuickBooks could not be connected. Return to the app and start the connection again.';
      res.status(status).type('text/plain').send(message);
    }
  });
}
