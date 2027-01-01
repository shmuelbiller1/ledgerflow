import express from 'express';
import { nonempty, positiveInt, z } from '../../lib/validation';
import type { Firestore } from '../db/firestore';
import { getDb, validateWorkspaceMember } from '../db/firestore';
import { committedPaymentReplay, createPaymentIdempotent, PaymentApplyError } from '../services/paymentService';

import { commandRefusalStatus, serviceRefusalCode } from '../http/serverKit';
import { getDateInTimezoneISO } from '../../lib/calendarDate';
import { isIsoDate } from '../../lib/warehouseRecordUtils';
import { AuthenticatedRequest, requireWorkspaceRole } from './workspaceRoutes';
import { roleInWorkspace } from '../middleware/requireLedgerWriter';
import { CreditError } from '../services/creditService';
import { DepositError } from '../services/depositService';
import { writeServerAuditLog } from '../services/auditLogService';
import { doorHandler } from '../../areas/platform/server/authz/door';
import { isAuthzRefusal } from '../../areas/platform/server/authz/errors';

import { summarizePaymentVolume } from '../../lib/paymentVolumeFee';
import { getStripe, type Stripe } from '../services/stripeService';
import { PayoutTransferError, sendPayoutTransfer } from '../services/payoutTransferService';
import { PaymentRefusedError } from '../services/paymentOffsetLines';
import { amountMoved } from '../../lib/openParts';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { booksCurrency } from '../../lib/bookCurrency';
import { executeCommand } from '../utils/commandExecutor';
import {
  paymentApplyCommand, paymentCreditApplyCommand, paymentCreditRefundCommand, paymentCreditsAutoApplyCommand,
  paymentDepositCommand, paymentReceiveCommand, paymentVoidCommand,
} from '../commands/payments';
import type { CommandExecutionOutcome } from '../commands/types';

export const paymentRouter = express.Router();


/**
 * POST /api/v1/payments: record a payment and apply it to open documents. The registered
 * `payment.receive` command owns the schema, the role and period gates, the replay-safe posting and
 * the audit line; this keeps the legacy address, body and `{ status: 'success', data }` answer, and
 * still accepts the database the route's tests inject. `handleCreatePayment` stays exported for the
 * two suites that call it directly (atomicity, audit F4/F5).
 */
function paymentAnswer(outcome: CommandExecutionOutcome, sendRemittance: boolean, workspaceId: unknown): { status: number; body: unknown } {
  // `replayed` is part of the answer: a retry says so, as the route's own idempotent path did
  if (outcome.ok) return { status: 200, body: { status: 'success', data: { ...(outcome.data as Record<string, unknown>), replayed: outcome.replayed } } };
  const message = outcome.message;
  if (outcome.error instanceof z.ZodError) {
    return { status: 400, body: { status: 'error', message: 'Invalid payment payload', details: outcome.error.issues } };
  }
  // a missing workspace is refused before any schema is read: the legacy body said the same, in words
  if (!String(workspaceId || '').trim()) {
    return { status: 400, body: { status: 'error', message: 'Invalid payment payload', details: [{ path: ['workspaceId'], message: 'Required' }] } };
  }
  if (outcome.code === 'INVALID_OPERATION_ID') {
    return { status: 400, body: { status: 'error', message: 'Invalid payment operation ID' } };
  }
  if (outcome.status === 403) return { status: 403, body: { status: 'error', message } };
  if (outcome.status === 409) return { status: 409, body: { status: 'error', message } };
  if (outcome.status === 404) return { status: 404, body: { status: 'error', message } };
  if (outcome.code === 'PERIOD_LOCKED') {
    // the legacy answer to a closed period on this route was a 400 carrying the lock's wording
    return { status: 400, body: { status: 'error', message } };
  }
  return { status: 400, body: { status: 'error', message: sendRemittance && !message ? 'The payment could not be recorded' : message } };
}

export async function handleCreatePayment(req: express.Request, res: express.Response, dbOverride?: Firestore) {
  const authReq = req as Partial<AuthenticatedRequest>;
  if (!authReq.user?.uid) return res.status(401).json({ status: 'error', message: 'Sign in required' });
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  // `operationId` reached this route in the body as well as in a header; the command's input is strict
  const { operationId: _bodyOperationId, ...input } = body;
  await executeCommand(req, res, {
    definition: paymentReceiveCommand,
    workspaceId: String(body.workspaceId || ''),
    input,
    formatResponse: outcome => paymentAnswer(outcome, body.sendRemittance === true, body.workspaceId),
  }, dbOverride ? { getDb: () => dbOverride } : undefined);
}

paymentRouter.post('/', async (req, res) => {
  await handleCreatePayment(req, res);
});



// The roles these five writes always required, checked before the body is read (the commands check
// them again, and before the period: the same order the route middleware had).
const ledgerWriters = requireWorkspaceRole(['owner', 'accountant', 'bookkeeper']);

// Credit notes / vendor credits: apply to an open invoice / bill, or refund.
// The command owns the schema, the role check, the date and the audit line inside the service's own
// transaction; these two addresses keep their `{ status: 'success', data }` / `{ status: 'error' }` answer.
const creditAnswer = (outcome: CommandExecutionOutcome): { status: number; body: unknown } => outcome.ok
  ? { status: 200, body: { status: 'success', data: outcome.data } }
  : outcome.error instanceof z.ZodError
    ? { status: 400, body: { status: 'error', message: 'Invalid request', details: outcome.error.issues } }
    : outcome.error instanceof CreditError
      ? { status: outcome.error.status, body: { status: 'error', message: outcome.error.message } }
      : { status: 400, body: { status: 'error', message: outcome.message } };

paymentRouter.post('/credits/apply', ledgerWriters, async (req, res) => {
  await executeCommand(req, res, {
    definition: paymentCreditApplyCommand,
    workspaceId: String((req.body as { workspaceId?: unknown } | undefined)?.workspaceId || ''),
    input: req.body,
    formatResponse: creditAnswer,
  });
});

paymentRouter.post('/credits/refund', ledgerWriters, async (req, res) => {
  await executeCommand(req, res, {
    definition: paymentCreditRefundCommand,
    workspaceId: String((req.body as { workspaceId?: unknown } | undefined)?.workspaceId || ''),
    input: req.body,
    formatResponse: creditAnswer,
  });
});

// BE-06: every open credit (of one customer/vendor, or all) to their open invoices/bills, oldest first
paymentRouter.post('/credits/auto-apply', ledgerWriters, async (req, res) => {
  await executeCommand(req, res, {
    definition: paymentCreditsAutoApplyCommand,
    workspaceId: String((req.body as { workspaceId?: unknown } | undefined)?.workspaceId || ''),
    input: req.body,
    formatResponse: (outcome) => {
      if (outcome.ok) return { status: 200, body: { status: 'success', data: outcome.data } };
      if (outcome.error instanceof z.ZodError) return { status: 400, body: { status: 'error', message: 'Invalid request', details: outcome.error.issues } };
      if (outcome.error instanceof CreditError) return { status: outcome.error.status, body: { status: 'error', message: outcome.error.message } };
      return { status: 500, body: { status: 'error', message: 'The credits could not be applied', details: outcome.message } };
    },
  });
});

// Make deposit: payments waiting in Undeposited Funds go to the bank in one entry
paymentRouter.post('/deposits', ledgerWriters, async (req, res) => {
  await executeCommand(req, res, {
    definition: paymentDepositCommand,
    workspaceId: String((req.body as { workspaceId?: unknown } | undefined)?.workspaceId || ''),
    input: req.body,
    formatResponse: (outcome) => {
      if (outcome.ok) return { status: 200, body: { status: 'success', data: outcome.data } };
      if (outcome.error instanceof z.ZodError) return { status: 400, body: { status: 'error', message: 'Invalid request', details: outcome.error.issues } };
      if (outcome.error instanceof DepositError) return { status: outcome.error.status, body: { status: 'error', message: outcome.error.message } };
      return { status: 400, body: { status: 'error', message: outcome.message } };
    },
  });
});

/**
 * #1228: what `/:paymentId/apply` and `/:paymentId/void` share. The workspace comes from the body and the payment
 * from the path (a body `paymentId` never wins). The answer: 200 with the data; 400 for a bad request; the apply
 * service's own status; 403 for a guard's refusal and 409 for a closed period, decided by the refusal's code, never
 * by words in its message; otherwise 400. The payout run keeps its own route and answers.
 */
function paymentOnPath(req: express.Request) {
  return {
    workspaceId: String((req.body as { workspaceId?: unknown } | undefined)?.workspaceId || ''),
    input: { ...(req.body as Record<string, unknown>), paymentId: String((req.params as Record<string, string>).paymentId) },
  };
}

function paymentCommandResponse(outcome: CommandExecutionOutcome) {
  if (outcome.ok) return { status: 200, body: { status: 'success', data: outcome.data } };
  if (outcome.error instanceof z.ZodError) return { status: 400, body: { status: 'error', message: 'Invalid request', details: outcome.error.issues } };
  if (outcome.error instanceof PaymentApplyError) return { status: outcome.error.status, body: { status: 'error', message: outcome.error.message } };
  const refused = commandRefusalStatus(outcome) ?? commandRefusalStatus({ code: serviceRefusalCode(outcome.error) });
  if (refused) return { status: refused, body: { status: 'error', message: outcome.message } };
  return { status: 400, body: { status: 'error', message: outcome.message } };
}

// registered last: '/:paymentId/apply' must not catch '/credits/apply'
/** BE-12, K-18: apply a payment's unapplied part (a deposit or prepayment) to invoices or bills. */
paymentRouter.post('/:paymentId/apply', async (req, res) => {
  await executeCommand(req, res, {
    definition: paymentApplyCommand,
    ...paymentOnPath(req),
    formatResponse: paymentCommandResponse,
  });
});

/** EG-2 step 4: void a payment: its entries reversed, its ledger rows reversed, its documents due again. A retry posts nothing. */
paymentRouter.post('/:paymentId/void', async (req, res) => {
  await executeCommand(req, res, {
    definition: paymentVoidCommand,
    ...paymentOnPath(req),
    formatResponse: paymentCommandResponse,
  });
});

const payoutRunItemSchema = z.object({
  vendorId: nonempty,
  vendorName: nonempty,
  amountCents: positiveInt,
  operationId: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
  allocations: z.array(z.object({
    documentId: nonempty,
    documentType: z.literal('bill'),
    amountCents: positiveInt,
  })).min(1),
}).strict();

const payoutRunSchema = z.object({
  workspaceId: nonempty,
  cashAccountId: nonempty,
  paymentDate: z.string().refine(isIsoDate, 'paymentDate must be YYYY-MM-DD').optional(),
  payouts: z.array(payoutRunItemSchema).min(1).max(200),
}).strict();

/** Strategy 4: Processor-backed vendor ACH/bank payouts initiated directly from a payment run. */
/** The per-payout failure text the screen may show: a typed payout outcome maps to its stable wording (never the raw exception, which can carry processor/DB detail), a typed 4xx refusal keeps its crafted message, and anything else is one stable string. The detail is logged server-side by the caller. */
function payoutItemMessage(itemErr: unknown): string {
  if (itemErr instanceof PayoutTransferError) {
    switch (itemErr.code) {
      case 'PAYOUT_VOIDED': return 'This payout was voided, so nothing was sent. Start a new payout to pay the bill.';
      case 'PAYOUT_VOIDED_UNKNOWN': return 'This payout was voided before the bank answered. Check the payment processor before paying this bill again.';
      case 'PAYOUT_UNCONFIRMED': return 'The bank has not confirmed whether this payout went out. Check it again: it cannot be paid twice.';
      case 'PAYOUT_REFUSED': return 'The bank transfer was refused. Nothing was sent, and the bill is open again.';
      case 'PAYOUT_NOT_UNDONE': return 'The bank transfer was refused and nothing was sent, but the payment could not be undone. Void it so the bill opens again.';
    }
  }
  // A crafted payment refusal (approval needed, wrong details) keeps its sentence: it is the caller-facing
  // reason, written for this screen — unlike the raw processor/DB errors genericised below.
  if (itemErr instanceof PaymentRefusedError) return itemErr.message;
  const status = (itemErr as { status?: unknown } | null)?.status;
  if (typeof status === 'number' && status >= 400 && status < 500 && itemErr instanceof Error) return itemErr.message;
  return 'This payout could not be sent. Check the payout details and try again.';
}

export async function handlePayoutRun(
  req: express.Request,
  res: express.Response,
  deps?: { db?: Firestore; stripe?: Stripe },
) {
  const authReq = req as unknown as Partial<AuthenticatedRequest>;
  if (!authReq.user?.uid) return res.status(401).json({ status: 'error', message: 'Sign in required' });
  const rawWorkspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : '';
  if (!rawWorkspaceId) {
    return res.status(400).json({ status: 'error', message: 'Invalid payout run payload: workspaceId required' });
  }

  try {
    const db = deps?.db ?? getDb();
    // A bearer token may have been issued before an admin grant was revoked. The membership
    // validator refreshes that grant and returns the same effective identity for the role check.
    const { data: wsData, user: currentUser } = await validateWorkspaceMember(db, rawWorkspaceId, authReq.user);
    authReq.user = currentUser;
    // PAY-1: payouts are limited to a workspace owner or accountant signed in as a person with
    // fresh two-step verification. A platform-admin override does not bypass the role, API-key
    // refusal or aal2; bookkeepers and viewers are refused.
    const userRole = roleInWorkspace(wsData, authReq.user.uid);
    if (userRole !== 'owner' && userRole !== 'accountant') {
      return res.status(403).json({ status: 'error', code: 'ROLE_REQUIRED', message: 'Forbidden: requires owner or accountant role' });
    }
    if (authReq.user.developerWorkspaceId || authReq.user.usedApiKeyId || authReq.user.aal !== 'aal2') {
      return res.status(403).json({ status: 'error', code: 'TWO_STEP_REQUIRED', message: 'High-risk payouts require a workspace owner or accountant signed in as a person with two-step verification.' });
    }

    const parsed = payoutRunSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ status: 'error', message: 'Invalid payout run payload', details: parsed.error.issues });
    const { workspaceId, cashAccountId, paymentDate, payouts } = parsed.data;

    let stripe: Stripe;
    try {
      stripe = deps?.stripe ?? getStripe();
    } catch (stripeErr) {
      return res.status(503).json({
        status: 'error',
        code: 'PROCESSOR_NOT_CONFIGURED',
        message: stripeErr instanceof Error ? stripeErr.message : 'Live bank payouts require a configured payment processor.',
      });
    }

    const wsTimezone = typeof wsData?.timezone === 'string' ? wsData.timezone : undefined;
    const effectiveDate = paymentDate || getDateInTimezoneISO(new Date(), wsTimezone);
    const payoutBatchId = `pob_${effectiveDate.replace(/-/g, '')}_${payouts[0].operationId.slice(-8)}`;
    const plan = String(wsData?.plan || 'free');

    const uniqueVendorIds = Array.from(new Set(payouts.map(p => p.vendorId)));
    const vendorSnaps = uniqueVendorIds.length > 0
      ? await db.getAll(...uniqueVendorIds.map(id => db.collection('vendors').doc(id)))
      : [];
    const vendorById = new Map<string, Record<string, unknown>>();
    for (const snap of vendorSnaps) {
      if (snap.exists) vendorById.set(snap.id, (snap.data() || {}) as Record<string, unknown>);
    }

    // Validate every target before the first payment or processor call. A missing target in a later
    // item must not leave an earlier item paid, and a foreign target must never be discovered only
    // after that item's payment was booked.
    const billIds = Array.from(new Set(payouts.flatMap(item => item.allocations.map(allocation => allocation.documentId))));
    const billSnaps = billIds.length > 0
      ? await db.getAll(...billIds.map(id => db.collection('bills').doc(id)))
      : [];
    const billById = new Map<string, Record<string, unknown> | undefined>();
    for (const snap of billSnaps) billById.set(snap.id, snap.exists ? (snap.data() || {}) : undefined);
    for (const item of payouts) {
      const replayFingerprint = {
        workspaceId, uid: authReq.user.uid, vendorId: item.vendorId, amountCents: item.amountCents,
        paymentDate: effectiveDate, cashAccountId, allocations: item.allocations,
      };
      let replayForItem: Record<string, unknown> | null = null;
      try {
        replayForItem = await committedPaymentReplay(db, workspaceId, item.operationId, authReq.user.uid, replayFingerprint);
      } catch { /* let the item loop report a mismatched idempotency key */ }
      if (replayForItem) continue;
      const vendor = vendorById.get(item.vendorId);
      if (!vendor) return res.status(404).json({ status: 'error', message: 'Payout vendor not found' });
      if (vendor.workspaceId !== workspaceId) {
        return res.status(403).json({ status: 'error', message: 'Forbidden: a payout vendor belongs to another workspace' });
      }
      for (const allocation of item.allocations) {
        const document = billById.get(allocation.documentId);
        if (!document) return res.status(404).json({ status: 'error', message: 'Payout bill not found' });
        if (document.workspaceId !== workspaceId) {
          return res.status(403).json({ status: 'error', message: 'Forbidden: a payout document belongs to another workspace' });
        }
        if (document.vendorId !== item.vendorId) {
          return res.status(422).json({ status: 'error', message: 'The payout bill belongs to a different vendor' });
        }
      }
    }

    const completed: Array<{
      vendorId: string;
      vendorName: string;
      paymentId: string;
      amountCents: number;
      platformFeeCents: number;
      payoutReference: string;
    }> = [];
    const failed: Array<{ vendorId: string; vendorName: string; message: string; code?: string }> = [];
    let legacyOnlyFailures = true;
    let totalDisbursedCents = 0;
    const totalPlatformFeeCents = 0;
    const books = booksCurrency(wsData as Record<string, unknown>);
    /** A payout's amount in the books' currency: its ledger entry, or an older saved payment at its own rate. */
    const baseCentsOf = (result: { ledgerTransaction?: Parameters<typeof amountMoved>[0]; payment?: Record<string, unknown> } | undefined, stored: Record<string, unknown>, itemAmount: number) => {
      const fromLedger = amountMoved(result?.ledgerTransaction || {});
      if (fromLedger > 0) return fromLedger;
      const payment = result?.payment || stored;
      const currency = String(payment.currency || books).toUpperCase();
      const amount = Number(payment.amountCents ?? itemAmount);
      if (!Number.isSafeInteger(amount) || amount <= 0) return 0;
      if (currency === books) return amount;
      const rawRate = payment.paymentExchangeRate ?? payment.exchangeRate;
      const rate = rawRate === undefined || rawRate === null || rawRate === '' ? Number.NaN : Number(rawRate);
      if (!Number.isFinite(rate) || rate <= 0) throw new Error('The payout payment has no exchange rate for its currency');
      return convertMinorUnits(amount, rate, currency, books);
    };

    for (const item of payouts) {
      try {
        const fp = {
          workspaceId,
          uid: authReq.user.uid,
          vendorId: item.vendorId,
          amountCents: item.amountCents,
          paymentDate: effectiveDate,
          cashAccountId,
          allocations: item.allocations,
        };
        const requireConnectDest = () => {
          const v = vendorById.get(item.vendorId);
          const dest = v && typeof v.stripeConnectAccountId === 'string' ? v.stripeConnectAccountId.trim() : '';
          if (!dest) {
            throw new PaymentRefusedError(`Vendor "${item.vendorName}" has no connected payout account (stripeConnectAccountId). Use "Pay and download bank file" until connected.`);
          }
          return dest;
        };
        const sendTransfer = (paymentId: string, destination: string) => sendPayoutTransfer(db, stripe, {
          workspaceId, uid: authReq.user!.uid, paymentId, operationId: item.operationId, destination, batchId: payoutBatchId,
        }, plan);
        const recordDone = (paymentId: string, payoutReference: string, baseCents: number) => {
          completed.push({
            vendorId: item.vendorId,
            vendorName: item.vendorName,
            paymentId,
            amountCents: item.amountCents,
            platformFeeCents: 0,
            payoutReference,
          });
          totalDisbursedCents += baseCents;
          // Transfers send the full amount and collect no platform fee.
        };

        const replay = await committedPaymentReplay(db, workspaceId, item.operationId, authReq.user.uid, fp);
        if (replay) {
          const r = replay as { paymentId?: string; id?: string; referenceNumber?: string; payment?: Record<string, unknown>; ledgerTransaction?: Parameters<typeof amountMoved>[0] };
          const pid = String(r.paymentId || r.id || item.operationId);
          const storedSnap = await db.collection('payments').doc(pid).get();
          const stored = (storedSnap.exists ? storedSnap.data() : r.payment) || {};
          const kept = (stored.payoutTransfer as { destination?: string } | undefined)?.destination;
          const ref = await sendTransfer(pid, stored.status === 'void' || stored.referenceNumber || kept ? kept || '' : requireConnectDest());
          recordDone(pid, ref, baseCentsOf(r, stored, item.amountCents));
          continue;
        }

        const vendorDoc = vendorById.get(item.vendorId);
        if (!vendorDoc || vendorDoc.workspaceId !== workspaceId) {
          throw new Error(`Vendor "${item.vendorName}" does not belong to this workspace.`);
        }
        const dest = requireConnectDest();
        const created = await createPaymentIdempotent(
          db,
          {
            workspaceId,
            uid: authReq.user.uid,
            amountCents: item.amountCents,
            paymentDate: effectiveDate,
            cashAccountId,
            paymentMethod: 'vendor_payout',
            memo: `Processor ACH payout (${payoutBatchId})`,
            vendorId: item.vendorId,
            entityName: item.vendorName,
            allocations: item.allocations,
          },
          item.operationId,
          fp,
          { payoutTransferMetadataVersion: 1, payoutTransfer: { state: 'pending', operationId: item.operationId, batchId: payoutBatchId, destination: dest } },
        ) as { paymentId?: string; id?: string; payment?: Record<string, unknown>; ledgerTransaction?: Parameters<typeof amountMoved>[0] };
        const pid = String(created.paymentId || created.id || item.operationId);
        const ref = await sendTransfer(pid, dest);
        recordDone(pid, ref, baseCentsOf(created, {}, item.amountCents));
      } catch (itemErr) {
        if (isAuthzRefusal(itemErr)) throw itemErr;
        console.error('[Payout run] payout item failed:', { vendorId: item.vendorId, operationId: item.operationId }, itemErr);
        const typedFailure = itemErr instanceof PayoutTransferError || typeof (itemErr as { status?: unknown } | null)?.status === 'number';
        if (typedFailure) legacyOnlyFailures = false;
        failed.push({
          vendorId: item.vendorId,
          vendorName: item.vendorName,
          message: payoutItemMessage(itemErr),
          // what the screen does next: check again, start a new payout, or neither
          ...(itemErr instanceof PayoutTransferError ? { code: itemErr.code } : {}),
        });
      }
    }

    if (completed.length > 0) {
      await writeServerAuditLog({
        workspaceId,
        uid: authReq.user.uid,
        email: authReq.user.email || '',
        action: 'VENDOR_PAYOUT_RUN_EXECUTED',
        entityType: 'payment',
        entityId: payoutBatchId,
        details: {
          description: `Executed vendor ACH payout batch ${payoutBatchId} (${completed.length} sent)`,
          payoutBatchId,
          completedCount: completed.length,
          failedCount: failed.length,
          totalDisbursedCents,
          totalPlatformFeeCents,
        },
        severity: 'info',
      }, { db });
    }

    const allCompleted = completed.length === payouts.length;
    const allFailed = completed.length === 0;
    const uncertain = failed.some(item => item.code === 'PAYOUT_UNCONFIRMED' || item.code === 'PAYOUT_VOIDED_UNKNOWN');
    const voided = failed.some(item => item.code === 'PAYOUT_VOIDED');
    // An older per-item failure without a typed payout outcome keeps the legacy 200 answer.
    const legacyItemFailure = allFailed && legacyOnlyFailures;
    const httpStatus = allCompleted || legacyItemFailure ? 200 : !allFailed ? 207 : uncertain ? 502 : voided ? 409 : 422;
    res.status(httpStatus).json({
      status: allCompleted || legacyItemFailure ? 'success' : allFailed ? 'error' : 'partial',
      payoutBatchId,
      completed,
      failed,
      totalDisbursedCents,
      totalPlatformFeeCents,
    });
  } catch (err) {
    if (isAuthzRefusal(err)) throw err;
    const message = err instanceof Error ? err.message : String(err);
    // the refusal's code decides the status: a stranger's attempt to pay vendors is a 403, as it always was,
    // and it no longer depends on the guard's wording surviving into the message (and a vendor named
    // "Forbidden Textiles" no longer turns a plain 400 into a 403)
    const refused = commandRefusalStatus({ code: serviceRefusalCode(err) });
    if (refused) return res.status(refused).json({ status: 'error', message });
    const typedStatus = (err as { status?: unknown } | null)?.status;
    if (typeof typedStatus === 'number' && typedStatus >= 400 && typedStatus < 500) {
      return res.status(400).json({ status: 'error', message });
    }
    console.error('[Payout run] failed:', err);
    res.status(500).json({ status: 'error', message: 'An internal server error occurred.' });
  }
}

paymentRouter.post('/payout-run', doorHandler({
  action: 'payments.payout.run',
  targetRecords: {
    table: 'bills',
    ids: (req) => {
      const payouts = (req.body as { payouts?: unknown } | undefined)?.payouts;
      if (!Array.isArray(payouts)) return [];
      const ids: Array<string | undefined> = [];
      for (const item of payouts) {
        const allocations = (item as { allocations?: unknown } | null)?.allocations;
        if (!Array.isArray(allocations)) continue;
        for (const allocation of allocations) {
          const documentId = (allocation as { documentId?: unknown } | null)?.documentId;
          ids.push(typeof documentId === 'string' ? documentId : undefined);
        }
      }
      return ids;
    },
  },
}, (req, res) => handlePayoutRun(req, res)));

/** Recorded monthly payment metadata by currency; not processor settlement or verified fee income. */
paymentRouter.get('/volume-summary', async (req, res) => {
  const authReq = req as unknown as Partial<AuthenticatedRequest>;
  if (!authReq.user?.uid) return res.status(401).json({ status: 'error', message: 'Sign in required' });
  const workspaceId = String(req.query.workspaceId || '');
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  if (!workspaceId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return res.status(400).json({ status: 'error', message: 'workspaceId and YYYY-MM month are required' });
  }
  try {
    const db = getDb();
    const { data: wsData, user: currentUser } = await validateWorkspaceMember(db, workspaceId, authReq.user);
    authReq.user = currentUser;
    const snap = await db.collection('payments').where('workspaceId', '==', workspaceId).get();
    const rows = snap.docs.map(d => d.data() as Record<string, unknown>);
    const byCurrency = new Map<string, Record<string, unknown>[]>();
    let unknownCurrencyCount = 0, invalidAmountCount = 0, unknownDateCount = 0;
    for (const row of rows) {
      if (row.status === 'void' || row.status === 'failed') continue;
      const rawDate = row.paymentDate || row.date;
      if (typeof rawDate !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(rawDate) || !isIsoDate(rawDate.slice(0, 10))) { unknownDateCount++; continue; }
      if (rawDate.slice(0, 7) !== month) continue;
      const raw = row.amountCents;
      const amount = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
      if (!Number.isSafeInteger(amount) || amount < 0) { invalidAmountCount++; continue; }
      if (amount === 0) continue;
      const currency = typeof row.currency === 'string' && /^[a-zA-Z]{3}$/.test(row.currency) ? row.currency.toUpperCase() : null;
      if (!currency) { unknownCurrencyCount++; continue; }
      const group = byCurrency.get(currency) ?? [];
      group.push(row);
      byCurrency.set(currency, group);
    }
    const summariesByCurrency = [...byCurrency.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([currency, payments]) => {
      const { platformFeesEarnedCents, ...summary } = summarizePaymentVolume(payments as never, month, String(wsData?.plan || 'free'));
      // These are recorded metadata, not evidence of settled or earned revenue. The old plan
      // allowance has no approved currency/scope and is not enforced.
      return { ...summary, currency, recordedPlatformFeeCents: platformFeesEarnedCents, includedVolumeCents: null };
    });
    // Preserve a single-currency compatibility answer only when the entire input can be attributed.
    // Never combine yen, fils, cents or unknown historical currencies in a single amount.
    const summary = summariesByCurrency.length === 1 && unknownCurrencyCount === 0 && invalidAmountCount === 0 && unknownDateCount === 0 ? summariesByCurrency[0] : null;
    res.json({ status: 'success', summary, summariesByCurrency, unknownCurrencyCount, invalidAmountCount, unknownDateCount,
      currencyAndDateCoverageComplete: unknownCurrencyCount === 0 && invalidAmountCount === 0 && unknownDateCount === 0,
      note: 'Card and bank categories describe recorded methods, not necessarily processed payments. Recorded fees and volumes are not reconciled processor settlement; refunds, disputes and incomplete records can change the outcome.' });
  } catch (err) {
    const refused = commandRefusalStatus({ code: serviceRefusalCode(err) });
    if (refused) return res.status(refused).json({ status: 'error', message: err instanceof Error ? err.message : String(err) });
    console.error('[Payment volume] summary failed:', err);
    res.status(500).json({ status: 'error', message: 'The payment summary could not be built' });
  }
});
