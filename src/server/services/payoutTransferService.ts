import { toStripeAmount } from '../../lib/stripeAmount';
import type Stripe from 'stripe';
import type { Firestore } from '../db/firestore';
import { writeServerAuditLog } from './auditLogService';
import { voidPayment } from './paymentVoidService';
import { VENDOR_PAYOUT_FEE_CENTS } from '../../lib/paymentVolumeFee';
import { planFor } from '../../lib/plans';
import { workspaceRole, type PeriodLockSettings } from '../../lib/periodLock';
import { stripeConnectionOf } from './onlinePaymentAccount';

/**
 * The bank transfer behind a vendor payout. The payment is saved first and the transfer is sent second, so the
 * payment carries where the transfer stands:
 *
 * - `pending`: saved, never sent;
 * - `sending`: handed to the processor, no answer stored yet, so the money may or may not have gone;
 * - `sent`: the processor's transfer id is on the payment;
 * - `refused`: certainly not sent, so the payment is voided and its bills open again.
 *
 * Only a certain "no" voids a payment. An unanswered send is repeated under the same processor key, which can never
 * pay twice, or looked up at the processor once that key may have expired.
 */
export type PayoutTransferState = 'pending' | 'sending' | 'sent' | 'refused';
export interface PayoutTransfer {
  state: PayoutTransferState;
  operationId: string;
  batchId: string;
  destination: string;
  /** The workspace's own connected Stripe account whose balance funds this transfer. */
  sourceAccountId?: string;
  firstAttemptAt?: string;
  lastAttemptAt?: string;
}

export type PayoutFailureCode = 'PAYOUT_REFUSED' | 'PAYOUT_NOT_UNDONE' | 'PAYOUT_UNCONFIRMED' | 'PAYOUT_VOIDED' | 'PAYOUT_VOIDED_UNKNOWN';
export class PayoutTransferError extends Error {
  constructor(message: string, readonly code: PayoutFailureCode) { super(message); this.name = 'PayoutTransferError'; }
}

/** The processor keeps a key for at least 24 hours; past this the same key could send a second transfer. */
const KEY_SAFE_MS = 23 * 3_600_000;
/** The daily check leaves an attempt alone until no request can still be running. */
const SETTLE_AFTER_MS = 3_600_000;

type StoredPayment = Record<string, unknown> & { payoutTransfer?: PayoutTransfer };
type Send = { workspaceId: string; uid: string; paymentId: string; operationId: string; destination: string; batchId: string };

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
const referenceOf = (payment: StoredPayment) => (typeof payment.referenceNumber === 'string' ? payment.referenceNumber : '');

/** The processor answered, and the answer is no. A conflict, a rate limit, a 5xx or silence is not an answer. */
export function isTransferRefusal(err: unknown): boolean {
  const { type, statusCode } = (err ?? {}) as { type?: unknown; statusCode?: unknown };
  return ['StripeInvalidRequestError', 'StripeCardError', 'StripeAuthenticationError', 'StripePermissionError'].includes(String(type))
    && typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500 && statusCode !== 409 && statusCode !== 429;
}

/** A payment saved before the state was stored: its transfer may have been tried already. */
function legacyTransfer(payment: StoredPayment, send: Send): PayoutTransfer {
  const batchId = /\((pob_[^)]+)\)/.exec(String(payment.memo || ''))?.[1] || send.batchId;
  return { state: 'sending', operationId: send.operationId, batchId, destination: send.destination, firstAttemptAt: String(payment.createdAt || '') || undefined };
}

async function connectedFundingAccount(db: Firestore, workspaceId: string): Promise<string | null> {
  const connection = await stripeConnectionOf(db, workspaceId);
  const id = connection?.externalAccountId?.trim();
  return id && connection?.status === 'connected' ? id : null;
}

async function findTransfer(stripe: Stripe, workspaceId: string, transfer: PayoutTransfer, since: string, sourceAccountId: string): Promise<string | null> {
  const from = Date.parse(since);
  const created = Number.isFinite(from) ? { created: { gte: Math.floor(from / 1000) - 300 } } : {};
  for await (const row of stripe.transfers.list({ destination: transfer.destination, limit: 100, ...created }, { stripeAccount: sourceAccountId })) {
    if (row.metadata?.operationId === transfer.operationId && row.metadata?.workspaceId === workspaceId) return row.id;
  }
  return null;
}

/**
 * A transfer tried earlier, looked up before the payment is undone. "Not there" only counts when this processor
 * account can still see the bank account it went to: after the processor account is switched the search is in
 * the wrong place, and undoing on it could pay the bill twice. Throws when it cannot tell.
 */
async function earlierTransfer(stripe: Stripe, workspaceId: string, transfer: PayoutTransfer, sourceAccountId: string): Promise<string | null> {
  const found = await findTransfer(stripe, workspaceId, transfer, transfer.firstAttemptAt!, sourceAccountId);
  if (!found) await stripe.accounts.retrieve(transfer.destination);
  return found;
}

async function markSent(db: Firestore, paymentId: string, transfer: PayoutTransfer, transferId: string): Promise<string> {
  return db.runTransaction(async tx => {
    const ref = db.collection('payments').doc(paymentId);
    const payment = (await tx.get(ref)).data() as StoredPayment | undefined;
    if (!payment) throw new Error('Payment not found');
    const saved = referenceOf(payment);
    if (saved) return saved;
    tx.update(ref, {
      reference: transferId,
      referenceNumber: transferId,
      memo: `Processor ACH payout (${transfer.batchId}) · ${transferId}`,
      payoutTransfer: { ...transfer, state: 'sent' },
    });
    const workspaceId = String(payment.workspaceId || '');
    const amountCents = Number(payment.amountCents || 0);
    const vendorId = String(payment.vendorId || '');
    const vendorName = String(payment.entityName || '');
    await writeServerAuditLog({
      workspaceId,
      uid: String(payment.uid || ''),
      email: '',
      action: 'VENDOR_PAYOUT_PAYMENT_EXECUTED',
      entityType: 'payment',
      entityId: paymentId,
      details: {
        description: `Sent vendor payout of ${amountCents} cents to ${vendorName} (batch ${transfer.batchId})`,
        payoutBatchId: transfer.batchId,
        paymentId,
        vendorId,
        vendorName,
        amountCents,
        payoutReference: transferId,
      },
      severity: 'info',
    }, { db, tx });
    return transferId;
  });
}

/** Certainly not sent, and nobody has tried again since: only then may the payment be undone. */
async function markRefused(db: Firestore, paymentId: string, transfer: PayoutTransfer): Promise<boolean> {
  return db.runTransaction(async tx => {
    const ref = db.collection('payments').doc(paymentId);
    const now = (await tx.get(ref)).data() as StoredPayment | undefined;
    if (!now || now.status === 'void' || referenceOf(now)) return false;
    if (now.payoutTransfer?.state !== transfer.state || now.payoutTransfer.lastAttemptAt !== transfer.lastAttemptAt) return false;
    tx.update(ref, { payoutTransfer: { ...transfer, state: 'refused' } });
    return true;
  });
}

/** Only a payout never handed to the processor, or refused by it, is known to have sent nothing. */
const voided = (state?: PayoutTransferState) => state === 'pending' || state === 'refused'
  ? new PayoutTransferError('This payout was voided, so nothing was sent. Start a new payout to pay the bill.', 'PAYOUT_VOIDED')
  : new PayoutTransferError('This payout was voided before the bank answered. Check the payment processor before paying this bill again.', 'PAYOUT_VOIDED_UNKNOWN');

const unconfirmed = () => new PayoutTransferError('The bank has not confirmed whether this payout went out. Check it again: it cannot be paid twice.', 'PAYOUT_UNCONFIRMED');

async function undo(db: Firestore, send: Send, transfer: PayoutTransfer, why: string): Promise<never> {
  if (!await markRefused(db, send.paymentId, transfer)) throw unconfirmed();
  try {
    await voidPayment(db, { workspaceId: send.workspaceId, uid: send.uid, paymentId: send.paymentId, reason: `Bank transfer refused: ${why}` });
  } catch (err) {
    console.error('[payouts] could not void a refused payout:', { workspaceId: send.workspaceId, paymentId: send.paymentId }, err);
    throw new PayoutTransferError('The bank transfer was refused and nothing was sent, but the payment could not be undone. Void it so the bill opens again.', 'PAYOUT_NOT_UNDONE');
  }
  throw new PayoutTransferError('The bank transfer was refused. Nothing was sent, and the bill is open again.', 'PAYOUT_REFUSED');
}

/** Send the transfer of a saved payout, or answer with the one already sent. Throws `PayoutTransferError`. */
export async function sendPayoutTransfer(db: Firestore, stripe: Stripe, send: Send, plan: string): Promise<string> {
  const ref = db.collection('payments').doc(send.paymentId);
  const fundingAccount = await connectedFundingAccount(db, send.workspaceId);
  // Voiding reads and writes the same row, so a payment is either voided or being sent, never both.
  const claim = await db.runTransaction(async tx => {
    const payment = (await tx.get(ref)).data() as StoredPayment | undefined;
    if (!payment || payment.workspaceId !== send.workspaceId) throw new Error('Payment not found');
    if (referenceOf(payment)) return { payment, sent: referenceOf(payment) };
    if (payment.status === 'void') throw voided(payment.payoutTransfer?.state);
    if (!payment.currency) throw new Error('This payment has no currency, so its transfer cannot be sent.');
    const before = payment.payoutTransfer ?? legacyTransfer(payment, send);
    const now = new Date().toISOString();
    // A refused transfer is known not to exist, so its next try is a first one.
    const firstAttemptAt = before.state === 'sending' && before.firstAttemptAt ? before.firstAttemptAt : now;
    // A payout already handed to the processor without a funding account was sent from the platform balance.
    // Keep that context (or leave it unconfirmed) instead of guessing the connected account for an old attempt.
    const inferredFunding = before.state === 'sending' ? undefined : fundingAccount;
    const sourceAccountId = before.sourceAccountId || inferredFunding || undefined;
    const transfer: PayoutTransfer = { ...before, state: 'sending', ...(sourceAccountId ? { sourceAccountId } : {}), firstAttemptAt, lastAttemptAt: now };
    tx.update(ref, { payoutTransfer: transfer });
    return { payment, before, transfer };
  });
  if (!claim.transfer) return claim.sent!;
  const { payment, before, transfer } = claim;
  const triedBefore = before!.state === 'sending';
  // U-2: vendor payouts use the workspace's own connected Stripe balance, never the platform balance.
  if (!transfer.sourceAccountId) {
    if (triedBefore) throw unconfirmed();
    return undo(db, send, transfer, 'This workspace needs a connected Stripe account to fund vendor payouts.');
  }

  if (triedBefore && Date.now() - Date.parse(transfer.firstAttemptAt!) > KEY_SAFE_MS) {
    const found = await findTransfer(stripe, send.workspaceId, transfer, transfer.firstAttemptAt!, transfer.sourceAccountId).catch(() => { throw unconfirmed(); });
    if (found) return markSent(db, send.paymentId, transfer, found);
  }

  const amount = Number(payment!.amountCents);
  const stripeAmount = toStripeAmount(amount, String(payment!.currency));
  if (stripeAmount === null) {
    if (triedBefore) throw unconfirmed();
    return undo(db, send, transfer, `This amount cannot be sent in ${String(payment!.currency)}.`);
  }
  let transferId: string;
  try {
    transferId = (await stripe.transfers.create({
      amount: stripeAmount,
      currency: String(payment!.currency).toLowerCase(),
      destination: transfer.destination,
      description: `Vendor payout (${transfer.batchId}) to ${String(payment!.entityName || '')}`,
      metadata: {
        workspaceId: send.workspaceId,
        vendorId: String(payment!.vendorId || ''),
        payoutBatchId: transfer.batchId,
        operationId: transfer.operationId,
        // A payment without the marker was first sent with this quote; the same key must repeat it exactly.
        platformFeeCents: String(payment!.payoutTransferMetadataVersion === 1 ? 0 : Math.min(amount, VENDOR_PAYOUT_FEE_CENTS[planFor(plan).id])),
      },
    }, { idempotencyKey: `payout_${send.workspaceId}_${transfer.operationId}`.slice(0, 255), stripeAccount: transfer.sourceAccountId })).id;
  } catch (err) {
    if (!isTransferRefusal(err)) throw unconfirmed();
    if (triedBefore) {
      // This "no" answers this try (a wrong key, say), not an earlier one that never answered.
      const found = await earlierTransfer(stripe, send.workspaceId, transfer, transfer.sourceAccountId).catch(() => { throw unconfirmed(); });
      if (found) return markSent(db, send.paymentId, transfer, found);
      // An empty lookup does not prove the earlier try sent nothing: it may still be running.
      // Keep the payment and its unknown outcome until the daily settlement reconciles it.
      throw unconfirmed();
    }
    return undo(db, send, transfer, messageOf(err));
  }
  // The money is out: if this write fails, checking again finds the same transfer.
  return markSent(db, send.paymentId, transfer, transferId).catch(() => { throw unconfirmed(); });
}

/** The person who made the payout, or the workspace owner once that person may no longer void payments. */
async function voidingUser(db: Firestore, workspaceId: string, creator: string): Promise<string> {
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() as PeriodLockSettings | undefined;
  return ['owner', 'accountant', 'bookkeeper'].includes(workspaceRole(workspace, creator)) ? creator : String(workspace?.uid || creator);
}

/**
 * Daily: payouts whose screen was closed, or whose server stopped, before an answer was stored. One the processor
 * has gets its transfer id; one it does not have is voided, so its bill is open again.
 */
export async function settleUnconfirmedPayouts(db: Firestore, stripe: Stripe, now = Date.now()): Promise<{ sent: number; undone: number; left: number }> {
  const result = { sent: 0, undone: 0, left: 0 };
  const rows = await db.collection('payments').where('payoutTransfer.state', 'in', ['pending', 'sending', 'refused']).get();
  for (const doc of rows.docs) {
    const payment = doc.data() as StoredPayment;
    const transfer = payment.payoutTransfer!;
    if (payment.status === 'void' || referenceOf(payment)) continue;
    const at = Date.parse(transfer.lastAttemptAt || String(payment.createdAt || ''));
    if (!(now - at > SETTLE_AFTER_MS)) continue;
    const workspaceId = String(payment.workspaceId);
    try {
      // Never infer a funding account for a payout already attempted: an old sending payout with no
      // sourceAccountId went from the platform balance and stays pending reconciliation.
      const sourceAccountId = transfer.sourceAccountId;
      if (transfer.state === 'sending' && !sourceAccountId) {
        result.left++;
        console.error('[payouts] cannot check a payout without its original funding account:', doc.id);
        continue;
      }
      const found = transfer.state === 'sending' ? await earlierTransfer(stripe, workspaceId, transfer, sourceAccountId!) : null;
      if (found) { await markSent(db, doc.id, transfer, found); result.sent++; continue; }
      await undo(db, { workspaceId, uid: await voidingUser(db, workspaceId, String(payment.uid)), paymentId: doc.id, ...transfer }, transfer, 'the processor has no such transfer');
    } catch (err) {
      if (err instanceof PayoutTransferError && err.code === 'PAYOUT_REFUSED') result.undone++;
      else { result.left++; console.error('[payouts] still unconfirmed:', doc.id, messageOf(err)); }
    }
  }
  for (const id of await unrecordedPayouts(db)) console.error('[payouts] no transfer state, check the processor by hand:', id);
  return result;
}

/** The transfer state is stored on every payout saved from this day (#1522). */
const STATE_STORED_FROM = '2026-12-23';

/**
 * Payouts saved before the transfer state was stored, with no transfer id: nothing says where they were sent,
 * so they are not touched, only logged for a person to check. Newer rows always have the state, so a payment
 * typed in today with the same memo is not one of these.
 */
export async function unrecordedPayouts(db: Firestore): Promise<string[]> {
  const rows = await db.collection('payments').where('paymentMethod', '==', 'vendor_payout').get();
  return rows.docs.filter(doc => {
    const payment = doc.data() as StoredPayment;
    const saved = String(payment.createdAt || '');
    return !payment.payoutTransfer && !referenceOf(payment) && payment.status !== 'void' && saved !== '' && saved < STATE_STORED_FROM
      && String(payment.memo || '').startsWith('Processor ACH payout');
  }).map(doc => doc.id);
}

/** The daily job. Nothing to settle without a processor. */
export async function runDailyPayoutSettlement(): Promise<void> {
  const { getStripe } = await import('./stripeService');
  let stripe: Stripe;
  try { stripe = getStripe(); } catch { return; }
  const { left } = await settleUnconfirmedPayouts((await import('../db/firestore')).getDb(), stripe);
  if (left) throw new Error(`${left} vendor payout${left === 1 ? '' : 's'} still unconfirmed`);
}
