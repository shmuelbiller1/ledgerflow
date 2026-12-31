import { inOneSaving, workspaceIn } from '../../../server/db/oneSaving';
import { booksCurrency } from '../../../lib/bookCurrency';
import type { Firestore, Transaction as DbTransaction } from '../../../server/db/firestore';
import { ledgerCreate } from '../../../server/services/ledgerDoor';
import { takeBackEntry } from '../../../server/services/takeBackEntry';
import { FieldValue } from '../../../server/db/firestore';
import { TransactionValidator } from '../../../kernel/validation/TransactionValidator';
import { depreciationThrough } from '../domain/depreciationEngine';
import { postingLock, lockMessage, workspaceRole, worldValuesOfEntry } from '../../../lib/periodLock';
import { disposalGainLoss, disposalProblem, partialDisposalInput, portionOf, portionProblem, retainedCostAdditions, type DisposalAccounts } from '../domain/assetDisposal';
import { formatMoney as formatCurrency } from '../../../lib/moneyFormat';
import { formatTzDate } from '../../../lib/calendarDate';
import type { AssetTransfer, ChartAccount, FixedAsset, PartialDisposal } from '../../../types';
import { defaultDepreciationAccounts } from './depreciationService';
import { assetLabels, labelledDisposalLines, underOneLabel } from './assetLabels';
import { writeServerAuditLog } from '../../../server/services/auditLogService';

/**
 * Selling or scrapping a fixed asset (X-03): one ledger entry on the disposal date that posts the
 * depreciation still due through that month, takes the asset and its accumulated depreciation off
 * the books, records the money received and the gain or loss (src/lib/assetDisposal.ts). The asset
 * is marked disposed in the same database transaction. Undo voids that entry and puts the asset back
 * as it was, while the date is open. Owners, accountants and bookkeepers; the period lock applies.
 * Part of an asset (X-04, `portionPercent`): that share of the cost and accumulated depreciation
 * leaves, the rest stays active on the smaller cost; undo takes back the latest share while nothing
 * was posted for the asset after it.
 */
export class DisposalError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const WRITERS = ['owner', 'accountant', 'bookkeeper'];
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

interface Actor { workspaceId: string; uid: string; email?: string }
export interface DisposeInput extends Actor {
  assetId: string;
  date: string;
  proceedsCents: number;
  proceedsAccountId?: string;
  gainLossAccountId?: string;
  /** For an asset saved without its balance-sheet account. */
  assetAccountId?: string;
  /** X-04: only this share (more than 0, less than 100 percent) is sold or scrapped. */
  portionPercent?: number;
}

export async function disposeAsset(db: Firestore, input: DisposeInput, outerTx?: DbTransaction) {
  if (!DAY.test(input.date)) throw new DisposalError(400, 'Choose the date it was sold or scrapped');
  const partial = input.portionPercent !== undefined && input.portionPercent !== 100;
  if (partial) {
    const problem = portionProblem(Number(input.portionPercent));
    if (problem) throw new DisposalError(400, problem);
  }
  return inOneSaving(db, outerTx, async t => {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new DisposalError(404, 'Workspace not found');
    if (!WRITERS.includes(workspaceRole(workspace, input.uid))) throw new DisposalError(403, 'Viewers cannot dispose of assets');
    const today = formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');
    if (input.date > today) throw new DisposalError(400, 'The disposal date cannot be in the future');
    const assetRef = db.collection('assets').doc(input.assetId);
    const assetData = (await t.get(assetRef)).data();
    if (!assetData || assetData.workspaceId !== input.workspaceId) throw new DisposalError(404, 'That asset is not in this workspace');
    const asset = { ...assetData, id: input.assetId } as FixedAsset;
    if (asset.status === 'disposed') throw new DisposalError(409, `${asset.name} is already disposed of`);
    if (asset.purchaseDate && input.date < asset.purchaseDate.slice(0, 10)) throw new DisposalError(400, `${asset.name} was bought on ${asset.purchaseDate.slice(0, 10)}; it cannot go before that`);

    const accounts = (await t.get(db.collection('chartAccounts').where('workspaceId', '==', input.workspaceId))).docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
    const byId = new Map(accounts.map(a => [a.id, a]));
    const pick = (id?: string) => (id ? byId.get(id) : undefined);
    const defaults = defaultDepreciationAccounts(accounts);
    const month = input.date.slice(0, 7);
    const posted = asset.accumulatedDepreciationCents || 0;
    const target = Math.max(posted, depreciationThrough(asset, month));
    // X-04: the share leaving; what stays has accumulated what the engine says the smaller asset has by now
    const share = partial ? portionOf(asset, Number(input.portionPercent)) : null;
    // FA-01 + X-04: each capitalized addition is a component of the cost, so the share that stays keeps
    // the same share of every addition — in the depreciation the smaller asset has by now as well as in
    // what is saved for it — otherwise the engine would schedule the full additions on a smaller basis
    const scaledAdditions = retainedCostAdditions(asset.costAdditions, Number(input.portionPercent));
    const remainingDepreciation = share ? Math.min(target, depreciationThrough({ ...asset, purchasePriceCents: share.remainingCostCents, salvageValueCents: share.remainingSalvageCents, costAdditions: scaledAdditions }, month)) : 0;
    const amounts = share
      ? partialDisposalInput(share.costPartCents, target - remainingDepreciation, target - posted, input.proceedsCents)
      : { costCents: asset.purchasePriceCents || 0, postedDepreciationCents: posted, catchUpCents: target - posted, proceedsCents: input.proceedsCents };
    const chosen: Partial<DisposalAccounts> = {
      asset: pick(input.assetAccountId) || pick(asset.assetAccountId),
      accumulated: pick(asset.accumulatedAccountId) || defaults.accumulated,
      expense: pick(asset.expenseAccountId) || defaults.expense,
      gainLoss: pick(input.gainLossAccountId),
      proceeds: pick(input.proceedsAccountId),
    };
    if (input.gainLossAccountId && !chosen.gainLoss) throw new DisposalError(400, 'The gain or loss account is not in this workspace');
    if (input.proceedsAccountId && !chosen.proceeds) throw new DisposalError(400, 'The account the money went to is not in this workspace');
    const problem = disposalProblem(amounts, chosen);
    if (problem) throw new DisposalError(400, problem);
    const labels = await assetLabels(db, t, asset);
    if (!chosen.gainLoss && !underOneLabel(labels)) throw new DisposalError(400, 'Choose the account for the gain or loss: the depreciation of this asset is under other labels than its cost, so each has its own');
    const lines = labelledDisposalLines(amounts, chosen as DisposalAccounts, labels);
    const gainLoss = disposalGainLoss(amounts);
    const currency = booksCurrency(workspace);
    const description = `${input.proceedsCents > 0 ? 'Sale' : 'Disposal'} of ${share ? `${input.portionPercent}% of ` : ''}${asset.name}${gainLoss ? ` (${gainLoss > 0 ? 'gain' : 'loss'} ${formatCurrency(Math.abs(gainLoss), currency)})` : ''}`;
    const before = {
      status: asset.status || 'active', accumulatedDepreciationCents: posted,
      depreciatedThrough: asset.depreciatedThrough || null, assetAccountId: asset.assetAccountId || null,
    };

    let ledgerTx;
    try {
      ledgerTx = await TransactionValidator.validateAndPrepare({
        id: db.collection('transactions').doc().id,
        workspaceId: input.workspaceId,
        uid: input.uid,
        date: input.date,
        description,
        totalAmountCents: amounts.costCents,
        currency,
        exchangeRate: 1,
        status: 'completed',
        type: 'actual',
        metadata: { type: share ? 'asset-partial-disposal' : 'asset-disposal', assetId: asset.id, proceedsCents: input.proceedsCents, gainLossCents: gainLoss, catchUpCents: amounts.catchUpCents, before, ...(share ? { portionPercent: input.portionPercent } : {}) },
        lines: lines.map(l => ({ ...l, description })),
      }, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/Period Locked/i.test(message)) throw new DisposalError(409, message);
      throw err;
    }

    ledgerCreate(t, db.collection('transactions').doc(ledgerTx.id), { ...ledgerTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    if (share) {
      const record: PartialDisposal = {
        date: input.date, percent: Number(input.portionPercent), costCents: share.costPartCents, salvageCents: share.salvagePartCents,
        accumulatedCents: target - remainingDepreciation, proceedsCents: input.proceedsCents, gainLossCents: gainLoss, transactionId: ledgerTx.id, moves: (asset.transfers || []).length,
        before: { purchasePriceCents: asset.purchasePriceCents || 0, salvageValueCents: asset.salvageValueCents || 0, accumulatedDepreciationCents: posted, depreciatedThrough: asset.depreciatedThrough || null, originalCostAdditions: (Array.isArray(asset.costAdditions) ? asset.costAdditions : []) },
      };
      // the retained share of each capitalized addition (above) is saved with the smaller asset
      t.update(assetRef, {
        purchasePriceCents: share.remainingCostCents, salvageValueCents: share.remainingSalvageCents,
        accumulatedDepreciationCents: remainingDepreciation, depreciatedThrough: month,
        ...(scaledAdditions.length > 0 ? { costAdditions: scaledAdditions } : {}),
        partialDisposals: [...(asset.partialDisposals || []), record],
        ...(chosen.asset && !asset.assetAccountId ? { assetAccountId: chosen.asset.id } : {}),
        ...(labels.adopted ? { dimensions: labels.adopted } : {}),
        updatedAt: new Date().toISOString(),
      });
      await writeServerAuditLog({
        workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'ASSET_PARTLY_DISPOSED', entityType: 'assets', entityId: asset.id,
        details: { description: `${description} on ${input.date}; received ${formatCurrency(input.proceedsCents, currency)}; cost left ${formatCurrency(share.remainingCostCents, currency)}`, transactionId: ledgerTx.id, gainLossCents: gainLoss },
      }, { db, tx: t });
      return { transactionId: ledgerTx.id, gainLossCents: gainLoss, catchUpCents: amounts.catchUpCents, partial: true };
    }
    t.update(assetRef, {
      status: 'disposed', disposedOn: input.date, disposalProceedsCents: input.proceedsCents, disposalGainLossCents: gainLoss,
      disposalTransactionId: ledgerTx.id, accumulatedDepreciationCents: target, depreciatedThrough: month,
      ...(chosen.asset && !asset.assetAccountId ? { assetAccountId: chosen.asset.id } : {}),
      ...(labels.adopted ? { dimensions: labels.adopted } : {}),
      updatedAt: new Date().toISOString(),
    });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'ASSET_DISPOSED', entityType: 'assets', entityId: asset.id,
      details: { description: `${description} on ${input.date}; received ${formatCurrency(input.proceedsCents, currency)}`, transactionId: ledgerTx.id, gainLossCents: gainLoss },
    }, { db, tx: t });
    return { transactionId: ledgerTx.id, gainLossCents: gainLoss, catchUpCents: amounts.catchUpCents };
  });
}

/** Undo a disposal: its entry is taken back (takeBackEntry.ts) and the asset is as it was before, while the date is open. */
export async function undoDisposal(db: Firestore, input: Actor & { assetId: string }, outerTx?: DbTransaction) {
  return inOneSaving(db, outerTx, async t => {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new DisposalError(404, 'Workspace not found');
    if (!WRITERS.includes(workspaceRole(workspace, input.uid))) throw new DisposalError(403, 'Viewers cannot change assets');
    const assetRef = db.collection('assets').doc(input.assetId);
    const asset = (await t.get(assetRef)).data();
    if (!asset || asset.workspaceId !== input.workspaceId) throw new DisposalError(404, 'That asset is not in this workspace');
    const shares = (asset.partialDisposals || []) as PartialDisposal[];
    if (asset.status !== 'disposed' && shares.length) {
      // X-04: take back the latest share sold, while nothing was posted for the asset after it
      const last = shares[shares.length - 1];
      if (asset.depreciatedThrough && asset.depreciatedThrough > last.date.slice(0, 7)) {
        throw new DisposalError(409, `Depreciation for ${String(asset.name)} was posted after this sale (through ${String(asset.depreciatedThrough)}); undo that first`);
      }
      // the share would come back to the accounts and labels it left, and the asset is no longer there
      const moves = (asset.transfers || []) as AssetTransfer[];
      if (moves.slice(last.moves ?? 0).some(m => m.transactionId && (last.moves !== undefined || m.date > last.date))) {
        throw new DisposalError(409, `${String(asset.name)} was moved after this sale; undo the move first`);
      }
      const now = new Date().toISOString();
      const shareTx = db.collection('transactions').doc(last.transactionId);
      const shareEntry = (await t.get(shareTx)).data();
      if (shareEntry && shareEntry.workspaceId !== input.workspaceId) {
        throw new DisposalError(403, 'Disposal transaction does not belong to this workspace');
      }
      // The pointer lives on the asset row, so it is data: without this check a tampered (or stale)
      // row voids an unrelated entry of the same workspace — an invoice, a payroll run — and reports
      // the sale as undone. Only the partial-disposal entry this service writes names the asset. An entry
      // that no longer exists (an admin deleted it) voids nothing, so the undo still restores the asset.
      if (shareEntry && (shareEntry.metadata?.assetId !== input.assetId || shareEntry.metadata?.type !== 'asset-partial-disposal')) {
        throw new DisposalError(409, 'The entry for that sale is not this asset\'s; nothing was undone');
      }
      // a run in the same month after the sale (work added to it since) posted on what was left of it
      const caughtUp = shareEntry?.metadata?.catchUpCents;
      if (typeof caughtUp === 'number' && (asset.accumulatedDepreciationCents || 0) !== last.before.accumulatedDepreciationCents + caughtUp - last.accumulatedCents) {
        throw new DisposalError(409, `Depreciation for ${String(asset.name)} was posted after this sale (through ${String(asset.depreciatedThrough)}); undo that first`);
      }
      const shareLock = postingLock(last.date, workspace as never, input.uid, worldValuesOfEntry(shareEntry as never, workspace as never));
      if (shareLock) throw new DisposalError(409, lockMessage(last.date, shareLock));
      const voided = shareEntry ? (await takeBackEntry(db, t, { ...input, workspace, kind: 'partialDisposal', reason: 'Partial disposal undone' }, { ...shareEntry, id: shareTx.id } as never))().voided : true;
      // the additions are whole again too, and what was added to it since the sale stays: it is still in the books
      const { originalCostAdditions, purchasePriceCents, ...restored } = last.before;
      const since = originalCostAdditions ? (Array.isArray(asset.costAdditions) ? asset.costAdditions as Array<{ amountCents: number }> : []).slice(originalCostAdditions.length) : [];
      t.update(assetRef, {
        ...restored, purchasePriceCents: purchasePriceCents + since.reduce((sum, a) => sum + a.amountCents, 0),
        ...(originalCostAdditions ? { costAdditions: [...originalCostAdditions, ...since] } : {}), partialDisposals: shares.slice(0, -1), updatedAt: now,
      });
      await writeServerAuditLog({
        workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'ASSET_PARTIAL_DISPOSAL_UNDONE', entityType: 'assets', entityId: input.assetId,
        details: { description: voided ? `Undid the sale of ${last.percent}% of ${String(asset.name || input.assetId)}; its entry is void` : `Undid the sale of ${last.percent}% of ${String(asset.name || input.assetId)}; an opposite entry was posted, as a finished bank statement has its entry`, transactionId: last.transactionId },
      }, { db, tx: t });
      return { assetId: input.assetId };
    }
    if (asset.status !== 'disposed' || !asset.disposalTransactionId) throw new DisposalError(409, 'This asset was not disposed of here');
    const txRef = db.collection('transactions').doc(String(asset.disposalTransactionId));
    const entry = (await t.get(txRef)).data();
    if (entry && entry.workspaceId !== input.workspaceId) {
      throw new DisposalError(403, 'Disposal transaction does not belong to this workspace');
    }
    // same rule as the partial sale above: the disposal entry is identified by the asset it names, not
    // by a pointer a client can rewrite, so an unrelated entry can never be voided through an asset
    if (entry && (entry.metadata?.assetId !== input.assetId || entry.metadata?.type !== 'asset-disposal')) {
      throw new DisposalError(409, 'The disposal entry is not this asset\'s; nothing was undone');
    }
    const lock = postingLock(String(entry?.date || asset.disposedOn || ''), workspace as never, input.uid, worldValuesOfEntry(entry as never, workspace as never));
    if (lock) throw new DisposalError(409, lockMessage(String(entry?.date || asset.disposedOn), lock));
    const before = (entry?.metadata?.before || {}) as Record<string, unknown>;
    const now = new Date().toISOString();
    const voided = entry ? (await takeBackEntry(db, t, { ...input, workspace, kind: 'disposal', reason: 'Disposal undone' }, { ...entry, id: txRef.id } as never))().voided : true;
    t.update(assetRef, {
      status: before.status || 'active',
      accumulatedDepreciationCents: typeof before.accumulatedDepreciationCents === 'number' ? before.accumulatedDepreciationCents : asset.accumulatedDepreciationCents,
      depreciatedThrough: before.depreciatedThrough ?? null,
      disposedOn: FieldValue.delete(), disposalProceedsCents: FieldValue.delete(), disposalGainLossCents: FieldValue.delete(), disposalTransactionId: FieldValue.delete(),
      updatedAt: now,
    });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'ASSET_DISPOSAL_UNDONE', entityType: 'assets', entityId: input.assetId,
      details: { description: voided ? `Undid the disposal of ${String(asset.name || input.assetId)}; its entry is void` : `Undid the disposal of ${String(asset.name || input.assetId)}; an opposite entry was posted, as a finished bank statement has its entry`, transactionId: asset.disposalTransactionId },
    }, { db, tx: t });
    return { assetId: input.assetId };
  });
}

export const disposeAssetInTransaction = (
  db: Firestore,
  tx: DbTransaction,
  input: Parameters<typeof disposeAsset>[1],
) => disposeAsset(db, input, tx);

export const undoDisposalInTransaction = (
  db: Firestore,
  tx: DbTransaction,
  input: Parameters<typeof undoDisposal>[1],
) => undoDisposal(db, input, tx);

