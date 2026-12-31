/**
 * A customer paid an invoice online through its payment link (K-11: /i/:token → Stripe Checkout).
 * Stripe's webhook calls this once per event. The money is recorded exactly like a payment a
 * person records (paymentService.createPaymentInTransaction): a payment record, the invoice's
 * paid amount and status, and one ledger entry in the home currency. It lands in a "Stripe
 * Clearing" account (Stripe pays out to the bank later, minus its fees). Replays of the same
 * event do nothing; a payment in another currency than the invoice's is not booked.
 * INT-7: money above what is still due (the invoice was paid by hand meanwhile, or twice online) is never applied
 * twice: it is the customer's credit, kept in Customer Deposits (created on first use, so A/R never goes below
 * zero), and the payment is flagged for refund review with a notice to the books' people.
 */
import { fromStripeAmount } from '../../lib/stripeAmount';
import { documentCurrency } from '../../lib/bookCurrency';
import { createHash, randomUUID } from 'node:crypto';
import type { DocumentData, Firestore } from '../db/firestore';
import { createPaymentInTransaction } from './paymentService';
import { notify } from './notificationService';
import { stripeConnectionOf } from './onlinePaymentAccount';
import { advanceAccount } from '../../lib/advancePayments';
import type { ChartAccount } from '../../types';
import type { DomainEventEnvelope } from '../events/domainEvents';
import { runImmediateInternalSubscribers, recordWorkspaceEventWatermark } from '../events/internalSubscribers';
import { schedulePostCommitOutboxDrain, stageDomainEventsInTx } from '../events/outboxDispatcher';
import { logger } from '../utils/logger';
import { calculateAmountDue } from '../../lib/documentMath';
import { formatTzDate } from '../../lib/calendarDate';
import { currencyDigits, minorToMajor } from '../../lib/currencyMinorUnits';

export interface StripeInvoiceSession {
  id: string;
  payment_status?: string | null;
  amount_total?: number | null;
  currency?: string | null;
  payment_intent?: string | { id?: string } | null;
  metadata?: Record<string, string> | null;
}


/** Only sessions created with one explicitly selected rail can identify the paid method from metadata.
 * Older mixed-rail sessions are unknown: never silently classify them as cards. */
export function checkoutRail(session: StripeInvoiceSession): 'card' | 'us_bank_account' | null {
  if (session.metadata?.railSelectionVersion !== '1') return null;
  const rail = session.metadata.rail;
  return rail === 'card' || rail === 'us_bank_account' ? rail : null;
}

export type OnlinePaymentResult =
  | { status: 'recorded'; paymentId: string; overpaidCents?: number }
  | { status: 'already_processed' | 'pending' | 'not_found' | 'currency_mismatch' | 'nothing_due' };

const MAX_FALLBACK_ACCOUNT_ATTEMPTS = 32;

function deterministicPaymentAccountId(
  workspaceId: string,
  kind: 'stripe_clearing' | 'customer_deposits',
  attempt: number,
): string {
  const base = `${workspaceId}_${kind}`;
  if (attempt === 0) return base;
  const suffix = createHash('sha256')
    .update(`ledgerflow:${kind}:${workspaceId}:${attempt}`)
    .digest('hex')
    .slice(0, 12);
  return `${base}_${suffix}`;
}

function isAlreadyExistsError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; message?: unknown };
  if (candidate.code === 6 || candidate.code === '23505' || candidate.code === 'ALREADY_EXISTS') return true;
  return typeof candidate.message === 'string' && /ALREADY_EXISTS|already exists|duplicate key/i.test(candidate.message);
}

async function runAtomicPaymentAccountInit<T>(
  db: Firestore,
  work: (tx: Parameters<Parameters<Firestore['runTransaction']>[0]>[0]) => Promise<T>,
): Promise<T> {
  for (let retry = 0; ; retry++) {
    try {
      return await db.runTransaction(work);
    } catch (error) {
      if (!isAlreadyExistsError(error) || retry >= 3) throw error;
    }
  }
}

function findWorkspaceClearingAccount(
  docs: ReadonlyArray<{ id: string; data: () => DocumentData }>,
  chosen: unknown,
): string | undefined {
  if (typeof chosen === 'string' && docs.some(d => d.id === chosen)) return chosen;
  const existing = docs.find(d => {
    const a = d.data();
    return String(a.type).toLowerCase() === 'asset' && (a.subtype === 'payment_clearing' || /stripe/i.test(String(a.name || '')));
  });
  return existing?.id;
}

/**
 * The workspace's Stripe clearing account, created on first use: the one on the Stripe connection when it is set there,
 * so payments, fees and payouts all meet in one account.
 */
export async function clearingAccountId(db: Firestore, workspaceId: string): Promise<string> {
  const chosen = (await stripeConnectionOf(db, workspaceId))?.metadata?.cashAccountId;
  const accounts = await db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get();
  const found = findWorkspaceClearingAccount(accounts.docs, chosen);
  if (found) return found;

  return runAtomicPaymentAccountInit(db, async tx => {
    const txAccounts = await tx.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId));
    const txFound = findWorkspaceClearingAccount(txAccounts.docs, chosen);
    if (txFound) return txFound;

    for (let attempt = 0; attempt <= MAX_FALLBACK_ACCOUNT_ATTEMPTS; attempt++) {
      const candidateId = deterministicPaymentAccountId(workspaceId, 'stripe_clearing', attempt);
      const candidateRef = db.collection('chartAccounts').doc(candidateId);
      const existingAtId = await tx.get(candidateRef);
      if (existingAtId.exists) {
        if (existingAtId.data()?.workspaceId === workspaceId) return candidateId;
        continue;
      }
      tx.create(candidateRef, {
        id: candidateId, uid: 'system', workspaceId, name: 'Stripe Clearing', code: '1015', type: 'asset', subtype: 'cash', category: 'Cash',
        description: 'Online card payments received, until Stripe pays them out to the bank', isSystem: false,
        createdAt: new Date().toISOString(),
      });
      return candidateId;
    }
    throw new Error('Could not allocate Stripe clearing account');
  });
}

/** INT-7: where a customer's overpayment waits — the chart's Customer Deposits account, created on first use. */
async function ensureCustomerDeposits(db: Firestore, workspaceId: string, mappings?: Record<string, string | undefined>): Promise<void> {
  const chart = (await db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get()).docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
  if (advanceAccount(chart, 'received', mappings)) return;

  await runAtomicPaymentAccountInit(db, async tx => {
    const txChart = (await tx.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId))).docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
    if (advanceAccount(txChart, 'received', mappings)) return;

    for (let attempt = 0; attempt <= MAX_FALLBACK_ACCOUNT_ATTEMPTS; attempt++) {
      const candidateId = deterministicPaymentAccountId(workspaceId, 'customer_deposits', attempt);
      const candidateRef = db.collection('chartAccounts').doc(candidateId);
      const existingAtId = await tx.get(candidateRef);
      if (existingAtId.exists) {
        if (existingAtId.data()?.workspaceId === workspaceId) return;
        continue;
      }
      tx.create(candidateRef, {
        id: candidateId, uid: 'system', workspaceId, name: 'Customer Deposits', code: '2150', type: 'liability', category: 'Current Liabilities',
        description: 'Money customers paid before or above an invoice, until it is applied or refunded', isSystem: false,
        createdAt: new Date().toISOString(),
      });
      return;
    }
    throw new Error('Could not allocate Customer Deposits account');
  });
}

/** A Customer Deposits account was missing when the overpayment was found inside the transaction: try again. */
class RetryOverpayment extends Error {}

export async function recordStripeInvoicePayment(db: Firestore, eventId: string, eventType: string, session: StripeInvoiceSession): Promise<OnlinePaymentResult> {
  const invoiceId = session.metadata?.invoiceId;
  const eventRef = db.collection('stripeProcessedEvents').doc(eventId);
  // every outcome is kept, with the workspace when known, for Settings → Incoming events (K-37)
  const markEvent = (note: string, workspaceId?: string) => eventRef.set({ id: eventId, type: eventType, sessionId: session.id, note, outcome: note, ...(workspaceId ? { workspaceId } : {}), ...(invoiceId ? { invoiceId: String(invoiceId) } : {}), processedAt: new Date().toISOString() });
  if ((await eventRef.get()).exists) return { status: 'already_processed' };

  const invoiceRef = db.collection('invoices').doc(String(invoiceId || ''));
  const invoice = invoiceId ? (await invoiceRef.get()).data() : undefined;
  if (!invoice || !invoice.workspaceId || (session.metadata?.workspaceId && session.metadata.workspaceId !== invoice.workspaceId)) {
    await markEvent('invoice_not_found');
    return { status: 'not_found' };
  }
  const workspaceId = String(invoice.workspaceId);
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() || {};

  if (session.payment_status !== 'paid') {
    // A late pending event must not overwrite the state of an already settled session. Check and
    // write under the same serializable transaction as settlement, including historical events.
    const pending = await db.runTransaction(async t => {
      if ((await t.get(eventRef)).exists) return 'already_processed' as const;
      const events = await t.get(db.collection('stripeProcessedEvents').where('workspaceId', '==', workspaceId).where('sessionId', '==', session.id));
      const earlierPaid = events.docs.find(event => ['recorded', 'recorded_overpaid'].includes(String(event.data().outcome || '')));
      const current = (await t.get(invoiceRef)).data();
      const outcome = earlierPaid ? 'already_processed' : 'pending';
      const now = new Date().toISOString();
      if (outcome === 'pending' && current && calculateAmountDue(current as DocumentData) > 0) {
        t.update(invoiceRef, { paymentStatus: 'pending_settlement', updatedAt: now });
      }
      t.set(eventRef, { id: eventId, type: eventType, sessionId: session.id, outcome, note: outcome, workspaceId, invoiceId: invoiceRef.id, processedAt: now });
      return outcome;
    });
    return { status: pending };
  }

  const invoiceCurrency = documentCurrency(invoice, workspace).toLowerCase();
  if (String(session.currency || '').toLowerCase() !== invoiceCurrency) {
    logger.warn('online payment currency differs from the invoice; not booked', { workspaceId, invoiceId, sessionId: session.id });
    await markEvent('currency_mismatch', workspaceId);
    return { status: 'currency_mismatch' };
  }

  const paidCents = Math.max(0, fromStripeAmount(Number(session.amount_total) || 0, invoiceCurrency) ?? 0);
  if (paidCents <= 0) {
    await markEvent('nothing_paid', workspaceId);
    return { status: 'nothing_due' };
  }
  const cashAccountId = await clearingAccountId(db, workspaceId);
  // INT-7: an actual overpayment needs a deposits account. Create it only after the session has
  // passed the transactional duplicate check; a replay must not create unrelated chart accounts.
  const mappings = workspace.defaultAccountMappings as Record<string, string | undefined> | undefined;
  const paymentIntent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
  const rail = checkoutRail(session);
  const quotedFee = session.metadata?.platformFeeCents;
  const feeCents = typeof quotedFee === 'string' && /^\d+$/.test(quotedFee) ? Number(quotedFee) : Number.NaN;
  const validFee = rail && Number.isSafeInteger(feeCents) && feeCents >= 0 && feeCents <= paidCents;
  const today = formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');

  const run = () => db.runTransaction(async (t) => {
    if ((await t.get(eventRef)).exists) return null;
    // The existing successful event is committed in the same serializable transaction as its
    // payment. Checking session identity here also protects historical events without a migration;
    // pending/failed events do not count as settled. Conflicting concurrent transactions retry.
    const events = await t.get(db.collection('stripeProcessedEvents').where('workspaceId', '==', workspaceId).where('sessionId', '==', session.id));
    const earlierPaid = events.docs.find(event => ['recorded', 'recorded_overpaid'].includes(String(event.data().outcome || '')));
    if (earlierPaid) {
      const paymentId = earlierPaid.data().paymentId;
      t.set(eventRef, { id: eventId, type: eventType, outcome: 'already_processed', sessionId: session.id, workspaceId, invoiceId: invoiceRef.id,
        ...(paymentId ? { paymentId } : {}), processedAt: new Date().toISOString() });
      return null;
    }
    // what is due now, inside the transaction: a payment recorded by hand a moment ago counts
    const current = (await t.get(invoiceRef)).data() || invoice;
    const due = calculateAmountDue(current as DocumentData);
    const overpaidCents = Math.max(0, paidCents - due);
    if (overpaidCents > 0) {
      const chart = (await t.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId))).docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
      if (!advanceAccount(chart, 'received', mappings)) throw new RetryOverpayment();
    }
    const payment = await createPaymentInTransaction(db, t, {
      workspaceId,
      uid: 'system',
      paymentDate: today,
      amountCents: paidCents,
      paymentMethod: rail === 'us_bank_account' ? 'bank_transfer' : rail === 'card' ? 'card' : 'other',
      referenceNumber: paymentIntent || session.id,
      memo: `Paid online (Stripe ${session.id})`,
      customerId: invoice.customerId ? String(invoice.customerId) : undefined,
      entityName: String(invoice.customerName || ''),
      cashAccountId,
      // anything above what is due stays on the payment as unapplied (a credit for the customer)
      allocations: due > 0 ? [{ documentId: invoiceRef.id, documentType: 'invoice', amountCents: Math.min(paidCents, due) }] : [],
    });
    t.update(db.collection('payments').doc(payment.paymentId), {
      metadata: { stripeSessionId: session.id, rail: rail ?? 'unknown', ...(validFee ? { platformFeeCents: feeCents } : {}) },
    });
    if (overpaidCents > 0) {
      t.update(db.collection('payments').doc(payment.paymentId), {
        refundReview: { status: 'open', overpaidCents, invoiceId: invoiceRef.id, reason: due > 0 ? 'paid_more_than_due' : 'invoice_already_paid', flaggedAt: new Date().toISOString() },
      });
    }
    const nowIso = new Date().toISOString();
    const outboxEnvelope: DomainEventEnvelope = {
      id: `evt_${randomUUID().replace(/-/g, '')}`,
      type: 'payment.received',
      version: 1,
      workspaceId,
      actorUid: 'system',
      commandName: 'payment.online',
      entityType: 'payment',
      entityId: payment.paymentId,
      occurredAt: nowIso,
      idempotencyKey: eventId,
      payload: {
        paymentId: payment.paymentId,
        invoiceId: invoiceRef.id,
        amountCents: paidCents,
        source: 'stripe_checkout',
      },
    };
    const preLeaseToken = randomUUID();
    const preClaimedLeases = new Map<string, string>([[outboxEnvelope.id, preLeaseToken]]);
    stageDomainEventsInTx(db, t, [outboxEnvelope], { preClaimedLeases });
    t.set(eventRef, { id: eventId, type: eventType, sessionId: session.id, paymentId: payment.paymentId, outcome: overpaidCents > 0 ? 'recorded_overpaid' : 'recorded', workspaceId, invoiceId: invoiceRef.id, currency: invoiceCurrency.toUpperCase(), amountCents: paidCents, ...(overpaidCents > 0 ? { overpaidCents } : {}), processedAt: nowIso });
    return { ...payment, overpaidCents, outboxEnvelope, preClaimedLeases };
  });
  let result: Awaited<ReturnType<typeof run>>;
  try {
    result = await run();
  } catch (err) {
    if (!(err instanceof RetryOverpayment)) throw err;
    // The transaction found a genuine overpayment without its account: create it and retry.
    await ensureCustomerDeposits(db, workspaceId, mappings);
    result = await run();
  }
  if (!result) return { status: 'already_processed' };
  recordWorkspaceEventWatermark(result.outboxEnvelope);
  const { preCompletedByEvent } = await runImmediateInternalSubscribers(db, [result.outboxEnvelope]);
  schedulePostCommitOutboxDrain(db, [result.outboxEnvelope.id], {
    preCompletedByEvent,
    preClaimedLeases: result.preClaimedLeases,
  });
  if (result.overpaidCents > 0) {
    const cur = documentCurrency(invoice, workspace).toUpperCase();
    const money = (cents: number) => `${minorToMajor(cents, cur).toFixed(currencyDigits(cur))} ${cur}`;
    await notify(db, {
      workspaceId, kind: 'payment.received', workspace, recordId: result.paymentId, eventKey: `refund-review:${result.paymentId}`,
      title: `Overpaid online: ${money(result.overpaidCents)} to review for a refund`,
      message: `${String(invoice.customerName || 'A customer')} paid ${money(paidCents)} online for invoice ${String(invoice.number || invoiceRef.id)}, ${money(result.overpaidCents)} more than was due. It is kept as the customer's credit (Customer Deposits) and was not applied twice; refund it or apply it to another invoice.`,
    }).catch(err => logger.warn('refund review notice not sent', { workspaceId, paymentId: result?.paymentId, error: err instanceof Error ? err.message : String(err) }));
  }
  return { status: 'recorded', paymentId: result.paymentId, ...(result.overpaidCents > 0 ? { overpaidCents: result.overpaidCents } : {}) };
}
