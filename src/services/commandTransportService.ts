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
import { assertGuestSession, guestRows, guestSession, readGuestTable, SAMPLE_WORKSPACE_ID } from '../lib/db/guestDatabase';
import { localDelete, localGet, localSet, localUpdate } from '../lib/db/localStore';
import { withSamplePosting } from '../lib/guestPosting';
import { learnedPatternId } from '../lib/learnedPatterns';
import { mergeMetadataPatch } from '../lib/metadataPatch';
import { savePlainRecord, setEstimateStatus } from '../lib/recordWrites';
import {
  GuestCommandTransport,
  resolveCommandTransport,
  ServerCommandTransport,
  type CommandTransport,
  type CommandTransportContext,
} from '../lib/commandTransport';
import { isOpenBill, isOpenInvoice } from '../lib/txFilters';
import { RMAS_METADATA_FIELD, WARRANTIES_METADATA_FIELD } from '../lib/warehouseRecords';
import { openBaseCents } from '../server/reports/partyReports';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Bill, CreditNote, Invoice, PurchaseOrder, Transaction, VendorCredit } from '../types';
import { deliveryWords, withDelivery, withoutDelivery, type Delivery } from '../areas/purchases/domain/goodsReceipts';
import { serverAnswer } from '../locales/serverAnswer';
import { LedgerPostService, type EntityMutation, type LedgerPostContext } from './LedgerPostService';
import { shellWords } from '../locales/areas/shell-words';
import { stagesProblem } from '../areas/crm/domain/rules';
import { crmStagesOf, isClosedStage } from '../areas/crm/model';

type StoredDocumentPath = 'invoices' | 'bills' | 'creditNotes' | 'vendorCredits' | 'customers' | 'vendors';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A stable guest create id for an operationId, and the first record saved under it for replay. */
function guestCreateIdentity(
  table: 'leads' | 'deals',
  prefix: 'lead' | 'deal',
  ctx: CommandTransportContext,
): { id: string; existing?: Record<string, unknown> } {
  if (!ctx.operationId) return { id: `${prefix}-${crypto.randomUUID()}` };
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(ctx.operationId)) throw new Error(`Invalid ${prefix} save identity.`);
  const id = `${prefix}_op_${ctx.operationId}`;
  const session = ctx.sampleSession ?? guestSession();
  assertGuestSession(session);
  const existing = readGuestTable(table, session!).find(row => row.id === id)?.data;
  return existing ? { id, existing } : { id };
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
    throw new Error(shellWords.t('commandTransportService.contactNotFoundWorkspace'));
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
    throw new Error(shellWords.t('commandTransportService.workspaceCurrencyRequiredComputeParty'));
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
      (sum, inv) => sum + openBaseCents(inv, homeCurrency),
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
      (sum, bill) => sum + openBaseCents(bill, homeCurrency),
      0,
    );
  }

  await localUpdate(entityType, entityId, {
    balanceCents,
    updatedAt: new Date().toISOString(),
  });
  return { id: entityId, balanceCents };
}

type PostingDocumentPath = 'invoices' | 'bills' | 'creditNotes' | 'vendorCredits';
type PostingDocumentKey = Parameters<typeof LedgerPostService.deletePostings>[1];

/** Each document retains its own ledger builder, result contract and reversal key.
 * Only the guest transport envelope and atomic capture/write are shared. */
function guestDocumentHandlers<T>(
  collectionPath: PostingDocumentPath,
  createField: 'invoice' | 'bill' | 'creditNote' | 'vendorCredit',
  reversalKey: PostingDocumentKey,
  post: (id: string, data: Partial<T>, workspaceId: string, actorUid: string, mutation: EntityMutation, context?: LedgerPostContext) => Promise<unknown>,
  resultOf: (id: string, posted: unknown) => Record<string, unknown>,
) {
  const save = async (action: 'create' | 'update', input: Record<string, unknown>, ctx: CommandTransportContext) => {
    const finalData = (ctx.localRecord || input[action === 'create' ? createField : 'data'] || {}) as Record<string, unknown>;
    const id = String((action === 'create' ? finalData.id : input.id) || '');
    const data = action === 'update'
      ? { ...((await readSavedDocumentRecord<T>(collectionPath, id)) || {}), ...finalData }
      : finalData;
    let allocatedNumber = '';
    if (collectionPath === 'invoices' && action === 'create') {
      const metadata = isRecord(data.metadata) ? data.metadata : undefined;
      const requested = typeof data.number === 'string' ? data.number.trim().toLowerCase() : '';
      const duplicate = Boolean(requested) && guestRows('invoices').some(row => row.id !== id && String(row.data.number || '').trim().toLowerCase() === requested);
      if (!requested || metadata?.provisionalNumber === true || duplicate) {
        // Loaded on demand: the sample-company numbering helper stays out of the app shell's static closure.
        const { allocateGuestNumber } = await import('../lib/guestNumbering');
        data.number = allocateGuestNumber(ctx.workspaceId, 'invoice');
        allocatedNumber = String(data.number);
      }
      if (metadata && 'provisionalNumber' in metadata) {
        const { provisionalNumber: _provisional, ...cleanMetadata } = metadata;
        if (Object.keys(cleanMetadata).length > 0) data.metadata = cleanMetadata;
        else delete data.metadata;
      }
    }
    const posted = await withSamplePosting(ctx.workspaceId, ctx.sampleSession ?? null, context =>
      post(id, data as unknown as Partial<T>, ctx.workspaceId, ctx.actorUid,
        { collection: collectionPath, docId: id, action, data: finalData }, context),
    );
    const result = resultOf(id, posted);
    return allocatedNumber
      ? { ...result, documentId: id, documentNumber: allocatedNumber }
      : result;
  };

  return {
    create: (input: Record<string, unknown>, ctx: CommandTransportContext) => save('create', input, ctx),
    update: (input: Record<string, unknown>, ctx: CommandTransportContext) => save('update', input, ctx),
    async delete(input: Record<string, unknown>, ctx: CommandTransportContext) {
      const id = String(input.id || '');
      await withSamplePosting(ctx.workspaceId, ctx.sampleSession ?? null, context =>
        LedgerPostService.deletePostings(id, reversalKey, ctx.workspaceId,
          { collection: collectionPath, docId: id, action: 'delete' }, context),
      );
      return { id };
    },
  };
}

const idResult = (id: string) => ({ id });
const invoiceHandlers = guestDocumentHandlers<Invoice>(
  'invoices', 'invoice', 'invoiceId', LedgerPostService.postInvoiceLedger,
  (_id, posted) => (posted as Record<string, unknown>) || {},
);
const billHandlers = guestDocumentHandlers<Bill>(
  'bills', 'bill', 'billId', LedgerPostService.postBillLedger, idResult,
);
const creditNoteHandlers = guestDocumentHandlers<CreditNote>(
  'creditNotes', 'creditNote', 'creditNoteId', LedgerPostService.postCreditNoteLedger, idResult,
);
const vendorCreditHandlers = guestDocumentHandlers<VendorCredit>(
  'vendorCredits', 'vendorCredit', 'vendorCreditId', LedgerPostService.postVendorCreditLedger, idResult,
);

async function samplePurchaseOrder(input: Record<string, unknown>, ctx: CommandTransportContext): Promise<PurchaseOrder> {
  const id = String(input.id || '');
  const found = (await getDoc(doc(db, 'purchaseOrders', id))).data() as PurchaseOrder | undefined;
  if (found?.workspaceId !== ctx.workspaceId) throw new Error(serverAnswer('This purchase order is not in the selected workspace.'));
  return { ...found, id };
}

export const guestCommandTransport = new GuestCommandTransport({
  'invoice.create': invoiceHandlers.create,
  'invoice.update': invoiceHandlers.update,
  'invoice.delete': invoiceHandlers.delete,
  // #1333 P0.4: the sample company has no server transaction, so the two halves land in its own store in
  // order — the invoice first, then the quote's stage — which is all the atomicity one tab needs.
  async 'estimate.convert'(input, ctx) {
    const finalData = (ctx.localRecord || (isRecord(input.invoice) ? input.invoice : {})) as Record<string, unknown>;
    const invoiceId = String(finalData.id || '');
    const estimateId = String(input.id || '');
    // SF-16: the milestone is checked before the invoice is made, and marked with it
    let milestonePatch: Record<string, unknown> | undefined;
    if (input.milestoneId !== undefined) {
      const quote = await getDoc(doc(db, 'estimates', estimateId));
      const quoteData = quote.exists() ? quote.data() as { workspaceId?: string; amountCents?: number; milestones?: Array<{ id: string; label?: string; percent?: number; invoicedAt?: string }> } : undefined;
      if (!quoteData || quoteData.workspaceId !== ctx.workspaceId) throw new Error('This quote is not in the selected workspace.');
      const milestones = Array.isArray(quoteData.milestones) ? quoteData.milestones : [];
      const milestone = milestones.find(m => m.id === input.milestoneId);
      if (!milestone) throw new Error('This order does not have that milestone.');
      if (milestone.invoicedAt) throw new Error(`The milestone "${milestone.label || milestone.id}" was already invoiced. Open that invoice instead of making a second one.`);
      if (input.partCents === undefined) throw new Error('A milestone is billed as a part of the order; send its part cents with the milestone.');
      const expectedCents = Math.round(Number(quoteData.amountCents || 0) * Number(milestone.percent || 0) / 100);
      if (Number(input.partCents) !== expectedCents) throw new Error(`This part is not the milestone's percentage of the order (${expectedCents} cents).`);
      milestonePatch = { milestones: milestones.map(m => m.id === input.milestoneId ? { ...m, invoicedAt: new Date().toISOString() } : m) };
    }
    const created = await invoiceHandlers.create(input, ctx);
    // a whole conversion always walks the one-way door; a part only when it finishes the order —
    // the invoice is already in the store, so the sum is what the order has billed after this call
    let markConverted = input.partCents === undefined;
    if (!markConverted) {
      const quote = await getDoc(doc(db, 'estimates', estimateId));
      const rows = (await getDocs(query(collection(db, 'invoices'), where('workspaceId', '==', ctx.workspaceId)))).docs
        .map(snapshot => snapshot.data() as { metadata?: { convertedFromEstimateId?: string }; amountCents?: number; status?: string });
      const total = Number((quote.data() as { amountCents?: number } | undefined)?.amountCents || 0);
      const invoiced = rows.filter(row => row.metadata?.convertedFromEstimateId === estimateId && !['void', 'cancelled'].includes(String(row.status || '')))
        .reduce((sum, row) => sum + Number(row.amountCents || 0), 0);
      markConverted = invoiced >= total;
    }
    if (markConverted) await setEstimateStatus(ctx.workspaceId, estimateId, 'converted', { convertedInvoiceId: invoiceId, ...(milestonePatch || {}) });
    else if (milestonePatch) await localUpdate('estimates', estimateId, { ...milestonePatch, updatedAt: new Date().toISOString() });
    return {
      estimateId,
      invoiceId,
      invoiceNumber: String(finalData.number || invoiceId),
      created: true,
      ...(isRecord(created) && typeof created.cogsPendingReason === 'string' ? { cogsPendingReason: created.cogsPendingReason } : {}),
    };
  },
  'bill.create': billHandlers.create,
  'bill.update': billHandlers.update,
  'bill.delete': billHandlers.delete,
  'creditnote.create': creditNoteHandlers.create,
  'creditnote.update': creditNoteHandlers.update,
  'creditnote.delete': creditNoteHandlers.delete,
  'vendorcredit.create': vendorCreditHandlers.create,
  'vendorcredit.update': vendorCreditHandlers.update,
  'vendorcredit.delete': vendorCreditHandlers.delete,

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

  async 'purchaseorder.receive'(input, ctx) {
    const order = await samplePurchaseOrder(input, ctx);
    const { after, receipt } = withDelivery(order, input as unknown as Delivery, { id: crypto.randomUUID(), by: ctx.actorUid, at: new Date().toISOString() });
    await localUpdate('purchaseOrders', order.id, { ...after, updatedAt: receipt.createdAt });
    return { id: order.id, receiptId: receipt.id, receiptNumber: receipt.receiptNumber, status: after.status, delivery: deliveryWords(receipt) };
  },
  async 'purchaseorder.undoreceipt'(input, ctx) {
    const order = await samplePurchaseOrder(input, ctx);
    const undone = withoutDelivery(order, String(input.receiptId || ''));
    if (undone) await localUpdate('purchaseOrders', order.id, { ...undone.after, updatedAt: new Date().toISOString() });
    return { id: order.id, status: undone?.after.status ?? order.status, delivery: undone ? deliveryWords(undone.receipt) : [] };
  },

  async 'crm.leadcreate'(input, ctx) {
    const lead = isRecord(input.lead) ? input.lead : {};
    const name = String(lead.name || '').trim();
    if (!name) throw new Error('Say the name of the lead.');
    const { id, existing } = guestCreateIdentity('leads', 'lead', ctx);
    if (existing) return { lead: existing };
    const now = new Date().toISOString();
    const record = {
      id, uid: ctx.actorUid, workspaceId: ctx.workspaceId, name,
      ...(String(lead.companyName || '').trim() ? { companyName: String(lead.companyName).trim() } : {}),
      ...(String(lead.email || '').trim() ? { email: String(lead.email).trim() } : {}),
      ...(String(lead.phone || '').trim() ? { phone: String(lead.phone).trim() } : {}),
      ...(String(lead.taxNumber || '').trim() ? { taxNumber: String(lead.taxNumber).trim() } : {}),
      ...(String(lead.source || '').trim() ? { source: String(lead.source).trim() } : {}),
      ...(String(lead.notes || '').trim() ? { notes: String(lead.notes).trim() } : {}),
      ownerUid: ctx.actorUid, createdBy: ctx.actorUid, createdAt: now, updatedAt: now,
    };
    await localSet('leads', id, record);
    return { lead: record };
  },

  async 'crm.leadupdate'(input, ctx) {
    const id = String(input.id || '');
    const current = await localGet('leads', id);
    if (!current || current.workspaceId !== ctx.workspaceId) throw new Error('That lead is not here any more.');
    const data = isRecord(input.data) ? input.data : {};
    const patch: Record<string, unknown> = {};
    for (const key of ['name', 'companyName', 'email', 'phone', 'taxNumber', 'source', 'notes'] as const) {
      if (data[key] !== undefined) patch[key] = String(data[key] ?? '').trim() || null;
    }
    if (data.name !== undefined && !String(data.name).trim()) throw new Error('Say the name of the lead.');
    if (isRecord(data.metadata)) patch.metadata = data.metadata;
    const updated = { ...current, ...patch, updatedAt: new Date().toISOString() };
    await localSet('leads', id, updated);
    return { lead: updated };
  },

  async 'crm.leadremove'(input, ctx) {
    const id = String(input.id || '');
    const current = await localGet('leads', id);
    if (current && current.workspaceId === ctx.workspaceId) await localDelete('leads', id);
    return { id };
  },

  async 'crm.dealcreate'(input, ctx) {
    const deal = isRecord(input.deal) ? input.deal : {};
    const title = String(deal.title || '').trim();
    if (!title) throw new Error('Say what the deal is.');
    const cents = Number(deal.expectedAmountCents || 0);
    if (!Number.isSafeInteger(cents) || cents < 0) throw new Error('Use a whole amount of money, zero or more.');
    const workspace = await localGet('workspaces', ctx.workspaceId);
    const bookCurrency = String(workspace?.currency || ctx.homeCurrency || '').trim().toUpperCase();
    const currency = String(deal.currency || bookCurrency).trim().toUpperCase();
    const stage = String(deal.stage || 'new');
    const lostReason = String(deal.lostReason || '').trim();
    if (stage === 'lost' && !lostReason) throw new Error('Say why the deal was lost.');
    const { id, existing } = guestCreateIdentity('deals', 'deal', ctx);
    if (existing) return { deal: existing };
    const now = new Date().toISOString();
    const closed = stage === 'won' || stage === 'lost';
    const record = {
      id, uid: ctx.actorUid, workspaceId: ctx.workspaceId, title,
      ...(deal.leadId ? { leadId: String(deal.leadId) } : {}),
      ...(deal.customerId ? { customerId: String(deal.customerId) } : {}),
      expectedAmountCents: cents, currency, expectedCloseDate: String(deal.expectedCloseDate || ''),
      stage, ownerUid: String(deal.ownerUid || ctx.actorUid), labels: isRecord(deal.labels) ? deal.labels : {},
      ...(stage === 'lost' ? { lostReason } : {}),
      ...(closed ? { closedAt: now, closedBy: ctx.actorUid } : {}),
      createdBy: ctx.actorUid, createdAt: now, updatedAt: now,
    };
    await localSet('deals', id, record);
    return { deal: record };
  },

  async 'crm.dealupdate'(input, ctx) {
    const id = String(input.id || '');
    const current = await localGet('deals', id);
    if (!current || current.workspaceId !== ctx.workspaceId) throw new Error('That deal is not here any more.');
    const data = isRecord(input.data) ? input.data : {};
    const patch: Record<string, unknown> = {};
    for (const key of ['title', 'currency', 'expectedCloseDate', 'ownerUid'] as const) {
      if (data[key] !== undefined) patch[key] = String(data[key]);
    }
    if (data.title !== undefined && !String(data.title).trim()) throw new Error('Say what the deal is.');
    if (data.expectedAmountCents !== undefined) {
      const cents = Number(data.expectedAmountCents);
      if (!Number.isSafeInteger(cents) || cents < 0) throw new Error('Use a whole amount of money, zero or more.');
      patch.expectedAmountCents = cents;
    }
    if (data.leadId !== undefined) patch.leadId = data.leadId || null;
    if (data.customerId !== undefined) patch.customerId = data.customerId || null;
    if (data.labels !== undefined && isRecord(data.labels)) patch.labels = data.labels;
    if (isRecord(data.metadata)) patch.metadata = data.metadata;
    if (data.stage !== undefined) {
      const stage = String(data.stage);
      const lostReason = String(data.lostReason || '').trim();
      if (stage === 'lost' && !lostReason) throw new Error('Say why the deal was lost.');
      const now = new Date().toISOString();
      Object.assign(patch, { stage, closedAt: null, closedBy: null, lostReason: null });
      if (stage === 'won' || stage === 'lost') { patch.closedAt = now; patch.closedBy = ctx.actorUid; }
      if (stage === 'lost') patch.lostReason = lostReason;
    }
    const updated = { ...current, ...patch, updatedAt: new Date().toISOString() };
    await localSet('deals', id, updated);
    return { deal: updated };
  },

  async 'crm.dealstage'(input, ctx) {
    const id = String(input.dealId || input.id || '');
    const current = await localGet('deals', id);
    if (!current || current.workspaceId !== ctx.workspaceId) throw new Error('That deal is not here any more.');
    const stage = String(input.stage || '');
    const lostReason = String(input.lostReason || '').trim();
    if (stage === 'lost' && !lostReason) throw new Error('Say why the deal was lost.');
    const now = new Date().toISOString();
    const closed = stage === 'won' || stage === 'lost';
    const updated = { ...current, stage, updatedAt: now } as Record<string, unknown>;
    delete updated.closedAt; delete updated.closedBy; delete updated.lostReason;
    if (closed) { updated.closedAt = now; updated.closedBy = ctx.actorUid; }
    if (stage === 'lost') updated.lostReason = lostReason;
    await localSet('deals', id, updated);
    return { deal: updated };
  },

  async 'crm.dealremove'(input, ctx) {
    const id = String(input.dealId || input.id || '');
    const current = await localGet('deals', id);
    if (current && current.workspaceId === ctx.workspaceId) await localDelete('deals', id);
    return { dealId: id };
  },

  async 'crm.stages'(input, ctx) {
    const current = await localGet('workspaces', ctx.workspaceId);
    if (!current) throw new Error('The sample company is not open.');
    const problem = stagesProblem(input.stages);
    if (problem) throw new Error(problem);
    const rawStages = input.stages as Array<{ id: string; name?: string }>;
    const stages = rawStages.map(stage => ({
      id: stage.id.trim(),
      ...(stage.name !== undefined ? { name: stage.name.trim() } : {}),
    }));
    const previous = crmStagesOf(current);
    const kept = new Set(stages.map(stage => stage.id));
    const removed = previous.filter(stage => !kept.has(stage.id));
    if (removed.length > 0) {
      const session = ctx.sampleSession ?? guestSession();
      assertGuestSession(session);
      const openDeals = readGuestTable('deals', session!)
        .map(row => row.data)
        .filter(deal => typeof deal.stage === 'string' && !isClosedStage(deal.stage));
      for (const stage of removed) {
        const count = openDeals.filter(deal => deal.stage === stage.id).length;
        if (count > 0) throw new Error(`The stage "${stage.name || stage.id}" is used by ${count} open deal${count === 1 ? '' : 's'}. Move them first.`);
      }
    }
    await localSet('workspaces', ctx.workspaceId, { ...current, crmStages: { stages } });
    return { stages, previousStages: previous };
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
