import { inOneSaving, workspaceIn } from '../db/oneSaving';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import type { DocumentData, Firestore, Transaction } from '../db/firestore';
import { ledgerCreate, ledgerMark } from './ledgerDoor';
import { FieldValue } from '../db/firestore';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { inChartOrder, resolveAccountRole, tradeFirst } from '../../lib/accountUtils';
import { calculateAmountDue, recordsClearedBaseCents } from '../../lib/documentMath';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { workspaceRole } from '../../lib/periodLock';
import { formatTzDate } from '../../lib/calendarDate';
import type { ChartAccount } from '../../types';
import { writeServerAuditLog } from './auditLogService';
import { addedUp, linesOfParts } from './paymentOffsetLines';
import { documentOpen, settlingRate, takeFrom } from './openAmounts';
import { baseOf, partsToKeep, withTotal } from '../../lib/openParts';
import { allocationLedgerReady, liveStoredRowsOf, recordAllocation, reverseAllocation } from './allocationLedger';
import { planContactBalanceWrites } from './contactBalanceWrites';

/**
 * Bad debt (K-19). Writing off an invoice posts DR Bad Debt Expense, CR Accounts Receivable for
 * what is still due (in the base currency, at the invoice's rate) and settles the invoice with it:
 * the sale stays in the reports (it was earned), the receivable goes, and the invoice shows as
 * written off. If the customer pays after all, the write-off is reversed (DR receivables,
 * CR bad debt) and the invoice is open again, ready for the payment. Owner/accountant only; each
 * is one database transaction with the ledger entry, and in the audit log.
 * EG-2 step 2: a write-off is a `write_off` payment-ledger row (source = the write-off entry, at the invoice's
 * rate, base = the entry's amount, no FX); the reversal is a `reversal` row of it, never a delete.
 */

export class BadDebtError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'BadDebtError';
  }
}

const ADMIN_ROLES = ['owner', 'accountant'];
const CLOSED = new Set(['draft', 'void', 'cancelled', 'rejected', 'paid']);
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

interface Input {
  workspaceId: string;
  uid: string;
  email?: string;
  invoiceId: string;
  date?: string;
  reason?: string;
}

async function prepare(db: Firestore, t: Transaction, input: Input) {
  const workspace = await workspaceIn(db, t, input.workspaceId);
  if (!workspace) throw new BadDebtError(404, 'Workspace not found');
  if (!ADMIN_ROLES.includes(workspaceRole(workspace, input.uid))) throw new BadDebtError(403, 'Only owners and accountants write off bad debt');
  const ref = db.collection('invoices').doc(input.invoiceId);
  const invoice = (await t.get(ref)).data();
  if (!invoice || invoice.workspaceId !== input.workspaceId) throw new BadDebtError(404, 'Invoice not found');
  const date = input.date || formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');
  if (!DAY.test(date)) throw new BadDebtError(400, 'Date must be YYYY-MM-DD');
  const accounts = inChartOrder((await t.get(db.collection('chartAccounts').where('workspaceId', '==', input.workspaceId))).docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount));
  return { workspace, ref, invoice, date, accounts };
}

function receivablesAccount(invoice: DocumentData, workspace: DocumentData, accounts: ChartAccount[], posted?: ChartAccount) {
  const byId = new Map(accounts.map(a => [a.id, a]));
  const mapped = byId.get(String(invoice.arAccountId || '')) || posted || byId.get(String(workspace.defaultAccountMappings?.ar || ''));
  const ar = mapped || tradeFirst(accounts).find(a => resolveAccountRole(a) === 'ar' && !a.isArchived);
  if (!ar) throw new BadDebtError(400, 'Add an Accounts Receivable account first');
  return ar;
}

/**
 * The books' currency, or a refusal: a write-off posts an entry and allocates it, and there is no
 * dollar to fall back on (CUR-1b, #1081).
 */
function bookCurrency(workspace: DocumentData): string {
  const code = bookCurrencyFrom(workspace);
  if (!code) throw new BadDebtError(409, BOOK_CURRENCY_MISSING);
  return code;
}

async function post(db: Firestore, t: Transaction, input: Input, workspace: DocumentData, tx: DocumentData) {
  try {
    return await TransactionValidator.validateAndPrepare(
      { id: db.collection('transactions').doc().id, workspaceId: input.workspaceId, uid: input.uid, currency: bookCurrency(workspace), exchangeRate: 1, status: 'completed', type: 'actual', ...tx },
      { workspaceId: input.workspaceId, user: { uid: input.uid }, wsData: workspace }, undefined, t,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/Period Locked/i.test(message)) throw new BadDebtError(409, message);
    throw err;
  }
}

export async function writeOffInvoice(db: Firestore, input: Input & { badDebtAccountId?: string }, outerTx?: Transaction) {
  const ledgerReady = await allocationLedgerReady(db, outerTx);
  return inOneSaving(db, outerTx, async (t) => {
    const { workspace, ref, invoice, date, accounts } = await prepare(db, t, input);
    if (CLOSED.has(String(invoice.status))) throw new BadDebtError(409, `The invoice is ${invoice.status}; only open invoices can be written off`);
    // the receivables of the days between would be below zero
    const invoiceDate = String(invoice.date || '').slice(0, 10);
    if (date < invoiceDate) throw new BadDebtError(400, `The write-off date (${date}) cannot be earlier than the invoice date (${invoiceDate})`);
    const dueCents = calculateAmountDue(invoice);
    if (dueCents <= 0) throw new BadDebtError(409, 'Nothing is left to write off');
    // one write-off at a time is on the invoice: a second one (a payment was voided after the first) could not undo the first
    if (Number(invoice.writtenOffCents) > 0) throw new BadDebtError(409, 'Part of this invoice is already written off. Undo that write-off first, then write off all that is open');
    const rate = settlingRate(invoice, bookCurrency(workspace));
    // each branch or job loses exactly what it still had open, on the account it stood on
    const open = await documentOpen(db, t, { workspaceId: input.workspaceId, type: 'invoice', id: input.invoiceId, document: invoice, books: bookCurrency(workspace), chart: accounts, mappings: workspace.defaultAccountMappings, ledgerReady });
    const cleared = takeFrom(open, dueCents);
    const baseCents = baseOf(cleared);

    const ar = receivablesAccount(invoice, workspace, accounts, accounts.find(a => a.id === open.accountId));
    const chosen = input.badDebtAccountId ? accounts.find(a => a.id === input.badDebtAccountId) : undefined;
    if (input.badDebtAccountId && (!chosen || resolveAccountRole(chosen) !== 'expense')) throw new BadDebtError(400, 'Choose an expense account for the bad debt');
    const badDebt = chosen || accounts.find(a => resolveAccountRole(a) === 'expense' && /bad debt|uncollectible|doubtful/i.test(a.name) && !a.isArchived);
    if (!badDebt) throw new BadDebtError(400, 'Choose the bad debt expense account (or add a "Bad Debt Expense" account)');

    const reason = String(input.reason || '').trim().slice(0, 300);
    const label = invoice.number || input.invoiceId;
    const description = `Bad debt: invoice ${label}${invoice.customerName ? ` (${invoice.customerName})` : ''}${reason ? `: ${reason}` : ''}`;
    const ledgerTx = await post(db, t, input, workspace, withTotal({
      date, description,
      metadata: { type: 'invoice-bad-debt-writeoff', invoiceId: input.invoiceId, customerId: invoice.customerId || null, documentCents: dueCents },
      lines: addedUp([
        ...linesOfParts(cleared, 1, () => badDebt.id),
        ...linesOfParts(cleared, -1, part => (part.kept && part.accountId ? part.accountId : ar.id)),
      ]).map(line => ({ ...line, accountName: accounts.find(a => a.id === line.accountId)?.name, description })),
    }));

    const now = new Date().toISOString();
    const invoiceUpdates = {
      status: 'paid',
      amountPaidCents: (Number(invoice.amountPaidCents) || 0) + dueCents,
      // posted by its own entry: re-posting the invoice must not post it as cash (documentMath)
      settledByRecordsCents: (Number(invoice.settledByRecordsCents) || 0) + dueCents,
      settledByRecordsBaseCents: recordsClearedBaseCents(invoice, bookCurrency(workspace)) + baseCents,
      writtenOffCents: dueCents,
      writeOffTransactionId: ledgerTx.id,
      writeOffReason: reason || null,
      writtenOffAt: date,
      updatedAt: now,
    };
    const balancePlan = await planContactBalanceWrites(db, t, {
      workspaceId: input.workspaceId, workspace, customerIds: [String(invoice.customerId || '')],
      overrides: [{ collection: 'invoices', id: input.invoiceId, data: { ...invoice, ...invoiceUpdates } }],
    });
    ledgerCreate(t, db.collection('transactions').doc(ledgerTx.id), { ...ledgerTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    t.update(ref, invoiceUpdates);
    balancePlan.write();
    if (ledgerReady) {
      const currency = String(invoice.currency || bookCurrency(workspace));
      recordAllocation(db, t, {
        workspaceId: input.workspaceId, side: 'receivable', partyId: invoice.customerId || null, documentType: 'invoice', documentId: input.invoiceId,
        kind: 'write_off', sourceType: 'writeOff', sourceId: ledgerTx.id, operationId: ledgerTx.id, date,
        amountCents: dueCents, currency, documentRate: rate, settlementRate: rate,
        // the entry's own figure: cleared = settled = what left A/R
        baseClearedCents: baseCents, baseSettledCents: baseCents, realizedFxCents: 0,
        transactionId: ledgerTx.id, fxLineIndex: null, createdBy: input.uid, clearedLabels: partsToKeep(cleared),
      }, { dueCents });
    }
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'INVOICE_WRITTEN_OFF', entityType: 'invoice', entityId: input.invoiceId,
      details: { description, amountCents: dueCents, baseCents, transactionId: ledgerTx.id },
    }, { db, tx: t });
    return { invoiceId: input.invoiceId, transactionId: ledgerTx.id, writtenOffCents: dueCents, baseCents };
  });
}

export async function reverseWriteOff(db: Firestore, input: Input, outerTx?: Transaction) {
  const ledgerReady = await allocationLedgerReady(db, outerTx);
  return inOneSaving(db, outerTx, async (t) => {
    const { workspace, ref, invoice, date } = await prepare(db, t, input);
    const writtenOff = Number(invoice.writtenOffCents) || 0;
    if (!writtenOff || !invoice.writeOffTransactionId) throw new BadDebtError(409, 'This invoice is not written off');
    const original = (await t.get(db.collection('transactions').doc(String(invoice.writeOffTransactionId)))).data();
    if (!original || original.workspaceId !== input.workspaceId) throw new BadDebtError(409, 'The write-off entry was not found');
    if (original.reversalEventId) throw new BadDebtError(409, 'This bad-debt write-off has already been reversed');
    const originalDate = String(original.date || '').slice(0, 10);
    if (originalDate && date < originalDate) {
      throw new BadDebtError(400, `Recovery date (${date}) cannot be earlier than the write-off date (${originalDate})`);
    }
    // the write-off's live row (none for one made before the payment ledger): read before any write
    const rows = ledgerReady
      ? (await liveStoredRowsOf(db, t, input.workspaceId, input.invoiceId)).filter(r => r.data.kind === 'write_off' && r.data.sourceId === invoice.writeOffTransactionId)
      : [];

    const reason = String(input.reason || '').trim().slice(0, 300);
    const description = `Bad debt recovered: invoice ${invoice.number || input.invoiceId}${reason ? `: ${reason}` : ''}`;
    const lines = (original.lines as Array<{ accountId: string; accountName?: string; amountCents: number; baseAmountCents?: number; dimensions?: Record<string, string> }>).map(l => ({
      accountId: l.accountId,
      accountName: l.accountName,
      amountCents: -l.amountCents,
      ...(typeof l.baseAmountCents === 'number' && Number.isFinite(l.baseAmountCents) ? { baseAmountCents: -l.baseAmountCents } : {}),
      description,
      ...(l.dimensions ? { dimensions: l.dimensions } : {}),
    }));
    const ledgerTx = await post(db, t, input, workspace, {
      date, description, totalAmountCents: Number(original.totalAmountCents) || 0,
      metadata: { type: 'invoice-bad-debt-recovery', invoiceId: input.invoiceId, reversesTxId: invoice.writeOffTransactionId, isReversal: true },
      lines,
    });

    const paid = Math.max(0, (Number(invoice.amountPaidCents) || 0) - writtenOff);
    const today = formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC');
    const books = bookCurrency(workspace);
    const docRate = typeof invoice.exchangeRate === 'number' && invoice.exchangeRate > 0 ? invoice.exchangeRate : 1;
    const writtenOffBase = rows.reduce((sum, row) => sum + (Number(row.data.baseClearedCents) || 0), 0)
      || convertMinorUnits(writtenOff, docRate, String(invoice.currency || books), books);
    const invoiceUpdates = {
      status: paid > 0 ? 'partially_paid' : invoice.dueDate && String(invoice.dueDate) < today ? 'overdue' : 'sent',
      amountPaidCents: paid,
      settledByRecordsCents: Math.max(0, (Number(invoice.settledByRecordsCents) || 0) - writtenOff),
      settledByRecordsBaseCents: Math.max(0, recordsClearedBaseCents(invoice, books) - writtenOffBase),
      writtenOffCents: 0,
      writeOffTransactionId: null,
      writeOffReversalTransactionId: ledgerTx.id,
      updatedAt: new Date().toISOString(),
    };
    const balancePlan = await planContactBalanceWrites(db, t, {
      workspaceId: input.workspaceId, workspace, customerIds: [String(invoice.customerId || '')],
      overrides: [{ collection: 'invoices', id: input.invoiceId, data: { ...invoice, ...invoiceUpdates } }],
    });
    ledgerCreate(t, db.collection('transactions').doc(ledgerTx.id), { ...ledgerTx, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    ledgerMark(t, db.collection('transactions').doc(String(invoice.writeOffTransactionId)), { reversalEventId: ledgerTx.id, updatedAt: new Date().toISOString() });
    t.update(ref, invoiceUpdates);
    balancePlan.write();
    for (const row of rows) reverseAllocation(db, t, row, date, { createdBy: input.uid, transactionId: ledgerTx.id, reason: reason || 'write-off reversed' });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'INVOICE_WRITE_OFF_REVERSED', entityType: 'invoice', entityId: input.invoiceId,
      details: { description, amountCents: writtenOff, transactionId: ledgerTx.id },
    }, { db, tx: t });
    return { invoiceId: input.invoiceId, transactionId: ledgerTx.id, reopenedCents: writtenOff };
  });
}

export const writeOffInvoiceInTransaction = (
  db: Firestore,
  tx: Transaction,
  input: Parameters<typeof writeOffInvoice>[1],
) => writeOffInvoice(db, input, tx);

export const reverseWriteOffInTransaction = (
  db: Firestore,
  tx: Transaction,
  input: Parameters<typeof reverseWriteOff>[1],
) => reverseWriteOff(db, input, tx);

