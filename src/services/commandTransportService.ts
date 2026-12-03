/**
 * UI-3 (Issue #1073 §6): Concrete `ServerCommandTransport` and `GuestCommandTransport` wiring.
 *
 * Keeps guest/sample IndexedDB posting (`withSamplePosting` + `LedgerPostService`) isolated inside
 * `GuestCommandTransport` so UI hooks (`useEntityOperations`, etc.) invoke one unified command seam.
 */
import { toast } from 'sonner';
import { db } from '../firebase';
import { showBudgetWarnings } from '../lib/budgetWarnings';
import { reportCreditLimitRefusal } from '../lib/creditLimitPrompt';
import { collection, doc, getDoc, getDocs, query, where } from '../lib/db/firestore';
import { assertGuestSession, SAMPLE_WORKSPACE_ID } from '../lib/db/guestDatabase';
import { localSet, localUpdate } from '../lib/db/localStore';
import { calculateAmountDue } from '../lib/documentMath';
import { withSamplePosting } from '../lib/guestPosting';
import { learnedPatternId } from '../lib/learnedPatterns';
import { mergeMetadataPatch } from '../lib/metadataPatch';
import { savePlainRecord } from '../lib/recordWrites';
import {
  GuestCommandTransport,
  resolveCommandTransport,
  ServerCommandTransport,
  type CommandTransport,
  type CommandTransportContext,
} from '../lib/commandTransport';
import { isOpenBill, isOpenInvoice } from '../lib/txFilters';
import { RMAS_METADATA_FIELD, WARRANTIES_METADATA_FIELD } from '../lib/warehouseRecords';
import { toBaseCents } from '../server/reports/partyReports';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Bill, CreditNote, Invoice, Transaction, VendorCredit } from '../types';
import { LedgerPostService } from './LedgerPostService';

type StoredDocumentPath = 'invoices' | 'bills' | 'creditNotes' | 'vendorCredits' | 'customers' | 'vendors';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function readSavedDocumentRecord<T>(path: StoredDocumentPath, id: string): Promise<T | undefined> {
  const loaded = (useLedgerStore.getState()[path] as Array<{ id: string }> | undefined)?.find(r => r.id === id);
  if (loaded) return loaded as T;
  const snap = await getDoc(doc(db, path, id));
  return snap.exists() ? ({ id: snap.id, ...snap.data() } as T) : undefined;
}

async function mergeLocalPartyMetadata(
  path: 'customers' | 'vendors',
  id: string,
  workspaceId: string,
  updates: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const snapshot = await getDoc(doc(db, path, id));
  const saved = snapshot.data();
  if (!isRecord(saved) || saved.workspaceId !== workspaceId) {
    throw new Error('Contact not found in this workspace.');
  }
  return mergeMetadataPatch(
    saved.metadata,
    updates,
    path === 'customers' ? [WARRANTIES_METADATA_FIELD, RMAS_METADATA_FIELD] : [],
  );
}

function isActiveDocumentContext(actorUid: string, workspaceId: string): boolean {
  const auth = useAuthStore.getState();
  return auth.user?.uid === actorUid && auth.currentWorkspaceId === workspaceId;
}

function putCommandTransactions(actorUid: string, workspaceId: string, transactions: unknown): void {
  if (!Array.isArray(transactions) || transactions.length === 0 || !isActiveDocumentContext(actorUid, workspaceId)) return;
  const written = transactions as Transaction[];
  const posted = new Set(written.map(transaction => transaction.id));
  const store = useLedgerStore.getState();
  store.setTransactions([...written, ...(store.transactions || []).filter(transaction => !posted.has(transaction.id))]);
}

export const serverCommandTransport = new ServerCommandTransport({
  isActiveContext: isActiveDocumentContext,
  onCreditLimitRefusal: reportCreditLimitRefusal,
  onAcceptedResult(actorUid, workspaceId, result) {
    const body = isRecord(result.body) ? result.body : {};
    if (Array.isArray(body.warnings)) body.warnings.forEach(warning => toast.warning(String(warning)));
    if (typeof body.creditLimitNote === 'string') toast.info(body.creditLimitNote);
    showBudgetWarnings(body);
    putCommandTransactions(actorUid, workspaceId, result.transactions);
  },
});

async function computeGuestPartyBalance(
  entityType: 'customers' | 'vendors',
  entityId: string,
  ctx: CommandTransportContext,
): Promise<Record<string, unknown>> {
  assertGuestSession(ctx.sampleSession ?? null);
  const homeCurrency = ctx.homeCurrency || useLedgerStore.getState().baseCurrency;
  if (!homeCurrency) {
    throw new Error('Workspace currency is required to compute party balance.');
  }
  let balanceCents: number;

  if (entityType === 'customers') {
    const q = query(
      collection(db, 'invoices'),
      where('workspaceId', '==', ctx.workspaceId),
      where('customerId', '==', entityId),
    );
    const snap = await getDocs(q);
    const customerInvoices = snap.docs.map(d => d.data()).filter(isOpenInvoice);
    balanceCents = customerInvoices.reduce(
      (sum, inv) => sum + toBaseCents(calculateAmountDue(inv), inv.exchangeRate, inv.currency, homeCurrency),
      0,
    );
  } else {
    const q = query(
      collection(db, 'bills'),
      where('workspaceId', '==', ctx.workspaceId),
      where('vendorId', '==', entityId),
    );
    const snap = await getDocs(q);
    const vendorBills = snap.docs.map(d => d.data()).filter(isOpenBill);
    balanceCents = vendorBills.reduce(
      (sum, bill) => sum + toBaseCents(calculateAmountDue(bill), bill.exchangeRate, bill.currency, homeCurrency),
      0,
    );
  }

  await localUpdate(entityType, entityId, {
    balanceCents,
    updatedAt: new Date().toISOString(),
  });
  return { id: entityId, balanceCents };
}

export const guestCommandTransport = new GuestCommandTransport({
  async 'invoice.create'(input, ctx) {
    const finalData = (ctx.localRecord || input.invoice || {}) as Record<string, unknown>;
    const docId = String(finalData.id || '');
    const posted = await withSamplePosting(ctx.workspaceId, ctx.sampleSession ?? null, context =>
      LedgerPostService.postInvoiceLedger(
        docId,
        finalData as unknown as Partial<Invoice>,
        ctx.workspaceId,
        ctx.actorUid,
        { collection: 'invoices', docId, action: 'create', data: finalData },
        context,
      ),
    );
    return (posted as unknown as Record<string, unknown>) || {};
  },

  async 'invoice.update'(input, ctx) {
    const id = String(input.id || '');
    const finalData = (ctx.localRecord || input.data || {}) as Record<string, unknown>;
    const existingInvoice = (await readSavedDocumentRecord<Invoice>('invoices', id)) || {};
    const mergedData = { ...existingInvoice, ...finalData };
    const posted = await withSamplePosting(ctx.workspaceId, ctx.sampleSession ?? null, context =>
      LedgerPostService.postInvoiceLedger(
        id,
        mergedData as unknown as Partial<Invoice>,
        ctx.workspaceId,
        ctx.actorUid,
        { collection: 'invoices', docId: id, action: 'update', data: finalData },
        context,
      ),
    );
    return (posted as unknown as Record<string, unknown>) || {};
  },

  async 'invoice.delete'(input, ctx) {
    const id = String(input.id || '');
    await withSamplePosting(ctx.workspaceId, ctx.sampleSession ?? null, context =>
      LedgerPostService.deletePostings(
        id,
        'invoiceId',
        ctx.workspaceId,
        { collection: 'invoices', docId: id, action: 'delete' },
        context,
      ),
    );
    return { id };
  },

  async 'bill.create'(input, ctx) {
    const finalData = (ctx.localRecord || input.bill || {}) as Record<string, unknown>;
    const docId = String(finalData.id || '');
    await withSamplePosting(ctx.workspaceId, ctx.sampleSession ?? null, context =>
      LedgerPostService.postBillLedger(
        docId,
        finalData as unknown as Partial<Bill>,
        ctx.workspaceId,
        ctx.actorUid,
        { collection: 'bills', docId, action: 'create', data: finalData },
        context,
      ),
    );
    return { id: docId };
  },

  async 'bill.update'(input, ctx) {
    const id = String(input.id || '');
    const finalData = (ctx.localRecord || input.data || {}) as Record<string, unknown>;
    const existingBill = (await readSavedDocumentRecord<Bill>('bills', id)) || {};
    const mergedData = { ...existingBill, ...finalData };
    await withSamplePosting(ctx.workspaceId, ctx.sampleSession ?? null, context =>
      LedgerPostService.postBillLedger(
        id,
        mergedData as unknown as Partial<Bill>,
        ctx.workspaceId,
        ctx.actorUid,
        { collection: 'bills', docId: id, action: 'update', data: finalData },
        context,
      ),
    );
    return { id };
  },

  async 'bill.delete'(input, ctx) {
    const id = String(input.id || '');
    await withSamplePosting(ctx.workspaceId, ctx.sampleSession ?? null, context =>
      LedgerPostService.deletePostings(
        id,
        'billId',
        ctx.workspaceId,
        { collection: 'bills', docId: id, action: 'delete' },
        context,
      ),
    );
    return { id };
  },

  async 'creditnote.create'(input, ctx) {
    const finalData = (ctx.localRecord || input.creditNote || {}) as Record<string, unknown>;
    const docId = String(finalData.id || '');
    await withSamplePosting(ctx.workspaceId, ctx.sampleSession ?? null, context =>
      LedgerPostService.postCreditNoteLedger(
        docId,
        finalData as unknown as Partial<CreditNote>,
        ctx.workspaceId,
        ctx.actorUid,
        { collection: 'creditNotes', docId, action: 'create', data: finalData },
        context,
      ),
    );
    return { id: docId };
  },

  async 'creditnote.update'(input, ctx) {
    const id = String(input.id || '');
    const finalData = (ctx.localRecord || input.data || {}) as Record<string, unknown>;
    const existing = (await readSavedDocumentRecord<CreditNote>('creditNotes', id)) || {};
    const mergedData = { ...existing, ...finalData };
    await withSamplePosting(ctx.workspaceId, ctx.sampleSession ?? null, context =>
      LedgerPostService.postCreditNoteLedger(
        id,
        mergedData as unknown as Partial<CreditNote>,
        ctx.workspaceId,
        ctx.actorUid,
        { collection: 'creditNotes', docId: id, action: 'update', data: finalData },
        context,
      ),
    );
    return { id };
  },

  async 'creditnote.delete'(input, ctx) {
    const id = String(input.id || '');
    await withSamplePosting(ctx.workspaceId, ctx.sampleSession ?? null, context =>
      LedgerPostService.deletePostings(
        id,
        'creditNoteId',
        ctx.workspaceId,
        { collection: 'creditNotes', docId: id, action: 'delete' },
        context,
      ),
    );
    return { id };
  },

  async 'vendorcredit.create'(input, ctx) {
    const finalData = (ctx.localRecord || input.vendorCredit || {}) as Record<string, unknown>;
    const docId = String(finalData.id || '');
    await withSamplePosting(ctx.workspaceId, ctx.sampleSession ?? null, context =>
      LedgerPostService.postVendorCreditLedger(
        docId,
        finalData as unknown as Partial<VendorCredit>,
        ctx.workspaceId,
        ctx.actorUid,
        { collection: 'vendorCredits', docId, action: 'create', data: finalData },
        context,
      ),
    );
    return { id: docId };
  },

  async 'vendorcredit.update'(input, ctx) {
    const id = String(input.id || '');
    const finalData = (ctx.localRecord || input.data || {}) as Record<string, unknown>;
    const existing = (await readSavedDocumentRecord<VendorCredit>('vendorCredits', id)) || {};
    const mergedData = { ...existing, ...finalData };
    await withSamplePosting(ctx.workspaceId, ctx.sampleSession ?? null, context =>
      LedgerPostService.postVendorCreditLedger(
        id,
        mergedData as unknown as Partial<VendorCredit>,
        ctx.workspaceId,
        ctx.actorUid,
        { collection: 'vendorCredits', docId: id, action: 'update', data: finalData },
        context,
      ),
    );
    return { id };
  },

  async 'vendorcredit.delete'(input, ctx) {
    const id = String(input.id || '');
    await withSamplePosting(ctx.workspaceId, ctx.sampleSession ?? null, context =>
      LedgerPostService.deletePostings(
        id,
        'vendorCreditId',
        ctx.workspaceId,
        { collection: 'vendorCredits', docId: id, action: 'delete' },
        context,
      ),
    );
    return { id };
  },

  async 'customer.create'(input, ctx) {
    const finalData = (ctx.localRecord || input.customer || {}) as Record<string, unknown>;
    const docId = String(finalData.id || '');
    await savePlainRecord(ctx.workspaceId, 'customers', docId, finalData, { create: true });
    return { id: docId };
  },

  async 'customer.update'(input, ctx) {
    const id = String(input.id || '');
    const localData = { ...(ctx.localRecord || (isRecord(input.data) ? input.data : {})) };
    if (isRecord(localData.metadata)) {
      localData.metadata = await mergeLocalPartyMetadata('customers', id, ctx.workspaceId, localData.metadata);
    }
    await savePlainRecord(ctx.workspaceId, 'customers', id, localData);
    return { id };
  },

  async 'customer.balance'(input, ctx) {
    return computeGuestPartyBalance('customers', String(input.id || ''), ctx);
  },

  async 'vendor.create'(input, ctx) {
    const finalData = (ctx.localRecord || input.vendor || {}) as Record<string, unknown>;
    const docId = String(finalData.id || '');
    await savePlainRecord(ctx.workspaceId, 'vendors', docId, finalData, { create: true });
    return { id: docId };
  },

  async 'vendor.update'(input, ctx) {
    const id = String(input.id || '');
    const localData = { ...(ctx.localRecord || (isRecord(input.data) ? input.data : {})) };
    if (isRecord(localData.metadata)) {
      localData.metadata = await mergeLocalPartyMetadata('vendors', id, ctx.workspaceId, localData.metadata);
    }
    await savePlainRecord(ctx.workspaceId, 'vendors', id, localData);
    return { id };
  },

  async 'vendor.balance'(input, ctx) {
    return computeGuestPartyBalance('vendors', String(input.id || ''), ctx);
  },

  async 'chartaccount.create'(input, ctx) {
    const finalData = (ctx.localRecord || input) as Record<string, unknown>;
    const docId = String(finalData.id || '');
    await savePlainRecord(ctx.workspaceId, 'chartAccounts', docId, finalData, { create: true });
    return { id: docId };
  },

  async 'autorule.learn'(input, ctx) {
    const cleanDesc = String(input.description || '').toLowerCase().trim();
    const accountId = String(input.accountId || '');
    const accountName = String(input.accountName || '');
    const patternId = learnedPatternId(cleanDesc);
    const nowIso = new Date().toISOString();
    await localSet(
      'rulePatterns',
      `${ctx.workspaceId}_${patternId}`,
      {
        uid: ctx.actorUid,
        workspaceId: ctx.workspaceId,
        description: cleanDesc,
        accountId,
        accountName,
        count: (ctx.patternCount || 0) + 1,
        lastUpdated: nowIso,
      },
      { merge: true },
    );
    await localSet(
      'learnedDeltas',
      `${ctx.workspaceId}_${patternId}`,
      {
        id: `${ctx.workspaceId}_${patternId}`,
        uid: ctx.actorUid,
        workspaceId: ctx.workspaceId,
        apiKeyId: 'human_web_console',
        description: cleanDesc.slice(0, 500),
        category: (accountName || 'General').slice(0, 100),
        timestamp: nowIso,
      },
      { merge: true },
    );
    return { patternId };
  },
});

export function getWorkspaceCommandTransport(
  workspaceId: string | null | undefined,
  sampleSession: object | null | undefined,
): CommandTransport {
  const isGuestOrSample = Boolean(sampleSession) || workspaceId === SAMPLE_WORKSPACE_ID;
  return resolveCommandTransport(isGuestOrSample, serverCommandTransport, guestCommandTransport);
}
