/**
 * Deal → estimate and deal → invoice (docs/design/CRM.md §3).
 *
 * Two idempotency layers: the command runner's request key, and the logical links on the deal
 * (`estimateIds` / `invoiceIds`) read inside the serializable transaction. Any linked document
 * that is still alive is returned, so a voided first invoice cannot make a second one. A second
 * call, or the loser of two calls at once, returns the document the deal already links and makes
 * no second customer and no second draft. Drafts only: nothing posts until a person sends or
 * posts them.
 */
import type { CommandContext } from '../../../server/commands/types';
import type { Transaction } from '../../../server/db/firestore';
import { customerCreateCommand } from '../../../server/commands/customers';
import { estimateSaveCommand, estimateConvertCommand } from '../../../server/commands/estimates';
import { convertEstimateToInvoice } from '../../../lib/estimateConverter';
import type { Estimate } from '../../../types';
import { invoiceCreateCommand, invoiceCreateInput } from '../../../server/commands/documents';
import { planNumbersInTransaction } from '../../../server/services/numberingService';
import { todayIn } from '../../../server/services/postingContextLoader';
import { addDaysYMD } from '../../../lib/calendarDate';
import { normalizeDigits, normalizeEmail } from '../domain/rules';
import type { Deal, Lead } from '../model';
import { dealScope } from './shared';
import { scopedDeal, workspaceOf, refuse, notFound, assertInWorkspace } from './shared';

let estimateReadHookForTests: ((estimateId: string) => Promise<void> | void) | null = null;
/** Test-only pause after an unconverted estimate is read, so a competing conversion can commit first. */
export function setConvertEstimateReadHookForTests(hook: ((estimateId: string) => Promise<void> | void) | null): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('setConvertEstimateReadHookForTests is for tests only');
  estimateReadHookForTests = hook;
}

export type ConvertKind = 'estimate' | 'invoice';
export interface ConvertResult {
  dealId: string;
  customerId: string;
  customerName: string;
  customerCreated: boolean;
  estimateId?: string;
  invoiceId?: string;
  /** The document number shown after "Make an estimate" / "Make an invoice". */
  number?: string;
  created: boolean;
}

function liveDocument(data: Record<string, unknown> | undefined): boolean {
  if (!data) return false;
  if (data.deletedAt) return false;
  const status = String(data.status || '').toLowerCase();
  return !['void', 'cancelled', 'rejected', 'deleted'].includes(status) && data.deleted !== true;
}

async function findLiveLinked(ctx: CommandContext, tx: Transaction, kind: ConvertKind, linkedIds: string[]): Promise<{ id: string; number: string; customerId: string; customerName: string } | undefined> {
  const collection = kind === 'estimate' ? 'estimates' : 'invoices';
  for (const documentId of linkedIds) {
    if (!documentId) continue;
    const snapshot = await tx.get(ctx.db.collection(collection).doc(documentId));
    const data = snapshot.data() as Record<string, unknown> | undefined;
    if (!snapshot.exists || !data || data.workspaceId !== ctx.workspaceId || !(kind === 'estimate' ? liveEstimate(data) : liveDocument(data))) continue;
    return {
      id: documentId,
      number: String(data.number || documentId),
      customerId: String(data.customerId || ''),
      customerName: String(data.customerName || ''),
    };
  }
  return undefined;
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

const nameKey = (value: unknown) => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');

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
  // The lead already became a customer: reuse that customer when it is still in this workspace,
  // before looking for a match by e-mail, phone or tax number again.
  const convertedId = lead?.convertedCustomerId;
  if (convertedId) {
    const snapshot = await tx.get(ctx.db.collection('customers').doc(convertedId));
    const data = snapshot.data() as Record<string, unknown> | undefined;
    if (snapshot.exists && data && data.workspaceId === ctx.workspaceId) {
      const customerName = String(data.name || deal.title);
      return { resolved: {
        customerId: convertedId, customerName, customerCreated: false,
        dealPatch: { customerId: convertedId }, leadPatch: lead ? { convertedCustomerId: convertedId } : {},
      } };
    }
  }
  const snapshot = await tx.get(ctx.db.collection('customers').where('workspaceId', '==', ctx.workspaceId));
  const email = normalizeEmail(lead?.email);
  const phoneDigits = normalizeDigits(lead?.phone);
  // A short number such as "5" is not a phone match: only 7 or more digits take part.
  const phone = phoneDigits.length >= 7 ? phoneDigits : '';
  const taxDigits = normalizeDigits(lead?.taxNumber);
  const taxNumber = taxDigits.length > 0 ? taxDigits : '';
  const leadNames = new Set([lead?.companyName, lead?.name].map(nameKey).filter(Boolean));
  const matches: Array<{ id: string; name: string; email: boolean; phone: boolean; taxNumber: boolean; sameName: boolean }> = [];
  if (lead && (email || phone || taxNumber)) {
    for (const doc of snapshot.docs) {
      const customer = doc.data() as Record<string, unknown>;
      const emailMatch = Boolean(email && normalizeEmail(customer.email) === email);
      const phoneMatch = Boolean(phone && normalizeDigits(customer.phone) === phone);
      const taxMatch = Boolean(taxNumber && normalizeDigits(customer.taxNumber) === taxNumber);
      if (!emailMatch && !phoneMatch && !taxMatch) continue;
      matches.push({ id: doc.id, name: String(customer.name || doc.id), email: emailMatch, phone: phoneMatch, taxNumber: taxMatch, sameName: leadNames.has(nameKey(customer.name)) });
    }
  }
  if (matches.length > 1) {
    const ids = matches.map(match => `${match.name} (${match.id})`).join(', ');
    refuse(`More than one customer matches this lead: ${ids}. Choose the customer and try again.`, 409, 'CONFLICT');
  }
  if (matches.length === 1) {
    const match = matches[0];
    // Only an email or tax number match with the same name is taken without asking. A phone
    // match or a different name could be another person with the same number or a renamed
    // company, so the caller must choose the customer.
    const confident = (match.email || match.taxNumber) && match.sameName && !match.phone;
    if (!confident) {
      const why = match.phone && !match.email && !match.taxNumber ? 'has the same phone number' : 'may be the same customer under a different name';
      refuse(`A customer ${why}: ${match.name} (${match.id}). Choose that customer or make a new one.`, 409, 'CONFLICT');
    }
    const picked = await pick(match.id);
    return { resolved: { ...picked, dealPatch: { customerId: picked.customerId }, leadPatch: lead ? { convertedCustomerId: picked.customerId } : {} } };
  }
  const id = ctx.db.collection('customers').doc().id;
  const candidate = {
    id,
    name: (lead?.companyName || lead?.name || deal.title).trim().slice(0, 200),
    ...(lead?.email ? { email: lead.email } : {}),
    ...(lead?.phone ? { phone: lead.phone } : {}),
    ...(lead?.taxNumber ? { taxNumber: lead.taxNumber } : {}),
    ...(lead?.notes ? { notes: lead.notes } : {}),
    status: 'active',
  };
  // Same input schema as customer.create, so a name the customer form refuses is refused here too.
  const parsed = customerCreateCommand.input.parse({ customer: candidate });
  const key = nameKey(parsed.customer.name);
  const clash = snapshot.docs.some(doc => nameKey((doc.data() as Record<string, unknown>).name) === key);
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

function appendIds(existing: string[] | undefined, ids: string[]): string[] {
  const out = [...(existing ?? [])];
  for (const id of ids) if (id && !out.includes(id)) out.push(id);
  return out;
}

/** A living estimate can still become an invoice; void, declined and expired quotes cannot. */
function liveEstimate(data: Record<string, unknown> | undefined): boolean {
  if (!liveDocument(data)) return false;
  const status = String(data?.status || '').toLowerCase();
  if (status === 'declined') return false;
  if (status === 'expired' && !data?.orderedAt) return false;
  return true;
}

interface LivingEstimate { id: string; data: Record<string, unknown> }

async function livingEstimatesOf(ctx: CommandContext, tx: Transaction, deal: Deal): Promise<LivingEstimate[]> {
  const out: LivingEstimate[] = [];
  for (const estimateId of deal.estimateIds ?? []) {
    if (!estimateId) continue;
    const snapshot = await tx.get(ctx.db.collection('estimates').doc(estimateId));
    const data = snapshot.data() as Record<string, unknown> | undefined;
    if (!snapshot.exists || !data || data.workspaceId !== ctx.workspaceId || !liveEstimate(data)) continue;
    out.push({ id: estimateId, data });
  }
  return out;
}

async function liveInvoicesNamingEstimates(
  ctx: CommandContext, tx: Transaction, estimateIds: string[], preferredId?: string,
): Promise<Array<Record<string, unknown> & { id: string }>> {
  const estimates = new Set(estimateIds);
  if (estimates.size === 0) return [];
  const found = [];
  for (const estimateId of estimates) {
    found.push(...(await tx.get(ctx.db.collection('invoices').where('workspaceId', '==', ctx.workspaceId).where('metadata.convertedFromEstimateId', '==', estimateId))).docs);
  }
  const live: Array<Record<string, unknown> & { id: string }> = found.flatMap((doc): Array<Record<string, unknown> & { id: string }> => {
    const data = doc.data() as Record<string, unknown> | undefined;
    if (!data || !liveDocument(data)) return [];
    const from = String((data.metadata as Record<string, unknown> | undefined)?.convertedFromEstimateId || '');
    if (!estimates.has(from)) return [];
    return [{ ...data, id: doc.id }];
  }).sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))
    || String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
    || String(a.id).localeCompare(String(b.id)));
  if (preferredId) {
    const preferred = live.find(invoice => invoice.id === preferredId);
    if (preferred) return [preferred, ...live.filter(invoice => invoice.id !== preferredId)];
  }
  return live;
}

async function liveInvoicesForLivingEstimates(
  ctx: CommandContext, tx: Transaction, living: LivingEstimate[],
): Promise<Array<Record<string, unknown> & { id: string }>> {
  const preferred = living.map(estimate => String(estimate.data.convertedInvoiceId || '')).find(Boolean);
  const named = await liveInvoicesNamingEstimates(ctx, tx, living.map(estimate => estimate.id), preferred);
  for (const estimate of living) {
    const convertedId = String(estimate.data.convertedInvoiceId || '');
    if (!convertedId || named.some(invoice => invoice.id === convertedId)) continue;
    const snapshot = await tx.get(ctx.db.collection('invoices').doc(convertedId));
    const invoice = snapshot.data() as Record<string, unknown> | undefined;
    if (snapshot.exists && invoice && invoice.workspaceId === ctx.workspaceId && liveDocument(invoice)) {
      named.unshift({ ...invoice, id: convertedId });
    }
  }
  return named;
}

function estimateInvoiceResult(
  deal: Deal, invoice: Record<string, unknown> & { id: string }, created: boolean, fallbackCustomerName?: string,
): ConvertResult {
  return {
    dealId: deal.id,
    customerId: String(invoice.customerId || deal.customerId || ''),
    customerName: String(invoice.customerName || fallbackCustomerName || deal.title || ''),
    customerCreated: false,
    invoiceId: invoice.id,
    number: String(invoice.number || invoice.id),
    created,
  };
}

async function linkInvoicesToDeal(
  ctx: CommandContext, tx: Transaction, deal: Deal, lead: Lead | undefined, invoiceIds: string[],
  now: string, customerId?: string,
): Promise<void> {
  const patch: Record<string, unknown> = {
    invoiceIds: appendIds(deal.invoiceIds, invoiceIds),
    updatedAt: now,
  };
  if (!deal.customerId && customerId) patch.customerId = customerId;
  tx.update(ctx.db.collection('deals').doc(deal.id), patch);
  if (lead && !lead.convertedCustomerId && customerId) {
    tx.update(ctx.db.collection('leads').doc(lead.id), { convertedCustomerId: customerId, updatedAt: now });
  }
}

export async function convertDealToDocument(ctx: CommandContext, tx: Transaction, kind: ConvertKind, dealId: string, chosenCustomerId: string | undefined): Promise<ConvertResult> {
  const workspace = await workspaceOf(ctx, tx);
  const deal = await scopedDeal(ctx, tx, dealId, dealScope(ctx, workspace));
  const linkedIds = kind === 'estimate' ? deal.estimateIds ?? [] : deal.invoiceIds ?? [];
  const alive = await findLiveLinked(ctx, tx, kind, linkedIds);
  if (alive) {
    if (kind === 'invoice') {
      const living = await livingEstimatesOf(ctx, tx, deal);
      if (living.length > 0) {
        const named = await liveInvoicesForLivingEstimates(ctx, tx, living);
        const missing = named.map(invoice => invoice.id).filter(id => !(deal.invoiceIds ?? []).includes(id));
        if (missing.length > 0) {
          tx.update(ctx.db.collection('deals').doc(deal.id), { invoiceIds: appendIds(deal.invoiceIds, missing), updatedAt: new Date().toISOString() });
        }
      }
    }
    return {
      dealId: deal.id,
      customerId: String(deal.customerId || alive.customerId || ''),
      customerName: alive.customerName || String(deal.title || ''),
      customerCreated: false,
      ...(kind === 'estimate' ? { estimateId: alive.id } : { invoiceId: alive.id }),
      number: alive.number,
      created: false,
    };
  }
  if (kind === 'estimate') {
    // an estimate made after the invoice could become a second invoice for the same work
    const billed = await findLiveLinked(ctx, tx, 'invoice', deal.invoiceIds ?? []);
    if (billed) refuse(`This deal already has invoice ${billed.number}. Change that invoice, or void it before you make an estimate.`, 409, 'CONFLICT');
  }
  const lead = await leadOf(ctx, tx, deal);
  const now = new Date().toISOString();
  const date = todayIn(typeof workspace.timezone === 'string' ? workspace.timezone : undefined);
  // CRM labels go into the line's dimensions (section 3, step 4 of docs/design/CRM.md), so the
  // invoice and the estimate carry the company's section and location into the books.
  const dimensions: Record<string, string> = Object.fromEntries(
    Object.entries(deal.labels || {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== ''),
  );
  const hasDimensions = Object.keys(dimensions).length > 0;
  const metadata = { crmDealId: deal.id, crmDealTitle: deal.title, ...(hasDimensions ? { crmLabels: dimensions } : {}) };

  // "Make invoice" first reads the deal's living estimates: an estimate already invoiced (whole or
  // in parts) hands back its invoice; a living estimate not converted is converted through the
  // shared conversion so it becomes converted and cannot be billed again. Only a deal with no
  // living estimate falls back to its expected amount.
  if (kind === 'invoice') {
    const living = await livingEstimatesOf(ctx, tx, deal);
    if (living.length > 0) {
      const named = await liveInvoicesForLivingEstimates(ctx, tx, living);
      if (named.length > 0) {
        const chosen = named[0];
        await linkInvoicesToDeal(ctx, tx, deal, lead, named.map(invoice => invoice.id), now, String(chosen.customerId || ''));
        return estimateInvoiceResult(deal, chosen, false);
      }
      const target = living.find(estimate => String(estimate.data.status || '').toLowerCase() !== 'converted' && !estimate.data.convertedInvoiceId) ?? living[0];
      const estData = target.data;
      const estId = target.id;
      const convertedAlready = String(estData.status || '').toLowerCase() === 'converted' || Boolean(estData.convertedInvoiceId);
      if (!convertedAlready && estimateReadHookForTests) await estimateReadHookForTests(estId);
      const numberPlan = await planNumbersInTransaction(ctx.db, tx, ctx.workspaceId, 'invoice', 1, date);
      const number = numberPlan.numbers[0];
      const invoiceId = ctx.db.collection('invoices').doc().id;
      // this command makes or reuses the customer itself, in this transaction: the invoice's party is known here
      const prepareCtx = { ...(({ prepared: _prepared, afterCommit: _afterCommit, ...rest }) => rest)(ctx), partyKnown: true } as unknown as Omit<CommandContext, 'prepared' | 'afterCommit'>;
      const draft = convertEstimateToInvoice({ ...(estData as unknown as Estimate), id: estId });
      const { id: _draftId, uid: _draftUid, workspaceId: _draftWorkspace, ...draftRest } = draft;
      void _draftId; void _draftUid; void _draftWorkspace;
      const currency = String(estData.currency || workspace.currency || deal.currency || '');
      const conversionInvoice = {
        ...draftRest,
        id: invoiceId,
        number,
        customerId: String(estData.customerId || ''),
        customerName: String(estData.customerName || deal.title || ''),
        date,
        dueDate: addDaysYMD(date, 30),
        amountCents: Number(estData.amountCents) || 0,
        amountPaidCents: 0,
        status: 'draft',
        currency,
        items: draftRest.items,
        metadata: {
          ...metadata,
          convertedFromEstimateId: estId,
          convertedFromEstimateNumber: String(estData.number || estId),
        },
      };
      const invoiceRaw = { invoice: conversionInvoice, postingDay: date };
      let madeInvoiceId: string;
      let madeNumber: string;
      let created: boolean;
      if (convertedAlready) {
        // A converted estimate whose invoice is void/deleted can be replaced once, keeping the
        // estimate converted and its link on the replacement invoice.
        const parsedInvoice = invoiceCreateInput.parse(invoiceRaw);
        const plan = await invoiceCreateCommand.prepare!(prepareCtx, parsedInvoice);
        const made = await invoiceCreateCommand.handler({ ...ctx, prepared: plan }, tx, parsedInvoice) as { documentId: string; documentNumber: string };
        numberPlan.commit(tx);
        madeInvoiceId = String(made.documentId || invoiceId);
        madeNumber = String(made.documentNumber || number);
        tx.update(ctx.db.collection('estimates').doc(estId), { status: 'converted', convertedInvoiceId: madeInvoiceId, updatedAt: now });
        created = true;
      } else {
        const conversionInput = estimateConvertCommand.input.parse({ id: estId, ...invoiceRaw });
        // Prepare the invoice plan only. estimateConvertCommand's own prepare reads live db, and inside
        // this transaction that can see an invoice committed after the snapshot; its handler re-reads
        // the estimate and invoice inside the transaction, so a stale snapshot conflicts, retries, and
        // returns the invoice the first caller made instead of refusing with 409.
        const plan = await invoiceCreateCommand.prepare!(prepareCtx, conversionInput);
        const converted = await estimateConvertCommand.handler({ ...ctx, prepared: plan }, tx, conversionInput);
        if (converted.created) numberPlan.commit(tx);
        madeInvoiceId = String(converted.invoiceId);
        madeNumber = String(converted.invoiceNumber || madeInvoiceId);
        created = Boolean(converted.created);
      }
      await linkInvoicesToDeal(ctx, tx, deal, lead, [madeInvoiceId], now, String(estData.customerId || ''));
      return {
        dealId: deal.id,
        customerId: String(deal.customerId || estData.customerId || ''),
        customerName: String(estData.customerName || deal.title || ''),
        customerCreated: false,
        invoiceId: madeInvoiceId,
        number: madeNumber,
        created,
      };
    }
  }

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
      lines: oneDraftLine(deal).map(line => ({
        description: line.description, quantity: line.quantity, unitPriceCents: line.rateCents, amountCents: line.amountCents,
        ...(hasDimensions ? { dimensions } : {}),
      })),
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
        currency: deal.currency,
        items: oneDraftLine(deal).map(line => ({
          description: line.description, quantity: line.quantity, rateCents: line.rateCents, amountCents: line.amountCents,
          ...(hasDimensions ? { dimensions } : {}),
        })),
        metadata,
      },
      postingDay: date,
    };
    const parsed = invoiceCreateInput.parse(raw);
    // this command makes or reuses the customer itself, in this transaction: the invoice's party is known here
    const { prepared: _prepared, afterCommit: _afterCommit, ...prepareCtx } = ctx as CommandContext & { partyKnown?: boolean };
    (prepareCtx as { partyKnown?: boolean }).partyKnown = true;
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
    dealId: deal.id, customerId: resolved.customerId, customerName: resolved.customerName, customerCreated: resolved.customerCreated,
    ...(estimateId ? { estimateId } : {}), ...(invoiceId ? { invoiceId } : {}), number, created: true,
  };
}

export { notFound };
