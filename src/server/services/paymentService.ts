import type { PayoutTransfer } from './payoutTransferService';
import { rateUsedFor, rateUsedId, type RateUsed } from '../../lib/rateUsed';
import { BILL_PAID_BEFORE_APPROVAL, billAwaitsApproval } from './billApprovalGuard';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { createHash } from 'node:crypto';
import { ledgerWrite } from './ledgerDoor';
import { deriveScopedOperationKey } from '../utils/idempotency';
import { isWithholdingAccount } from '../../areas/tax/domain/tax/withholding';
import { openAmountCents, settledStatus } from '../../lib/documentMath';
import { writeServerAuditLog } from './auditLogService';
import { resolveAccountRole, tradeFirst } from '../../lib/accountUtils';
import { isBankAccount } from '../../areas/accounting/domain/accountClassification';
import type { ChartAccount } from '../../types';
import { assertPostingOpen, workspaceRole, worldValuesOfEntry, namedWorlds } from '../../lib/periodLock';
import { isIsoDate } from '../../lib/warehouseRecordUtils';

/** who may record a payment (the same roles the payment route checks), and the system actor of online payments */
const PAYMENT_WRITERS = ['owner', 'accountant', 'bookkeeper'];
const SYSTEM_ACTOR = 'system';
import { formatMoney as formatCurrency } from '../../lib/moneyFormat';
import { allocateInTransaction } from './numberingService';
import { advanceAccount } from '../../lib/advancePayments';
import type { DocumentData, Firestore, Transaction } from '../db/firestore';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import { allocationLedgerReady, assertApplicationDate, recordAllocation, splitAllocations, type AllocationSide } from './allocationLedger';
import { prepareCustomerBalanceRefreshes, stageCustomerBalanceRefresh, type ContactBalancePlan } from '../../areas/accounting/server/contactBalanceRefresh';
import { assertPaymentAllocation, buildOffsetLines, hasLabels, payeeLabels, paymentFxAccount, PaymentApplyError, PaymentRefusedError } from './paymentOffsetLines';
import { documentOpen, settlingRate, takeFrom } from './openAmounts';
import { effectiveDocument } from '../../areas/accounting/server/postedState';
import { baseOf, partsToKeep, withTotal, type OpenPart } from '../../lib/openParts';
import { recordsClearedBaseCents } from '../../lib/documentMath';

/** The books' currency, or a refusal: these amounts are kept in it, so there is no dollar default. */
function bookCurrency(workspace: { currency?: unknown } | undefined): string {
  const code = bookCurrencyFrom(workspace);
  if (!code) throw new PaymentApplyError(409, BOOK_CURRENCY_MISSING);
  return code;
}

export { PaymentApplyError } from './paymentOffsetLines';
export { applyUnappliedPayment } from './paymentApplyService';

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
  /** Server-only version of Stripe payout metadata, committed with the payment for safe retries. */
  payoutTransferMetadataVersion?: 1;
  /** Where the bank transfer of a vendor payout stands, saved with the payment (`payoutTransferService.ts`). */
  payoutTransfer?: PayoutTransfer;
  /** The account the money goes to, when the same transaction opens it: it cannot be read yet. */
  newCashAccount?: { id: string; workspaceId: string };
}

/** The answer a refused payment gets: its sentence is for the person who pays to read. */
export const paymentRefusalStatus = (message: string): number => (/FORBIDDEN|Forbidden|Unauthorized|Security Violation/i.test(message) ? 403
  : /NOT_FOUND|not found/i.test(message) ? 404 : 400);

/** Runs a payment for a caller that only passes on errors with a status. A closed period has its own answer, and a fault of the program or the database stays a fault. */
export async function withPaymentRefusals<R>(work: () => Promise<R>): Promise<R> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof PaymentRefusedError)) throw error;
    throw Object.assign(new Error(error.message), { status: paymentRefusalStatus(error.message) });
  }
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
export async function createPaymentInTransaction(rawDb: unknown, rawTx: unknown, payload: CreatePaymentPayload, authorization?: PaymentAuthorization) {
  const planned = await planPaymentInTransaction(rawDb, rawTx, payload, authorization);
  // the number is taken last, just before the writes (taking it writes the series, and every read must come first)
  return planned.save(await allocateInTransaction(rawDb as Firestore, rawTx as Transaction, payload.workspaceId, 'payment'));
}

/**
 * A payment checked and worked out, with nothing written yet, so several payments can be saved in one transaction:
 * plan each one, take their numbers together (`allocateSeveralInTransaction`), then `save` each with its number.
 */
export async function planPaymentInTransaction(rawDb: unknown, rawTx: unknown, payload: CreatePaymentPayload, authorization?: PaymentAuthorization) {
  const db = rawDb as Firestore;
  const tx = rawTx as Transaction;
  const {
    workspaceId,
    uid,
    paymentDate,
    amountCents,
    paymentMethod: requestedPaymentMethod,
    referenceNumber = '',
    memo = '',
    customerId,
    vendorId,
    entityName: givenName,
    cashAccountId,
    offsetAccountId,
    estimateId,
    paymentType,
    allocations = []
  } = payload;

  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new PaymentRefusedError('The payment amount must be a whole number of cents above zero');
  }
  for (const alloc of allocations) {
    if (!Number.isSafeInteger(alloc.amountCents) || alloc.amountCents <= 0) {
      throw new PaymentRefusedError('Each payment allocation must be a whole number of cents above zero');
    }
  }

  {
    // 1. Fetch workspace for lockDate and default mappings
    const wsRef = db.collection('workspaces').doc(workspaceId);
    const wsSnap = await tx.get(wsRef);
    if (!wsSnap.exists) throw new PaymentRefusedError('NOT_FOUND');
    const wsData = wsSnap.data() || {};

    // audit F5: the shared payment boundary refuses a date that is not a real calendar day, before any write
    if (!isIsoDate(String(paymentDate ?? ''))) throw Object.assign(new Error('The payment date must be a real date (YYYY-MM-DD)'), { status: 400 });
    // audit F4: the actor's role as the workspace has it now, inside the save; a person demoted or removed after the
    // route's check cannot still post. Online card payments post as the system, which the webhook signature authorises.
    if (authorization?.platformAdmin !== true && uid !== SYSTEM_ACTOR && !PAYMENT_WRITERS.includes(workspaceRole(wsData, uid))) {
      // the code is what a route answers with (AI #1: no route reads the words of a message to pick a status)
      throw Object.assign(new Error('Forbidden: requires owner, accountant, or bookkeeper role'), { status: 403, code: 'FORBIDDEN' });
    }
    // Whole-book precheck before reading documents; the entry is checked with its own worlds before the writes.
    assertPostingOpen(paymentDate, wsData, uid, namedWorlds(payload, wsData));

    // An assistant or an app often names the customer or supplier by id only: the payment still says who it is.
    const partyId = customerId || vendorId;
    let entityName = givenName;
    if (customerId) {
      const cust = (await tx.get(db.collection('customers').doc(customerId))).data();
      if (cust && cust.workspaceId !== workspaceId) {
        throw new PaymentRefusedError('Customer belongs to another workspace');
      }
    }
    if (vendorId) {
      const vend = (await tx.get(db.collection('vendors').doc(vendorId))).data();
      if (vend && vend.workspaceId !== workspaceId) {
        throw new PaymentRefusedError('Vendor belongs to another workspace');
      }
    }
    if (!entityName && partyId) {
      const party = (await tx.get(db.collection(customerId ? 'customers' : 'vendors').doc(partyId))).data();
      if (party?.workspaceId === workspaceId && typeof party.name === 'string') entityName = party.name;
    }

    // 2. Validate cash account exists and belongs to workspace
    const opened = authorization?.newCashAccount?.id === cashAccountId ? authorization.newCashAccount : undefined;
    const cashAccData = opened ?? (await tx.get(db.collection('chartAccounts').doc(cashAccountId))).data();
    if (cashAccData?.workspaceId !== workspaceId) {
      throw new PaymentRefusedError(`Invalid cash account ID: ${cashAccountId}`);
    }
    // TB-13: money never sits in a profit-and-loss account, so a payment cannot put it there (a bank, cash, card or
    // loan account is what the money side of a payment is made of). The account is checked as the books read it, here,
    // where the payment is saved, so no route reaches past this by naming an expense account as the cash side.
    const cashRole = resolveAccountRole(cashAccData as ChartAccount);
    if (cashRole === 'expense' || cashRole === 'cogs' || cashRole === 'revenue') {
      throw new PaymentRefusedError(`“${String((cashAccData as { name?: unknown }).name || cashAccountId)}” is ${cashRole === 'revenue' ? 'an income account' : 'an expense account'}: the money side of a payment goes in a bank, cash, card or loan account.`);
    }
    // No stated method: a bank account means a bank transfer, only a cash drawer means cash.
    const paymentMethod = requestedPaymentMethod?.trim() ? requestedPaymentMethod : isBankAccount(cashAccData as ChartAccount) ? 'bank_transfer' : 'cash';

    let resolvedOffsetAccountId = offsetAccountId;
    if (resolvedOffsetAccountId) {
      const offsetAccRef = db.collection('chartAccounts').doc(resolvedOffsetAccountId);
      const offsetAccSnap = await tx.get(offsetAccRef);
      if (!offsetAccSnap.exists) {
        throw new PaymentRefusedError(`Invalid offset account ID: ${resolvedOffsetAccountId}`);
      }
      const offsetAccData = offsetAccSnap.data() || {};
      if (offsetAccData.workspaceId !== workspaceId) {
        throw new PaymentRefusedError(`Invalid offset account ID: ${resolvedOffsetAccountId}`);
      }
    }

    let quoteCurrency = '';
    // a deposit for an estimate (BE-05): the customer's own estimate, still open, and nothing applied yet
    if (estimateId) {
      const estimate = (await tx.get(db.collection('estimates').doc(estimateId))).data();
      if (!estimate || estimate.workspaceId !== workspaceId) throw new PaymentRefusedError('Estimate not found');
      if (!customerId || estimate.customerId !== customerId) throw new PaymentRefusedError('The deposit must come from the estimate\'s customer');
      if (['declined', 'converted', 'expired'].includes(String(estimate.status))) throw new PaymentRefusedError(`The estimate is ${estimate.status}; a deposit is taken before it becomes an invoice`);
      if (allocations.length) throw new PaymentRefusedError('A deposit is not applied to invoices when it is received');
      quoteCurrency = String(estimate.currency || '');
    }

    // 3. Read & validate target invoices / bills
    const allocationKeys = allocations.map(a => `${a.documentType}:${a.documentId}`);
    if (new Set(allocationKeys).size !== allocationKeys.length) {
      throw new PaymentRefusedError('Each invoice or bill may appear only once in a payment');
    }

    const docUpdates: Array<{ ref: unknown; updates: Record<string, unknown> }> = [];
    let totalAllocatedCents = 0;
    // A payment is in the currency of the documents it pays (all the same one); the ledger gets
    // it converted at the documents' rate, like the documents themselves (L-105).
    const baseCurrency = bookCurrency(wsData);
    let paymentCurrency: string | null = null;
    let paymentRate = 1;
    // the deposit of a quote in another currency is money of that currency, at the rate of the day it came in
    if (quoteCurrency && quoteCurrency !== baseCurrency) {
      const rate = Number(payload.paymentExchangeRate);
      if (!Number.isFinite(rate) || rate <= 0) throw new PaymentApplyError(400, `The estimate is in ${quoteCurrency}: give its exchange rate on the day of the deposit`);
      paymentCurrency = quoteCurrency;
      paymentRate = rate;
    }
    let documentRate: { recorded?: Partial<RateUsed>; date: string } | undefined;
    // EG-2: what each payment-ledger row needs from its document
    const allocDocs: Array<{ partyId: string | null; dueCents: number }> = [];
    const ledgerReady = allocations.length > 0 && await allocationLedgerReady(db, tx);
    let seenDocumentType: 'invoice' | 'bill' | undefined;

    // the workspace's chart, read once when needed (every read must come before the writes)
    let chartCache: ChartAccount[] | null = null;
    const chartAccounts = async (): Promise<ChartAccount[]> => {
      if (!chartCache) {
        const chart = await tx.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId));
        chartCache = chart.docs.map((d) => ({ ...(d.data() as ChartAccount), id: d.id }));
      }
      return chartCache as ChartAccount[];
    };
    // what each document has cleared, and the receivable (or payable) it stands on
    const cleared: Array<{ parts: OpenPart[]; accountId?: string }> = [];
    let chosenHere = !resolvedOffsetAccountId;

    for (const alloc of allocations) {
      totalAllocatedCents += alloc.amountCents;
      const collName = alloc.documentType === 'invoice' ? 'invoices' : 'bills';
      const docRef = db.collection(collName).doc(alloc.documentId);
      const docSnap = await tx.get(docRef);

      if (!docSnap.exists) {
        throw new PaymentRefusedError(`Document ${alloc.documentId} not found`);
      }

      const overlayDoc = docSnap.data() || {};
      if (overlayDoc.workspaceId !== workspaceId) {
        throw new PaymentRefusedError(`Document ${alloc.documentId} not found`);
      }
      const docData = (await effectiveDocument(db, tx, workspaceId, collName, alloc.documentId, overlayDoc)).doc;

      if (docData.status === 'void' || docData.status === 'draft' || docData.status === 'cancelled' || docData.status === 'rejected') throw new PaymentRefusedError(`Cannot record a payment against a ${docData.status} document`);
      if (!seenDocumentType) seenDocumentType = alloc.documentType;
      assertPaymentAllocation({ seenDocumentType, customerId, vendorId, documentType: alloc.documentType, docCustomerId: docData.customerId as string, docVendorId: docData.vendorId as string });
      // G-19 (#893): a bill over the approval limit is approved before it is paid, whichever path pays it
      if (alloc.documentType === 'bill' && billAwaitsApproval(docData, wsData)) {
        throw new PaymentRefusedError(BILL_PAID_BEFORE_APPROVAL);
      }
      // the company as the document says it, also where its entry carries no label for it (an older form of label)
      assertPostingOpen(paymentDate, wsData, uid, worldValuesOfEntry(docData as never, wsData as never));
      const docCurrency = String(docData.currency || baseCurrency);
      const docRate = settlingRate(docData, baseCurrency);
      if (paymentCurrency !== null && (docCurrency !== paymentCurrency || docRate !== paymentRate)) {
        throw new PaymentRefusedError('One payment can only pay documents in the same currency (and exchange rate); record separate payments');
      }
      paymentCurrency = docCurrency;
      paymentRate = docCurrency === baseCurrency ? 1 : docRate;
      // BM-06: the rate the document was booked at, as its form recorded it (date and source)
      if (!documentRate) documentRate = { recorded: (docData.metadata as { rateUsed?: Partial<RateUsed> } | undefined)?.rateUsed, date: String(docData.date || docData.issueDate || paymentDate) };

      const currentPaid = docData.amountPaidCents || 0;
      const remainingBalance = openAmountCents(docData);
      // EG-2: a settlement is never dated before the document it settles
      assertApplicationDate(paymentDate, undefined, docData.date || docData.issueDate, docData.number || alloc.documentId);
      allocDocs.push({ partyId: (alloc.documentType === 'invoice' ? docData.customerId : docData.vendorId) || null, dueCents: remainingBalance });

      if (alloc.amountCents > remainingBalance) {
        const [number, left, asked] = [docData.number || alloc.documentType, formatCurrency(remainingBalance, docCurrency), formatCurrency(alloc.amountCents, docCurrency)];
        throw new PaymentRefusedError(`Overpayment not allowed: ${number} has only ${left} left to pay, not ${asked}`);
      }

      const newPaid = currentPaid + alloc.amountCents;
      // HARD-10: what this payment clears of the document, under its own labels, on the account its own entry put it on
      const open = await documentOpen(db, tx, { workspaceId, type: alloc.documentType, id: alloc.documentId, document: docData, books: baseCurrency, chart: await chartAccounts(), mappings: wsData.defaultAccountMappings, ledgerReady });
      const parts = takeFrom(open, alloc.amountCents);

      const newStatus = newPaid > 0 ? settledStatus(docData, newPaid) : docData.status;

      docUpdates.push({
        ref: docRef,
        updates: {
          amountPaidCents: newPaid,
          settledByRecordsCents: (docData.settledByRecordsCents || 0) + alloc.amountCents,
          settledByRecordsBaseCents: recordsClearedBaseCents(docData, baseCurrency) + baseOf(parts),
          status: newStatus,
          ...(currentPaid === 0 && newStatus !== docData.status
            ? { prePaymentStatus: docData.prePaymentStatus ?? docData.status }
            : {}),
          updatedAt: new Date().toISOString()
        }
      });

      const invoice = alloc.documentType === 'invoice';
      // only then today's default; none are looked up when the request names the account
      const control: string | undefined = resolvedOffsetAccountId && !chosenHere ? undefined
        : open.accountId || (invoice ? docData.arAccountId : docData.apAccountId) || (invoice ? wsData.defaultAccountMappings?.ar : wsData.defaultAccountMappings?.ap);
      cleared.push({ parts, ...(control ? { accountId: control } : {}) });
      if (!resolvedOffsetAccountId && control) { resolvedOffsetAccountId = control; chosenHere = true; }
    }

    // No mapping: the chart's receivables (customer payment) or payables (vendor payment) account
    const receipt = allocations.some(a => a.documentType === 'invoice') || Boolean(customerId);
    if (!resolvedOffsetAccountId) {
      const role = receipt ? 'ar' : 'ap';
      resolvedOffsetAccountId = tradeFirst(await chartAccounts()).find(a => resolveAccountRole(a) === role)?.id;
    }

    // BE-12: the part not matched to documents waits in Customer Deposits / Vendor Prepayments
    const unmatchedCents = amountCents - totalAllocatedCents;
    const advance = unmatchedCents > 0 ? advanceAccount(await chartAccounts(), receipt ? 'received' : 'made', wsData.defaultAccountMappings) : undefined;

    if (totalAllocatedCents > amountCents) {
      const [allocated, paid] = [totalAllocatedCents, amountCents].map(cents => formatCurrency(cents, paymentCurrency || baseCurrency));
      throw new PaymentRefusedError(`Total allocated amount (${allocated}) exceeds payment amount (${paid})`);
    }

    if (!resolvedOffsetAccountId) {
      throw new PaymentRefusedError('Offset account ID (A/R or A/P) could not be resolved or is invalid');
    }

    // Validate resolved offset account
    const offsetAccRef = db.collection('chartAccounts').doc(resolvedOffsetAccountId);
    const offsetAccSnap = await tx.get(offsetAccRef);
    if (!offsetAccSnap.exists) {
      throw new PaymentRefusedError(`Invalid offset account ID: ${resolvedOffsetAccountId}`);
    }
    const offsetAccData = offsetAccSnap.data() || {};
    if (offsetAccData.workspaceId !== workspaceId) {
      throw new PaymentRefusedError(`Invalid offset account ID: ${resolvedOffsetAccountId}`);
    }

    // 4. Build Payment Document
    const paymentRef = db.collection('payments').doc();
    const paymentId = paymentRef.id;
    // the next number of the payment series (Settings → Document numbering); it was PMT-<random 4 digits>, which repeated (L-189)
    const isReceiptPayment = allocations.some(a => a.documentType === 'invoice') || Boolean(customerId);
    const paymentData = {
      id: paymentId,
      workspaceId,
      uid,
      number: '',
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

    // 5. Build General Ledger Transaction
    const isReceipt = isReceiptPayment;
    const ledgerTxRef = db.collection('transactions').doc();
    // BM-04: minor units of the payment's currency → minor units of the books' (¥ has none, KWD three)
    // #653: each allocation clears its own amount at the document's rate; what takes the last of a document (or of one of
    // its labels) clears exactly what the books still hold for it, so parts paid at the same rate never leave a cent open
    const clearedBaseCents = cleared.reduce((sum, c) => sum + baseOf(c.parts), 0);
    // Cash is converted independently, even at the document's own rate. The
    // held advance is valued at the rate actually used to settle the payment.
    const dayRate = payload.paymentExchangeRate;
    const foreignPayment = paymentCurrency !== null && paymentCurrency !== baseCurrency;
    const hasDayRate = foreignPayment && typeof dayRate === 'number' && Number.isFinite(dayRate) && dayRate > 0;
    const settlementRate = hasDayRate ? dayRate : paymentRate;
    // a payment with no documents to apply to is in the books' currency: a null currency read as two decimals and
    // posted 1/100 of a yen payment (×10 of a KWD one) — found by the SEC-11 restore proof in JPY and KWD books
    const toCashBase = (cents: number) => convertMinorUnits(cents, settlementRate, paymentCurrency ?? baseCurrency, baseCurrency);
    const unmatchedBaseCents = toCashBase(amountCents - totalAllocatedCents);
    const baseAmountCents = clearedBaseCents + unmatchedBaseCents;
    let cashBaseCents = toCashBase(amountCents);
    let realizedFxCents = cashBaseCents - baseAmountCents;
    const paidIn = paymentCurrency ?? baseCurrency;
    if (!cashBaseCents && !baseAmountCents) throw new PaymentRefusedError(`This amount of ${paidIn} is worth less than the smallest amount of ${baseCurrency}, so there is nothing to pay. Pay it together with a larger amount.`);
    // the unmatched part goes to the deposits/prepayments account when there is one (BE-12)
    const advanceBaseCents = advance ? unmatchedBaseCents : 0;
    const offsetBaseCents = baseAmountCents - advanceBaseCents;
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
      if (isReceipt) throw new PaymentRefusedError('Tax is withheld at source only on payments to vendors');
      if (!Number.isFinite(withheld) || withheld < 0 || withheld >= amountCents) throw new PaymentRefusedError('The tax withheld is more than nothing and less than the payment');
      if (paymentRate !== 1 || realizedFxCents !== 0) throw new PaymentRefusedError('Tax withheld at source is in the home currency only for now');
      withholdingAccount = (await chartAccounts()).find((a: ChartAccount) => isWithholdingAccount(a));
      if (!withholdingAccount) throw new PaymentRefusedError('Add a liability account for tax withheld at source (for example "Tax withheld at source") first');
    }

    // BM-06: the two rates a foreign payment's entry uses: the document's on what it clears, the payment day's on the cash
    const bookedRate = foreignPayment ? rateUsedFor({ currency: paymentCurrency!, base: baseCurrency, rate: paymentRate, date: documentRate?.date || paymentDate, recorded: documentRate?.recorded }) : null;
    const cashRate = hasDayRate
      ? { currency: paymentCurrency!, base: baseCurrency, rate: settlementRate, date: paymentDate, source: (payload.paymentRateSource || 'typed') as RateUsed['source'] }
      : bookedRate;
    const rateOn = (r: RateUsed | null) => (r ? { rateUsedId: rateUsedId(r) } : {});

    // the number names the entry and its lines, and is taken after the last read: until then the entry stands without it
    const entryNamed = (paymentNumber: string) => {
      // each document is cleared under its own labels; the part held as an advance belongs to none yet
      const offsetLines = buildOffsetLines({ isReceipt, paymentNumber, offsetAccountId: resolvedOffsetAccountId, offsetBaseCents, hasAdvance: !!advance, cleared, rateOn, bookedRate, unappliedRate: cashRate });
      const advanceLines = advance && advanceBaseCents > 0 ? [{
        accountId: advance.id,
        amountCents: isReceipt ? -advanceBaseCents : advanceBaseCents,
        description: `${isReceipt ? 'Customer deposit' : 'Vendor prepayment'} held for Payment ${paymentNumber}`,
        ...rateOn(cashRate)
      }] : [];

      return withTotal({
        id: ledgerTxRef.id,
        uid,
        workspaceId,
        date: paymentDate,
        description: `Payment ${paymentNumber} (${paymentMethod.replace(/_/g, ' ')}) - ${entityName || memo || 'Payment'}`,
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
        lines: payeeLabels(cleared.flatMap(c => c.parts), amountCents, [
          {
            accountId: cashAccountId,
            amountCents: isReceipt ? cashBaseCents : -(cashBaseCents - withheld),
            description: `Cash ${isReceipt ? 'Debit' : 'Credit'} for Payment ${paymentNumber}`,
            ...rateOn(cashRate),
          },
          ...(withholdingAccount ? [{
            accountId: withholdingAccount.id,
            amountCents: -withheld,
            description: `Tax withheld at source for Payment ${paymentNumber}`
          }] : []),
          ...offsetLines,
          ...advanceLines,
          // more home currency received than booked is a gain (credit); more paid out is a loss (debit)
          ...(fxAccount ? [{
            accountId: fxAccount.id,
            amountCents: isReceipt ? -realizedFxCents : realizedFxCents,
            description: `${settlementRate === paymentRate ? 'Currency rounding difference' : 'Realized exchange ' + ((isReceipt ? realizedFxCents > 0 : realizedFxCents < 0) ? 'gain' : 'loss')} for Payment ${paymentNumber}`
          }] : [])
        ], hasLabels(cleared.map(c => c.parts)) ? [...offsetLines, ...advanceLines] : [], fxAccount?.id)
      });
    };
    const planned = entryNamed('');
    // A payment may carry a world through the documents it pays (their labels are copied to its lines).
    assertPostingOpen(paymentDate, wsData, uid, worldValuesOfEntry(planned as never, wsData as never));

    Object.assign(paymentData, { unappliedBaseCents: unmatchedBaseCents });
    if (hasDayRate || realizedFxCents !== 0) Object.assign(paymentData, { paymentExchangeRate: settlementRate });
    if (realizedFxCents !== 0) Object.assign(paymentData, { realizedFxCents });
    if (withheld || (payload.withholdingRatePercent === 0 && payload.withholdingCertificate)) Object.assign(paymentData, { // IL-02: a 0% certificate is still on Form 856
      withheldCents: withheld,
      ...(payload.withholdingRatePercent !== undefined ? { withholdingRatePercent: payload.withholdingRatePercent } : {}),
      ...(payload.withholdingCertificate ? { withholdingCertificate: payload.withholdingCertificate } : {}),
    });
    const balanceCustomers = new Set<string>();
    if (customerId) balanceCustomers.add(customerId);
    allocations.forEach((alloc, i) => {
      if (alloc.documentType === 'invoice' && allocDocs[i]?.partyId) balanceCustomers.add(String(allocDocs[i].partyId));
    });
    const balanceInvoices = docUpdates
      .filter(update => String((update.ref as { path?: string }).path || '').startsWith('invoices/'))
      .map(update => ({
        id: String((update.ref as { id?: string }).id || String((update.ref as { path?: string }).path || '').split('/').at(-1) || ''),
        data: update.updates,
        merge: true,
      }));
    const balancePlans: ContactBalancePlan[] = balanceCustomers.size > 0
      ? await prepareCustomerBalanceRefreshes(db, tx, workspaceId, [...balanceCustomers].map(customerKey => ({
        customerId: customerKey,
        overlay: {
          payments: [{ id: paymentId, data: paymentData as unknown as Record<string, unknown>, merge: false }],
          invoices: balanceInvoices,
          ...(ledgerReady && totalAllocatedCents > 0 ? {
            settlements: { payments: [{ sourceId: paymentId, date: paymentDate, cents: totalAllocatedCents, cleared: clearedBaseCents }] },
          } : {}),
        },
      })), wsData) : [];
    const save = async (paymentNumber: string) => {
      paymentData.number = paymentNumber;
      const ledgerTxData = entryNamed(paymentNumber);

      // 6. Stage writes
      for (const update of docUpdates) {
        tx.update(update.ref as Parameters<Transaction['update']>[0], update.updates);
      }
      tx.set(paymentRef, paymentData);
      await ledgerWrite(tx, ledgerTxRef, ledgerTxData);
      if (ledgerReady) {
        // EG-2: one payment-ledger row per allocation; the settled base is the applied part of the gross
        // (cash + withholding) less the unapplied part at the settlement rate, split by largest remainder
        const currency = paymentCurrency || baseCurrency;
        const side: AllocationSide = isReceipt ? 'receivable' : 'payable';
        const settledBaseCents = cashBaseCents - unmatchedBaseCents;
        const split = splitAllocations({ allocations, side, currency, baseCurrency, documentRate: paymentRate, settlementRate, settledBaseCents, clearedBaseCents: cleared.map(c => baseOf(c.parts)) });
        const fxLineIndex = fxAccount ? ledgerTxData.lines.findIndex((l: { accountId: string }) => l.accountId === fxAccount!.id) : -1;
        allocations.forEach((alloc, i) => recordAllocation(db, tx, {
          workspaceId, side, partyId: customerId || vendorId || allocDocs[i].partyId, documentType: alloc.documentType, documentId: alloc.documentId,
          kind: 'payment', sourceType: 'payment', sourceId: paymentId, operationId: paymentId, date: paymentDate,
          amountCents: alloc.amountCents, currency, documentRate: paymentRate, settlementRate, ...split[i],
          transactionId: ledgerTxRef.id, fxLineIndex: fxLineIndex >= 0 ? fxLineIndex : null, createdBy: uid, clearedLabels: partsToKeep(cleared[i].parts),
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

      stageCustomerBalanceRefresh(tx, balancePlans);
      return { paymentId, transactionId: ledgerTxRef.id, payment: paymentData as DocumentData, ledgerTransaction: ledgerTxData as DocumentData };
    };
    return { paymentId, ledgerTransaction: planned as DocumentData, save };
  }
}
