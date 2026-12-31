import express from 'express';
import { getDb } from '../db/firestore';
import { whoDidWhat, whoDidWhatQuery } from '../services/whoDidWhatService';

export const whoDidWhatRouter = express.Router({ mergeParams: true });

/** #1470 E13: the audit trail grouped by who did it. Read only; membership and role are checked by the workspace router's mount. */
whoDidWhatRouter.get('/', async (req, res) => {
  const workspaceId = String((req.params as Record<string, string>).workspaceId || '');
  const { workspaceId: _named, ...rest } = req.query;
  const query = whoDidWhatQuery.safeParse(rest);
  if (!workspaceId || !query.success) return res.status(400).json({ status: 'error', message: 'Those filters are not in the expected form' });
  try {
    return res.json({ status: 'success', data: await whoDidWhat(getDb(), workspaceId, query.data) });
  } catch (err) {
    console.error('[who-did-what] read failed:', err instanceof Error ? err.message : 'unknown');
    return res.status(500).json({ status: 'error', message: 'The history could not be loaded' });
  }
});
