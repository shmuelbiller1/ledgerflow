import { rateUsedFor, rateUsedId, type RateUsed } from '../../lib/rateUsed';
import { BILL_PAID_BEFORE_APPROVAL, billAwaitsApproval } from './billApprovalGuard';
import { minorUnitRate } from '../../lib/currencyMinorUnits';
import { createHash } from 'node:crypto';
import { ledgerCreate } from './ledgerDoor';
import { deriveScopedOperationKey } from '../utils/idempotency';
import { isWithholdingAccount } from '../../lib/tax/withholding';
import { calculateAmountDue, depositAppliedCents, settledStatus } from '../../lib/documentMath';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { writeServerAuditLog } from './auditLogService';
import { resolveAccountRole } from '../../lib/accountUtils';
import type { ChartAccount, Transaction as LedgerTransaction } from '../../types';
import { assertPostingOpen, workspaceRole } from '../../lib/periodLock';
import { isIsoDate } from '../../lib/warehouseRecordUtils';

/** who may record a payment (the same roles the payment route checks), and the system actor of online payments */
const PAYMENT_WRITERS = ['owner', 'accountant', 'bookkeeper'];
const SYSTEM_ACTOR = 'system';
import { formatMoney as formatCurrency } from '../../lib/moneyFormat';
import { allocateInTransaction } from './numberingService';
import { advanceAccount } from '../../lib/advancePayments';
import type { DocumentData, DocumentReference, Firestore, Transaction } from '../db/firestore';
import { ALLOCATION_OPERATIONS, allocationLedgerReady, assertApplicationDate, liveStoredRowsOf, liveStoredRowsOfSource, recordAllocation, splitAllocations, type AllocationSide } from './allocationLedger';
import { buildOffsetLines, buildRetainageAccounts, computeRetainageSplit, assertPaymentAllocation } from './paymentOffsetLines';
import { allocateCents, spreadLabels, type LineAccountWeight } from '../../kernel/templates/TransactionTemplates';

export interface CreatePaymentPayload {
  workspaceId: string;
  uid: string;
  paymentDate: string;
  amountCents: number;
  paymentMethod?: string;
  /** CC-09: the workspace payment type chosen (its method is paymentMethod); resolved by the route */
  paymentType?: { id: string; name: string };
  referenceNumber?: string;
  memo?: string;
  customerId?: string;
  vendorId?: string;
  entityName?: string;
  cashAccountId: string;
  offsetAccountId?: string;
  /** The rate on the payment day for a foreign document (home units per 1); the difference from its own rate is a realized exchange gain or loss (L-192). */
  paymentExchangeRate?: number;
  /** BM-06: where the payment day's rate came from (the form's suggestion, or typed) */
  paymentRateSource?: 'typed' | 'last-used' | 'live' | 'books-on-date';
  /** A deposit for this estimate (BE-05): the customer's own, not yet converted; it waits unapplied until the invoice is issued. */
  estimateId?: string;
  /** IL-5: tax withheld at source from a payment to a vendor (home currency): the vendor gets the rest, the tax authority is owed this */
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

/** Server-only authorization context, supplied from the authenticated user, never the payment body. */
interface PaymentAuthorization {
  platformAdmin?: boolean;
  /** The command runner owns the command audit when this is false. */
  writeAudit?: boolean;
}

export async function createPaymentAtomic(rawDb: unknown, payload: CreatePaymentPayload, authorization?: PaymentAuthorization) {
  const db = rawDb as Firestore;
  return db.runTransaction((tx) => createPaymentInTransaction(db, tx, payload, authorization));
}

/**
 * CC-09: the stored result of a payment operation this user already committed, or null. Used when a
 * retried request can no longer be rebuilt as it was sent (its payment type has since been removed).
 */
export async function committedPaymentReplay(db: Firestore, workspaceId: string, operationId: string, uid: string, fingerprint: unknown): Promise<Record<string, unknown> | null> {
  const key = deriveScopedOperationKey(workspaceId, 'PAYMENT_CREATE', operationId);
  const snap = await db.collection('idempotencyKeys').doc(key).get();
  if (!snap.exists) return null;
  const old = snap.data() || {};
  // the same refusal as createPaymentIdempotent: one operation id is one request by one person
  if (old.actor !== uid || old.payloadHash !== paymentRequestHash(fingerprint)) {
    throw Object.assign(new Error('Idempotency key reused for different payment details or actor'), { status: 409 });
  }
  if (old.status !== 'success' || !old.result) return null;
  return { ...(old.result as Record<string, unknown>), replayed: true };
}

/** The hash an idempotent payment operation is matched on. */
export function paymentRequestHash(request: unknown): string {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex');
}

/** Idempotent manual/bulk payment posting: the result key and journal commit together.
 * The same key with different payment details or a different actor is always refused.
 */
export async function createPaymentIdempotent(db: Firestore, payload: CreatePaymentPayload, operationId: string, fingerprint?: unknown, authorization?: PaymentAuthorization) {
  const key = deriveScopedOperationKey(payload.workspaceId, 'PAYMENT_CREATE', operationId);
  // CC-09: when the payload holds details the server looked up (a payment type's name and method),
  // the caller passes the request as sent, so a later rename or removal does not change the hash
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

/**
 * Records a payment inside an open database transaction (reads first, writes at the end), so a
 * caller can add its own writes, e.g. marking the bank line it came from as matched.
 */
/**
 * DIM-1: the labels of a paid invoice's items (or a bill's splits), as weights that add up to the
 * amount this payment puts on it. Unlabelled lines keep an unlabelled share.
 */
export function documentLabelWeights(doc: Record<string, unknown>, type: string, paidCents: number): Array<{ cents: number; dimensions?: Record<string, string> }> {
  const lines = (type === 'invoice' ? doc.items : doc.splits) as Array<{ amountCents?: number; dimensions?: Record<string, string> }> | undefined;
  if (!Array.isArray(lines) || lines.length === 0) return [{ cents: paidCents }];
  const parts = allocateCents(paidCents, lines.map(l => Math.max(0, Number(l.amountCents) || 0)));
  return lines.map((l, i) => {
    const labels = Object.fromEntries(Object.entries(l.dimensions || {}).filter(([k, v]) => k && typeof v === 'string' && v.trim() !== '').map(([k, v]) => [k, String(v).trim()]));
    return { cents: parts[i], ...(Object.keys(labels).length ? { dimensions: labels } : {}) };
  }).filter(w => w.cents > 0);
}

/**
 * DIM-1: spreads a separately recorded payment's lines (bank, offset, deposit, withholding, FX) over the paid
 * documents' labels in proportion, so each label's part of the entry balances; the part not applied to a
 * document stays unlabelled. Amounts are in the payment's currency; only the proportions matter.
 */
function payeeLabels<T extends { accountId: string; amountCents: number }>(weights: Array<{ cents: number; dimensions?: Record<string, string> }>, paymentCents: number, lines: T[]): T[] {
  const applied = weights.reduce((s, w) => s + w.cents, 0);
  const all: LineAccountWeight[] = [
    ...weights.map(w => ({ account: { id: '', name: '' }, weightCents: w.cents, ...(w.dimensions ? { dimensions: w.dimensions } : {}) })),
    ...(paymentCents > applied ? [{ account: { id: '', name: '' }, weightCents: paymentCents - applied }] : []),
  ];
  return spreadLabels(lines as never, all) as unknown as T[];
}

/** Final foreign settlement must clear the actual remaining home balance, not a nominal estimate.
 * A document's own deposit and manual payment were posted separately at its recorded rate.
 * Missing settlement history is not evidence of what the ledger cleared.
 */
async function documentClearing(
  db: Firestore, tx: Transaction, workspaceId: string, doc: DocumentData,
  alloc: CreatePaymentPayload['allocations'][number], currency: string, base: string,
  rate: number, ledgerReady: boolean,
): Promise<number> {
  const home = (cents: number) => Math.round(cents * minorUnitRate(rate, currency, base));
  const plain = home(alloc.amountCents);
  if (currency === base || alloc.amountCents !== calculateAmountDue(doc)) return plain;
  const paid = Number(doc.amountPaidCents) || 0;
  const deposit = depositAppliedCents(doc);
  const rows = ledgerReady && paid > 0
    ? (await liveStoredRowsOf(db, tx, workspaceId, alloc.documentId)).filter(r =>
      r.data.documentType === alloc.documentType && r.data.kind !== 'deposit' && r.data.kind !== 'manual')
    : [];
  const recorded = rows.reduce((sum, r) => sum + Number(r.data.amountCents), 0);
  const cleared = rows.reduce((sum, r) => sum + Number(r.data.baseClearedCents), 0);
  // Only an explicit split between document-owned cash and separate records, or
  // complete settlement rows, establishes the prior control-account amount.
  const expected = typeof doc.settledByRecordsCents === 'number' ? doc.settledByRecordsCents : paid;
  if (!Number.isSafeInteger(expected) || expected < 0 || expected > paid ||
      !Number.isSafeInteger(recorded) || recorded !== expected || !Number.isSafeInteger(cleared)) {
    // history from before the payment ledger cannot tell what was cleared: convert this part on its own (as
    // before #653) rather than refusing the payment
    return plain;
  }
  const remainder = home(Number(doc.amountCents) || 0) - home(deposit) - home(paid - expected) - cleared;
  // A negative rounding remainder corrects earlier over-clearing by debiting A/R
  // (or crediting A/P); clamping it would leave the paid document out of balance.
  if (!Number.isSafeInteger(remainder) || Math.abs(remainder - plain) > rows.length + 2) {
    // more than rounding: leave the difference for a person to reconcile, record the payment as before
    return plain;
  }
  return remainder;
}

function paymentFxAccount(accounts: ChartAccount[], sameRate: boolean): ChartAccount | undefined {
  const eligible = accounts.filter(a => !a.isArchived && ['income', 'expense', 'revenue'].includes(String(a.type).toLowerCase()));
  return (sameRate ? eligible.find(a => resolveAccountRole(a) === 'fx_rounding') : undefined) ||
    eligible.find(a => resolveAccountRole(a) === 'fx_rounding' || /exchange|fx/i.test(String(a.name || '')));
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
    // 1. Fetch workspace for lockDate and default mappings
    const wsRef = db.collection('workspaces').doc(workspaceId);
    const wsSnap = await tx.get(wsRef);
    if (!wsSnap.exists) throw new Error('NOT_FOUND');
    const wsData = wsSnap.data() || {};

    // audit F5: the shared payment boundary refuses a date that is not a real calendar day, before any write
    if (!isIsoDate(String(paymentDate ?? ''))) throw Object.assign(new Error('The payment date must be a real date (YYYY-MM-DD)'), { status: 400 });
    // audit F4: the actor's role as the workspace has it now, inside the save; a person demoted or removed after the
    // route's check cannot still post. Online card payments post as the system, which the webhook signature authorises.
    if (authorization?.platformAdmin !== true && uid !== SYSTEM_ACTOR && !PAYMENT_WRITERS.includes(workspaceRole(wsData, uid))) {
      throw new Error('Forbidden: requires owner, accountant, or bookkeeper role');
    }
    assertPostingOpen(paymentDate, wsData, uid);

    // 2. Validate cash account exists and belongs to workspace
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

    // a deposit for an estimate (BE-05): the customer's own estimate, still open, and nothing applied yet
    if (estimateId) {
      const estimate = (await tx.get(db.collection('estimates').doc(estimateId))).data();
      if (!estimate || estimate.workspaceId !== workspaceId) throw new Error('Estimate not found');
      if (!customerId || estimate.customerId !== customerId) throw new Error('The deposit must come from the estimate\'s customer');
      if (['declined', 'converted', 'expired'].includes(String(estimate.status))) throw new Error(`The estimate is ${estimate.status}; a deposit is taken before it becomes an invoice`);
      if (allocations.length) throw new Error('A deposit is not applied to invoices when it is received');
    }

    // 3. Read & validate target invoices / bills
    const allocationKeys = allocations.map(a => `${a.documentType}:${a.documentId}`);
    if (new Set(allocationKeys).size !== allocationKeys.length) {
      throw new Error('Each invoice or bill may appear only once in a payment');
    }

    const docUpdates: Array<{ ref: unknown; updates: Record<string, unknown> }> = [];
    let totalAllocatedCents = 0;
    // A payment is in the currency of the documents it pays (all the same one); the ledger gets
    // it converted at the documents' rate, like the documents themselves (L-105).
    const baseCurrency = String(wsData.currency || 'USD');
    let paymentCurrency: string | null = null;
    let paymentRate = 1;
    let documentRate: { recorded?: Partial<RateUsed>; date: string } | undefined;
    // DIM-1: each paid document's lines' labels, weighted by what this payment puts on that document
    const labelWeights: Array<{ cents: number; dimensions?: Record<string, string> }> = [];
    // EG-2: what each payment-ledger row needs from its document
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
      // G-19 (#893): a bill over the approval limit is approved before it is paid, whichever path pays it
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
      // BM-06: the rate the document was booked at, as its form recorded it (date and source)
      if (!documentRate) documentRate = { recorded: (docData.metadata as { rateUsed?: Partial<RateUsed> } | undefined)?.rateUsed, date: String(docData.date || docData.issueDate || paymentDate) };

      const currentPaid = docData.amountPaidCents || 0;
      const remainingBalance = calculateAmountDue(docData);
      // EG-2: a settlement is never dated before the document it settles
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

    // the workspace's chart, read once when needed (every read must come before the writes)
    let chartCache: ChartAccount[] | null = null;
    const chartAccounts = async (): Promise<ChartAccount[]> => {
      if (!chartCache) {
        const chart = await tx.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId));
        chartCache = chart.docs.map((d) => ({ ...(d.data() as ChartAccount), id: d.id }));
      }
      return chartCache as ChartAccount[];
    };

    // No mapping: the chart's receivables (customer payment) or payables (vendor payment) account
    const receipt = allocations.some(a => a.documentType === 'invoice') || Boolean(customerId);
    if (!resolvedOffsetAccountId) {
      const role = receipt ? 'ar' : 'ap';
      resolvedOffsetAccountId = (await chartAccounts()).find(a => resolveAccountRole(a) === role)?.id;
    }

    // BE-12: the part not matched to documents waits in Customer Deposits / Vendor Prepayments
    const unmatchedCents = amountCents - totalAllocatedCents;
    const advance = unmatchedCents > 0 ? advanceAccount(await chartAccounts(), receipt ? 'received' : 'made', wsData.defaultAccountMappings) : undefined;

    if (totalAllocatedCents > amountCents) {
      throw new Error(`Total allocated amount (${totalAllocatedCents} cents) exceeds payment amount (${amountCents} cents)`);
    }

    if (!resolvedOffsetAccountId) {
      throw new Error('Offset account ID (A/R or A/P) could not be resolved or is invalid');
    }

    // Validate resolved offset account
    const offsetAccRef = db.collection('chartAccounts').doc(resolvedOffsetAccountId);
    const offsetAccSnap = await tx.get(offsetAccRef);
    if (!offsetAccSnap.exists) {
      throw new Error(`Invalid offset account ID: ${resolvedOffsetAccountId}`);
    }
    const offsetAccData = offsetAccSnap.data() || {};
    if (offsetAccData.workspaceId !== workspaceId) {
      throw new Error(`Invalid offset account ID: ${resolvedOffsetAccountId}`);
    }

    // 4. Build Payment Document
    const paymentRef = db.collection('payments').doc();
    const paymentId = paymentRef.id;
    // the next number of the payment series (Settings → Document numbering); it was PMT-<random 4 digits>, which repeated (L-189)
    // the number is taken last, just before the writes (taking it writes the series, and every read must come first)
    let paymentNumber = '';
    const isReceiptPayment = allocations.some(a => a.documentType === 'invoice') || Boolean(customerId);
    const paymentData = {
      id: paymentId,
      workspaceId,
      uid,
      number: paymentNumber,
      // The fields screens and reports read (types.ts Payment)
      direction: isReceiptPayment ? 'received' : 'made',
      contactId: customerId || vendorId || null,
      contactName: entityName || '',
      method: PAYMENT_METHODS.has(paymentMethod) ? paymentMethod : 'other',
      reference: referenceNumber,
      depositAccountId: cashAccountId,
      unappliedCents: amountCents - totalAllocatedCents,
      // where the unapplied part is held (BE-12): the deposits/prepayments account, else A/R or A/P
      advanceAccountId: advance?.id || resolvedOffsetAccountId,
      ...(estimateId ? { estimateId } : {}),
      ...(paymentType ? { paymentType: { id: paymentType.id, name: paymentType.name } } : {}),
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

    // 5. Build General Ledger Transaction
    const isReceipt = isReceiptPayment;
    const ledgerTxRef = db.collection('transactions').doc();
    // BM-04: minor units of the payment's currency → minor units of the books' (¥ has none, KWD three)
    // #653: each allocation clears its own amount at the document's rate, except the one that settles the
    // last of a foreign document: that clears exactly what is left of the document in the home currency (its
    // converted total less what its live settlement rows already cleared), so parts paid at the same rate never
    // leave a cent in receivables or payables. Only when those rows account for everything settled before.
    const clearedBaseCents = clearedByAlloc.reduce((a, b) => a + b, 0);
    // Cash is converted independently, even at the document's own rate. The
    // held advance is valued at the rate actually used to settle the payment.
    const dayRate = payload.paymentExchangeRate;
    const foreignPayment = paymentCurrency !== null && paymentCurrency !== baseCurrency;
    const hasDayRate = foreignPayment && typeof dayRate === 'number' && Number.isFinite(dayRate) && dayRate > 0;
    const settlementRate = hasDayRate ? dayRate : paymentRate;
    const toCashBase = (cents: number) => Math.round(cents * minorUnitRate(settlementRate, paymentCurrency, baseCurrency));
    const unmatchedBaseCents = toCashBase(amountCents - totalAllocatedCents);
    const baseAmountCents = clearedBaseCents + unmatchedBaseCents;
    let cashBaseCents = toCashBase(amountCents);
    let realizedFxCents = cashBaseCents - baseAmountCents;
    // the unmatched part goes to the deposits/prepayments account when there is one (BE-12)
    const advanceBaseCents = advance ? unmatchedBaseCents : 0;
    const offsetBaseCents = baseAmountCents - advanceBaseCents;
    const retainageAccounts = retainageSplits.some(r => r.retainagePartDoc > 0)
      ? await buildRetainageAccounts(retainageSplits, await chartAccounts(), { tradeAccountId: resolvedOffsetAccountId, mappings: wsData.defaultAccountMappings || {} })
      : [];
    let fxAccount: { id: string; name?: string } | undefined;
    if (realizedFxCents !== 0) {
      fxAccount = paymentFxAccount(await chartAccounts(), settlementRate === paymentRate);
      if (!fxAccount && settlementRate !== paymentRate) throw new PaymentApplyError(409, 'Add an exchange gain/loss account (category "Rounding Differences") before recording a payment at a different rate');
      // the same rate and no rounding account: a cent of rounding is not worth refusing the payment; the bank
      // takes the cleared amount, as before #653
      if (!fxAccount) { cashBaseCents = baseAmountCents; realizedFxCents = 0; }
    }

    // IL-5: tax withheld at source: out of what settles the bills, the vendor is paid the rest and the
    // withheld tax is owed (a liability) until it is paid to the tax authority
    const withheld = Math.round(Number(payload.withheldCents || 0));
    let withholdingAccount: { id: string } | undefined;
    if (withheld !== 0) {
      if (isReceipt) throw new Error('Tax is withheld at source only on payments to vendors');
      if (!Number.isFinite(withheld) || withheld < 0 || withheld >= amountCents) throw new Error('The tax withheld is more than nothing and less than the payment');
      if (paymentRate !== 1 || realizedFxCents !== 0) throw new Error('Tax withheld at source is in the home currency only for now');
      withholdingAccount = (await chartAccounts()).find((a: ChartAccount) => isWithholdingAccount(a));
      if (!withholdingAccount) throw new Error('Add a liability account for tax withheld at source (for example "Tax withheld at source") first');
    }

    // BM-06: the two rates a foreign payment's entry uses: the document's on what it clears, the payment day's on the cash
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
        // more home currency received than booked is a gain (credit); more paid out is a loss (debit)
        ...(fxAccount ? [{
          accountId: fxAccount.id,
          amountCents: isReceipt ? -realizedFxCents : realizedFxCents,
          description: `${settlementRate === paymentRate ? 'Currency rounding difference' : 'Realized exchange ' + ((isReceipt ? realizedFxCents > 0 : realizedFxCents < 0) ? 'gain' : 'loss')} for Payment ${paymentId}`
        }] : [])
      ])
    };

    Object.assign(paymentData, { unappliedBaseCents: unmatchedBaseCents });
    if (hasDayRate || realizedFxCents !== 0) Object.assign(paymentData, { paymentExchangeRate: settlementRate });
    if (realizedFxCents !== 0) Object.assign(paymentData, { realizedFxCents });
    // IL-02: a payment under a 0% exemption certificate is still covered by Form 856, so its rate and
    // certificate are kept even though nothing was withheld
    const zeroRateCertificate = !withheld && payload.withholdingRatePercent === 0 && Boolean(payload.withholdingCertificate);
    if (withheld || zeroRateCertificate) Object.assign(paymentData, {
      withheldCents: withheld,
      ...(payload.withholdingRatePercent !== undefined ? { withholdingRatePercent: payload.withholdingRatePercent } : {}),
      ...(payload.withholdingCertificate ? { withholdingCertificate: payload.withholdingCertificate } : {}),
    });
    paymentNumber = await allocateInTransaction(db, tx, workspaceId, 'payment');
    paymentData.number = paymentNumber;

    // 6. Stage writes
    for (const update of docUpdates) {
      tx.update(update.ref as Parameters<Transaction['update']>[0], update.updates);
    }
    tx.set(paymentRef, paymentData);
    tx.set(ledgerTxRef, ledgerTxData);
    if (ledgerReady) {
      // EG-2: one payment-ledger row per allocation; the settled base is the applied part of the gross
      // (cash + withholding) less the unapplied part at the settlement rate, split by largest remainder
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

export class PaymentApplyError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'PaymentApplyError';
  }
}

/**
 * Apply the unapplied part of a payment to invoices or bills later (BE-12, K-18): a customer's
 * deposit to the invoice it was for, a vendor prepayment to its bill. The documents are settled like
 * a payment would settle them, the payment's unapplied amount goes down, and when the money waited in
 * Customer Deposits / Vendor Prepayments one entry moves it to A/R or A/P, dated the day it is
 * applied. All in one database transaction; writers only; a closed period refuses.
 */
export async function applyUnappliedPayment(db: Firestore, input: {
  workspaceId: string;
  uid: string;
  paymentId: string;
  allocations: Array<{ documentId: string; documentType: 'invoice' | 'bill'; amountCents: number }>;
  date: string;
  /** EG-2: the client's idempotency key; a retry with it writes nothing and returns the first result */
  operationId?: string;
}) {
  const requestHash = createHash('sha256').update(JSON.stringify({ paymentId: input.paymentId, allocations: input.allocations, date: input.date })).digest('hex');
  const ledgerReady = await allocationLedgerReady(db);
  return db.runTransaction(async (tx) => {
    const { workspaceId, uid, paymentId, allocations, date } = input;
    // per attempt (a serializable retry starts again from here)
    const operationRef = ledgerReady && input.operationId ? db.collection(ALLOCATION_OPERATIONS).doc(deriveScopedOperationKey(workspaceId, 'PAYMENT_APPLY', `${paymentId}:${input.operationId}`)) : null;
    const operationId = input.operationId || db.collection(ALLOCATION_OPERATIONS).doc().id;
    const wsSnap = await tx.get(db.collection('workspaces').doc(workspaceId));
    if (!wsSnap.exists) throw new PaymentApplyError(404, 'Workspace not found');
    const wsData = wsSnap.data() || {};
    if (!['owner', 'accountant', 'bookkeeper'].includes(workspaceRole(wsData, uid))) throw new PaymentApplyError(403, 'Only owners, accountants and bookkeepers apply payments');
    try {
      assertPostingOpen(date, wsData, uid);
    } catch (err) {
      throw new PaymentApplyError(409, err instanceof Error ? err.message : String(err));
    }
    const paymentRef = db.collection('payments').doc(paymentId);
    const payment = (await tx.get(paymentRef)).data();
    if (!payment || payment.workspaceId !== workspaceId) throw new PaymentApplyError(404, 'Payment not found');
    if (payment.status === 'void') throw new PaymentApplyError(409, 'The payment is void');
    if (operationRef) {
      const previous = (await tx.get(operationRef)).data();
      if (previous) {
        if (previous.requestHash !== requestHash || previous.actor !== uid) throw new PaymentApplyError(409, 'Idempotency key reused for a different application or actor');
        return { ...(previous.result as Record<string, unknown>), replayed: true } as ReturnType<typeof applyResult> & { replayed: boolean };
      }
    }
    const unapplied = Number(payment.unappliedCents) || 0;
    const total = allocations.reduce((sum, a) => sum + a.amountCents, 0);
    if (total <= 0) throw new PaymentApplyError(400, 'Choose what to apply it to');
    if (total > unapplied) throw new PaymentApplyError(409, `Only ${formatCurrency(unapplied, payment.currency)} of this payment is still unapplied`);
    const received = payment.direction === 'received';
    const wanted = received ? 'invoice' : 'bill';
    const partyId = received ? payment.customerId : payment.vendorId;
    const keys = allocations.map(a => a.documentId);
    if (new Set(keys).size !== keys.length) throw new PaymentApplyError(400, 'Each invoice or bill may appear only once');

    const baseCurrency = String(wsData.currency || 'USD');
    const paymentCurrency = String(payment.currency || baseCurrency);
    const rate = typeof payment.exchangeRate === 'number' && payment.exchangeRate > 0 ? payment.exchangeRate : 1;
    const docUpdates: Array<{ ref: DocumentReference; updates: Record<string, unknown> }> = [];
    const labelWeights: Array<{ cents: number; dimensions?: Record<string, string> }> = [];
    const allocDocs: Array<{ partyId: string | null; dueCents: number }> = [];
    const clearedByAlloc: number[] = [];
    for (const alloc of allocations) {
      if (alloc.documentType !== wanted) throw new PaymentApplyError(400, `A payment ${received ? 'received' : 'made'} is applied to ${wanted}s`);
      const ref = db.collection(received ? 'invoices' : 'bills').doc(alloc.documentId);
      const doc = (await tx.get(ref)).data();
      if (!doc || doc.workspaceId !== workspaceId) throw new PaymentApplyError(404, `Document ${alloc.documentId} not found`);
      if (doc.status === 'void' || doc.status === 'draft') throw new PaymentApplyError(409, `Cannot apply a payment to a ${doc.status} document`);
      if (!received && billAwaitsApproval(doc, wsData)) throw new PaymentApplyError(409, BILL_PAID_BEFORE_APPROVAL);
      if (partyId && (received ? doc.customerId : doc.vendorId) !== partyId) throw new PaymentApplyError(400, `${doc.number || alloc.documentId} belongs to another ${received ? 'customer' : 'vendor'}`);
      if (String(doc.currency || baseCurrency) !== paymentCurrency) throw new PaymentApplyError(400, `${doc.number || alloc.documentId} is in another currency than the payment`);
      // EG-2 step 1: not dated before the payment or the document; an advance clears only at its own rate
      try {
        assertApplicationDate(date, payment.date || payment.paymentDate, doc.date || doc.issueDate, doc.number || alloc.documentId);
      } catch (err) {
        throw new PaymentApplyError(409, err instanceof Error ? err.message : String(err));
      }
      const docRate = String(doc.currency || baseCurrency) === baseCurrency ? 1 : (typeof doc.exchangeRate === 'number' && doc.exchangeRate > 0 ? doc.exchangeRate : 1);
      if (docRate !== rate) throw new PaymentApplyError(409, `${doc.number || alloc.documentId} is booked at another exchange rate (${docRate}) than the payment (${rate}); applying it at another rate is not supported yet`);
      const due = calculateAmountDue(doc);
      allocDocs.push({ partyId: (received ? doc.customerId : doc.vendorId) || null, dueCents: due });
      if (alloc.amountCents > due) throw new PaymentApplyError(409, `${doc.number || alloc.documentId} has only ${formatCurrency(due, paymentCurrency)} left to pay`);
      const paid = (Number(doc.amountPaidCents) || 0) + alloc.amountCents;
      clearedByAlloc.push(await documentClearing(db, tx, workspaceId, doc, alloc, paymentCurrency, baseCurrency, docRate, ledgerReady));
      labelWeights.push(...documentLabelWeights(doc, alloc.documentType, alloc.amountCents));
      docUpdates.push({ ref, updates: {
        amountPaidCents: paid,
        settledByRecordsCents: (Number(doc.settledByRecordsCents) || 0) + alloc.amountCents,
        status: settledStatus(doc, paid),
        updatedAt: new Date().toISOString(),
      } });
    }

    // the money waited in Customer Deposits / Vendor Prepayments: move it to A/R or A/P now
    const heldIn = String(payment.advanceAccountId || payment.offsetAccountId || '');
    const offset = String(payment.offsetAccountId || '');
    const clearedBase = clearedByAlloc.reduce((sum, cents) => sum + cents, 0);
    let heldBase = unapplied;
    if (paymentCurrency !== baseCurrency) {
      if (!heldIn || !offset) throw new PaymentApplyError(409, 'The original foreign advance has no recorded account; reconcile the payment before applying it.');
      // A separate advance account gives an exact remaining carrying amount
      // from the original posting and previous application entries.
      if (heldIn !== offset) {
        const entries = (await tx.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.paymentId', '==', paymentId))).docs
          .map(d => ({ ...d.data(), id: d.id } as LedgerTransaction)).filter(isPostable);
        if (!entries.some(e => e.metadata?.type === 'payment-posting' || e.metadata?.type === 'standalone-payment')) {
          throw new PaymentApplyError(409, 'The original foreign advance posting could not be found; reconcile the payment before applying it.');
        }
        heldBase = (received ? -1 : 1) * entries.reduce((sum, e) => sum + (e.lines || [])
          .filter(l => l.accountId === heldIn).reduce((s, l) => s + lineAmount(l, e), 0), 0);
      } else if (Number.isSafeInteger(payment.unappliedBaseCents)) {
        heldBase = Number(payment.unappliedBaseCents);
      } else {
        // Legacy advances held directly in the control account have no separate
        // journal leg. Recover their carrying amount only from complete rows.
        const rows = ledgerReady ? await liveStoredRowsOfSource(db, tx, workspaceId, 'payment', paymentId) : [];
        const applied = rows.reduce((sum, row) => sum + Number(row.data.amountCents), 0);
        const entries = (await tx.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.paymentId', '==', paymentId))).docs
          .map(d => ({ ...d.data(), id: d.id } as LedgerTransaction)).filter(isPostable);
        const original = entries.filter(e => e.metadata?.type === 'payment-posting' || e.metadata?.type === 'standalone-payment');
        if (original.length !== 1 || applied !== Number(payment.amountCents) - unapplied) {
          throw new PaymentApplyError(409, 'The foreign advance has incomplete settlement history; reconcile its original control-account carrying amount before applying it.');
        }
        const posted = (received ? -1 : 1) * (original[0].lines || []).filter(l => l.accountId === offset).reduce((sum, l) => sum + lineAmount(l, original[0]), 0);
        heldBase = posted - rows.reduce((sum, row) => sum + Number(row.data.baseClearedCents), 0);
      }
    }
    if (!Number.isSafeInteger(heldBase) || heldBase < 0) {
      throw new PaymentApplyError(409, 'The advance carrying amount is inconsistent; reconcile the payment before applying it.');
    }
    // Release precisely the remaining booked advance on its final application.
    const releasedBase = total === unapplied ? heldBase : Math.round(heldBase * (total / unapplied));
    const difference = releasedBase - clearedBase;
    let ledgerTx: Record<string, unknown> | null = null;
    let applicationFxAccount: ChartAccount | undefined;
    if (heldIn && offset && (heldIn !== offset || difference !== 0)) {
      if (difference !== 0) {
        const chart = await tx.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId));
        applicationFxAccount = paymentFxAccount(chart.docs.map(d => ({ ...d.data(), id: d.id } as ChartAccount)), true);
        if (!applicationFxAccount) throw new PaymentApplyError(409, 'Add an exchange gain/loss or rounding account to apply this advance without changing its booked amount');
      }
      const baseCents = Math.max(Math.abs(clearedBase), releasedBase);
      const description = `Payment ${payment.number || paymentId} applied (${received ? 'customer deposit' : 'vendor prepayment'})`;
      const { TransactionValidator } = await import('../../kernel/validation/TransactionValidator');
      ledgerTx = await TransactionValidator.validateAndPrepare(
        {
          id: db.collection('transactions').doc().id, workspaceId, uid, date, description, currency: baseCurrency, exchangeRate: 1,
          status: 'completed', type: 'actual', totalAmountCents: baseCents,
          metadata: { type: 'payment-application', paymentId, documents: allocations.map(a => a.documentId) },
          // DIM-1: release the exact historical carrying amount, clear the exact
          // document remainder, and book their difference without touching cash.
          lines: payeeLabels(labelWeights, total, [
            ...(heldIn === offset
              ? [{ accountId: offset, amountCents: (received ? 1 : -1) * difference, description }]
              : [{ accountId: heldIn, amountCents: (received ? 1 : -1) * releasedBase, description },
                 { accountId: offset, amountCents: (received ? -1 : 1) * clearedBase, description }]),
            ...(applicationFxAccount ? [{ accountId: applicationFxAccount.id, amountCents: (received ? -1 : 1) * difference, description: 'Currency rounding or exchange difference on advance application' }] : []),
          ]),
        },
        { workspaceId, user: { uid }, wsData }, undefined, tx,
      ) as unknown as Record<string, unknown>;
    }

    for (const u of docUpdates) tx.update(u.ref, u.updates);
    tx.update(paymentRef, {
      allocations: [...(payment.allocations || []), ...allocations],
      unappliedCents: unapplied - total,
      unappliedBaseCents: heldBase - releasedBase,
      updatedAt: new Date().toISOString(),
    });
    if (ledgerTx) ledgerCreate(tx, db.collection('transactions').doc(String(ledgerTx.id)), { ...ledgerTx, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    const result = applyResult(paymentId, total, unapplied - total, (ledgerTx?.id as string) || null);
    if (ledgerReady) {
      // EG-2: one advance_application row per allocation, dated the application date, at the advance's rate
      const side: AllocationSide = received ? 'receivable' : 'payable';
      const split = splitAllocations({ allocations, side, currency: paymentCurrency, baseCurrency, documentRate: rate, settlementRate: rate, settledBaseCents: releasedBase, clearedBaseCents: clearedByAlloc });
      const fxLineIndex = applicationFxAccount && ledgerTx ? (ledgerTx.lines as Array<{ accountId: string }>).findIndex(l => l.accountId === applicationFxAccount!.id) : -1;
      allocations.forEach((alloc, i) => recordAllocation(db, tx, {
        workspaceId, side, partyId: partyId || allocDocs[i].partyId, documentType: alloc.documentType, documentId: alloc.documentId,
        kind: 'advance_application', sourceType: 'payment', sourceId: paymentId, operationId, date,
        amountCents: alloc.amountCents, currency: paymentCurrency, documentRate: rate, settlementRate: rate, ...split[i],
        transactionId: result.transactionId, fxLineIndex: fxLineIndex >= 0 ? fxLineIndex : null, createdBy: uid,
      }, { dueCents: allocDocs[i].dueCents }));
      if (operationRef) tx.set(operationRef, { id: operationRef.id, workspaceId, actor: uid, operationType: 'PAYMENT_APPLY', paymentId, requestHash, result, createdAt: new Date().toISOString() });
    }
    await writeServerAuditLog({
      workspaceId, uid, action: 'PAYMENT_APPLIED', entityType: 'payment', entityId: paymentId,
      details: { description: `Payment ${payment.number || paymentId}: ${formatCurrency(total, paymentCurrency)} applied to ${allocations.length} ${wanted}${allocations.length === 1 ? '' : 's'}`, amountCents: total, transactionId: ledgerTx?.id || null },
    }, { db, tx });
    return result;
  });
}

function applyResult(paymentId: string, appliedCents: number, unappliedCents: number, transactionId: string | null) {
  return { paymentId, appliedCents, unappliedCents, transactionId };
}
