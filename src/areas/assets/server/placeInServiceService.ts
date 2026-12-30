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
    const direct = asset.awaitingService === true;
    if (asset.status !== 'in_progress') {
      if (asset.status === 'active') throw new InServiceError(409, `${asset.name} is already in service`);
      throw new InServiceError(409, `${asset.name} was disposed of`);
    }
    if (asset.purchaseDate && input.date < asset.purchaseDate.slice(0, 10)) {
      throw new InServiceError(400, direct
        ? `${asset.name} was bought on ${asset.purchaseDate.slice(0, 10)}; it cannot go before that`
        : `Building ${asset.name} started on ${asset.purchaseDate.slice(0, 10)}`);
    }
    const cost = asset.purchasePriceCents || 0;
    if (cost <= 0) throw new InServiceError(400, `Add what ${asset.name} cost first`);
    const salvage = input.salvageValueCents ?? asset.salvageValueCents ?? 0;
    const life = direct && asset.usefulLifeMonths ? asset.usefulLifeMonths : (input.usefulLifeYears ?? asset.usefulLifeYears);
    if (!Number.isSafeInteger(salvage) || salvage < 0 || salvage > cost) throw new InServiceError(400, 'The value at the end must be between 0 and the cost');
    if ((!direct || !asset.usefulLifeMonths) && !(life > 0 && life <= 100)) throw new InServiceError(400, 'Useful life must be between 0 and 100 years');

    const accounts = (await t.get(db.collection('chartAccounts').where('workspaceId', '==', input.workspaceId))).docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
    const byId = new Map(accounts.map(a => [a.id, a]));
    const cip = asset.assetAccountId ? byId.get(asset.assetAccountId) : undefined;
    let target: ChartAccount;
    if (direct) {
      const chosen = (input.assetAccountId ? byId.get(input.assetAccountId) : cip);
      if (!chosen || chosen.isArchived || String(chosen.type).toLowerCase() !== 'asset') throw new InServiceError(400, 'Choose the asset account it belongs in from the asset accounts');
      if (!cip || cip.isArchived || String(cip.type).toLowerCase() !== 'asset') throw new InServiceError(400, 'Choose the asset account it belongs in from the asset accounts');
      target = chosen;
    } else {
      if (!cip) throw new InServiceError(400, `Record which construction-in-progress account ${asset.name} is in first`);
      const chosen = byId.get(input.assetAccountId);
      if (!chosen || chosen.isArchived || String(chosen.type).toLowerCase() !== 'asset') throw new InServiceError(400, 'Choose the asset account it belongs in from the asset accounts');
      if (chosen.id === cip.id) throw new InServiceError(400, 'Choose an account other than the construction-in-progress account');
      target = chosen;
    }

    const currency = booksCurrency(workspace);
    const labels = await assetLabels(db, t, asset);
    const description = direct
      ? (target.id === (cip as ChartAccount).id
        ? `${asset.name} placed in service (${formatCurrency(cost, currency)})`
        : `${asset.name} placed in service (${formatCurrency(cost, currency)} from ${(cip as ChartAccount).name} to ${target.name})`)
      : `${asset.name} placed in service (${formatCurrency(cost, currency)} from ${(cip as ChartAccount).name} to ${target.name})`;
    let ledgerTx: Awaited<ReturnType<typeof TransactionValidator.validateAndPrepare>> | undefined;
    if (direct && target.id === (cip as ChartAccount).id) {
      const lock = postingLock(input.date, workspace as never, input.uid, []);
      if (lock) throw new InServiceError(409, lockMessage(input.date, lock));
    } else {
      try {
        ledgerTx = await TransactionValidator.validateAndPrepare({
          id: db.collection('transactions').doc().id,
          workspaceId: input.workspaceId, uid: input.uid, date: input.date, description,
          totalAmountCents: cost, currency, exchangeRate: 1, status: 'completed', type: 'journal',
          metadata: { type: 'asset-in-service', assetId: asset.id },
          lines: under([
            { accountId: target.id, accountName: target.name, amountCents: cost, description },
            { accountId: (cip as ChartAccount).id, accountName: (cip as ChartAccount).name, amountCents: -cost, description },
          ], labels.cost),
        }, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/Period Locked/i.test(message)) throw new InServiceError(409, message);
        throw err;
      }
      ledgerCreate(t, db.collection('transactions').doc(ledgerTx.id), { ...ledgerTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    }
    const now = new Date().toISOString();
    t.update(assetRef, direct ? {
      status: 'active', purchaseDate: input.date, assetAccountId: target.id,
      usefulLifeYears: asset.usefulLifeMonths ? asset.usefulLifeMonths / 12 : life,
      ...(asset.usefulLifeMonths ? { usefulLifeMonths: asset.usefulLifeMonths } : {}),
      salvageValueCents: salvage, accumulatedDepreciationCents: 0, depreciatedThrough: null,
      awaitingService: FieldValue.delete(),
      placedInService: { date: input.date, transactionId: ledgerTx?.id ?? '', cipAccountId: (cip as ChartAccount).id, startedOn: asset.purchaseDate || input.date },
      updatedAt: now,
    } : {
      status: 'active', purchaseDate: input.date, assetAccountId: target.id, usefulLifeYears: life, salvageValueCents: salvage,
      accumulatedDepreciationCents: 0, depreciatedThrough: null,
      placedInService: { date: input.date, transactionId: ledgerTx?.id ?? '', cipAccountId: (cip as ChartAccount).id, startedOn: asset.purchaseDate || input.date },
      updatedAt: now,
    });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'ASSET_PLACED_IN_SERVICE', entityType: 'assets', entityId: asset.id,
      details: { description: `${description} on ${input.date}`, ...(ledgerTx ? { transactionId: ledgerTx.id } : {}) },
    }, { db, tx: t });
    return { transactionId: ledgerTx?.id ?? '', description };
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
    const entryRef = db.collection('transactions').doc(placed.transactionId);
    const entry = (await t.get(entryRef)).data();
    if (entry && entry.workspaceId !== input.workspaceId) {
      throw new InServiceError(403, 'Placed-in-service transaction does not belong to this workspace');
    }
    const lock = postingLock(placed.date, workspace as never, input.uid, worldValuesOfEntry(entry as never, workspace as never));
    if (lock) throw new InServiceError(409, lockMessage(placed.date, lock));
    const now = new Date().toISOString();
    if (entry && entry.status !== 'void') ledgerMark(t, entryRef, { status: 'void', voidedReason: 'Placing in service undone', voidedAt: now, updatedAt: now });
    t.update(assetRef, asset.fundedDirect
      ? { status: 'in_progress', purchaseDate: placed.startedOn, assetAccountId: placed.cipAccountId, awaitingService: true, placedInService: FieldValue.delete(), updatedAt: now }
      : { status: 'in_progress', purchaseDate: placed.startedOn, assetAccountId: placed.cipAccountId, placedInService: FieldValue.delete(), updatedAt: now });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'ASSET_IN_SERVICE_UNDONE', entityType: 'assets', entityId: input.assetId,
      details: { description: `${String(asset.name)} is being built again; the entry placing it in service is void`, transactionId: placed.transactionId },
    }, { db, tx: t });
    return { assetId: input.assetId };
  });
}
