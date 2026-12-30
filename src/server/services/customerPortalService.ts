import { workspaceIn } from '../db/oneSaving';
import { documentCompany } from './pdfService';
import { booksCurrency, documentCurrency } from '../../lib/bookCurrency';
import type { Firestore, Transaction } from '../db/firestore';
import { workspaceRole } from '../../lib/periodLock';
import { calculateAmountDue } from '../../lib/documentMath';
import { openDueDay } from '../../areas/sales/domain/heldBack';
import { holdsSending } from '../../lib/invoiceApproval';
import { writeServerAuditLog } from './auditLogService';
import { codeFrom, ensurePayCode, linkCodeOf, linkRowRef, newLinkCode, portalWorldFrom, recordForCode } from './publicLinkCodes';

/**
 * Customer portal (K-27 / M-19): one private link per customer (`/c/<token>`) that shows the
 * customer their issued invoices, what is still due on each, and a "View and pay" link to each
 * invoice's own page (`/i/<pay token>`). Bookkeepers and above create, replace or turn off the link;
 * the token is kept where only the server reads it (publicLinkCodes). The page shows nothing else: no other
 * customer, no drafts, no voided invoices, no ledger.
 */
export class PortalError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const WRITERS = ['owner', 'accountant', 'bookkeeper'];
export const PORTAL_TOKEN = /^cp_[a-f0-9]{48}$/;

interface Actor { workspaceId: string; uid: string; email?: string; customerId: string; worldId?: string }

async function customerFor(db: Firestore, t: Parameters<Parameters<Firestore['runTransaction']>[0]>[0], input: Actor) {
  const ws = await workspaceIn(db, t, input.workspaceId);
  if (!ws) throw new PortalError(404, 'Workspace not found');
  if (!WRITERS.includes(workspaceRole(ws as never, input.uid))) throw new PortalError(403, 'Only owners, accountants and bookkeepers share portal links');
  const ref = db.collection('customers').doc(input.customerId);
  const customer = (await t.get(ref)).data();
  if (!customer || customer.workspaceId !== input.workspaceId) throw new PortalError(404, 'That customer is not in this workspace');
  return { ref, customer, ws };
}

/** A new link for the customer; an earlier one stops working. */
export async function createPortalLink(db: Firestore, input: Actor, outer?: Transaction): Promise<{ token: string; worldId?: string }> {
  const create = async (t: Transaction) => {
    const { ref, customer, ws } = await customerFor(db, t, input);
    if (input.worldId) {
      const worldAxis = Array.isArray(ws.dimensions) && ws.dimensions.some((axis: Record<string, unknown>) => axis.id === 'world' && axis.isWorld === true);
      // Dimension rows are stored under `${workspaceId}_${dimensionId}_${logicalId}`; the link keeps
      // the logical id so invoice matching compares against the same label value users pick.
      const node = (await t.get(db.collection('dimensionNodes').doc(`${input.workspaceId}_world_${input.worldId}`))).data();
      if (!worldAxis || !node || node.workspaceId !== input.workspaceId || node.dimensionId !== 'world'
        || (node.id !== undefined && node.id !== input.worldId)) {
        throw new PortalError(400, 'Choose an existing value on this workspace’s world axis');
      }
    }
    const rowRef = linkRowRef(db, 'customer', input.customerId);
    const had = codeFrom('customer', (await t.get(rowRef)).data(), customer);
    const token = newLinkCode('customer');
    const at = new Date().toISOString();
    t.set(rowRef, { workspaceId: input.workspaceId, kind: 'customer', recordId: input.customerId, code: token, createdAt: at, ...(input.worldId ? { worldId: input.worldId } : {}) });
    // the code no longer goes on the customer row, which every member reads
    t.update(ref, { portalToken: null, portalTokenAt: at, portalWorldId: input.worldId || null });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'CUSTOMER_PORTAL_LINK', entityType: 'customers', entityId: input.customerId,
      details: { description: `${had ? 'Replaced' : 'Created'} the portal link of "${String(customer.name || input.customerId)}"` },
    }, { db, tx: t });
    return { token, ...(input.worldId ? { worldId: input.worldId } : {}) };
  };
  return outer ? create(outer) : db.runTransaction(create);
}

interface PayLinkActor { workspaceId: string; uid: string; email?: string; invoiceId: string }

async function invoiceFor(db: Firestore, t: Parameters<Parameters<Firestore['runTransaction']>[0]>[0], input: PayLinkActor) {
  const ws = await workspaceIn(db, t, input.workspaceId);
  if (!ws) throw new PortalError(404, 'Workspace not found');
  if (!WRITERS.includes(workspaceRole(ws as never, input.uid))) throw new PortalError(403, 'Only owners, accountants and bookkeepers turn off payment links');
  const ref = db.collection('invoices').doc(input.invoiceId);
  const invoice = (await t.get(ref)).data();
  if (!invoice || invoice.workspaceId !== input.workspaceId) throw new PortalError(404, 'That invoice is not in this workspace');
  return { ref, invoice };
}

/** Turn off an invoice's public payment link; a new link can be made later. */
export async function revokePayLink(db: Firestore, input: PayLinkActor, outer?: Transaction): Promise<void> {
  const revoke = async (t: Transaction) => {
    const { ref, invoice } = await invoiceFor(db, t, input);
    const rowRef = linkRowRef(db, 'invoice', input.invoiceId);
    if (!codeFrom('invoice', (await t.get(rowRef)).data(), invoice)) return;
    // kept without a code, so a code still on the invoice row cannot open the page again
    t.set(rowRef, { workspaceId: input.workspaceId, kind: 'invoice', recordId: input.invoiceId, revokedAt: new Date().toISOString() });
    t.update(ref, { paymentToken: null, updatedAt: new Date().toISOString() });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'INVOICE_PAY_LINK_OFF', entityType: 'invoices', entityId: input.invoiceId,
      details: { description: `Turned off the payment link of invoice "${String(invoice.invoiceNumber || invoice.number || input.invoiceId)}"` },
    }, { db, tx: t });
  };
  await (outer ? revoke(outer) : db.runTransaction(revoke));
}

export async function revokePortalLink(db: Firestore, input: Actor, outer?: Transaction): Promise<void> {
  const revoke = async (t: Transaction) => {
    const { ref, customer } = await customerFor(db, t, input);
    const rowRef = linkRowRef(db, 'customer', input.customerId);
    if (!codeFrom('customer', (await t.get(rowRef)).data(), customer)) return;
    // kept without a code, so a code still on the customer row cannot open the page again
    t.set(rowRef, { workspaceId: input.workspaceId, kind: 'customer', recordId: input.customerId, revokedAt: new Date().toISOString() });
    t.update(ref, { portalToken: null, portalTokenAt: null, portalWorldId: null });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'CUSTOMER_PORTAL_LINK_OFF', entityType: 'customers', entityId: input.customerId,
      details: { description: `Turned off the portal link of "${String(customer.name || input.customerId)}"` },
    }, { db, tx: t });
  };
  await (outer ? revoke(outer) : db.runTransaction(revoke));
}

/** The customer's live link, for someone who may share it. The code is not on any record a member can read. */
export async function readPortalLink(db: Firestore, input: Actor): Promise<{ token: string; worldId?: string }> {
  return db.runTransaction(async t => {
    const { customer } = await customerFor(db, t, input);
    const row = (await t.get(linkRowRef(db, 'customer', input.customerId))).data();
    const token = codeFrom('customer', row, customer);
    const worldId = portalWorldFrom(row, customer);
    return { token, ...(token && worldId ? { worldId } : {}) };
  });
}

export interface PortalInvoice { number: string; date: string; dueDate: string; totalCents: number; dueCents: number; currency: string; status: 'open' | 'overdue' | 'paid'; payPath: string }
export interface PortalView { business: string; customer: string; currency: string; owedCents: number; invoices: PortalInvoice[]; /** EU-I2: show "Sent with …" (off when the business turned it off) */ poweredBy: boolean }

const HIDDEN = new Set(['draft', 'void', 'voided', 'cancelled']);

/** One entry's explicit world value, from its dimensions map or direct field. */
function entryWorld(entry: Record<string, unknown>): unknown {
  const dims = entry.dimensions && typeof entry.dimensions === 'object' ? entry.dimensions as Record<string, unknown> : {};
  return dims.world !== undefined && dims.world !== null ? dims.world : entry.worldId;
}

/**
 * Strict Path B portal partition: mixed/no-world documents never cross the selected entity boundary.
 * Both invoice items (the writer representation) and lines (the public invoice page representation)
 * are checked, because the portal must gate every field the downstream view can disclose.
 */
export function invoiceMatchesPortalWorld(invoice: Record<string, unknown>, worldId?: string | null): boolean {
  if (!worldId) return true;
  const headerDimensions = invoice.dimensions && typeof invoice.dimensions === 'object' ? invoice.dimensions as Record<string, unknown> : {};
  const headerWorld = headerDimensions.world !== undefined && headerDimensions.world !== null ? headerDimensions.world : invoice.worldId;
  if (headerWorld !== undefined && headerWorld !== null && headerWorld !== worldId) return false;
  const headerMatch = headerWorld === worldId;
  const items = Array.isArray(invoice.items) ? invoice.items as Array<Record<string, unknown>> : [];
  const lines = Array.isArray(invoice.lines) ? invoice.lines as Array<Record<string, unknown>> : [];
  const checks = [items, lines].filter(list => list.length > 0);
  if (checks.length) return checks.every(list => list.every(item => entryWorld(item) === worldId));
  return headerMatch;
}

/**
 * What the portal shows for a token, or null when it isn't a live link. Open invoices without a pay
 * page get one (as emailing them does), so each can be paid from here.
 */
export async function portalView(db: Firestore, token: string, today: string): Promise<PortalView | null> {
  if (!PORTAL_TOKEN.test(token)) return null;
  const customerDoc = await recordForCode(db, 'customer', token);
  const customer = customerDoc?.data();
  if (!customerDoc || !customer?.workspaceId) return null;
  const ws = (await db.collection('workspaces').doc(customer.workspaceId).get()).data();
  if (!ws) return null;
  const worldId = portalWorldFrom((await linkRowRef(db, 'customer', customerDoc.id).get()).data(), customer);
  const invoices = await db.collection('invoices').where('workspaceId', '==', customer.workspaceId).where('customerId', '==', customerDoc.id).get();
  const rows: PortalInvoice[] = [];
  for (const d of invoices.docs) {
    const inv = d.data();
    if (HIDDEN.has(String(inv.status || '').toLowerCase())) continue;
    // an invoice still waiting for (or sent back by) an approver has not gone to the customer yet
    if (holdsSending(inv as never, ws.invoiceApproval, booksCurrency(ws))) continue;
    // A link can be restricted to one Path B world. Check the invoice header and every item/split
    // dimension coordinate; do not show a document that has no explicit matching world value.
    if (!invoiceMatchesPortalWorld(inv, worldId)) continue;
    const dueCents = calculateAmountDue(inv as never);
    const payToken = dueCents > 0
      ? await ensurePayCode(db, d.id, customer.workspaceId)
      : await linkCodeOf(db, 'invoice', d.id, inv);
    const dueDate = String(inv.dueDate || inv.date || '').slice(0, 10), openDay = openDueDay(inv);
    rows.push({
      number: String(inv.number || ''), date: String(inv.date || '').slice(0, 10), dueDate,
      totalCents: Number(inv.amountCents) || 0, dueCents, currency: documentCurrency(inv, ws),
      status: dueCents <= 0 ? 'paid' : openDay && openDay < today ? 'overdue' : 'open',
      payPath: payToken ? `/i/${payToken}` : '',
    });
  }
  rows.sort((a, b) => (a.status === 'paid' ? 1 : 0) - (b.status === 'paid' ? 1 : 0) || a.dueDate.localeCompare(b.dueDate) || a.number.localeCompare(b.number));
  const currency = booksCurrency(ws);
  return {
    business: documentCompany(undefined, ws), customer: String(customer.name || ''), currency,
    poweredBy: (ws.branding as { hidePoweredBy?: boolean } | undefined)?.hidePoweredBy !== true,
    owedCents: rows.filter(r => r.currency === currency).reduce((s, r) => s + r.dueCents, 0),
    invoices: rows.filter(r => r.status !== 'paid' || r.date >= `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`),
  };
}
