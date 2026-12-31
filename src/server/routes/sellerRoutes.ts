/**
 * #1319 seller read routes: the seller's provisioned client books and metering snapshots for the
 * UI panel. Read-only; writes go through the registered seller.* commands. A caller must be an
 * owner/accountant (or platform admin) of the seller workspace.
 */
import express from 'express';
import { apiAuthenticate } from '../auth/apiAuthenticate';
import { errorMessage, requestUser } from '../auth/requestUser';
import { authorizeWorkspace, handleApiError, sendError } from '../http/serverKit';
import type { AuthenticatedRequest } from '../http/serverKit';
import { getDb } from '../db/firestore';
import { roleInWorkspace } from '../middleware/requireLedgerWriter';
import { SELLER_BILLING_RUNS } from '../services/sellerMeteringService';
import { hasPlatformAdminOverride } from '../../areas/platform/server/platformAdminDirectory';

async function requireSellerReader(req: express.Request, res: express.Response, workspaceId: string): Promise<boolean> {
  const user = requestUser(req);
  const ws = await authorizeWorkspace(req as AuthenticatedRequest, workspaceId);
  const role = roleInWorkspace(ws as never, user.uid);
  if (!hasPlatformAdminOverride(user) && role !== 'owner' && role !== 'accountant') {
    sendError(res, 'Only owners and accountants can read seller billing data', 403);
    return false;
  }
  return true;
}

export function registerSellerRoutes(app: express.Express): void {
  app.get('/api/v1/seller/clients', apiAuthenticate, async (req, res) => {
    try {
      const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : '';
      if (!workspaceId) return sendError(res, 'workspaceId is required', 400);
      if (!(await requireSellerReader(req, res, workspaceId))) return;
      const snap = await getDb().collection('workspaces').where('provisionedBySeller.sellerWorkspaceId', '==', workspaceId).get();
      const clients = snap.docs
        .filter(d => d.id !== workspaceId)
        .map(d => {
          const data = d.data() || {};
          return {
            id: d.id, name: String(data.name || d.id), currency: String(data.currency || ''),
            createdAt: data.createdAt || null,
            provisionedBySeller: data.provisionedBySeller || null,
            path: 'A',
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      res.json({ status: 'success', workspaceId, clients });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/v1/seller/billing-runs', apiAuthenticate, async (req, res) => {
    try {
      const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : '';
      if (!workspaceId) return sendError(res, 'workspaceId is required', 400);
      if (!(await requireSellerReader(req, res, workspaceId))) return;
      const snap = await getDb().collection(SELLER_BILLING_RUNS).where('sellerWorkspaceId', '==', workspaceId).get();
      const runs = snap.docs
        .map(d => {
          const data = d.data() || {};
          return {
            id: d.id, period: String(data.period || ''), workspaceIds: Array.isArray(data.workspaceIds) ? data.workspaceIds : [],
            usage: data.usage || null, subtotalMinor: Number(data.subtotalMinor || 0), currency: String(data.currency || ''),
            invoiceId: null, chargeStatus: 'not_charged', status: String(data.status || 'metered'),
            createdAt: data.createdAt || null, meteredAt: data.meteredAt || null,
          };
        })
        .sort((a, b) => b.period.localeCompare(a.period))
        .slice(0, 50);
      res.json({ status: 'success', workspaceId, runs });
    } catch (err) {
      if (/not a member|Unauthorized|FORBIDDEN/i.test(errorMessage(err))) return sendError(res, 'Forbidden', 403);
      handleApiError(res, err);
    }
  });
}
