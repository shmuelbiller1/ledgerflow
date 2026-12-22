import type { PayoutTransfer } from './payoutTransferService';
import { rateUsedFor, rateUsedId, type RateUsed } from '../../lib/rateUsed';
import { BILL_PAID_BEFORE_APPROVAL, billAwaitsApproval } from './billApprovalGuard';
import { minorUnitRate } from '../../lib/currencyMinorUnits';
import { createHash } from 'node:crypto';
import { ledgerWrite } from './ledgerDoor';
import { deriveScopedOperationKey } from '../utils/idempotency';
import { isWithholdingAccount } from '../../lib/tax/withholding';
import { calculateAmountDue, settledStatus } from '../../lib/documentMath';
import { writeServerAuditLog } from './auditLogService';
import { resolveAccountRole } from '../../lib/accountUtils';
import type { ChartAccount } from '../../types';
import { assertPostingOpen, workspaceRole, worldValuesOfEntry, worldValuesOfPayload } from '../../lib/periodLock';
import { isIsoDate } from '../../lib/warehouseRecordUtils';

const PAYMENT_WRITERS = ['owner', 'accountant', 'bookkeeper'];
const SYSTEM_ACTOR = 'system';
import { formatMoney as formatCurrency } from '../../lib/moneyFormat';
import { allocateInTransaction } from './numberingService';
import { advanceAccount } from '../../lib/advancePayments';
import type { DocumentData, Firestore, Transaction } from '../db/firestore';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import { allocationLedgerReady, assertApplicationDate, recordAllocation, splitAllocations, type AllocationSide } from './allocationLedger';
import {
  buildOffsetLines,
  buildRetainageAccounts,
  computeRetainageSplit,
  assertPaymentAllocation,
  documentLabelWeights,
  payeeLabels,
  documentClearing,
  paymentFxAccount,
  PaymentApplyError,
} from './paymentOffsetLines';

function bookCurrency(workspace: { currency?: unknown } | undefined): string {
  const code = bookCurrencyFrom(workspace);
  if (!code) throw new PaymentApplyError(409, BOOK_CURRENCY_MISSING);
  return code;
}

export { documentLabelWeights, PaymentApplyError } from './paymentOffsetLines';
export { applyUnappliedPayment } from './paymentApplyService';

export interface CreatePaymentPayload {
  workspaceId: string;
  uid: string;
  paymentDate: string;
  amountCents: number;
  paymentMethod?: string;
  paymentType?: { id: string; name: string };
  referenceNumber?: string;
  memo?: string;
  customerId?: string;
  vendorId?: string;
  entityName?: string;
  cashAccountId: string;
  offsetAccountId?: string;
  paymentExchangeRate?: number;
  paymentRateSource?: 'typed' | 'last-used' | 'live' | 'books-on-date';
  estimateId?: string;
  withheldCents?: number;
  withholdingRatePercent?: number;
  withholdingCertificate?: string;
  allocations: Array<{
    documentId: string;
    documentType: 'invoice' | 'bill';
    amountCents: number;
  }>;
}

const PAYMENT_METHODS = new Set(['cash', 'check', 'bank_transfer', 'card', 'other']);

interface PaymentAuthorization {
  platformAdmin?: boolean;
  writeAudit?: boolean;
  payoutTransferMetadataVersion?: 1;
  payoutTransfer?: PayoutTransfer;
}

export async function createPaymentAtomic(rawDb: unknown, payload: CreatePaymentPayload, authorization?: PaymentAuthorization) {
  const db = rawDb as Firestore;
  return db.runTransaction((tx) => createPaymentInTransaction(db, tx, payload, authorization));
}

export async function committedPaymentReplay(db: Firestore, workspaceId: string, operationId: string, uid: string, fingerprint: unknown): Promise<Record<string, unknown> | null> {
  const key = deriveScopedOperationKey(workspaceId, 'PAYMENT_CREATE', operationId);
  const snap = await db.collection('idempotencyKeys').doc(key).get();
  if (!snap.exists) return null;
  const old = snap.data() || {};
  if (old.actor !== uid || old.payloadHash !== paymentRequestHash(fingerprint)) {
    throw Object.assign(new Error('Idempotency key reused for different payment details or actor'), { status: 409 });
  }
  if (old.status !== 'success' || !old.result) return null;
  return { ...(old.result as Record<string, unknown>), replayed: true };
}

export function paymentRequestHash(request: unknown): string {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex');
}

export async function createPaymentIdempotent(db: Firestore, payload: CreatePaymentPayload, operationId: string, fingerprint?: unknown, authorization?: PaymentAuthorization) {
  const key = deriveScopedOperationKey(payload.workspaceId, 'PAYMENT_CREATE', operationId);
  const payloadHash = paymentRequestHash(fingerprint ?? payload);
  return db.runTransaction(async (tx: Transaction) => {
    const keyRef = db.collection('idempotencyKeys').doc(key);
    const previous = await tx.get(keyRef);
    if (previous.exists) {
      const old = previous.data() || {};
      if (old.actor !== payload.uid || old.payloadHash !== payloadHash) {
        throw Object.assign(new Error('Idempotency key reused for different payment details or actor'), { status: 409 });
      }
      if (old.status === 'success' && old.result) return { ...old.result, replayed: true };
      throw Object.assign(new Error('Payment operation is already in progress'), { status: 409 });
    }
    const result = await createPaymentInTransaction(db, tx, payload, authorization);
    const now = new Date();
    tx.set(keyRef, {
      id: key, workspaceId: payload.workspaceId, actor: payload.uid,
      operationType: 'PAYMENT_CREATE', status: 'success', payloadHash,
      result, createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 30 * 86400000).toISOString(),
    });
    return { ...result, replayed: false };
  });
}

export async function createPaymentInTransaction(rawDb: unknown, rawTx: unknown, payload: CreatePaymentPayload, authorization?: PaymentAuthorization) {
  const db = rawDb as Firestore;
  const tx = rawTx as Transaction;
  const {
    workspaceId,
    uid,
    paymentDate,
    amountCents,
    paymentMethod = 'cash',
    referenceNumber = '',
    memo = '',
    customerId,
    vendorId,
    entityName,
    cashAccountId,
    offsetAccountId,
    estimateId,
    paymentType,
    allocations = []
  } = payload;

  {
    const wsRef = db.collection('workspaces').doc(workspaceId);
    const wsSnap = await tx.get(wsRef);
    if (!wsSnap.exists) throw new Error('NOT_FOUND');
    const wsData = wsSnap.data() || {};

    if (!isIsoDate(String(paymentDate ?? ''))) throw Object.assign(new Error('The payment date must be a real date (YYYY-MM-DD)'), { status: 400 });
    if (authorization?.platformAdmin !== true && uid !== SYSTEM_ACTOR && !PAYMENT_WRITERS.includes(workspaceRole(wsData, uid))) {
      throw Object.assign(new Error('Forbidden: requires owner, accountant, or bookkeeper role'), { status: 403, code: 'FORBIDDEN' });
    }
    assertPostingOpen(paymentDate, wsData, uid, worldValuesOfPayload(payload, wsData));

    const cashAccRef = db.collection('chartAccounts').doc(cashAccountId);
    const cashAccSnap = await tx.get(cashAccRef);
    if (!cashAccSnap.exists) {
      throw new Error(`Invalid cash account ID: ${cashAccountId}`);
    }
    const cashAccData = cashAccSnap.data() || {};
    if (cashAccData.workspaceId !== workspaceId) {
      throw new Error(`Invalid cash account ID: ${cashAccountId}`);
    }

    let resolvedOffsetAccountId = offsetAccountId;
    if (resolvedOffsetAccountId) {
      const offsetAccRef = db.collection('chartAccounts').doc(resolvedOffsetAccountId);
      const offsetAccSnap = await tx.get(offsetAccRef);
      if (!offsetAccSnap.exists) {
        throw new Error(`Invalid offset account ID: ${resolvedOffsetAccountId}`);
      }
      const offsetAccData = offsetAccSnap.data() || {};
      if (offsetAccData.workspaceId !== workspaceId) {
        throw new Error(`Invalid offset account ID: ${resolvedOffsetAccountId}`);
      }
    }

    if (estimateId) {
      const estimate = (await tx.get(db.collection('estimates').doc(estimateId))).data();
      if (!estimate || estimate.workspaceId !== workspaceId) throw new Error('Estimate not found');
      if (!customerId || estimate.customerId !== customerId) throw new Error('The deposit must come from the estimate\'s customer');
      if (['declined', 'converted', 'expired'].includes(String(estimate.status))) throw new Error(`The estimate is ${estimate.status}; a deposit is taken before it becomes an invoice`);
      if (allocations.length) throw new Error('A deposit is not applied to invoices when it is received');
    }

    const allocationKeys = allocations.map(a => `${a.documentType}:${a.documentId}`);
    if (new Set(allocationKeys).size !== allocationKeys.length) {
      throw new Error('Each invoice or bill may appear only once in a payment');
    }

    const docUpdates: Array<{ ref: unknown; updates: Record<string, unknown> }> = [];
    let totalAllocatedCents = 0;
    const baseCurrency = bookCurrency(wsData);
    let paymentCurrency: string | null = null;
    let paymentRate = 1;
    let documentRate: { recorded?: Partial<RateUsed>; date: string } | undefined;
    const labelWeights: Array<{ cents: number; dimensions?: Record<string, string> }> = [];
    const allocDocs: Array<{ partyId: string | null; dueCents: number }> = [];
    const ledgerReady = allocations.length > 0 && await allocationLedgerReady(db, tx);
    const clearedByAlloc: number[] = [];
    let seenDocumentType: 'invoice' | 'bill' | undefined;
    const retainageSplits: { tradePartDoc: number; retainagePartDoc: number; documentType: 'invoice' | 'bill' }[] = [];

    for (const alloc of allocations) {
      totalAllocatedCents += alloc.amountCents;
      const collName = alloc.documentType === 'invoice' ? 'invoices' : 'bills';
      const docRef = db.collection(collName).doc(alloc.documentId);
      const docSnap = await tx.get(docRef);

      if (!docSnap.exists) {
        throw new Error(`Document ${alloc.documentId} not found`);
      }

      const docData = docSnap.data() || {};
      if (docData.workspaceId !== workspaceId) {
        throw new Error(`Document ${alloc.documentId} not found`);
      }

      if (docData.status === 'void' || docData.status === 'draft' || docData.status === 'cancelled' || docData.status === 'rejected') throw new Error(`Cannot record a payment against a ${docData.status} document`);
      if (!seenDocumentType) seenDocumentType = alloc.documentType;
      assertPaymentAllocation({ seenDocumentType, customerId, vendorId, documentType: alloc.documentType, docCustomerId: docData.customerId as string, docVendorId: docData.vendorId as string });
      if (alloc.documentType === 'bill' && billAwaitsApproval(docData, wsData)) {
        throw new Error(BILL_PAID_BEFORE_APPROVAL);
      }
      const docCurrency = String(docData.currency || baseCurrency);
      const docRate = typeof docData.exchangeRate === 'number' && docData.exchangeRate > 0 ? docData.exchangeRate : 1;
      if (paymentCurrency !== null && (docCurrency !== paymentCurrency || docRate !== paymentRate)) {
        throw new Error('One payment can only pay documents in the same currency (and exchange rate); record separate payments');
      }
      paymentCurrency = docCurrency;
      paymentRate = docCurrency === baseCurrency ? 1 : docRate;
      if (!documentRate) documentRate = { recorded: (docData.metadata as { rateUsed?: Partial<RateUsed> } | undefined)?.rateUsed, date: String(docData.date || docData.issueDate || paymentDate) };

      const currentPaid = docData.amountPaidCents || 0;
      const remainingBalance = calculateAmountDue(docData);
      assertApplicationDate(paymentDate, undefined, docData.date || docData.issueDate, docData.number || alloc.documentId);
      allocDocs.push({ partyId: (alloc.documentType === 'invoice' ? docData.customerId : docData.vendorId) || null, dueCents: remainingBalance });

      if (alloc.amountCents > remainingBalance) {
        throw new Error(`Overpayment not allowed: allocation of ${alloc.amountCents} cents exceeds remaining balance of ${remainingBalance} cents for document ${alloc.documentId}`);
      }

      const newPaid = currentPaid + alloc.amountCents;
      clearedByAlloc.push(await documentClearing(db, tx, workspaceId, docData, alloc, docCurrency, baseCurrency, paymentRate, ledgerReady));
      const split = computeRetainageSplit(docData, alloc.amountCents, alloc.documentType);
      retainageSplits.push({ ...split, documentType: alloc.documentType });

      const newStatus = newPaid > 0 ? settledStatus(docData, newPaid) : docData.status;

      docUpdates.push({
        ref: docRef,
        updates: {
          amountPaidCents: newPaid,
          settledByRecordsCents: (docData.settledByRecordsCents || 0) + alloc.amountCents,
          status: newStatus,
          updatedAt: new Date().toISOString()
        }
      });

      labelWeights.push(...documentLabelWeights(docData, alloc.documentType, alloc.amountCents));

      if (!resolvedOffsetAccountId) {
        resolvedOffsetAccountId = alloc.documentType === 'invoice'
          ? docData.arAccountId || wsData.defaultAccountMappings?.ar
          : docData.apAccountId || wsData.defaultAccountMappings?.ap;
      }
    }

    let chartCache: ChartAccount[] | null = null;
    const chartAccounts = async (): Promise<ChartAccount[]> => {
      if (!chartCache) {
        const chart = await tx.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId));
        chartCache = chart.docs.map((d) => ({ ...(d.data() as ChartAccount), id: d.id }));
      }
      return chartCache as ChartAccount[];
    };

    const receipt = allocations.some(a => a.documentType === 'invoice') || Boolean(customerId);
    if (!resolvedOffsetAccountId) {
      const role = receipt ? 'ar' : 'ap';
      resolvedOffsetAccountId = (await chartAccounts()).find(a => resolveAccountRole(a) === role)?.id;
    }

    const unmatchedCents = amountCents - totalAllocatedCents;
    const advance = unmatchedCents > 0 ? advanceAccount(await chartAccounts(), receipt ? 'received' : 'made', wsData.defaultAccountMappings) : undefined;

    if (totalAllocatedCents > amountCents) {
      throw new Error(`Total allocated amount (${totalAllocatedCents} cents) exceeds payment amount (${amountCents} cents)`);
    }

    if (!resolvedOffsetAccountId) {
      throw new Error('Offset account ID (A/R or A/P) could not be resolved or is invalid');
    }

    const offsetAccRef = db.collection('chartAccounts').doc(resolvedOffsetAccountId);
    const offsetAccSnap = await tx.get(offsetAccRef);
    if (!offsetAccSnap.exists) {
      throw new Error(`Invalid offset account ID: ${resolvedOffsetAccountId}`);
    }
    const offsetAccData = offsetAccSnap.data() || {};
    if (offsetAccData.workspaceId !== workspaceId) {
      throw new Error(`Invalid offset account ID: ${resolvedOffsetAccountId}`);
    }

    const paymentRef = db.collection('payments').doc();
    const paymentId = paymentRef.id;
    let paymentNumber = '';
    const isReceiptPayment = allocations.some(a => a.documentType === 'invoice') || Boolean(customerId);
    const paymentData = {
      id: paymentId,
      workspaceId,
      uid,
      number: paymentNumber,
      direction: isReceiptPayment ? 'received' : 'made',
      contactId: customerId || vendorId || null,
      contactName: entityName || '',
      method: PAYMENT_METHODS.has(paymentMethod) ? paymentMethod : 'other',
      reference: referenceNumber,
      depositAccountId: cashAccountId,
      unappliedCents: amountCents - totalAllocatedCents,
      advanceAccountId: advance?.id || resolvedOffsetAccountId,
      ...(estimateId ? { estimateId } : {}),
      ...(paymentType ? { paymentType: { id: paymentType.id, name: paymentType.name } } : {}),
      ...(authorization?.payoutTransferMetadataVersion === 1 ? { payoutTransferMetadataVersion: 1 } : {}),
      ...(authorization?.payoutTransfer ? { payoutTransfer: authorization.payoutTransfer } : {}),
      currency: paymentCurrency || baseCurrency,
      exchangeRate: paymentRate,
      status: 'posted',
      date: paymentDate,
      paymentDate,
      amountCents,
      paymentMethod,
      referenceNumber,
      memo,
      customerId: customerId || null,
      vendorId: vendorId || null,
      entityName: entityName || '',
      cashAccountId,
      offsetAccountId: resolvedOffsetAccountId,
      allocations,
      createdAt: new Date().toISOString()
    };

    const isReceipt = isReceiptPayment;
    const ledgerTxRef = db.collection('transactions').doc();
    const clearedBaseCents = clearedByAlloc.reduce((a, b) => a + b, 0);
    const dayRate = payload.paymentExchangeRate;
    const foreignPayment = paymentCurrency !== null && paymentCurrency !== baseCurrency;
    const hasDayRate = foreignPayment && typeof dayRate === 'number' && Number.isFinite(dayRate) && dayRate > 0;
    const settlementRate = hasDayRate ? dayRate : paymentRate;
    const toCashBase = (cents: number) => Math.round(cents * minorUnitRate(settlementRate, paymentCurrency ?? baseCurrency, baseCurrency));
    const unmatchedBaseCents = toCashBase(amountCents - totalAllocatedCents);
    const baseAmountCents = clearedBaseCents + unmatchedBaseCents;
    let cashBaseCents = toCashBase(amountCents);
    let realizedFxCents = cashBaseCents - baseAmountCents;
    const advanceBaseCents = advance ? unmatchedBaseCents : 0;
    const offsetBaseCents = baseAmountCents - advanceBaseCents;
    const retainageAccounts = retainageSplits.some(r => r.retainagePartDoc > 0)
      ? await buildRetainageAccounts(retainageSplits, await chartAccounts(), { tradeAccountId: resolvedOffsetAccountId, mappings: wsData.defaultAccountMappings || {} })
      : [];
    let fxAccount: { id: string; name?: string } | undefined;
    if (realizedFxCents !== 0) {
      fxAccount = paymentFxAccount(await chartAccounts(), settlementRate === paymentRate);
      if (!fxAccount && settlementRate !== paymentRate) throw new PaymentApplyError(409, 'Add an exchange gain/loss account (category "Rounding Differences") before recording a payment at a different rate');
      if (!fxAccount) { cashBaseCents = baseAmountCents; realizedFxCents = 0; }
    }

    const withheld = Math.round(Number(payload.withheldCents || 0));
    let withholdingAccount: { id: string } | undefined;
    if (withheld !== 0) {
      if (isReceipt) throw new Error('Tax is withheld at source only on payments to vendors');
      if (!Number.isFinite(withheld) || withheld < 0 || withheld >= amountCents) throw new Error('The tax withheld is more than nothing and less than the payment');
      if (paymentRate !== 1 || realizedFxCents !== 0) throw new Error('Tax withheld at source is in the home currency only for now');
      withholdingAccount = (await chartAccounts()).find((a: ChartAccount) => isWithholdingAccount(a));
      if (!withholdingAccount) throw new Error('Add a liability account for tax withheld at source (for example "Tax withheld at source") first');
    }

    const bookedRate = foreignPayment ? rateUsedFor({ currency: paymentCurrency!, base: baseCurrency, rate: paymentRate, date: documentRate?.date || paymentDate, recorded: documentRate?.recorded }) : null;
    const cashRate = hasDayRate
      ? { currency: paymentCurrency!, base: baseCurrency, rate: settlementRate, date: paymentDate, source: (payload.paymentRateSource || 'typed') as RateUsed['source'] }
      : bookedRate;
    const rateOn = (r: RateUsed | null) => (r ? { rateUsedId: rateUsedId(r) } : {});

    const ledgerTxData = {
      id: ledgerTxRef.id,
      uid,
      workspaceId,
      date: paymentDate,
      description: `Payment ${paymentId} (${paymentMethod}) - ${entityName || memo || 'Payment'}`,
      totalAmountCents: Math.max(baseAmountCents, cashBaseCents),
      currency: baseCurrency,
      exchangeRate: 1,
      status: 'completed',
      type: 'actual',
      createdAt: new Date().toISOString(),
      metadata: {
        paymentId,
        type: 'payment-posting',
        ...(paymentRate !== 1 ? { documentCurrency: paymentCurrency, documentAmountCents: amountCents, documentExchangeRate: paymentRate } : {}),
        ...(realizedFxCents !== 0 ? { paymentExchangeRate: settlementRate, realizedFxCents, ...(settlementRate === paymentRate ? { roundingDifferenceCents: realizedFxCents } : {}) } : {}),
        ...(bookedRate ? { ratesUsed: cashRate && cashRate !== bookedRate ? [bookedRate, cashRate] : [bookedRate] } : {}),
      },
      lines: payeeLabels(labelWeights, amountCents, [
        {
          accountId: cashAccountId,
          amountCents: isReceipt ? cashBaseCents : -(cashBaseCents - withheld),
          description: `Cash ${isReceipt ? 'Debit' : 'Credit'} for Payment ${paymentId}`,
          ...rateOn(cashRate),
        },
        ...(withholdingAccount ? [{
          accountId: withholdingAccount.id,
          amountCents: -withheld,
          description: `Tax withheld at source for Payment ${paymentId}`
        }] : []),
        ...buildOffsetLines({ isReceipt, paymentId, offsetAccountId: resolvedOffsetAccountId, offsetBaseCents, hasAdvance: !!advance, retainageSplits, retainageAccounts, clearedBaseByAlloc: clearedByAlloc, rateOn, bookedRate }),
        ...(advance && advanceBaseCents > 0 ? [{
          accountId: advance.id,
          amountCents: isReceipt ? -advanceBaseCents : advanceBaseCents,
          description: `${isReceipt ? 'Customer deposit' : 'Vendor prepayment'} held for Payment ${paymentId}`
        }] : []),
        ...(fxAccount ? [{
          accountId: fxAccount.id,
          amountCents: isReceipt ? -realizedFxCents : realizedFxCents,
          description: `${settlementRate === paymentRate ? 'Currency rounding difference' : 'Realized exchange ' + ((isReceipt ? realizedFxCents > 0 : realizedFxCents < 0) ? 'gain' : 'loss')} for Payment ${paymentId}`
        }] : [])
      ])
    };
    assertPostingOpen(paymentDate, wsData, uid, worldValuesOfEntry(ledgerTxData as never, wsData as never));

    Object.assign(paymentData, { unappliedBaseCents: unmatchedBaseCents });
    if (hasDayRate || realizedFxCents !== 0) Object.assign(paymentData, { paymentExchangeRate: settlementRate });
    if (realizedFxCents !== 0) Object.assign(paymentData, { realizedFxCents });
    if (withheld || (payload.withholdingRatePercent === 0 && payload.withholdingCertificate)) Object.assign(paymentData, { // IL-02: a 0% certificate is still on Form 856
      withheldCents: withheld,
      ...(payload.withholdingRatePercent !== undefined ? { withholdingRatePercent: payload.withholdingRatePercent } : {}),
      ...(payload.withholdingCertificate ? { withholdingCertificate: payload.withholdingCertificate } : {}),
    });
    paymentNumber = await allocateInTransaction(db, tx, workspaceId, 'payment');
    paymentData.number = paymentNumber;

    for (const update of docUpdates) {
      tx.update(update.ref as Parameters<Transaction['update']>[0], update.updates);
    }
    tx.set(paymentRef, paymentData);
    await ledgerWrite(tx, ledgerTxRef, ledgerTxData);
    if (ledgerReady) {
      const currency = paymentCurrency || baseCurrency;
      const side: AllocationSide = isReceipt ? 'receivable' : 'payable';
      const settledBaseCents = cashBaseCents - unmatchedBaseCents;
      const split = splitAllocations({ allocations, side, currency, baseCurrency, documentRate: paymentRate, settlementRate, settledBaseCents, clearedBaseCents: clearedByAlloc });
      const fxLineIndex = fxAccount ? ledgerTxData.lines.findIndex((l: { accountId: string }) => l.accountId === fxAccount!.id) : -1;
      allocations.forEach((alloc, i) => recordAllocation(db, tx, {
        workspaceId, side, partyId: customerId || vendorId || allocDocs[i].partyId, documentType: alloc.documentType, documentId: alloc.documentId,
        kind: 'payment', sourceType: 'payment', sourceId: paymentId, operationId: paymentId, date: paymentDate,
        amountCents: alloc.amountCents, currency, documentRate: paymentRate, settlementRate, ...split[i],
        transactionId: ledgerTxRef.id, fxLineIndex: fxLineIndex >= 0 ? fxLineIndex : null, createdBy: uid,
      }, { dueCents: allocDocs[i].dueCents }));
    }

    if (authorization?.writeAudit !== false) {
      await writeServerAuditLog({
        workspaceId,
        uid,
        action: 'PAYMENT_RECORDED',
        entityType: 'payment',
        entityId: paymentId,
        details: {
          description: `Payment ${paymentNumber} of ${formatCurrency(amountCents, paymentCurrency || baseCurrency)} recorded for ${entityName || 'contact'}.`,
          paymentNumber,
          amountCents,
          paymentMethod
        }
      }, { db, tx });
    }

    return { paymentId, transactionId: ledgerTxRef.id, payment: paymentData as DocumentData, ledgerTransaction: ledgerTxData as DocumentData };
  }
}
