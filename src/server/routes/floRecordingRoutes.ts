/**
 * #1470 E18: owner-only settings route for Flo's recording switch.
 * Mounted under `/api/v1/workspaces/:workspaceId/flo-recording` behind `requireWorkspaceRole(['owner'])`.
 */
import crypto from 'node:crypto';
import express from 'express';
import { requestUser } from '../auth/requestUser';
import { AgentGrantRefused } from '../auth/agentGrant';
import { getDb } from '../db/firestore';
import { normalizeAgentError } from '../services/agentPartnerErrors';
import { floRecordingSettingSchema, getFloRecordingSettings, setFloRecordingSettings } from '../services/floRecordingSettings';

export const floRecordingRouter = express.Router({ mergeParams: true });

function sendSettingsError(res: express.Response, error: unknown) {
  const normalized = normalizeAgentError(error);
  res.status(normalized.status).json({
    status: 'error', code: normalized.code, message: normalized.message,
    retryable: normalized.retryable, correlationId: crypto.randomUUID(),
  });
}

floRecordingRouter.get('/', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    res.json({ status: 'success', ...(await getFloRecordingSettings(getDb(), String((req.params as Record<string, string>).workspaceId))) });
  } catch (error) { sendSettingsError(res, error); }
});

floRecordingRouter.patch('/', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const parsed = floRecordingSettingSchema.safeParse(req.body);
    if (!parsed.success) return sendSettingsError(res, new AgentGrantRefused('Invalid recording setting', 400, 'INVALID_INPUT', parsed.error.issues));
    const user = requestUser(req);
    const saved = await setFloRecordingSettings(getDb(), String((req.params as Record<string, string>).workspaceId),
      { uid: user.uid, ...(user.email ? { email: user.email } : {}) }, parsed.data);
    res.json({ status: 'success', ...saved });
  } catch (error) { sendSettingsError(res, error); }
});
