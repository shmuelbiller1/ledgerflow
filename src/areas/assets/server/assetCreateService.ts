import { inOneSaving, workspaceIn } from '../../../server/db/oneSaving';
import { booksCurrency } from '../../../lib/bookCurrency';
import type { Firestore, Transaction as DbTransaction } from '../../../server/db/firestore';
import { ledgerCreate } from '../../../server/services/ledgerDoor';
import { FieldValue } from '../../../server/db/firestore';
import { TransactionValidator } from '../../../kernel/validation/TransactionValidator';
import { workspaceRole } from '../../../lib/periodLock';
import { formatMoney as formatCurrency } from '../../../lib/moneyFormat';
import { formatTzDate } from '../../../lib/calendarDate';
import type { ChartAccount, FixedAsset } from '../../../types';
import { isCashAccount } from '../../../lib/txFilters';
import { isFixedAssetAccount } from '../domain/assetFromBill';
import { assetLabels, under } from './assetLabels';
import { defaultDepreciationAccounts } from './depreciationService';
import { writeServerAuditLog } from '../../../server/services/auditLogService';

/**
 * Adding a fixed asset (item 10): one save records the asset and posts its purchase in one ledger
 * entry — the asset account goes up by the cost, the bank or owner-contribution account the money
 * came from goes down — then writes the audit row. The new asset is not yet in service, so nothing
 * depreciates until it is placed in service. Adding an asset always creates a new record; it never
 * changes an existing asset.
 */
export class AssetCreateError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const WRITERS = ['owner', 'accountant', 'bookkeeper'];
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const active = (a: ChartAccount) => !a.isArchived && !a.archived && a.isActive !== false;

export interface CreateAssetInput {
  workspaceId: string;
  uid: string;
  email?: string;
  name: string;
  purchaseDate: string;
  assetAccountId: string;
  paymentAccountId: string;
  costCents: number;
  usefulLifeMonths: number;
  salvageValueCents?: number;
  expenseAccountId?: string;
  accumulatedAccountId?: string;
  depreciationMethod?: FixedAsset['depreciationMethod'];
  dimensions?: Record<string, string>;
}

export interface CreateAssetResult {
  assetId: string;
  transactionId: string;
  description: string;
  asset: FixedAsset;
}

export async function createAsset(db: Firestore, input: CreateAssetInput, outerTx?: DbTransaction): Promise<CreateAssetResult> {
  if (!DAY.test(input.purchaseDate)) throw new AssetCreateError(400, 'Choose the date it was bought');
  return inOneSaving(db, outerTx, async t => {
    const workspace = await workspaceIn(db, t, input.workspaceId);
    if (!workspace) throw new AssetCreateError(404, 'Workspace not found');
    if (!WRITERS.includes(workspaceRole(workspace, input.uid))) throw new AssetCreateError(403, 'Viewers cannot change assets');
    const today = formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');
    if (input.purchaseDate > today) throw new AssetCreateError(400, 'The date it was bought cannot be in the future');

    const name = String(input.name || '').trim();
    const cost = Number(input.costCents);
    const salvage = input.salvageValueCents ?? 0;
    const months = Number(input.usefulLifeMonths);
    if (!name || !Number.isSafeInteger(cost) || cost <= 0) throw new AssetCreateError(400, 'Enter the asset name and its cost');
    if (!Number.isSafeInteger(salvage) || salvage < 0 || salvage > cost) throw new AssetCreateError(400, 'The value at the end must be between 0 and the cost');
    if (!Number.isSafeInteger(months) || months < 1 || months > 1200) throw new AssetCreateError(400, 'Useful life must be between 1 and 1200 months');

    const accounts = (await t.get(db.collection('chartAccounts').where('workspaceId', '==', input.workspaceId))).docs
      .map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
    const byId = new Map(accounts.map(a => [a.id, a]));
    const assetAccount = byId.get(input.assetAccountId);
    if (!assetAccount || !active(assetAccount) || !isFixedAssetAccount(assetAccount)) {
      throw new AssetCreateError(400, 'Choose the asset account it sits in from the asset accounts');
    }
    const paymentAccount = byId.get(input.paymentAccountId);
    const ownerContribution = paymentAccount && (
      String(paymentAccount.type).toLowerCase() === 'equity'
      || /owner.*(contribution|capital|equity)|opening balance equity/i.test(paymentAccount.name || '')
    );
    if (!paymentAccount || !active(paymentAccount) || (!isCashAccount(paymentAccount) && !ownerContribution)) {
      throw new AssetCreateError(400, 'Choose where the money came from: a bank or owner contribution');
    }
    if (paymentAccount.id === assetAccount.id) {
      throw new AssetCreateError(400, 'The money cannot come from the asset account itself');
    }

    const defaults = defaultDepreciationAccounts(accounts);
    const expenseAccount = input.expenseAccountId ? byId.get(input.expenseAccountId) : defaults.expense;
    if (input.expenseAccountId && (!expenseAccount || !active(expenseAccount) || !['expense', 'cost_of_goods'].includes(String(expenseAccount.type).toLowerCase()))) {
      throw new AssetCreateError(400, 'Choose the depreciation expense account from the expense accounts');
    }
    const accumulatedAccount = input.accumulatedAccountId ? byId.get(input.accumulatedAccountId) : defaults.accumulated;
    if (input.accumulatedAccountId && (!accumulatedAccount || !active(accumulatedAccount) || String(accumulatedAccount.type).toLowerCase() !== 'asset')) {
      throw new AssetCreateError(400, 'Choose the accumulated depreciation account from the asset accounts');
    }

    const assetId = db.collection('assets').doc().id;
    const assetRef = db.collection('assets').doc(assetId);
    const now = new Date().toISOString();
    const dimensions = input.dimensions && Object.keys(input.dimensions).length ? { ...input.dimensions } : undefined;
    const currency = booksCurrency(workspace);
    const description = `${name} bought (${formatCurrency(cost, currency)} from ${paymentAccount.name} to ${assetAccount.name})`;
    const asset: FixedAsset = {
      id: assetId,
      uid: input.uid,
      workspaceId: input.workspaceId,
      name,
      purchaseDate: input.purchaseDate,
      purchasePriceCents: cost,
      salvageValueCents: salvage,
      usefulLifeYears: months / 12,
      usefulLifeMonths: months,
      depreciationMethod: input.depreciationMethod || 'straight-line',
      accumulatedDepreciationCents: 0,
      // Not yet in service: no depreciation until it is placed in service.
      status: 'in_progress',
      awaitingService: true,
      fundedDirect: true,
      assetAccountId: assetAccount.id,
      ...(expenseAccount ? { expenseAccountId: expenseAccount.id } : {}),
      ...(accumulatedAccount ? { accumulatedAccountId: accumulatedAccount.id } : {}),
      ...(dimensions ? { dimensions } : {}),
      createdAt: now,
      updatedAt: now,
    };

    const labels = await assetLabels(db, t, asset);
    let ledgerTx;
    try {
      ledgerTx = await TransactionValidator.validateAndPrepare({
        id: db.collection('transactions').doc().id,
        workspaceId: input.workspaceId, uid: input.uid, date: input.purchaseDate, description,
        totalAmountCents: cost, currency, exchangeRate: 1, status: 'completed', type: 'journal',
        metadata: { type: 'asset-purchase', assetId },
        lines: under([
          { accountId: assetAccount.id, accountName: assetAccount.name, amountCents: cost, description },
          { accountId: paymentAccount.id, accountName: paymentAccount.name, amountCents: -cost, description },
        ], labels.cost),
      }, { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/Period Locked/i.test(message)) throw new AssetCreateError(409, message);
      throw err;
    }

    ledgerCreate(t, db.collection('transactions').doc(ledgerTx.id), {
      ...ledgerTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    });
    t.create(assetRef, asset);
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email,
      action: 'ASSET_ADDED', entityType: 'assets', entityId: assetId,
      details: {
        description: `${description} on ${input.purchaseDate}`,
        transactionId: ledgerTx.id,
        paymentAccountId: paymentAccount.id,
        costCents: cost,
      },
    }, { db, tx: t });

    return { assetId, transactionId: ledgerTx.id, description, asset };
  });
}
