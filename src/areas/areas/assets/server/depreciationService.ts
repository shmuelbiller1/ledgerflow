import { formatMoney } from '../../../lib/moneyFormat';
import { workspaceIn } from '../../../server/db/oneSaving';
import { booksCurrency } from '../../../lib/bookCurrency';
import type { DocumentReference, Firestore, Transaction } from '../../../server/db/firestore';
import { ledgerCreate } from '../../../server/services/ledgerDoor';
import { FieldValue } from '../../../server/db/firestore';
import { TransactionValidator } from '../../../kernel/validation/TransactionValidator';
import { depreciationThrough } from '../domain/depreciationEngine';
import { monthEnd, workspaceRole } from '../../../lib/periodLock';
import { formatTzDate } from '../../../lib/calendarDate';
import type { ChartAccount, FixedAsset } from '../../../types';
import { labelKey } from '../../../kernel/templates/TransactionTemplates';
import { assetLabels, type AssetLabels } from './assetLabels';
import { writeServerAuditLog } from '../../../server/services/auditLogService';
import { budgetWarningsFor, enforceBudgetControl } from '../../../server/services/budgetGuard';

/**
 * Month-end depreciation run (R-06): one ledger entry for all active fixed assets, dated the last
 * day of the month (DR each asset's depreciation expense account, CR its accumulated depreciation
 * account, under the asset's own labels). Per asset it posts what src/lib/depreciationEngine.ts says should be depreciated
 * through the month minus what was posted before, so a second run posts nothing and a missed
 * month is caught up. The entry and the asset updates are one database transaction; the period
 * lock and the accounts are checked by TransactionValidator.
 */

export class DepreciationError extends Error {
  readonly code: string;

  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'DepreciationError';
    this.code = status === 400 ? 'INVALID_INPUT'
      : status === 403 ? 'ROLE_REQUIRED'
        : status === 404 ? 'WORKSPACE_NOT_FOUND'
          : status === 409 ? 'PERIOD_LOCKED'
            : 'DEPRECIATION_FAILED';
  }
}

const WRITER_ROLES = ['owner', 'accountant', 'bookkeeper'];
const active = (a: ChartAccount) => !a.isArchived && !a.archived && a.isActive !== false;

/** Default accounts when an asset has none chosen: "Depreciation Expense" and "Accumulated Depreciation". */
export function defaultDepreciationAccounts(accounts: ChartAccount[]) {
  const usable = accounts.filter(active);
  return {
    expense: usable.find(a => /depreciation/i.test(a.name) && !/accumulated/i.test(a.name) && ['expense', 'cost_of_goods'].includes(String(a.type).toLowerCase())),
    accumulated: usable.find(a => /accumulated depreciation/i.test(a.name) && String(a.type).toLowerCase() === 'asset'),
  };
}

export async function runDepreciation(db: Firestore, input: { workspaceId: string; uid: string; email?: string; month: string }, tx?: Transaction) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) throw new DepreciationError(400, 'Month must be YYYY-MM');
  const date = monthEnd(input.month);

  const run = async (t: Transaction) => {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new DepreciationError(404, 'Workspace not found');
    if (!WRITER_ROLES.includes(workspaceRole(workspace, input.uid))) throw new DepreciationError(403, 'Viewers cannot post depreciation');
    const today = formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');
    if (date > today) throw new DepreciationError(400, `${input.month} hasn't ended yet`);

    const assetDocs = (await t.get(db.collection('assets').where('workspaceId', '==', input.workspaceId))).docs;
    const accounts = (await t.get(db.collection('chartAccounts').where('workspaceId', '==', input.workspaceId))).docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
    const byId = new Map(accounts.map(a => [a.id, a]));
    const defaults = defaultDepreciationAccounts(accounts);

    const due: Array<{ ref: DocumentReference; asset: FixedAsset; amount: number; target: number; expense: ChartAccount; accumulated: ChartAccount; labels: AssetLabels }> = [];
    const missing: string[] = [];
    for (const d of assetDocs) {
      const asset = { ...d.data(), id: d.id } as FixedAsset;
      if (asset.status === 'disposed') continue;
      const target = depreciationThrough(asset, input.month);
      const amount = target - (asset.accumulatedDepreciationCents || 0);
      if (amount <= 0) continue;
      const expenseCandidate = asset.expenseAccountId ? byId.get(asset.expenseAccountId) : undefined;
      const accumulatedCandidate = asset.accumulatedAccountId ? byId.get(asset.accumulatedAccountId) : undefined;
      const validExpense = expenseCandidate && active(expenseCandidate) && ['expense', 'cost_of_goods'].includes(String(expenseCandidate.type).toLowerCase()) ? expenseCandidate : undefined;
      const validAccumulated = accumulatedCandidate && active(accumulatedCandidate) && String(accumulatedCandidate.type).toLowerCase() === 'asset' ? accumulatedCandidate : undefined;
      if (asset.expenseAccountId && !validExpense) {
        throw new DepreciationError(400, `The depreciation expense account on ${asset.name} is archived or not an expense account`);
      }
      if (asset.accumulatedAccountId && !validAccumulated) {
        throw new DepreciationError(400, `The accumulated depreciation account on ${asset.name} is archived or not an asset account`);
      }
      const expense = validExpense || defaults.expense;
      const accumulated = validAccumulated || defaults.accumulated;
      if (!expense || !accumulated) {
        missing.push(asset.name);
        continue;
      }
      due.push({ ref: d.ref, asset, amount, target, expense, accumulated, labels: await assetLabels(db, t, asset) });
    }
    if (missing.length) {
      throw new DepreciationError(400, `Choose the depreciation accounts for ${missing.join(', ')} (or add a "Depreciation Expense" expense account and an "Accumulated Depreciation" asset account)`);
    }
    if (due.length === 0) return { month: input.month, transactionId: null, totalCents: 0, assets: 0 };

    // One line per account and set of labels: expenses debited, accumulated depreciation credited.
    const totals = new Map<string, { account: ChartAccount; cents: number; labels: AssetLabels['depreciation'] }>();
    const add = (account: ChartAccount, cents: number, labels: AssetLabels['depreciation']) => {
      const key = `${account.id}|${labelKey(labels)}`;
      const row = totals.get(key) || { account, cents: 0, labels };
      row.cents += cents;
      totals.set(key, row);
    };
    for (const d of due) {
      add(d.expense, d.amount, d.labels.depreciation);
      add(d.accumulated, -d.amount, d.labels.depreciation);
    }
    const totalCents = due.reduce((sum, d) => sum + d.amount, 0);
    const currency = booksCurrency(workspace);
    const description = `Depreciation for ${input.month} (${due.length} asset${due.length === 1 ? '' : 's'})`;

    let ledgerTx;
    try {
      ledgerTx = await TransactionValidator.validateAndPrepare({
        id: db.collection('transactions').doc().id,
        workspaceId: input.workspaceId,
        uid: input.uid,
        date,
        description,
        totalAmountCents: totalCents,
        currency,
        exchangeRate: 1,
        status: 'completed',
        type: 'actual',
        metadata: { type: 'depreciation-run', month: input.month, assets: due.map(d => ({ assetId: d.asset.id, amountCents: d.amount })) },
        lines: [...totals.values()].filter(r => r.cents !== 0).map(r => ({ accountId: r.account.id, accountName: r.account.name, amountCents: r.cents, description, ...(r.labels ? { dimensions: { ...r.labels } } : {}) })),
      }, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/Period Locked/i.test(message)) throw new DepreciationError(409, message);
      throw err;
    }

    // The current asset balances, journal and budget exposure share this serializable transaction.
    enforceBudgetControl(workspace, await budgetWarningsFor(db, input.workspaceId, workspace, [ledgerTx], t));
    ledgerCreate(t, db.collection('transactions').doc(ledgerTx.id), { ...ledgerTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    const now = new Date().toISOString();
    for (const d of due) {
      t.update(d.ref, { accumulatedDepreciationCents: d.target, depreciatedThrough: input.month, lastDepreciationTransactionId: ledgerTx.id, ...(d.labels.adopted ? { dimensions: d.labels.adopted } : {}), updatedAt: now });
    }
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'DEPRECIATION_RUN',
      entityType: 'transaction', entityId: ledgerTx.id,
      details: { description: `${description}: ${formatMoney(totalCents, currency)}`, month: input.month, totalCents, assets: due.length },
    }, { db, tx: t });
    return { month: input.month, transactionId: ledgerTx.id, totalCents, assets: due.length, currency };
  };
  return tx ? run(tx) : db.runTransaction(run);
}
