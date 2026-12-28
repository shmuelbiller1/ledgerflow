/**
 * Deal → estimate and deal → invoice (docs/design/CRM.md §3).
 *
 * Two idempotency layers: the command runner's request key, and the logical link on the deal
 * (`estimateIds[0]` / `invoiceIds[0]`) read inside the serializable transaction. A second call, or
 * the loser of two calls at once, returns the document the deal already links and makes no second
 * customer and no second draft. Drafts only: nothing posts until a person sends or posts them.
 */
import type { CommandContext } from '../../../server/commands/types';
import type { Transaction } from '../../../server/db/firestore';
import { customerCreateCommand } from '../../../server/commands/customers';
import { estimateSaveCommand } from '../../../server/commands/estimates';
import { invoiceCreateCommand, invoiceCreateInput } from '../../../server/commands/documents';
import { planNumbersInTransaction } from '../../../server/services/numberingService';
import { todayIn } from '../../../server/services/postingContextLoader';
import { addDaysYMD } from '../../../lib/calendarDate';
import { normalizeDigits, normalizeEmail } from '../domain/rules';
import type { Deal, Lead } from '../model';
import { dealScope } from './shared';
import { scopedDeal, workspaceOf, refuse, notFound, assertInWorkspace } from './shared';

export type ConvertKind = 'estimate' | 'invoice';
export interface ConvertResult {
  dealId: string;
  customerId: string;
  customerCreated: boolean;
  estimateId?: string;
  invoiceId?: string;
  created: boolean;
}

function liveDocument(data: Record<string, unknown> | undefined): boolean {
  if (!data) return false;
  const status = String(data.status || '').toLowerCase();
  return !['void', 'cancelled', 'deleted'].includes(status) && data.deleted !== true;
}

async function existingLinked(ctx: CommandContext, tx: Transaction, kind: ConvertKind, documentId: string): Promise<boolean> {
  const collection = kind === 'estimate' ? 'estimates' : 'invoices';
  const snapshot = await tx.get(ctx.db.collection(collection).doc(documentId));
  const data = snapshot.data() as Record<string, unknown> | undefined;
  return Boolean(snapshot.exists && data && data.workspaceId === ctx.workspaceId && liveDocument(data));
}

async function leadOf(ctx: CommandContext, tx: Transaction, deal: Deal): Promise<Lead | undefined> {
  if (!deal.leadId) return undefined;
  const snapshot = await tx.get(ctx.db.collection('leads').doc(deal.leadId));
  const lead = snapshot.data() as Lead | undefined;
  if (!snapshot.exists || !lead || lead.workspaceId !== ctx.workspaceId) return undefined;
  return lead;
}

interface ResolvedCustomer { customerId: string; customerName: string; customerCreated: boolean }
interface CustomerPlan {
  resolved?: ResolvedCustomer & { dealPatch: Record<string, unknown>; leadPatch: Record<string, unknown> };
  fresh?: { ref: unknown; record: Record<string, unknown> };
}

/** Read phase: choose an existing customer or prepare a new one. Makes no writes, so it may run before the counter read. */
async function planCustomer(ctx: CommandContext, tx: Transaction, workspace: Record<string, unknown>, deal: Deal, lead: Lead | undefined, chosen: string | undefined): Promise<CustomerPlan> {
  const pick = async (id: string): Promise<ResolvedCustomer> => {
    await assertInWorkspace(ctx, tx, 'customers', id, 'customer');
    const data = (await tx.get(ctx.db.collection('customers').doc(id))).data() as Record<string, unknown>;
    return { customerId: id, customerName: String(data.name || deal.title), customerCreated: false };
  };
  if (chosen) {
    const picked = await pick(chosen);
    return { resolved: { ...picked, dealPatch: { customerId: picked.customerId }, leadPatch: lead ? { convertedCustomerId: picked.customerId } : {} } };
  }
  if (deal.customerId) {
    const picked = await pick(deal.customerId);
    return { resolved: { ...picked, dealPatch: { customerId: picked.customerId }, leadPatch: lead && !lead.convertedCustomerId ? { convertedCustomerId: picked.customerId } : {} } };
  }
  const snapshot = await tx.get(ctx.db.collection('customers').where('workspaceId', '==', ctx.workspaceId));
  const email = normalizeEmail(lead?.email);
  const phone = normalizeDigits(lead?.phone);
  const ids: string[] = [];
  if (lead && (email || phone)) {
    for (const doc of snapshot.docs) {
      const customer = doc.data() as Record<string, unknown>;
      if ((email && normalizeEmail(customer.email) === email) || (phone && normalizeDigits(customer.phone) === phone)) ids.push(doc.id);
    }
  }
  if (ids.length === 1) {
    const picked = await pick(ids[0]);
    return { resolved: { ...picked, dealPatch: { customerId: picked.customerId }, leadPatch: lead ? { convertedCustomerId: picked.customerId } : {} } };
  }
  if (ids.length > 1) {
    refuse(`More than one customer matches this lead: ${ids.join(', ')}. Choose the customer and try again.`, 409, 'CONFLICT');
  }
  const id = ctx.db.collection('customers').doc().id;
  const candidate = {
    id,
    name: (lead?.companyName || lead?.name || deal.title).trim().slice(0, 200),
    ...(lead?.email ? { email: lead.email } : {}),
    ...(lead?.phone ? { phone: lead.phone } : {}),
    ...(lead?.notes ? { notes: lead.notes } : {}),
    status: 'active',
  };
  // Same input schema as customer.create, so a name the customer form refuses is refused here too.
  const parsed = customerCreateCommand.input.parse({ customer: candidate });
  const nameKey = parsed.customer.name.trim().toLowerCase();
  const clash = snapshot.docs.some(doc => String((doc.data() as Record<string, unknown>).name || '').trim().toLowerCase() === nameKey);
  if (clash) refuse(`A customer named "${parsed.customer.name}" already exists. Choose that customer or rename the lead.`, 409, 'CONFLICT');
  const { importBatchId: _importBatchId, ...profile } = parsed.customer;
  void workspace;
  const now = new Date().toISOString();
  return {
    fresh: {
      ref: ctx.db.collection('customers').doc(id),
      record: { ...profile, id, uid: ctx.actor, workspaceId: ctx.workspaceId, balanceCents: 0, createdAt: now, updatedAt: now },
    },
  };
}

function oneDraftLine(deal: Deal): Array<{ description: string; quantity: number; rateCents: number; amountCents: number }> {
  if (!(deal.expectedAmountCents > 0)) return [];
  return [{ description: deal.title.slice(0, 200), quantity: 1, rateCents: deal.expectedAmountCents, amountCents: deal.expectedAmountCents }];
}

export async function convertDealToDocument(ctx: CommandContext, tx: Transaction, kind: ConvertKind, dealId: string, chosenCustomerId: string | undefined): Promise<ConvertResult> {
  const workspace = await workspaceOf(ctx, tx);
  const deal = await scopedDeal(ctx, tx, dealId, dealScope(workspace));
  const linkedIds = kind === 'estimate' ? deal.estimateIds ?? [] : deal.invoiceIds ?? [];
  const first = linkedIds[0];
  if (first && await existingLinked(ctx, tx, kind, first)) {
    return {
      dealId: deal.id, customerId: String(deal.customerId || ''), customerCreated: false,
      ...(kind === 'estimate' ? { estimateId: first } : { invoiceId: first }), created: false,
    };
  }
  const lead = await leadOf(ctx, tx, deal);
  const now = new Date().toISOString();
  const date = todayIn(typeof workspace.timezone === 'string' ? workspace.timezone : undefined);
  const metadata = { crmDealId: deal.id, crmDealTitle: deal.title, ...(Object.keys(deal.labels).length ? { crmLabels: deal.labels } : {}) };
  // All transaction reads happen before the first write: the customer lookup, the number plan, the invoice plan.
  const customerPlan = await planCustomer(ctx, tx, workspace, deal, lead, chosenCustomerId);
  const numberPlan = await planNumbersInTransaction(ctx.db, tx, ctx.workspaceId, kind, 1, date);
  const number = numberPlan.numbers[0];
  const resolved: ResolvedCustomer & { dealPatch: Record<string, unknown>; leadPatch: Record<string, unknown> } = customerPlan.resolved ?? (() => {
    const fresh = customerPlan.fresh!;
    const customerId = String(fresh.record.id);
    return {
      customerId, customerName: String(fresh.record.name), customerCreated: true,
      dealPatch: { customerId }, leadPatch: lead ? { convertedCustomerId: customerId } : {},
    };
  })();
  const writeCustomer = () => {
    if (customerPlan.fresh) tx.create(customerPlan.fresh.ref as Parameters<Transaction['create']>[0], customerPlan.fresh.record);
  };
  const writeLinks = () => {
    const dealPatch: Record<string, unknown> = {
      ...resolved.dealPatch,
      ...(kind === 'estimate' ? { estimateIds: [...linkedIds, estimateId] } : { invoiceIds: [...linkedIds, invoiceId] }),
      updatedAt: now,
    };
    tx.update(ctx.db.collection('deals').doc(deal.id), dealPatch);
    if (lead && !lead.convertedCustomerId && resolved.leadPatch.convertedCustomerId) {
      tx.update(ctx.db.collection('leads').doc(lead.id), { ...resolved.leadPatch, updatedAt: now });
    }
  };
  let estimateId: string | undefined;
  let invoiceId: string | undefined;

  if (kind === 'estimate') {
    const parsed = estimateSaveCommand.input.parse({
      number, customerId: resolved.customerId, customerName: resolved.customerName, date, expiryDate: addDaysYMD(date, 30),
      amountCents: deal.expectedAmountCents, currency: deal.currency, status: 'draft', description: deal.title,
      lines: oneDraftLine(deal).map(line => ({ description: line.description, quantity: line.quantity, unitPriceCents: line.rateCents, amountCents: line.amountCents })),
    });
    // The shared estimate input takes no metadata and its handler writes the whole document, so the
    // same validated fields plus the CRM link are written in one set (one write per document).
    const ref = ctx.db.collection('estimates').doc();
    estimateId = (ref as unknown as { id: string }).id;
    const { id: _id, opened: _opened, invoicedMilestoneId: _invoiced, ...fields } = parsed as Record<string, unknown>;
    numberPlan.commit(tx);
    writeCustomer();
    tx.set(ref, {
      ...fields, id: estimateId, uid: ctx.actor, workspaceId: ctx.workspaceId,
      status: parsed.status || 'draft', createdAt: now, updatedAt: now, metadata,
    });
    writeLinks();
  } else {
    const raw = {
      invoice: {
        workspaceId: ctx.workspaceId, customerId: resolved.customerId, customerName: resolved.customerName, number, date,
        dueDate: addDaysYMD(date, 30), status: 'draft', amountCents: deal.expectedAmountCents, taxAmountCents: 0,
        currency: deal.currency, items: oneDraftLine(deal), metadata,
      },
      postingDay: date,
    };
    const parsed = invoiceCreateInput.parse(raw);
    const { prepared: _prepared, afterCommit: _afterCommit, ...prepareCtx } = ctx;
    const plan = await invoiceCreateCommand.prepare!(prepareCtx, parsed);
    // The shared invoice handler must be the first write of the transaction: its commit reads the
    // workspace and the invoice. The counter, the customer and the links are written right after it.
    const created = await invoiceCreateCommand.handler({ ...ctx, prepared: plan }, tx, parsed) as { documentId: string };
    invoiceId = created.documentId;
    numberPlan.commit(tx);
    writeCustomer();
    writeLinks();
  }

  return {
    dealId: deal.id, customerId: resolved.customerId, customerCreated: resolved.customerCreated,
    ...(estimateId ? { estimateId } : {}), ...(invoiceId ? { invoiceId } : {}), created: true,
  };
}

export { notFound };
