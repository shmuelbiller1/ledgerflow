import express from 'express';
import { getDb } from '../db/firestore';
import { loadReceiptFollowUp } from '../services/receiptFollowUpService';

export const receiptFollowUpRouter = express.Router({ mergeParams: true });

/** Read-only B-6 receipt inbox. Membership and role are enforced by the workspace router mount. */
receiptFollowUpRouter.get('/', async (req, res) => {
  try {
    const workspaceId = String((req.params as Record<string, string>).workspaceId || '');
    if (!workspaceId) return res.status(400).json({ status: 'error', message: 'Workspace ID required' });
    const data = await loadReceiptFollowUp(getDb(), workspaceId);
    return res.json({ status: 'success', data });
  } catch {
    console.error('[receipt-follow-up] read failed');
    return res.status(500).json({ status: 'error', message: 'Receipt follow-up could not be loaded' });
  }
});
