import express from 'express';
import { accountMergeCommand, accountMergePreviewCommand } from '../commands/workspaceHousekeeping';
import { executeCommand } from '../utils/commandExecutor';
import { legacyAnswer, workspaceInvocation } from '../utils/legacyCommandRoute';
import { getDb } from '../db/firestore';
import { checkAccountChange } from '../../areas/accounting/server/accountChangeGuard';

/**
 * Merging two accounts (CA-33), mounted at /api/v1/workspaces/:workspaceId/chart-accounts
 * (workspaceRoutes.ts, owners and accountants). POST /merge/preview says what would change; POST /merge
 * does it. Both are registered commands now (`account.mergepreview`, `account.merge`), and the answers
 * are the ones the handlers gave.
 */
export const accountMergeRouter = express.Router({ mergeParams: true });

accountMergeRouter.post('/merge/preview', async (req, res) => {
  await executeCommand(req, res, {
    ...workspaceInvocation(req, accountMergePreviewCommand),
    formatResponse: legacyAnswer({ badBody: 'Choose the account to merge and the one to keep', failed: 'The accounts could not be merged' }),
  });
});

accountMergeRouter.post('/merge', async (req, res) => {
  await executeCommand(req, res, {
    ...workspaceInvocation(req, accountMergeCommand),
    formatResponse: legacyAnswer({ badBody: 'Choose the account to merge and the one to keep', failed: 'The accounts could not be merged' }),
  });
});

/** F-17: "what this affects" before an archive or kind change, read through the one shared guard. */
accountMergeRouter.post('/:id/change-impact', async (req, res) => {
  try {
    const db = getDb();
    const workspaceId = String(req.params.workspaceId);
    const id = String(req.params.id);
    const snap = await db.collection('chartAccounts').doc(id).get();
    const account = snap.data() as Record<string, unknown> | undefined;
    if (!snap.exists || account?.workspaceId !== workspaceId) {
      return res.status(404).json({ status: 'error', message: 'This account is not in the selected workspace.' });
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const user = (req as unknown as { user?: { uid?: string } }).user;
    const change = await checkAccountChange(db, undefined, workspaceId, user?.uid || '', { ...account, id } as never, {
      ...(body.archived === true ? { archived: true } : {}),
      ...(typeof body.type === 'string' ? { type: body.type } : {}),
      ...(body.subtype === null || typeof body.subtype === 'string' ? { subtype: body.subtype as string | null } : {}),
    });
    return res.json({ status: 'success', impact: change.impact, ...(change.warning ? { warning: change.warning } : {}), ...(change.refusal ? { refusal: change.refusal } : {}) });
  } catch {
    return res.status(500).json({ status: 'error', message: 'The account change could not be checked.' });
  }
});
