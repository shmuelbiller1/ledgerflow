import { booksCurrency } from '../../lib/bookCurrency';
import type { Firestore, Transaction as DbTransaction } from '../db/firestore';
import { ledgerCreate, ledgerMark } from './ledgerDoor';
import { FieldValue } from '../db/firestore';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { lockMessage, postingLock, workspaceRole, worldValuesOfEntry } from '../../lib/periodLock';
import { labelKey } from '../../kernel/templates/TransactionTemplates';
import { lineLabels } from '../../services/ledgerPost/creditLabels';
import { resolveDimensionLabel } from '../../lib/dimensionUtils';
import { isStockMovesAccount } from '../../lib/stockMoves';
import { describeTransfer } from '../../lib/assetTransfer';
import { formatTzDate } from '../../lib/calendarDate';
import type { AssetTransfer, ChartAccount, DimensionDefinition, DimensionNode, FixedAsset } from '../../types';
import { defaultDepreciationAccounts } from './depreciationService';
import { assetLabels, movedAssetLines } from './assetLabels';
import { writeServerAuditLog } from './auditLogService';

/**
 * Moving a fixed asset (X-05) to another location, other accounts and/or other labels (branch, project…;
 * src/lib/assetTransfer.ts, assetLabels.ts): a move between accounts or labels posts one balanced entry on
 * the day (cost and the depreciation posted so far), in the same database transaction as the change to the
 * asset. Between labels its value passes through one account, so both branches balance: the one named, else
 * the one the owner chose for moved stock; without either only cost and depreciation move. The move is kept
 * on the asset with what it was before, so the latest can be undone while its date is open and the asset
 * still carries what was moved. Owners, accountants and bookkeepers; the period lock applies to a posted move.
 */
export class TransferError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const WRITERS = ['owner', 'accountant', 'bookkeeper'];
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

interface Actor { workspaceId: string; uid: string; email?: string; assetId: string }
export interface TransferInput extends Actor {
  date: string;
  location?: string;
  assetAccountId?: string;
  accumulatedAccountId?: string;
  /** the labels it is kept under from this day on; {} for none */
  dimensions?: Record<string, string>;
  /** the account its value passes through between two labels */
  betweenAccountId?: string;
  /** the books already keep its cost under the new labels: only the depreciation follows */
  costIsThere?: boolean;
}

export async function transferAsset(db: Firestore, input: TransferInput, outerTx?: DbTransaction) {
  if (!DAY.test(input.date)) throw new TransferError(400, 'Choose the day it moved');
  const run = <R>(work: (t: DbTransaction) => Promise<R>) => outerTx ? work(outerTx) : db.runTransaction(work);
  return run(async t => {
    const workspace = (await t.get(db.collection('workspaces').doc(input.workspaceId))).data();
    if (!workspace) throw new TransferError(404, 'Workspace not found');
    if (!WRITERS.includes(workspaceRole(workspace, input.uid))) throw new TransferError(403, 'Viewers cannot move assets');
    const today = formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');
    if (input.date > today) throw new TransferError(400, 'The day it moved cannot be in the future');
    const assetRef = db.collection('assets').doc(input.assetId);
    const data = (await t.get(assetRef)).data();
    if (!data || data.workspaceId !== input.workspaceId) throw new TransferError(404, 'That asset is not in this workspace');
    const asset = { ...data, id: input.assetId } as FixedAsset & { location?: string };
    if (asset.status === 'disposed') throw new TransferError(409, `${asset.name} was disposed of`);
    if (asset.purchaseDate && input.date < asset.purchaseDate.slice(0, 10)) throw new TransferError(400, `${asset.name} was bought on ${asset.purchaseDate.slice(0, 10)}`);

    const accounts = (await t.get(db.collection('chartAccounts').where('workspaceId', '==', input.workspaceId))).docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
    const byId = new Map(accounts.map(a => [a.id, a]));
    const assetSide = (id: string | undefined, what: string) => {
      if (!id) return undefined;
      const a = byId.get(id);
      if (!a || a.isArchived || String(a.type).toLowerCase() !== 'asset') throw new TransferError(400, `Choose ${what} from the asset accounts`);
      return { id: a.id, name: a.name };
    };
    const ref = (id?: string) => { const a = id ? byId.get(id) : undefined; return a ? { id: a.id, name: a.name } : undefined; };
    const fromAsset = ref(asset.assetAccountId);
    const fromAccumulated = ref(asset.accumulatedAccountId) || (() => { const d = defaultDepreciationAccounts(accounts).accumulated; return d ? { id: d.id, name: d.name } : undefined; })();
    const toAsset = assetSide(input.assetAccountId, 'the account it moves to') || fromAsset;
    const toAccumulated = assetSide(input.accumulatedAccountId, 'the accumulated depreciation account') || fromAccumulated;
    if (toAsset && toAccumulated && toAsset.id === toAccumulated.id) throw new TransferError(400, 'The asset and its accumulated depreciation need different accounts');
    const toLocation = input.location === undefined ? asset.location : input.location.trim().slice(0, 120);
    const labels = await assetLabels(db, t, asset);
    const saved = asset.dimensions ? lineLabels(asset) : labels.adopted;
    const toLabels = input.dimensions ? lineLabels(input) : saved;
    const relabelled = Boolean(input.dimensions) && (labelKey(toLabels) !== labelKey(labels.cost) || labelKey(toLabels) !== labelKey(labels.depreciation));
    const inWords = async () => {
      if (!toLabels) return '';
      const nodes = (await t.get(db.collection('dimensionNodes').where('workspaceId', '==', input.workspaceId))).docs.map(d => ({ ...d.data(), id: d.data().id || d.id }) as DimensionNode);
      return Object.entries(toLabels).map(([axis, value]) => `${((workspace.dimensions || []) as DimensionDefinition[]).find(d => d.id === axis)?.name || axis}: ${resolveDimensionLabel(nodes, axis, value)}`).join(', ');
    };
    const between = input.betweenAccountId ? byId.get(input.betweenAccountId) : accounts.find(a => a.id === workspace.stockMovesAccountId && isStockMovesAccount(a));
    if (input.betweenAccountId && !(between && isStockMovesAccount(between))) throw new TransferError(400, 'Choose the account its value passes through from the balance sheet accounts');
    const change = { fromLocation: asset.location, toLocation, fromAsset, toAsset, fromAccumulated, toAccumulated, ...(relabelled ? { toLabels: await inWords() } : {}) };
    const description = describeTransfer(asset.name, change);
    if (!description) throw new TransferError(400, 'Nothing changes: choose a new location, account or label');

    const amounts = { costCents: asset.purchasePriceCents || 0, accumulatedCents: asset.accumulatedDepreciationCents || 0 };
    // a move of accounts only keeps each part under the labels it has
    const lines = relabelled
      ? movedAssetLines(amounts, { asset: fromAsset, accumulated: fromAccumulated, labels }, { asset: toAsset, accumulated: toAccumulated, labels: toLabels }, { between, costStays: input.costIsThere })
      : [
        ...movedAssetLines({ ...amounts, accumulatedCents: 0 }, { asset: fromAsset, labels }, { asset: toAsset, labels: labels.cost }),
        ...movedAssetLines({ ...amounts, costCents: 0 }, { accumulated: fromAccumulated, labels }, { accumulated: toAccumulated, labels: labels.depreciation }),
      ];
    let transactionId: string | undefined;
    if (lines.length) {
      try {
        const ledgerTx = await TransactionValidator.validateAndPrepare({
          id: db.collection('transactions').doc().id,
          workspaceId: input.workspaceId, uid: input.uid, date: input.date, description,
          totalAmountCents: asset.purchasePriceCents || 0, currency: booksCurrency(workspace), exchangeRate: 1, status: 'completed', type: 'journal',
          metadata: { type: 'asset-transfer', assetId: asset.id },
          lines: lines.map(l => ({ ...l, description })),
        }, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t);
        transactionId = ledgerTx.id;
        ledgerCreate(t, db.collection('transactions').doc(ledgerTx.id), { ...ledgerTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/Period Locked/i.test(message)) throw new TransferError(409, message);
        throw err;
      }
    }
    const record: AssetTransfer = {
      date: input.date, description, ...(transactionId ? { transactionId } : {}),
      ...(transactionId ? { ...amounts, through: asset.depreciatedThrough ?? null } : {}),
      before: { location: asset.location ?? null, assetAccountId: asset.assetAccountId ?? null, accumulatedAccountId: asset.accumulatedAccountId ?? null, dimensions: asset.dimensions ?? null },
    };
    t.update(assetRef, {
      location: toLocation ?? null,
      ...(toAsset ? { assetAccountId: toAsset.id } : {}),
      ...(toAccumulated && (input.accumulatedAccountId || asset.accumulatedAccountId) ? { accumulatedAccountId: toAccumulated.id } : {}),
      ...(relabelled ? { dimensions: toLabels ?? {} } : {}),
      transfers: [...(asset.transfers || []), record],
      updatedAt: new Date().toISOString(),
    });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'ASSET_TRANSFERRED', entityType: 'assets', entityId: asset.id,
      details: { description: `${description} on ${input.date}`, ...(transactionId ? { transactionId } : {}) },
    }, { db, tx: t });
    return { transactionId: transactionId || null, description };
  });
}

/** Undo the latest move: its entry is voided and the asset is where it was, while the date is open. */
export async function undoTransfer(db: Firestore, input: Actor, outerTx?: DbTransaction) {
  const run = <R>(work: (t: DbTransaction) => Promise<R>) => outerTx ? work(outerTx) : db.runTransaction(work);
  return run(async t => {
    const workspace = (await t.get(db.collection('workspaces').doc(input.workspaceId))).data();
    if (!workspace) throw new TransferError(404, 'Workspace not found');
    if (!WRITERS.includes(workspaceRole(workspace, input.uid))) throw new TransferError(403, 'Viewers cannot move assets');
    const assetRef = db.collection('assets').doc(input.assetId);
    const asset = (await t.get(assetRef)).data() as (FixedAsset & { location?: string }) | undefined;
    if (!asset || asset.workspaceId !== input.workspaceId) throw new TransferError(404, 'That asset is not in this workspace');
    if (asset.status === 'disposed') throw new TransferError(409, 'Undo the disposal first');
    const moves = asset.transfers || [];
    const last = moves[moves.length - 1];
    if (!last) throw new TransferError(409, 'This asset was not moved here');
    if (last.transactionId) {
      if (asset.depreciatedThrough && asset.depreciatedThrough > last.date.slice(0, 7)) {
        throw new TransferError(409, `Depreciation for ${String(asset.name)} was posted after this transfer (through ${String(asset.depreciatedThrough)}); undo that first`);
      }
      if (last.costCents !== undefined && (last.costCents !== (asset.purchasePriceCents || 0) || last.accumulatedCents !== (asset.accumulatedDepreciationCents || 0))) {
        throw new TransferError(409, `${String(asset.name)} was depreciated or sold in part after this move, so its entry no longer carries what the asset does; undo that first, or move it back`);
      }
    }
    const entryRef = last.transactionId ? db.collection('transactions').doc(last.transactionId) : null;
    const entry = entryRef ? (await t.get(entryRef)).data() : undefined;
    if (entry && entry.workspaceId !== input.workspaceId) {
      throw new TransferError(403, 'Transfer transaction does not belong to this workspace');
    }
    if (last.transactionId) {
      const lock = postingLock(last.date, workspace as never, input.uid, worldValuesOfEntry(entry as never, workspace as never));
      if (lock) throw new TransferError(409, lockMessage(last.date, lock));
    }
    const now = new Date().toISOString();
    if (entryRef && entry && entry.status !== 'void') ledgerMark(t, entryRef, { status: 'void', voidedReason: 'Move undone', voidedAt: now, updatedAt: now });
    t.update(assetRef, {
      location: last.before.location, assetAccountId: last.before.assetAccountId, accumulatedAccountId: last.before.accumulatedAccountId,
      ...(last.before.dimensions === undefined ? {} : { dimensions: last.before.dimensions ?? FieldValue.delete() }),
      transfers: moves.slice(0, -1), updatedAt: now,
    });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'ASSET_TRANSFER_UNDONE', entityType: 'assets', entityId: input.assetId,
      details: { description: `Undid: ${last.description}`, ...(last.transactionId ? { transactionId: last.transactionId } : {}) },
    }, { db, tx: t });
    return { assetId: input.assetId };
  });
}
