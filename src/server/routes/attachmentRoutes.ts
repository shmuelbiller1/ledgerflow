import express from 'express';
import { documentRemoveCommand } from '../commands/attachments';
import { executeCommand } from '../utils/commandExecutor';
import { commandFailureResponse } from '../utils/commandResponses';
import { getDb } from '../db/firestore';
import { HttpError } from '../auth/requestUser';
import { getCleanedPdfCopy } from '../../areas/platform/server/cleanedPdfCopy';

/** K-07: mounted under a workspace with its usual membership gate. */
export const attachmentRouter = express.Router({ mergeParams: true });

attachmentRouter.get('/:attachmentId/cleaned-copy', async (req, res) => {
  const { workspaceId, attachmentId } = req.params as Record<string, string>;
  const uid = (req as express.Request & { user?: { uid?: string } }).user?.uid;
  if (!uid) return res.status(403).json({ status: 'error', message: 'Forbidden' });
  try {
    const copy = await getCleanedPdfCopy(getDb(), workspaceId, attachmentId, uid);
    const fallback = copy.fileName.replace(/[^\x20-\x7e]|["\\]/g, '_') || 'cleaned.pdf';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(copy.fileName)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(copy.bytes);
  } catch (err) {
    if (err instanceof HttpError) return res.status(err.status).json({ status: 'error', message: err.message });
    return res.status(500).json({ status: 'error', message: 'The cleaned copy could not be downloaded' });
  }
});

attachmentRouter.delete('/:attachmentId', async (req, res) => {
  const { workspaceId, attachmentId } = req.params as Record<string, string>;
  await executeCommand(req, res, {
    definition: documentRemoveCommand,
    workspaceId,
    input: { id: attachmentId },
    legacyRoute: true,
    legacyOperationId: 'ignore',
    formatResponse(outcome) {
      if (!outcome.ok) return commandFailureResponse(outcome, 'The file could not be removed');
      return { status: 200, body: { status: 'success' } };
    },
  });
});
