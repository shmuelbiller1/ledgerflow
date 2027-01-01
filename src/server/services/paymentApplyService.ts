import { inOneSaving } from '../db/oneSaving';
import { createHash } from 'node:crypto';
import { BILL_PAID_BEFORE_APPROVAL, billAwaitsApproval } from './billApprovalGuard';
import { ledgerCreate } from './ledgerDoor';
import { deriveScopedOperationKey } from '../utils/idempotency';
import { openAmountCents, recordsClearedBaseCents, settledStatus } from '../../lib/documentMath';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { writeServerAuditLog } from './auditLogService';
import type { ChartAccount, Transaction as LedgerTransaction } from '../../types';
import { assertPostingOpen, workspaceRole, worldValuesOfEntry, namedWorlds } from '../../lib/periodLock';
import { formatMoney as formatCurrency } from '../../lib/moneyFormat';
import type { DocumentReference, Firestore, Transaction as DbTransaction } from '../db/firestore';
import {
  ALLOCATION_OPERATIONS,
  allocationLedgerReady,
  assertApplicationDate,
  liveStoredRowsOfSource,
  recordAllocation,
  splitAllocations,
  type AllocationSide,
} from './allocationLedger';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import { prepareCustomerBalanceRefreshes, stageCustomerBalanceRefresh, type ContactBalancePlan } from '../../areas/accounting/server/contactBalanceRefresh';
/** The books' currency, or a refusal: these amounts are kept in it, so there is no dollar default. */
function bookCurrency(workspace: { currency?: unknown } | undefined): string {
  const code = bookCurrencyFrom(workspace);
  if (!code) throw new PaymentApplyError(409, BOOK_CURRENCY_MISSING);
  return code;
}

import { inChartOrder } from '../../lib/accountUtils';
import { baseOf, partsToKeep, withTotal, type OpenPart } from '../../lib/openParts';
import { documentOpen, takeFrom } from './openAmounts';
import { effectiveDocument } from '../../areas/accounting/server/postedState';
import { accountToClear, addedUp, linesOfParts, payeeLabels, paymentFxAccount, PaymentApplyError } from './paymentOffsetLines';

export { PaymentApplyError } from './paymentOffsetLines';

function applyResult(paymentId: string, appliedCents: number, unappliedCents: number, transactionId: string | null, currency: string) {
  return { paymentId, appliedCents, unappliedCents, transactionId, currency };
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
}, outerTx?: DbTransaction) {
  const requestHash = createHash('sha256').update(JSON.stringify({ paymentId: input.paymentId, allocations: input.allocations, date: input.date })).digest('hex');
  const ledgerReady = await allocationLedgerReady(db, outerTx);
  return inOneSaving(db, outerTx, async (tx) => {
    const { workspaceId, uid, paymentId, allocations, date } = input;
    // per attempt (a serializable retry starts again from here)
    const operationRef = ledgerReady && input.operationId ? db.collection(ALLOCATION_OPERATIONS).doc(deriveScopedOperationKey(workspaceId, 'PAYMENT_APPLY', `${paymentId}:${input.operationId}`)) : null;
    const operationId = input.operationId || db.collection(ALLOCATION_OPERATIONS).doc().id;
    const wsSnap = await tx.get(db.collection('workspaces').doc(workspaceId));
    if (!wsSnap.exists) throw new PaymentApplyError(404, 'Workspace not found');
    const wsData = wsSnap.data() || {};
    if (!['owner', 'accountant', 'bookkeeper'].includes(workspaceRole(wsData, uid))) throw new PaymentApplyError(403, 'Only owners, accountants and bookkeepers apply payments');
    try {
      // Whole-book precheck before reading documents; the worlds of the payment and its documents are checked below.
      assertPostingOpen(date, wsData, uid, namedWorlds(input, wsData));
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

    const baseCurrency = bookCurrency(wsData);
    const paymentCurrency = String(payment.currency || baseCurrency);
    const rate = typeof payment.exchangeRate === 'number' && payment.exchangeRate > 0 ? payment.exchangeRate : 1;
    const docUpdates: Array<{ ref: DocumentReference; updates: Record<string, unknown> }> = [];
    const chart = inChartOrder((await tx.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId))).docs.map(d => ({ ...d.data(), id: d.id } as ChartAccount)));
    const cleared: Array<{ parts: OpenPart[]; accountId?: string }> = [];
    const allocDocs: Array<{ partyId: string | null; dueCents: number }> = [];
    const worldSources: Array<Record<string, unknown>> = [payment as Record<string, unknown>];
    for (const alloc of allocations) {
      if (alloc.documentType !== wanted) throw new PaymentApplyError(400, `A payment ${received ? 'received' : 'made'} is applied to ${wanted}s`);
      const ref = db.collection(received ? 'invoices' : 'bills').doc(alloc.documentId);
      const overlay = (await tx.get(ref)).data();
      if (!overlay || overlay.workspaceId !== workspaceId) throw new PaymentApplyError(404, `Document ${alloc.documentId} not found`);
      const doc = (await effectiveDocument(db, tx, workspaceId, received ? 'invoices' : 'bills', alloc.documentId, overlay)).doc;
      worldSources.push(doc as Record<string, unknown>);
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
      const due = openAmountCents(doc);
      allocDocs.push({ partyId: (received ? doc.customerId : doc.vendorId) || null, dueCents: due });
      if (alloc.amountCents > due) throw new PaymentApplyError(409, `${doc.number || alloc.documentId} has only ${formatCurrency(due, paymentCurrency)} left to pay`);
      const paid = (Number(doc.amountPaidCents) || 0) + alloc.amountCents;
      const open = await documentOpen(db, tx, { workspaceId, type: alloc.documentType, id: alloc.documentId, document: doc, books: baseCurrency, chart, mappings: wsData.defaultAccountMappings, ledgerReady });
      const parts = takeFrom(open, alloc.amountCents);
      cleared.push({ parts, ...(open.accountId ? { accountId: open.accountId } : {}) });
      docUpdates.push({ ref, updates: {
        amountPaidCents: paid,
        settledByRecordsCents: (Number(doc.settledByRecordsCents) || 0) + alloc.amountCents,
        settledByRecordsBaseCents: recordsClearedBaseCents(doc, baseCurrency) + baseOf(parts),
        status: settledStatus(doc, paid),
        updatedAt: new Date().toISOString(),
      } });
    }

    try {
      assertPostingOpen(date, wsData, uid, worldSources.flatMap(source => worldValuesOfEntry(source as never, wsData as never)));
    } catch (err) {
      throw new PaymentApplyError(409, err instanceof Error ? err.message : String(err));
    }
    // the money waited in Customer Deposits / Vendor Prepayments: move it to A/R or A/P now
    const heldIn = String(payment.advanceAccountId || payment.offsetAccountId || '');
    const offset = String(payment.offsetAccountId || '');
    const clearedBase = cleared.reduce((sum, c) => sum + baseOf(c.parts), 0);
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
          .filter(l => l.accountId === heldIn).reduce((s, l) => s + lineAmount(l, e, baseCurrency), 0), 0);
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
        const posted = (received ? -1 : 1) * (original[0].lines || []).filter(l => l.accountId === offset).reduce((sum, l) => sum + lineAmount(l, original[0], baseCurrency), 0);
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
    // each document is cleared under its own labels, on the account its own entry stands on, else on the payment's
    const lines = addedUp(cleared.flatMap(c => linesOfParts(c.parts, received ? -1 : 1, accountToClear(c.accountId || offset))));
    const sameAccount = heldIn === offset && lines.every(line => line.accountId === offset);
    if (heldIn && offset && (!sameAccount || difference !== 0)) {
      if (difference !== 0) {
        applicationFxAccount = paymentFxAccount(chart, true);
        if (!applicationFxAccount) throw new PaymentApplyError(409, 'Add an exchange gain/loss or rounding account to apply this advance without changing its booked amount');
      }
      const description = `Payment ${payment.number || paymentId} applied (${received ? 'customer deposit' : 'vendor prepayment'})`;
      const clearedLines = sameAccount ? [] : lines.map(line => ({ ...line, description }));
      const { TransactionValidator } = await import('../../kernel/validation/TransactionValidator');
      ledgerTx = await TransactionValidator.validateAndPrepare(
        withTotal({
          id: db.collection('transactions').doc().id, workspaceId, uid, date, description, currency: baseCurrency, exchangeRate: 1,
          status: 'completed', type: 'actual',
          metadata: { type: 'payment-application', paymentId, documents: allocations.map(a => a.documentId) },
          // DIM-1: release the exact historical carrying amount, clear the exact
          // document remainder, and book their difference without touching cash.
          lines: payeeLabels(cleared.flatMap(c => c.parts), total, [
            ...(sameAccount
              ? [{ accountId: offset, amountCents: (received ? 1 : -1) * difference, description }]
              : [{ accountId: heldIn, amountCents: (received ? 1 : -1) * releasedBase, description },
                 ...clearedLines]),
            ...(applicationFxAccount ? [{ accountId: applicationFxAccount.id, amountCents: (received ? -1 : 1) * difference, description: 'Currency rounding or exchange difference on advance application' }] : []),
          ], clearedLines),
        }),
        { workspaceId, user: { uid }, wsData }, undefined, tx,
      ) as unknown as Record<string, unknown>;
    }

    const applyCustomers = new Set<string>();
    if (received) {
      if (typeof partyId === 'string' && partyId) applyCustomers.add(partyId);
      for (const doc of allocDocs) if (doc.partyId) applyCustomers.add(doc.partyId);
    }
    const applyInvoices = docUpdates
      .filter(update => String((update.ref as { path?: string }).path || '').startsWith('invoices/'))
      .map(update => ({
        id: String((update.ref as { id?: string }).id || String((update.ref as { path?: string }).path || '').split('/').at(-1) || ''),
        data: update.updates,
        merge: true,
      }));
    const nextAllocations = [...(payment.allocations || []), ...allocations];
    const linkedCents = nextAllocations.reduce((sum, allocation) => sum + (Number((allocation as { amountCents?: unknown }).amountCents) || 0), 0);
    // An older advance can have no customer/vendor field; only the allocations link it to a party.
    const legacyUnlinked = received ? !payment.customerId : !payment.vendorId;
    const applyBalancePlans: ContactBalancePlan[] = applyCustomers.size > 0
      ? await prepareCustomerBalanceRefreshes(db, tx, workspaceId, [...applyCustomers].map(customerKey => ({
        customerId: customerKey,
        overlay: {
          payments: [{
            id: paymentId,
            data: {
              ...(payment as Record<string, unknown>),
              ...(legacyUnlinked ? { amountCents: linkedCents } : {}),
              allocations: nextAllocations,
              unappliedCents: unapplied - total,
              unappliedBaseCents: heldBase - releasedBase,
            },
            merge: true,
          }],
          invoices: applyInvoices,
          ...(ledgerReady ? { settlements: { payments: [{ sourceId: paymentId, date, cents: total, cleared: clearedBase }] } } : {}),
        },
      })), wsData) : [];

    for (const u of docUpdates) tx.update(u.ref, u.updates);
    tx.update(paymentRef, {
      allocations: [...(payment.allocations || []), ...allocations],
      unappliedCents: unapplied - total,
      unappliedBaseCents: heldBase - releasedBase,
      updatedAt: new Date().toISOString(),
    });
    if (ledgerTx) ledgerCreate(tx, db.collection('transactions').doc(String(ledgerTx.id)), { ...ledgerTx, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    stageCustomerBalanceRefresh(tx, applyBalancePlans);
    const result = applyResult(paymentId, total, unapplied - total, (ledgerTx?.id as string) || null, paymentCurrency);
    if (ledgerReady) {
      // EG-2: one advance_application row per allocation, dated the application date, at the advance's rate
      const side: AllocationSide = received ? 'receivable' : 'payable';
      const split = splitAllocations({ allocations, side, currency: paymentCurrency, baseCurrency, documentRate: rate, settlementRate: rate, settledBaseCents: releasedBase, clearedBaseCents: cleared.map(c => baseOf(c.parts)) });
      const fxLineIndex = applicationFxAccount && ledgerTx ? (ledgerTx.lines as Array<{ accountId: string }>).findIndex(l => l.accountId === applicationFxAccount!.id) : -1;
      allocations.forEach((alloc, i) => recordAllocation(db, tx, {
        workspaceId, side, partyId: partyId || allocDocs[i].partyId, documentType: alloc.documentType, documentId: alloc.documentId,
        kind: 'advance_application', sourceType: 'payment', sourceId: paymentId, operationId, date,
        amountCents: alloc.amountCents, currency: paymentCurrency, documentRate: rate, settlementRate: rate, ...split[i],
        transactionId: result.transactionId, fxLineIndex: fxLineIndex >= 0 ? fxLineIndex : null, createdBy: uid, clearedLabels: partsToKeep(cleared[i].parts),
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
