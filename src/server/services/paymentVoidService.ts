import { freeBankLinesOf } from '../../areas/banking/server/freedBankLines';
import { inOneSaving } from '../db/oneSaving';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
/**
 * EG-2 step 4: voiding a payment on the server (POST /api/v1/payments/:id/void). Split out of paymentService.
 */
import { formatTzDate } from '../../lib/calendarDate';
import { linesWithOwnLabels } from '../../lib/dimensionUtils';
import { documentPaidCents, documentSettledByRecordsCents, recordsClearedBaseCents, settledStatus, writtenOffBaseCents, writtenOffFoldedIntoPaid } from '../../lib/documentMath';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { lineAmount } from '../../lib/txFilters';
import type { TransactionLine } from '../../types';
import { assertPostingOpen, postingLock, workspaceRole, worldValuesOfEntry } from '../../lib/periodLock';
import { FieldValue, type DocumentData, type DocumentReference, type Firestore, type Transaction as DbTransaction } from '../db/firestore';
import { ledgerCreate, ledgerMark } from './ledgerDoor';
import { writeServerAuditLog } from './auditLogService';
import { allocationLedgerReady, liveStoredRowsOf, liveStoredRowsOfSource, reverseAllocation } from './allocationLedger';
import { prepareCustomerBalanceRefreshes, stageCustomerBalanceRefresh, type ContactBalancePlan } from '../../areas/accounting/server/contactBalanceRefresh';
import { PaymentApplyError } from './paymentService';
import { planReturn, sharedLabels, type ReturnedByBank } from '../../areas/sales/server/returnedPayment';

type StoredEntry = {
  id: string; date?: string; status?: string; reversalEventId?: string; description?: string; currency?: string; exchangeRate?: number;
  totalAmountCents?: number; lines: Array<Record<string, unknown>>; metadata?: { type?: string; isReversal?: boolean; reversesTxId?: string; reversedTransactionId?: string };
};
const REVERSIBLE_TYPES = new Set(['payment-posting', 'standalone-payment', 'payment-application']);
/** Issued, paid and overdue documents: their status follows what is paid. Any other (draft, void, cancelled, rejected…) stays. */
const ISSUED_STATUSES = new Set(['sent', 'pending', 'approved', 'unpaid', 'partially_paid', 'paid', 'overdue']);
/** TransactionSchema: lines.max(100) */
export const MAX_ENTRY_LINES = 100;

/**
 * Splits an entry's lines into chunks of at most `max` lines that each balance: lines are grouped by their labels
 * (spreadLabels makes each label's slice balance), groups that do not balance on their own are merged into one,
 * and the groups are packed greedily. A balanced group longer than `max` cannot be split and throws.
 */
export function balancedChunks<L extends { amountCents: number; dimensions?: unknown }>(lines: L[], max: number): L[][] {
  if (lines.length <= max) return [lines];
  const key = (l: L) => JSON.stringify(Object.entries((l.dimensions as Record<string, string> | undefined) || {}).sort(([a], [b]) => a.localeCompare(b)));
  const groups = new Map<string, L[]>();
  for (const l of lines) groups.set(key(l), [...(groups.get(key(l)) || []), l]);
  const sum = (ls: L[]) => ls.reduce((s, l) => s + l.amountCents, 0);
  const balanced = [...groups.values()].filter(g => sum(g) === 0);
  const rest = [...groups.values()].filter(g => sum(g) !== 0).flat();
  const units = rest.length ? [...balanced, rest] : balanced;
  const chunks: L[][] = [];
  for (const unit of units) {
    if (unit.length > max) throw new Error(`a balanced group of ${unit.length} lines is longer than ${max}`);
    const last = chunks[chunks.length - 1];
    if (last && last.length + unit.length <= max) last.push(...unit);
    else chunks.push([...unit]);
  }
  return chunks;
}
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/**
 * The day a payment last came back from the bank, when its deposit was undone. Voided on an earlier day, Undeposited Funds would hold
 * less than nothing for as long as the money was in the bank.
 */
async function backInDrawer(db: Firestore, tx: DbTransaction, workspaceId: string, paymentId: string): Promise<string> {
  const undone = (await tx.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.type', '==', 'bank-deposit').where('reversalEventId', '>', ''))).docs
    .map(d => d.data() || {}).filter(deposit => ((deposit.metadata?.paymentIds || []) as string[]).includes(paymentId));
  if (!undone.length) return '';
  const reversals = await tx.getAll(...undone.map(deposit => db.collection('transactions').doc(String(deposit.reversalEventId))));
  return reversals.map(r => String(r.data()?.date || '').slice(0, 10)).reduce((a, b) => (b > a ? b : a), '');
}

const laterOf = (a: string, b: string) => (a > b ? a : b);

/**
 * EG-2 step 4: void a payment on the server, in one database transaction. Its GL entries (the payment posting,
 * with any realized FX line, and every `payment-application` entry of it) get reversing entries, each dated
 * max(void date, the entry's date); each live payment-ledger row of it gets a `reversal` row through
 * allocationLedger (nothing deleted); each document's amountPaidCents / settledByRecordsCents go down by what
 * this payment put on it and its status is re-derived; the payment is `void` with nothing unapplied.
 * The void date defaults to the payment's date (or the day its deposit was undone) while open, else today (postingCore's reversalDate rule); a
 * void date in a locked period is refused (409). A payment in a bank deposit is refused (409). Voiding a
 * void payment posts nothing and returns the first result (`replayed: true`). A bank line that made the payment waits
 * again when the void is on the payment's own date.
 * `returned`: the bank took the payment back. It and its deposit stay as they were until that day (returnedPayment.ts).
 */
/** After two days the daily check has had its chance, and a person who looked at the processor may decide. */
const PAYOUT_HOLD_MS = 48 * 3_600_000;
function payoutUnanswered(payment: Record<string, unknown>): boolean {
  const transfer = payment.payoutTransfer as { state?: string; lastAttemptAt?: string } | undefined;
  return transfer?.state === 'sending' && !payment.referenceNumber && Date.now() - Date.parse(String(transfer.lastAttemptAt)) < PAYOUT_HOLD_MS;
}

export async function voidPayment(db: Firestore, input: { workspaceId: string; uid: string; paymentId: string; date?: string; reason?: string; returned?: ReturnedByBank }, outerTx?: DbTransaction) {
  const ledgerReady = await allocationLedgerReady(db, outerTx);
  return inOneSaving(db, outerTx, async (tx) => {
    const { workspaceId, uid, paymentId } = input;
    const wsSnap = await tx.get(db.collection('workspaces').doc(workspaceId));
    if (!wsSnap.exists) throw new PaymentApplyError(404, 'Workspace not found');
    const wsData = wsSnap.data() || {};
    if (!['owner', 'accountant', 'bookkeeper'].includes(workspaceRole(wsData, uid))) throw new PaymentApplyError(403, 'Only owners, accountants and bookkeepers void payments');
    const paymentRef = db.collection('payments').doc(paymentId);
    const payment = (await tx.get(paymentRef)).data();
    if (!payment || payment.workspaceId !== workspaceId) throw new PaymentApplyError(404, 'Payment not found');
    if (payment.status === 'void') {
      // a retry: nothing more is posted
      return { ...(payment.voidResult as Record<string, unknown> || { paymentId, transactionIds: [], reversedAllocationIds: [], documents: [] }), replayed: true } as VoidPaymentResult & { replayed: boolean };
    }
    // Undoing a payout whose transfer may have gone out would open the bill and pay it twice.
    if (payoutUnanswered(payment)) throw new PaymentApplyError(409, 'The bank has not confirmed whether this payout went out. Check the payout again, or void it once the daily check has settled it.');
    if (payment.depositTransactionId && !input.returned) throw new PaymentApplyError(409, 'The payment is in a bank deposit; undo the deposit first');

    const paymentDate = String(payment.date || payment.paymentDate || '').slice(0, 10);
    const today = formatTzDate(new Date(), typeof wsData.timezone === 'string' ? wsData.timezone : 'UTC');
    // reads, all before any write: the payment's entries, its rows, its documents
    const entries = (await tx.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.paymentId', '==', paymentId))).docs
      .map(d => ({ ...d.data(), id: d.id }) as StoredEntry);
    const reversedIds = new Set(entries.filter(e => e.metadata?.isReversal || e.metadata?.reversesTxId).map(e => String(e.metadata?.reversesTxId || e.metadata?.reversedTransactionId)));
    const toReverse = entries
      // payment-posting (this service), standalone-payment (older entries the browser posted), payment-application
      .filter(e => REVERSIBLE_TYPES.has(String(e.metadata?.type)) || (!e.metadata?.type && !e.metadata?.isReversal))
      .filter(e => !e.metadata?.isReversal && !e.metadata?.reversesTxId && !e.reversalEventId && !reversedIds.has(String(e.id)) && e.status !== 'void')
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id)));
    const returned = input.returned ? await planReturn(db, tx, { workspaceId, payment, returned: input.returned, home: bookCurrencyFrom(wsData) || '' }) : null;
    const back = await backInDrawer(db, tx, workspaceId, paymentId);
    const rows = ledgerReady ? await liveStoredRowsOfSource(db, tx, workspaceId, 'payment', paymentId) : [];
    const clearedBaseByDoc = new Map<string, number>();
    // keep every real figure, including a zero cleared amount, so the fallback behind it runs only when one is missing
    for (const row of rows) {
      const raw = row.data.baseClearedCents;
      if (raw === undefined || raw === null || raw === '') continue;
      const baseClearedCents = Number(raw);
      if (!Number.isFinite(baseClearedCents)) continue;
      const id = String(row.data.documentId || '');
      clearedBaseByDoc.set(id, (clearedBaseByDoc.get(id) || 0) + baseClearedCents);
    }
    const books = bookCurrencyFrom(wsData);

    const received = payment.direction === 'received';
    const perDoc = new Map<string, { documentType: 'invoice' | 'bill'; cents: number }>();
    for (const a of (payment.allocations || []) as Array<{ documentId: string; documentType: 'invoice' | 'bill'; amountCents: number }>) {
      const prev = perDoc.get(a.documentId);
      perDoc.set(a.documentId, { documentType: a.documentType, cents: (prev?.cents || 0) + (Number(a.amountCents) || 0) });
    }
    const paidDocuments: DocumentData[] = [];
    const docUpdates: Array<{ ref: DocumentReference; updates: Record<string, unknown>; documentId: string; amountPaidCents: number; status: string }> = [];
    for (const [documentId, { documentType, cents }] of perDoc) {
      const ref = db.collection(documentType === 'invoice' ? 'invoices' : 'bills').doc(documentId);
      const doc = (await tx.get(ref)).data();
      if (!doc || doc.workspaceId !== workspaceId) continue; // a deleted document: nothing to restore
      paidDocuments.push(doc);
      // A write-off folded into the counters (written before paid and written off were kept apart)
      // is split out in this same write: lowering the folded figures here would leave a document no
      // reader could tell apart from one whose customer really paid the written-off part. The
      // marker records that the split is done, so the separation never depends on the figures again.
      const folded = writtenOffFoldedIntoPaid(doc);
      const normalized = folded
        ? { ...doc, amountPaidCents: documentPaidCents(doc), settledByRecordsCents: documentSettledByRecordsCents(doc), paidExcludesWriteOff: true }
        : doc;
      // The write-off's own base figure, from its recorded allocation row or its original entry:
      // reconverting the written-off part at the document rate can be a cent off the base the
      // write-off actually cleared (the final settlement takes the remaining base, rounding
      // included), and that cent would move to the payment being voided here.
      let authoritativeWoBase = 0;
      if (folded && books) {
        if (ledgerReady) {
          const woRows = (await liveStoredRowsOf(db, tx, workspaceId, documentId))
            .filter(row => row.data.kind === 'write_off' && (!doc.writeOffTransactionId || row.data.sourceId === doc.writeOffTransactionId));
          authoritativeWoBase = woRows.reduce((sum, row) => sum + (Number(row.data.baseClearedCents) || 0), 0);
        }
        if (!authoritativeWoBase && doc.writeOffTransactionId) {
          const original = (await tx.get(db.collection('transactions').doc(String(doc.writeOffTransactionId)))).data();
          if (original?.workspaceId === workspaceId) authoritativeWoBase = Math.abs(Number(original.totalAmountCents) || 0);
        }
        if (!authoritativeWoBase) authoritativeWoBase = writtenOffBaseCents(doc, books);
      }
      const paid = Math.max(0, (Number(normalized.amountPaidCents) || 0) - cents);
      const overdue = doc.dueDate && String(doc.dueDate).slice(0, 10) < today;
      // a document that is not issued (void, draft, cancelled, rejected…) keeps its status: only the settled amounts go
      const prePayment = paid === 0 && typeof doc.prePaymentStatus === 'string' && ISSUED_STATUSES.has(doc.prePaymentStatus)
        ? doc.prePaymentStatus : null;
      const status = !ISSUED_STATUSES.has(String(doc.status)) ? String(doc.status)
        : paid > 0 ? settledStatus(normalized, paid)
        : prePayment ?? (overdue ? 'overdue' : documentType === 'invoice' ? 'sent' : 'approved');
      const docRate = typeof doc.exchangeRate === 'number' && doc.exchangeRate > 0 ? doc.exchangeRate : 1;
      const reversedBase = clearedBaseByDoc.get(documentId) ?? (books ? convertMinorUnits(cents, docRate, String(doc.currency || books), books) : 0);
      docUpdates.push({ ref, documentId, amountPaidCents: paid, status, updates: {
        amountPaidCents: paid,
        settledByRecordsCents: Math.max(0, (Number(normalized.settledByRecordsCents) || 0) - cents),
        ...(books && (typeof doc.settledByRecordsBaseCents === 'number' || clearedBaseByDoc.has(documentId))
          ? { settledByRecordsBaseCents: Math.max(0, recordsClearedBaseCents(doc, books) - reversedBase - authoritativeWoBase) } : {}),
        // the write-off's own base figure now stands on its own field, out of the settled base above
        ...(folded ? { paidExcludesWriteOff: true, ...(books ? { writtenOffBaseCents: authoritativeWoBase } : {}) } : {}),
        status,
        ...(paid === 0 ? { prePaymentStatus: FieldValue.delete() } : {}),
        updatedAt: new Date().toISOString(),
      } });
    }

    // the payment itself does not say which company it was for: its entries and the documents it paid do
    const paymentWorlds = [payment, ...toReverse, ...paidDocuments].flatMap(source => worldValuesOfEntry(source as never, wsData as never));
    // every entry and settlement is undone on that day, or on its own when that is later: all of those days have to be open
    const daysOf = (day: string) => [...new Set([day, ...[...toReverse.map(e => e.date), ...rows.map(row => row.data.date)].map(own => laterOf(day, String(own || day).slice(0, 10)))])];
    const firstDay = laterOf(paymentDate, back);
    const date = input.date || (!returned && firstDay && !daysOf(firstDay).some(day => postingLock(day, wsData as never, uid, paymentWorlds)) ? firstDay : today);
    if (!DAY.test(date)) throw new PaymentApplyError(400, 'Date must be YYYY-MM-DD');
    if (paymentDate && date < paymentDate) throw new PaymentApplyError(409, `The void date ${date} is before the payment's date ${paymentDate}`);
    if (returned && date < returned.from) throw new PaymentApplyError(409, `The bank cannot have returned the payment on ${date}, before it had it on ${returned.from}`);
    try {
      for (const day of daysOf(date)) assertPostingOpen(day, wsData as never, uid, paymentWorlds);
    } catch (err) {
      throw new PaymentApplyError(409, err instanceof Error ? err.message : String(err));
    }

    const freeLines = date === paymentDate && !returned ? await freeBankLinesOf(db, tx, workspaceId, toReverse as never, { workspace: wsData, uid }) : null;

    const reason = String(input.reason || '').trim().slice(0, 300);
    const { TransactionValidator } = await import('../../kernel/validation/TransactionValidator');
    // one reversing entry per original, or several balanced chunks of ≤ MAX_ENTRY_LINES lines when it is longer
    const reversals: Array<{ original: StoredEntry; chunks: Array<Record<string, unknown>> }> = [];
    for (const e of toReverse) {
      const description = `${returned ? 'Returned by the bank: payment' : 'Void of payment'} ${payment.number || paymentId}${reason ? `: ${reason}` : ''}`;
      // A8-019: negate baseAmountCents alongside amountCents so settleHomeCurrency does not preserve
      // same-sign home-currency amounts and double Cash/AR on FX payment voids.
      const negated = (linesWithOwnLabels(e as never) as unknown as StoredEntry['lines']).map(l => {
        const rawBase = (l as { baseAmountCents?: unknown }).baseAmountCents;
        return {
          ...(returned ? returned.atBank(l) : l),
          amountCents: -(Number(l.amountCents) || 0),
          ...(typeof rawBase === 'number' && Number.isFinite(rawBase) ? { baseAmountCents: -rawBase } : {}),
          description: `Reversal: ${l.description || e.description || ''}`,
        };
      });
      let parts: Array<typeof negated>;
      try {
        parts = balancedChunks(negated, MAX_ENTRY_LINES);
      } catch (err) {
        throw new PaymentApplyError(409, `Entry ${e.id} cannot be reversed: ${err instanceof Error ? err.message : String(err)}`);
      }
      const chunks: Array<Record<string, unknown>> = [];
      for (const [i, lines] of parts.entries()) {
        const prepared = await TransactionValidator.validateAndPrepare(
          {
            id: db.collection('transactions').doc().id, workspaceId, uid, date: laterOf(date, String(e.date || date).slice(0, 10)), description,
            // a reversal is the same money in the same currency: the entry's own, else the book's — never a guess
            currency: (() => { const c = String(e.currency || bookCurrencyFrom(wsData) || ''); if (!c) throw new PaymentApplyError(409, BOOK_CURRENCY_MISSING); return c; })(),
            exchangeRate: e.exchangeRate || 1, status: 'completed', type: 'actual',
            metadata: { paymentId, type: 'payment-reversal', reversesTxId: e.id, isReversal: true, reversesType: e.metadata?.type || null, ...(returned ? { returnedByBank: true } : {}), ...(parts.length > 1 ? { part: i + 1, parts: parts.length } : {}) },
            lines,
          },
          { workspaceId, user: { uid }, wsData }, undefined, tx,
        ).catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          if (/Period Locked/i.test(message)) throw new PaymentApplyError(409, message);
          throw err;
        }) as unknown as Record<string, unknown>;
        chunks.push(prepared);
      }
      reversals.push({ original: e, chunks });
    }

    // the reversing entry the bank line shows: the one that takes the money out of (or puts it back into) that bank
    let shown: string | null = null;
    if (returned?.bankLine) {
      const atBank = reversals.flatMap(r => r.chunks).map(chunk => ({
        id: String(chunk.id), cents: (chunk.lines as TransactionLine[]).filter(l => l.accountId === returned.bank.id).reduce((sum, l) => sum + lineAmount(l, chunk as never, bookCurrencyFrom(wsData)), 0),
      })).filter(entry => entry.cents !== 0);
      if (!atBank.length || !returned.bankLine.shows(atBank.reduce((sum, entry) => sum + entry.cents, 0))) throw new PaymentApplyError(409, 'The amount of this bank line is not the amount of the payment');
      shown = atBank[0].id;
    }

    let feeEntry: Record<string, unknown> | null = null;
    if (returned?.fee) {
      const { cents, account } = returned.fee;
      const dimensions = sharedLabels(reversals.flatMap(r => r.chunks.flatMap(c => c.lines as Array<Record<string, unknown>>)), returned.bank.id);
      const description = `Bank charge for the returned payment ${payment.number || paymentId}`;
      const line = (to: { id: string; name?: string }, amountCents: number) => ({ accountId: to.id, accountName: to.name, amountCents, description, ...(dimensions ? { dimensions } : {}) });
      feeEntry = await TransactionValidator.validateAndPrepare({
        id: db.collection('transactions').doc().id, workspaceId, uid, date, description, totalAmountCents: cents,
        currency: bookCurrencyFrom(wsData) || (() => { throw new PaymentApplyError(409, BOOK_CURRENCY_MISSING); })(), exchangeRate: 1, status: 'completed', type: 'actual',
        metadata: { type: 'returned-payment-charge', returnedPaymentId: paymentId },
        lines: [line(account, cents), line(returned.bank, -cents)],
      }, { workspaceId, user: { uid }, wsData }, undefined, tx) as unknown as Record<string, unknown>;
    }

    const now = new Date().toISOString();
    const voidCustomers = new Set<string>();
    if (received) {
      const party = typeof payment.customerId === 'string' && payment.customerId ? payment.customerId : payment.contactId;
      if (typeof party === 'string' && party) voidCustomers.add(party);
      for (const doc of paidDocuments) if (typeof doc.customerId === 'string' && doc.customerId) voidCustomers.add(doc.customerId);
    }
    const voidInvoices = docUpdates
      .filter(update => String((update.ref as { path?: string }).path || '').startsWith('invoices/'))
      .map(update => ({ id: update.documentId, data: update.updates, merge: true }));
    const voidBalancePlans: ContactBalancePlan[] = voidCustomers.size > 0
      ? await prepareCustomerBalanceRefreshes(db, tx, workspaceId, [...voidCustomers].map(customerKey => ({
        customerId: customerKey,
        overlay: {
          payments: [{ id: paymentId, data: { status: 'void', unappliedCents: 0, unappliedBaseCents: 0, voidDate: date, voidedAt: now, voidReason: reason || null }, merge: true }],
          invoices: voidInvoices,
        },
      })), wsData) : [];

    // writes
    if (feeEntry) ledgerCreate(tx, db.collection('transactions').doc(String(feeEntry.id)), { ...feeEntry, createdAt: now, updatedAt: now });
    for (const { original, chunks } of reversals) {
      for (const r of chunks) ledgerCreate(tx, db.collection('transactions').doc(String(r.id)), { ...r, createdAt: now, updatedAt: now });
      // the original points at its first reversing entry (the others carry reversesTxId and part/parts)
      ledgerMark(tx, db.collection('transactions').doc(String(original.id)), { reversalEventId: chunks[0].id, updatedAt: now });
    }
    const reversalOf = new Map(reversals.map(r => [String(r.original.id), String(r.chunks[0].id)]));
    const main = reversals.find(r => ['payment-posting', 'standalone-payment'].includes(String(r.original.metadata?.type))) || reversals[0];
    const reversedAllocationIds = rows.map(row => reverseAllocation(db, tx, row, date, {
      createdBy: uid,
      transactionId: reversalOf.get(String(row.data.transactionId)) || (main ? String(main.chunks[0].id) : null),
      reason: reason || (returned ? 'returned by the bank' : 'payment voided'),
    }));
    for (const u of docUpdates) tx.update(u.ref, u.updates);
    freeLines?.();
    // the line shows the reversal, not a payment made from it: the payment is already void, so undoing this match unlinks the line
    if (returned?.bankLine && shown) tx.update(returned.bankLine.ref, { status: 'matched', matchedTransactionId: shown, accountId: returned.bank.id, updatedAt: now });
    const result: VoidPaymentResult = {
      paymentId, date, transactionIds: reversals.flatMap(r => r.chunks.map(c => String(c.id))), reversedAllocationIds,
      documents: docUpdates.map(u => ({ documentId: u.documentId, amountPaidCents: u.amountPaidCents, status: u.status })),
      ...(feeEntry ? { feeTransactionId: String(feeEntry.id) } : {}),
    };
    tx.update(paymentRef, { status: 'void', unappliedCents: 0, unappliedBaseCents: 0, voidedAt: now, voidDate: date, voidReason: reason || null, voidedBy: uid, voidResult: result, ...(returned ? { returnedByBank: { date, bankAccountId: returned.bank.id } } : {}), updatedAt: now });
    await writeServerAuditLog({
      workspaceId, uid, action: 'PAYMENT_VOIDED', entityType: 'payment', entityId: paymentId,
      details: { description: returned ? `Payment ${payment.number || paymentId} returned by the bank on ${date}` : `Payment ${payment.number || paymentId} voided on ${date}${received ? '' : ' (payment made)'}`, transactionIds: result.transactionIds, documents: result.documents },
    }, { db, tx });
    stageCustomerBalanceRefresh(tx, voidBalancePlans);
    return { ...result, replayed: false };
  });
}

export interface VoidPaymentResult {
  paymentId: string;
  date?: string;
  transactionIds: string[];
  reversedAllocationIds: string[];
  documents: Array<{ documentId: string; amountPaidCents: number; status: string }>;
  /** the entry of what the bank charged for a returned payment */
  feeTransactionId?: string;
}
