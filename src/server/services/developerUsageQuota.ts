import { HttpError } from '../auth/requestUser';
import type { Firestore, Transaction } from '../db/firestore';
import { getShardedCounterValue } from './shardedCounterService';
import { workspaceBillingBypassed } from './platformGrantService';

/** The developer API's credit and monthly quota gates, also used by its named write operations. */
export async function assertDeveloperUsageQuota(db: Firestore, workspaceId: string, workspace: Record<string, unknown>, tx?: Transaction) {
  // ACC-1 / #1335 A3: free access given by LedgerFlow (legacy flag or an active covering grant) lifts both gates.
  if (await workspaceBillingBypassed(db, workspace, workspaceId, new Date(), tx)) return;
  const baseline = workspace.computeCreditBalance !== undefined ? Number(workspace.computeCreditBalance) : 100000;
  const creditBalance = await getShardedCounterValue(db, workspaceId, 'computeCreditBalance', baseline, tx);
  if (creditBalance <= 0) {
    throw Object.assign(new HttpError('PAYMENT_REQUIRED: This workspace has exhausted its compute credit balance (0 left). Please upgrade your plan or top up in settings.', 402), { code: 'PAYMENT_REQUIRED' });
  }
  const quotaLimitCents = Number(workspace.apiQuotaMonthlyLimitCents ?? 0);
  const quotaUsedCents = Number(workspace.apiQuotaTotalCentsUsed ?? 0);
  if (quotaLimitCents > 0 && quotaUsedCents >= quotaLimitCents) {
    throw Object.assign(new HttpError('QUOTA_EXCEEDED: Workspace monthly spending quota limit exceeded. Please configure custom plan limits with your administrator.', 429), { code: 'QUOTA_EXCEEDED' });
  }
}
