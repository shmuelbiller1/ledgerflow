import express from 'express';
import { nonempty, positiveInt, z } from '../../lib/validation';
import type { Firestore } from '../db/firestore';
import { getDb, validateWorkspaceMember } from '../db/firestore';
import { committedPaymentReplay, createPaymentIdempotent, PaymentApplyError } from '../services/paymentService';

import { commandRefusalStatus, serviceRefusalCode } from '../http/serverKit';
import { getDateInTimezoneISO } from '../../lib/calendarDate';
import { isIsoDate } from '../../lib/warehouseRecordUtils';
import { getWorkspaceUserRole, AuthenticatedRequest, requireWorkspaceRole } from './workspaceRoutes';
import { CreditError } from '../services/creditService';
import { DepositError } from '../services/depositService';
import { writeServerAuditLog } from '../services/auditLogService';

import { summarizePaymentVolume } from '../../lib/paymentVolumeFee';
import { getStripe, type Stripe } from '../services/stripeService';
import { PayoutTransferError, sendPayoutTransfer } from '../services/payoutTransferService';
import { executeCommand } from '../utils/commandExecutor';
import {
  paymentApplyCommand, paymentCreditApplyCommand, paymentCreditRefundCommand, paymentCreditsAutoApplyCommand,
  paymentDepositCommand, paymentReceiveCommand, paymentVoidCommand,
} from '../commands/payments';
import type { CommandExecutionOutcome } from '../commands/types';

export const paymentRouter = express.Router();


function paymentAnswer(outcome: CommandExecutionOutcome, sendRemittance: boolean, workspaceId: unknown): { status: number; body: unknown } {
  if (outcome.ok) return { status: 200, body: { status: 'success', data: { ...(outcome.data as Record<string, unknown>), replayed: outcome.replayed } } };
  const message = outcome.message;
  if (outcome.error instanceof z.ZodError) {
    return { status: 400, body: { status: 'error', message: 'Invalid payment payload', details: outcome.error.issues } };
  }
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
    return { status: 400, body: { status: 'error', message } };
  }
  return { status: 400, body: { status: 'error', message: sendRemittance && !message ? 'The payment could not be recorded' : message } };
}

export async function handleCreatePayment(req: express.Request, res: express.Response, dbOverride?: Firestore) {
  const authReq = req as Partial<AuthenticatedRequest>;
  if (!authReq.user?.uid) return res.status(401).json({ status: 'error', message: 'Sign in required' });
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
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



const ledgerWriters = requireWorkspaceRole(['owner', 'accountant', 'bookkeeper']);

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

paymentRouter.post('/:paymentId/apply', async (req, res) => {
  await executeCommand(req, res, {
    definition: paymentApplyCommand,
    ...paymentOnPath(req),
    formatResponse: paymentCommandResponse,
  });
});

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
    const { data: wsData } = await validateWorkspaceMember(db, rawWorkspaceId, authReq.user);
    if (!authReq.user.admin) {
      const userRole = await getWorkspaceUserRole(db, rawWorkspaceId, authReq.user.uid);
      if (!['owner', 'accountant', 'bookkeeper'].includes(userRole)) {
        return res.status(403).json({ status: 'error', message: 'Forbidden: requires owner, accountant, or bookkeeper role' });
      }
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

    const completed: Array<{
      vendorId: string;
      vendorName: string;
      paymentId: string;
      amountCents: number;
      platformFeeCents: number;
      payoutReference: string;
    }> = [];
    const failed: Array<{ vendorId: string; vendorName: string; message: string; code?: string }> = [];
    let totalDisbursedCents = 0;
    const totalPlatformFeeCents = 0;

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
            throw new Error(`Vendor "${item.vendorName}" has no connected payout account (stripeConnectAccountId). Use "Pay and download bank file" until connected.`);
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
          const r = replay as { paymentId?: string; id?: string; referenceNumber?: string; payment?: Record<string, unknown>; ledgerTransaction?: { totalAmountCents?: number } };
          const pid = String(r.paymentId || r.id || item.operationId);
          const storedSnap = await db.collection('payments').doc(pid).get();
          const stored = (storedSnap.exists ? storedSnap.data() : r.payment) || {};
          const kept = (stored.payoutTransfer as { destination?: string } | undefined)?.destination;
          const ref = await sendTransfer(pid, stored.status === 'void' || stored.referenceNumber || kept ? kept || '' : requireConnectDest());
          recordDone(pid, ref, Number(r.ledgerTransaction?.totalAmountCents) || item.amountCents);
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
        ) as { paymentId?: string; id?: string; ledgerTransaction?: { totalAmountCents?: number } };
        const pid = String(created.paymentId || created.id || item.operationId);
        const ref = await sendTransfer(pid, dest);
        recordDone(pid, ref, Number(created.ledgerTransaction?.totalAmountCents) || item.amountCents);
      } catch (itemErr) {
        failed.push({
          vendorId: item.vendorId,
          vendorName: item.vendorName,
          message: itemErr instanceof Error ? itemErr.message : String(itemErr),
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

    res.json({
      status: 'success',
      payoutBatchId,
      completed,
      failed,
      totalDisbursedCents,
      totalPlatformFeeCents,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const refused = commandRefusalStatus({ code: serviceRefusalCode(err) });
    if (refused) return res.status(refused).json({ status: 'error', message });
    res.status(400).json({ status: 'error', message });
  }
}

paymentRouter.post('/payout-run', (req, res) => handlePayoutRun(req, res));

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
    const { data: wsData } = await validateWorkspaceMember(db, workspaceId, authReq.user);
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
    const message = err instanceof Error ? err.message : String(err);
    const refused = commandRefusalStatus({ code: serviceRefusalCode(err) });
    if (refused) return res.status(refused).json({ status: 'error', message });
    res.status(500).json({ status: 'error', message });
  }
});
