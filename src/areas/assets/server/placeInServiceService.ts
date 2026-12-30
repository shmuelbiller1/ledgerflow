import { inOneSaving, workspaceIn } from '../../../server/db/oneSaving';
import { booksCurrency } from '../../../lib/bookCurrency';
import type { Firestore, Transaction as DbTransaction } from '../../../server/db/firestore';
import { ledgerCreate, ledgerMark } from '../../../server/services/ledgerDoor';
import { FieldValue } from '../../../server/db/firestore';
import { TransactionValidator } from '../../../kernel/validation/TransactionValidator';
import { lockMessage, postingLock, workspaceRole, worldValuesOfEntry } from '../../../lib/periodLock';
import { formatMoney as formatCurrency } from '../../../lib/moneyFormat';
import { formatTzDate } from '../../../lib/calendarDate';
import type { ChartAccount, FixedAsset } from '../../../types';
import { assetLabels, under } from './assetLabels';
import { writeServerAuditLog } from '../../../server/services/auditLogService';

/**
 * Construction in progress (X-09). While an asset is being built its costs sit in a
 * construction-in-progress account and nothing depreciates. Placing it in service posts one entry on
 * that day (DR the asset account it belongs in, CR the construction-in-progress account, with the
 * cost so far), makes it an ordinary asset from that day (depreciation starts the month after, over
 * the life and with the salvage value given then) and keeps where it came from. Undo, while the date
 * is open and before any depreciation was posted, voids the entry and makes it in progress again.
 */
export class InServiceError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const WRITERS = ['owner', 'accountant', 'bookkeeper'];
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

interface Actor { workspaceId: string; uid: string; email?: string; assetId: string }
export interface PlaceInServiceInput extends Actor {
  date: string;
  assetAccountId: string;
  usefulLifeYears?: number;
  salvageValueCents?: number;
}

export async function placeInService(db: Firestore, input: PlaceInServiceInput, outerTx?: DbTransaction) {
  if (!DAY.test(input.date)) throw new InServiceError(400, 'Choose the day it was ready to use');
  return inOneSaving(db, outerTx, async t => {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new InServiceError(404, 'Workspace not found');
    if (!WRITERS.includes(workspaceRole(workspace, input.uid))) throw new InServiceError(403, 'Viewers cannot change assets');
    const today = formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');
    if (input.date > today) throw new InServiceError(400, 'The day it was ready cannot be in the future');
    const assetRef = db.collection('assets').doc(input.assetId);
    const data = (await t.get(assetRef)).data();
    if (!data || data.workspaceId !== input.workspaceId) throw new InServiceError(404, 'That asset is not in this workspace');
    const asset = { ...data, id: input.assetId } as FixedAsset;
    const awaiting = asset.status === 'in_progress' && asset.awaitingService === true;
    if (asset.status !== 'in_progress') throw new InServiceError(409, `${asset.name} is not waiting to be placed in service`);
    if (asset.purchaseDate && input.date < asset.purchaseDate.slice(0, 10)) throw new InServiceError(400, awaiting ? `${asset.name} was bought on ${asset.purchaseDate.slice(0, 10)}` : `Building ${asset.name} started on ${asset.purchaseDate.slice(0, 10)}`);
    const cost = asset.purchasePriceCents || 0;
    if (cost <= 0) throw new InServiceError(400, `Add what ${asset.name} cost first`);
    const salvage = input.salvageValueCents ?? asset.salvageValueCents ?? 0;
    const life = input.usefulLifeYears ?? asset.usefulLifeYears ?? 0;
    if (!Number.isSafeInteger(salvage) || salvage < 0 || salvage > cost) throw new InServiceError(400, 'The value at the end must be between 0 and the cost');
    if (!(Number.isFinite(life) && life >= 0 && life <= 100)) throw new InServiceError(400, 'Useful life must be between 0 and 100 years');

    const accounts = (await t.get(db.collection('chartAccounts').where('workspaceId', '==', input.workspaceId))).docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
    const byId = new Map(accounts.map(a => [a.id, a]));
    if (awaiting) {
      const target = byId.get(input.assetAccountId);
      if (!target || target.isArchived || String(target.type).toLowerCase() !== 'asset') throw new InServiceError(400, 'Choose the asset account it belongs in from the asset accounts');
      const current = asset.assetAccountId ? byId.get(asset.assetAccountId) : undefined;
      if (current && target.id !== current.id) throw new InServiceError(400, `The cost of ${asset.name} is already in ${current.name}; choose the same account`);
      // F-5: a bought asset is already in its asset account, so placing it in service posts no transfer.
      // It becomes active on the day it is ready to use and depreciates from that day (part month).
      t.update(assetRef, {
        status: 'active', assetAccountId: target.id, usefulLifeYears: life, salvageValueCents: salvage,
        accumulatedDepreciationCents: 0, depreciatedThrough: null, awaitingService: FieldValue.delete(),
        placedInService: { date: input.date, startedOn: asset.purchaseDate || input.date, partMonth: true },
        updatedAt: new Date().toISOString(),
      });
      const description = `${asset.name} placed in service on ${input.date}`;
      await writeServerAuditLog({
        workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'ASSET_PLACED_IN_SERVICE', entityType: 'assets', entityId: asset.id,
        details: { description },
      }, { db, tx: t });
      return { assetId: asset.id, description };
    }
    const cip = asset.assetAccountId ? byId.get(asset.assetAccountId) : undefined;
    if (!cip) throw new InServiceError(400, `Record which construction-in-progress account ${asset.name} is in first`);
    const target = byId.get(input.assetAccountId);
    if (!target || target.isArchived || String(target.type).toLowerCase() !== 'asset') throw new InServiceError(400, 'Choose the asset account it belongs in from the asset accounts');
    if (target.id === cip.id) throw new InServiceError(400, 'Choose an account other than the construction-in-progress account');

    const currency = booksCurrency(workspace);
    const labels = await assetLabels(db, t, asset);
    const description = `${asset.name} placed in service (${formatCurrency(cost, currency)} from ${cip.name} to ${target.name})`;
    let ledgerTx;
    try {
      ledgerTx = await TransactionValidator.validateAndPrepare({
        id: db.collection('transactions').doc().id,
        workspaceId: input.workspaceId, uid: input.uid, date: input.date, description,
        totalAmountCents: cost, currency, exchangeRate: 1, status: 'completed', type: 'journal',
        metadata: { type: 'asset-in-service', assetId: asset.id },
        lines: under([
          { accountId: target.id, accountName: target.name, amountCents: cost, description },
          { accountId: cip.id, accountName: cip.name, amountCents: -cost, description },
        ], labels.cost),
      }, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/Period Locked/i.test(message)) throw new InServiceError(409, message);
      throw err;
    }
    ledgerCreate(t, db.collection('transactions').doc(ledgerTx.id), { ...ledgerTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    t.update(assetRef, {
      status: 'active', purchaseDate: input.date, assetAccountId: target.id, usefulLifeYears: life, salvageValueCents: salvage,
      accumulatedDepreciationCents: 0, depreciatedThrough: null,
      placedInService: { date: input.date, transactionId: ledgerTx.id, cipAccountId: cip.id, startedOn: asset.purchaseDate || input.date },
      updatedAt: new Date().toISOString(),
    });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'ASSET_PLACED_IN_SERVICE', entityType: 'assets', entityId: asset.id,
      details: { description: `${description} on ${input.date}`, transactionId: ledgerTx.id },
    }, { db, tx: t });
    return { transactionId: ledgerTx.id, description };
  });
}

export async function undoPlaceInService(db: Firestore, input: Actor, outerTx?: DbTransaction) {
  return inOneSaving(db, outerTx, async t => {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new InServiceError(404, 'Workspace not found');
    if (!WRITERS.includes(workspaceRole(workspace, input.uid))) throw new InServiceError(403, 'Viewers cannot change assets');
    const assetRef = db.collection('assets').doc(input.assetId);
    const asset = (await t.get(assetRef)).data() as FixedAsset | undefined;
    if (!asset || asset.workspaceId !== input.workspaceId) throw new InServiceError(404, 'That asset is not in this workspace');
    const placed = asset.placedInService;
    if (!placed || asset.status !== 'active') throw new InServiceError(409, 'This asset was not placed in service here');
    if ((asset.accumulatedDepreciationCents || 0) > 0 || asset.depreciatedThrough || (asset.partialDisposals || []).length || (asset.transfers || []).some(m => m.date >= placed.date)) {
      throw new InServiceError(409, `${asset.name} has been depreciated, sold in part or moved since; undo those first`);
    }
    const entryRef = placed.transactionId ? db.collection('transactions').doc(placed.transactionId) : null;
    const entry = entryRef ? (await t.get(entryRef)).data() : undefined;
    if (entry && entry.workspaceId !== input.workspaceId) {
      throw new InServiceError(403, 'Placed-in-service transaction does not belong to this workspace');
    }
    const lock = entry ? postingLock(placed.date, workspace as never, input.uid, worldValuesOfEntry(entry as never, workspace as never)) : null;
    if (lock) throw new InServiceError(409, lockMessage(placed.date, lock));
    const now = new Date().toISOString();
    if (entryRef && entry && entry.status !== 'void') ledgerMark(t, entryRef, { status: 'void', voidedReason: 'Placing in service undone', voidedAt: now, updatedAt: now });
    const waiting = placed.partMonth === true;
    t.update(assetRef, {
      status: 'in_progress',
      ...(waiting ? { awaitingService: true } : { purchaseDate: placed.startedOn, assetAccountId: placed.cipAccountId }),
      placedInService: FieldValue.delete(), updatedAt: now,
    });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'ASSET_IN_SERVICE_UNDONE', entityType: 'assets', entityId: input.assetId,
      details: { description: waiting ? `${String(asset.name)} is not yet in service again` : `${String(asset.name)} is being built again; the entry placing it in service is void`, ...(placed.transactionId ? { transactionId: placed.transactionId } : {}) },
    }, { db, tx: t });
    return { assetId: input.assetId };
  });
}
