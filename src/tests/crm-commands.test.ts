import test from 'node:test';
import assert from 'node:assert/strict';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import type { CommandDefinition } from '../server/commands/types';
import type { RequestUser } from '../server/auth/requestUser';
import { crmDealCreateCommand, crmDealRemoveCommand, crmDealStageCommand, crmDealUpdateCommand } from '../areas/crm/commands/deals';
import { crmDealEstimateCommand, crmDealInvoiceCommand } from '../areas/crm/commands/convert';
import { crmLeadCreateCommand, crmLeadRemoveCommand, crmLeadUpdateCommand } from '../areas/crm/commands/leads';
import { estimateConvertCommand } from '../server/commands/estimates';
import { convertEstimateToInvoice } from '../lib/estimateConverter';
import { orderPartInvoice, orderProgress, partLabel } from '../lib/salesOrders';
import { crmStagesCommand, type CrmStagesResult } from '../areas/crm/commands/stages';
import { crmRouter } from '../areas/crm/server/crmRoutes';
import { MemoryDb, fakeRequest, owner, runnerDependencies, seedBooks, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

type Row = Record<string, unknown>;
interface OutcomeData {
  lead: Row & { id: string; source?: string; metadata?: { recordNotes?: unknown[] } };
  deal: Row & { id: string; stage?: string; closedAt?: string | null; lostReason?: string; expectedAmountCents?: number; currency?: string };
  warnings?: Array<{ type?: string; id?: string; matchedOn?: string }>;
  stages: CrmStagesResult['stages']; previousStages: CrmStagesResult['previousStages'];
  id?: string; created?: boolean; customerCreated?: boolean; customerId?: string; customerName?: string; number?: string; customer?: Row; estimateId?: string; invoiceId?: string;
}
type Outcome = { ok: boolean; status: number; data?: OutcomeData; code?: string; message?: string };

async function run(db: MemoryDb, definition: CommandDefinition, input: Record<string, unknown>, user: RequestUser = owner, key?: string, ws = workspaceId): Promise<Outcome> {
  const body = { workspaceId: ws, input };
  return runRegisteredCommand(fakeRequest(user, body, key), { definition, workspaceId: ws, input }, runnerDependencies(db)) as unknown as Outcome;
}

function ok(outcome: Outcome, label: string): OutcomeData {
  assert.equal(outcome.ok, true, `${label}: ${outcome.message || 'refused'}`);
  return outcome.data!;
}

function refused(outcome: Outcome, status: number, code: string | undefined, label: string): void {
  assert.equal(outcome.ok, false, `${label}: expected a refusal`);
  assert.equal(outcome.status, status, `${label}: status (${outcome.message})`);
  if (code) assert.equal(outcome.code, code, `${label}: code (${outcome.message})`);
}

test('lead commands: create, duplicate warning, update, notes metadata, remove; a lead is not a customer', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed(`leads/lead-old`, { id: 'lead-old', workspaceId, uid: owner.uid, name: 'Old Lead', email: 'Dana@Example.test', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' });
  const customersBefore = db.entries('customers').length;
  const created = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Dana Levi', companyName: 'Northwind Ltd', email: 'dana@example.test', phone: '+972 54-123-4567', source: 'Referral' } }, owner, 'lead-create-1'), 'create lead');
  assert.match(created.lead.id, /^[A-Za-z0-9_-]+$/);
  assert.equal(created.lead.ownerUid, owner.uid);
  assert.equal(created.warnings?.[0]?.type, 'lead');
  assert.equal(created.warnings?.[0]?.matchedOn, 'email');
  assert.equal(db.entries('customers').length, customersBefore, 'creating a lead makes no customer');
  assert.equal(db.entries('leads').length, 2);

  const updated = ok(await run(db, crmLeadUpdateCommand, { id: created.lead.id, data: { source: 'Partner', metadata: { recordNotes: [{ id: 'n1', body: 'Call Friday' }] } } }), 'update lead');
  assert.equal(updated.lead.source, 'Partner');
  assert.equal(updated.lead.metadata?.recordNotes?.length, 1);
  refused(await run(db, crmLeadUpdateCommand, { id: created.lead.id, data: { ownerUid: 'stranger' } }), 400, 'INVALID_INPUT', 'owner not a member');
  refused(await run(db, crmLeadUpdateCommand, { id: created.lead.id, data: { metadata: { evil: true } } }), 400, 'INVALID_INPUT', 'metadata key not owned');
  refused(await run(db, crmLeadUpdateCommand, { id: created.lead.id, data: { source: 'Late' }, opened: { updatedAt: '2026-01-01T00:00:00.000Z' } }), 409, undefined, 'stale opened');

  const removed = ok(await run(db, crmLeadRemoveCommand, { id: created.lead.id }), 'remove lead');
  assert.equal(removed.id, created.lead.id);
  assert.equal(db.entries('leads').length, 1);
  refused(await run(db, crmLeadRemoveCommand, { id: created.lead.id }), 404, 'NOT_FOUND', 'removed lead is gone');
});

test('deal commands: whole minor units, real close day, stages, lost reason, won posts nothing, remove leaves documents', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed(`dimensionNodes/north`, { id: 'north', workspaceId, dimensionId: 'world', description: 'North', status: 'active' });
  db.seed(`dimensionNodes/old`, { id: 'old', workspaceId, dimensionId: 'world', description: 'Old', status: 'archived' });
  seedWorkspace(db, workspaceId, { ...(db.read(`workspaces/${workspaceId}`) || {}), currency: 'USD', dimensions: [{ id: 'world', name: 'Company', isWorld: true }] });

  refused(await run(db, crmDealCreateCommand, { deal: { title: 'No company', expectedAmountCents: 100, expectedCloseDate: '2027-01-31', labels: {} } }), 400, 'INVALID_INPUT', 'company label is required with a world axis');
  refused(await run(db, crmDealCreateCommand, { deal: { title: 'Bad day', expectedAmountCents: 100, expectedCloseDate: '2026-02-31', labels: { world: 'north' } } }), 400, 'INVALID_INPUT', 'not a real day');
  refused(await run(db, crmDealCreateCommand, { deal: { title: 'Decimal', expectedAmountCents: 10.5, expectedCloseDate: '2027-01-31', labels: { world: 'north' } } }), 400, undefined, 'decimal minor units refused');
  refused(await run(db, crmDealCreateCommand, { deal: { title: 'Negative', expectedAmountCents: -1, expectedCloseDate: '2027-01-31', labels: { world: 'north' } } }), 400, undefined, 'negative refused');
  refused(await run(db, crmDealCreateCommand, { deal: { title: 'Bad label', expectedAmountCents: 100, expectedCloseDate: '2027-01-31', labels: { world: 'old' } } }), 400, 'INVALID_INPUT', 'archived value refused');

  const created = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Office refit', expectedAmountCents: 250000, expectedCloseDate: '2027-01-31', labels: { world: 'north' } } }, owner, 'deal-create-1'), 'create deal');
  const id = created.deal.id;
  assert.equal(created.deal.stage, 'new');
  assert.equal(created.deal.currency, 'USD');
  assert.equal(created.deal.expectedAmountCents, 250000);

  const won = ok(await run(db, crmDealStageCommand, { dealId: id, stage: 'won' }), 'move to won');
  assert.equal(won.deal.stage, 'won');
  assert.ok(won.deal.closedAt);
  assert.equal(db.entries('transactions').length, 0, 'winning a deal posts nothing');
  assert.equal(db.entries('journalEntries').length, 0);
  assert.equal(db.entries('payments').length, 0);

  refused(await run(db, crmDealStageCommand, { dealId: id, stage: 'lost' }), 400, 'INVALID_INPUT', 'lost needs a reason');
  const lost = ok(await run(db, crmDealStageCommand, { dealId: id, stage: 'lost', lostReason: 'Chose another vendor' }), 'move to lost');
  assert.equal(lost.deal.lostReason, 'Chose another vendor');
  const reopened = ok(await run(db, crmDealStageCommand, { dealId: id, stage: 'qualified' }), 'reopen');
  assert.equal(reopened.deal.lostReason ?? null, null);
  assert.equal(reopened.deal.closedAt ?? null, null);

  const updated = ok(await run(db, crmDealUpdateCommand, { id, data: { title: 'Office refit phase 2', expectedAmountCents: 300000 } }), 'update deal');
  assert.equal(updated.deal.expectedAmountCents, 300000);
  assert.equal(updated.deal.stage, 'qualified');

  refused(await run(db, crmDealStageCommand, { dealId: id, stage: 'nope' }, owner, undefined, 'other-workspace'), 404, undefined, 'other workspace sees nothing');
  assert.equal(reopened.deal.lostReason ?? null, null);
  assert.equal(reopened.deal.closedAt ?? null, null);
  const viewer: RequestUser = { ...owner, uid: 'viewer-1' };
  db.seed(`workspaces/${workspaceId}`, { ...(db.read(`workspaces/${workspaceId}`) || {}), roles: { [owner.uid]: 'owner', 'viewer-1': 'viewer' }, members: [owner.uid, 'viewer-1'] });
  refused(await run(db, crmDealStageCommand, { dealId: id, stage: 'won' }, viewer), 403, 'ROLE_REQUIRED', 'viewer changes nothing');

  ok(await run(db, crmDealRemoveCommand, { dealId: id }), 'remove deal');
  assert.equal(db.entries('deals').length, 0);
  refused(await run(db, crmDealRemoveCommand, { dealId: id }), 404, 'NOT_FOUND', 'removed deal is gone');
});

test('stage settings: rename and add work; removing a stage with open deals is refused; inverse restores the list', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  ok(await run(db, crmDealCreateCommand, { deal: { title: 'Open deal', expectedAmountCents: 1000, expectedCloseDate: '2027-01-10', stage: 'qualified', labels: {} } }), 'create deal');
  refused(await run(db, crmStagesCommand, { stages: [{ id: 'new' }, { id: 'proposal' }] }), 409, 'CONFLICT', 'removing a used stage refused');
  const saved = ok(await run(db, crmStagesCommand, { stages: [{ id: 'new', name: 'Fresh' }, { id: 'qualified', name: 'Working' }, { id: 'proposal', name: 'Offer out' }, { id: 'won-back', name: 'Waiting' }] }), 'save stages');
  assert.equal(saved.stages.length, 4);
  assert.equal(saved.previousStages.some((stage: { id: string }) => stage.id === 'proposal'), true);
  const inverse = crmStagesCommand.inverse?.({ stages: saved.stages }, saved);
  assert.equal(inverse?.command, 'crm.stages');
  ok(await run(db, crmStagesCommand, inverse!.input as { stages: Array<{ id: string }> }), 'inverse restores');
  refused(await run(db, crmStagesCommand, { stages: [{ id: 'new' }, { id: 'won' }] }), 400, 'INVALID_INPUT', 'reserved id');
  const viewer: RequestUser = { ...owner, uid: 'viewer-1' };
  db.seed(`workspaces/${workspaceId}`, { ...(db.read(`workspaces/${workspaceId}`) || {}), roles: { [owner.uid]: 'owner', 'viewer-1': 'viewer' }, members: [owner.uid, 'viewer-1'] });
  refused(await run(db, crmStagesCommand, { stages: [{ id: 'new' }] }, viewer), 403, 'ROLE_REQUIRED', 'viewer changes no stage');
});

test('deal to estimate and invoice: one customer and one draft per kind; second call returns the same document with created false', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const lead = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Dana Levi', companyName: 'Northwind Ltd', email: 'dana@example.test' } }), 'lead');
  const created = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Office refit', leadId: lead.lead.id, expectedAmountCents: 250000, expectedCloseDate: '2027-01-31', labels: {} } }), 'deal');
  const dealId = created.deal.id;
  const customersBefore = db.entries('customers').length;

  const estimate = ok(await run(db, crmDealEstimateCommand, { dealId }), 'make estimate');
  assert.equal(estimate.created, true);
  assert.ok(estimate.customerCreated);
  assert.equal(db.entries('customers').length, customersBefore + 1, 'one customer made');
  const estimateDoc = db.entries('estimates').find(row => row.id === estimate.estimateId);
  assert.ok(estimateDoc, 'estimate exists');
  assert.equal(estimateDoc!.data['status'], 'draft');
  assert.equal((estimateDoc!.data['metadata'] as Record<string, unknown>).crmDealId, dealId);
  assert.equal(estimateDoc!.data['amountCents'], 250000);
  assert.equal(db.entries('transactions').length, 0, 'a draft estimate posts nothing');
  const estimateAgain = ok(await run(db, crmDealEstimateCommand, { dealId }), 'make estimate again');
  assert.equal(estimateAgain.created, false);
  assert.equal(estimateAgain.estimateId, estimate.estimateId);
  assert.equal(db.entries('estimates').length, 1, 'no second estimate');
  assert.equal(db.entries('customers').length, customersBefore + 1, 'no second customer');
  assert.equal(db.read(`leads/${lead.lead.id}`)?.convertedCustomerId, estimate.customerId);

  const invoice = ok(await run(db, crmDealInvoiceCommand, { dealId }), 'make invoice');
  assert.equal(invoice.created, true);
  assert.equal(invoice.customerCreated, false, 'the customer made with the estimate is reused');
  const invoiceDoc = db.entries('invoices').find(row => row.id === invoice.invoiceId);
  assert.ok(invoiceDoc, 'invoice exists');
  assert.equal(invoiceDoc!.data['status'], 'draft');
  assert.equal((invoiceDoc!.data['metadata'] as Record<string, unknown>).crmDealId, dealId);
  assert.equal(invoiceDoc!.data['amountCents'], 250000);
  assert.equal(invoiceDoc!.data['currency'], 'USD');
  assert.equal(db.entries('transactions').length, 0, 'a draft invoice posts nothing');
  const invoiceAgain = ok(await run(db, crmDealInvoiceCommand, { dealId }), 'make invoice again');
  assert.equal(invoiceAgain.created, false);
  assert.equal(invoiceAgain.invoiceId, invoice.invoiceId);
  assert.equal(db.entries('invoices').length, 1, 'no second invoice');
  const storedDeal = db.read(`deals/${dealId}`);
  assert.deepEqual(storedDeal?.estimateIds, [estimate.estimateId]);
  assert.deepEqual(storedDeal?.invoiceIds, [invoice.invoiceId]);
  assert.equal(storedDeal?.stage, 'new', 'making an invoice does not win the deal');

  // Losing and then removing the deal leaves the estimate and the invoice as they were.
  ok(await run(db, crmDealStageCommand, { dealId, stage: 'lost', lostReason: 'No budget' }), 'lose deal');
  ok(await run(db, crmDealRemoveCommand, { dealId }), 'remove deal');
  assert.deepEqual(db.entries('estimates').map(row => row.id), [estimate.estimateId]);
  assert.equal(db.read(`invoices/${invoice.invoiceId}`)?.amountCents, 250000);
  assert.equal(db.read(`invoices/${invoice.invoiceId}`)?.status, 'draft');
  assert.equal(db.read(`estimates/${estimate.estimateId}`)?.status, 'converted');
  refused(await run(db, crmDealInvoiceCommand, { dealId }), 404, 'NOT_FOUND', 'a removed deal cannot convert');
});

test('a second deal of a converted lead reuses its customer before looking by e-mail or phone, in the same workspace only', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const lead = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Dana Levi', companyName: 'Northwind Ltd', email: 'dana@example.test', phone: '+1 555 0100' } }), 'lead');
  const firstDeal = ok(await run(db, crmDealCreateCommand, { deal: { title: 'First deal', leadId: lead.lead.id, expectedAmountCents: 1000, expectedCloseDate: '2027-01-31', labels: {} } }), 'first deal');
  const first = ok(await run(db, crmDealInvoiceCommand, { dealId: firstDeal.deal.id }), 'first invoice');
  // A duplicate with the same e-mail would make the old e-mail/phone lookup ask to choose again.
  db.seed('customers/dup-email', { id: 'dup-email', workspaceId, uid: owner.uid, name: 'Dana Levi', email: 'dana@example.test', status: 'active' });
  const secondDeal = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Second deal', leadId: lead.lead.id, expectedAmountCents: 2000, expectedCloseDate: '2027-02-28', labels: {} } }), 'second deal');
  const second = ok(await run(db, crmDealInvoiceCommand, { dealId: secondDeal.deal.id }), 'second deal invoice');
  assert.equal(second.customerId, first.customerId, 'the customer the lead became is reused');
  assert.equal(second.customerName, first.customerName);
  assert.equal(second.customerCreated, false);
  assert.equal(db.read(`deals/${secondDeal.deal.id}`)?.customerId, first.customerId);
  assert.equal(db.entries('customers').length, 3, 'no new customer was made');

  // A convertedCustomerId from another workspace is ignored, never used for this book.
  db.seed('customers/foreign-customer', { id: 'foreign-customer', workspaceId: 'other-workspace', uid: 'other-owner', name: 'Foreign Co', status: 'active' });
  const foreignLead = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'No Contact' } }), 'foreign lead');
  db.seed(`leads/${foreignLead.lead.id}`, { ...db.read(`leads/${foreignLead.lead.id}`), convertedCustomerId: 'foreign-customer' });
  const foreignDeal = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Foreign pointer deal', leadId: foreignLead.lead.id, expectedAmountCents: 3000, expectedCloseDate: '2027-03-31', labels: {} } }), 'foreign deal');
  const foreign = ok(await run(db, crmDealInvoiceCommand, { dealId: foreignDeal.deal.id }), 'foreign pointer invoice');
  assert.notEqual(foreign.customerId, 'foreign-customer');
  assert.equal(foreign.customerCreated, true, 'a fresh customer is made in this workspace');
  assert.equal(db.read(`customers/${foreign.customerId}`)?.workspaceId, workspaceId);
});

test('deal to invoice: several matching customers ask to choose; an explicit customerId is used', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed(`customers/dup-a`, { id: 'dup-a', workspaceId, uid: owner.uid, name: 'Dana A', email: 'dana@example.test', status: 'active' });
  db.seed(`customers/dup-b`, { id: 'dup-b', workspaceId, uid: owner.uid, name: 'Dana B', email: 'DANA@example.test', status: 'active' });
  const lead = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Dana', email: 'dana@example.test' } }), 'lead');
  const deal = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Retainer', leadId: lead.lead.id, expectedAmountCents: 1200, expectedCloseDate: '2027-02-01', labels: {} } }), 'deal');
  const conflict = await run(db, crmDealInvoiceCommand, { dealId: deal.deal.id });
  refused(conflict, 409, 'CONFLICT', 'several matches ask to choose');
  const chosen = ok(await run(db, crmDealInvoiceCommand, { dealId: deal.deal.id, customerId: 'dup-b' }), 'choose one customer');
  assert.equal(chosen.customerId, 'dup-b');
  assert.equal(chosen.customerCreated, false);
  assert.equal(db.entries('customers').length, 3, 'no new customer was made');
});

test('deal conversion refuses a viewer and another workspace', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed(`workspaces/other-ws`, { uid: 'other-owner', members: ['other-owner'], currency: 'USD', roles: { 'other-owner': 'owner' } });
  const deal = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Deal', expectedAmountCents: 100, expectedCloseDate: '2027-01-01', labels: {} } }), 'deal');
  const viewer: RequestUser = { ...owner, uid: 'viewer-1' };
  db.seed(`workspaces/${workspaceId}`, { ...(db.read(`workspaces/${workspaceId}`) || {}), roles: { [owner.uid]: 'owner', 'viewer-1': 'viewer' }, members: [owner.uid, 'viewer-1'] });
  refused(await run(db, crmDealEstimateCommand, { dealId: deal.deal.id }, viewer), 403, 'ROLE_REQUIRED', 'viewer cannot convert');
  const other: RequestUser = { uid: 'other-owner', email: 'other@example.test', aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) };
  refused(await run(db, crmDealEstimateCommand, { dealId: deal.deal.id }, other, undefined, 'other-ws'), 404, 'NOT_FOUND', 'another workspace sees nothing');
});

test('crm read router registers its four read only routes', () => {
  const paths = ((crmRouter as unknown as { stack: Array<{ route?: { path?: string; methods?: Record<string, boolean> } }> }).stack)
    .filter(layer => layer.route).map(layer => `${Object.keys(layer.route!.methods || {})[0] || ''} ${layer.route!.path}`);
  assert.deepEqual(paths, ['get /leads', 'get /deals', 'get /deals/:dealId', 'get /forecast']);
});

test('deal labels go to estimate and invoice line dimensions, and carry into the invoice made from the estimate', async () => {
  const { convertEstimateToInvoice } = await import('../lib/estimateConverter');
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const dimensions = { project: 'proj-a', location: 'loc-1' };
  // seed books has a project axis and maybe world; use labels that match the workspace axes
  const workspace = db.read(`workspaces/${workspaceId}`) || {};
  const dims = Array.isArray(workspace.dimensions) ? workspace.dimensions as Array<{ id: string; isWorld?: boolean; nodes?: unknown[] }> : [];
  const axis = dims.find(dim => !dim.isWorld)?.id;
  const node = dims.find(dim => dim.id === axis)?.nodes?.[0] as { id?: string } | undefined;
  const labels = axis && node?.id ? { [axis]: node.id } : dimensions;
  if (!axis || !node?.id) {
    db.seed(`dimensionNodes/n1`, { id: 'n1', workspaceId, dimensionId: 'project', description: 'Alpha', status: 'active' });
    db.seed(`dimensionNodes/n2`, { id: 'n2', workspaceId, dimensionId: 'location', description: 'Tel Aviv', status: 'active' });
    db.seed(`workspaces/${workspaceId}`, { ...workspace, dimensions: [{ id: 'project', name: 'Project' }, { id: 'location', name: 'Location' }] });
  }
  const chosenLabels = axis && node?.id ? labels : { project: 'n1', location: 'n2' };
  const lead = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Dana Levi', companyName: 'Northwind Ltd', email: 'dana@example.test', taxNumber: 'IL-514-123-456' } }), 'lead');
  const deal = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Office refit', leadId: lead.lead.id, expectedAmountCents: 250000, expectedCloseDate: '2027-01-31', labels: chosenLabels } }), 'deal');
  const estimate = ok(await run(db, crmDealEstimateCommand, { dealId: deal.deal.id }), 'estimate');
  const estimateDoc = db.read(`estimates/${estimate.estimateId}`)!;
  const estimateLines = estimateDoc.lines as Array<{ dimensions?: Record<string, string> }>;
  assert.deepEqual(estimateLines[0].dimensions, chosenLabels);
  assert.equal(estimate.number, estimateDoc.number);
  assert.equal(estimate.customerName, 'Northwind Ltd');
  const customer = db.read(`customers/${estimate.customerId}`)!;
  assert.equal(customer.taxNumber, 'IL-514-123-456', 'tax number copied to the new customer');
  assert.equal(estimate.customerCreated, true);

  const invoice = ok(await run(db, crmDealInvoiceCommand, { dealId: deal.deal.id }), 'invoice');
  const invoiceDoc = db.read(`invoices/${invoice.invoiceId}`)!;
  const items = invoiceDoc.items as Array<{ dimensions?: Record<string, string> }>;
  assert.deepEqual(items[0].dimensions, chosenLabels);
  assert.equal(invoice.number, invoiceDoc.number);
  const converted = convertEstimateToInvoice({ ...estimateDoc, status: 'draft', customerName: 'Northwind Ltd' } as never);
  assert.deepEqual(converted.items?.[0]?.dimensions, chosenLabels, 'an invoice converted from the estimate keeps the labels');
});

test('a voided linked document is skipped: void the first invoice, make one, press again makes no third', async () => {
  const { convertEstimateToInvoice } = await import('../lib/estimateConverter');
  void convertEstimateToInvoice;
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const lead = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Dana', email: 'dana@example.test' } }), 'lead');
  const deal = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Chair order', leadId: lead.lead.id, expectedAmountCents: 1000, expectedCloseDate: '2027-01-31', labels: {} } }), 'deal');
  const first = ok(await run(db, crmDealInvoiceCommand, { dealId: deal.deal.id }), 'first invoice');
  db.seed(`invoices/${first.invoiceId}`, { ...db.read(`invoices/${first.invoiceId}`), status: 'void' });
  const second = ok(await run(db, crmDealInvoiceCommand, { dealId: deal.deal.id }), 'invoice after void');
  assert.equal(second.created, true, 'a void invoice is not alive');
  assert.notEqual(second.invoiceId, first.invoiceId);
  const again = ok(await run(db, crmDealInvoiceCommand, { dealId: deal.deal.id }), 'press again');
  assert.equal(again.created, false);
  assert.equal(again.invoiceId, second.invoiceId);
  assert.equal(again.number, db.read(`invoices/${second.invoiceId}`)!.number);
  assert.equal(db.entries('invoices').length, 2, 'never a third invoice');
  assert.deepEqual(db.read(`deals/${deal.deal.id}`)?.invoiceIds, [first.invoiceId, second.invoiceId]);

  db.seed(`invoices/${second.invoiceId}`, { ...db.read(`invoices/${second.invoiceId}`), status: 'void' }); // no estimate while an invoice lives
  // Same rule for estimates: void the first estimate, the next call makes one more, then returns it.
  const est1 = ok(await run(db, crmDealEstimateCommand, { dealId: deal.deal.id }), 'first estimate');
  db.seed(`estimates/${est1.estimateId}`, { ...db.read(`estimates/${est1.estimateId}`), status: 'void' });
  const est2 = ok(await run(db, crmDealEstimateCommand, { dealId: deal.deal.id }), 'estimate after void');
  assert.equal(est2.created, true);
  assert.notEqual(est2.estimateId, est1.estimateId);
  const est3 = ok(await run(db, crmDealEstimateCommand, { dealId: deal.deal.id }), 'press estimate again');
  assert.equal(est3.created, false);
  assert.equal(est3.estimateId, est2.estimateId);
  assert.equal(db.entries('estimates').length, 2);
});

test('tax number finds an existing customer with the same name; phone, short number and different name ask', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed('customers/acme', { id: 'acme', workspaceId, uid: owner.uid, name: 'Acme Ltd', email: 'old@example.test', phone: '+1 555 0100', taxNumber: 'IL-514-123-456', status: 'active' });
  // A tax number match with the same company name reuses the customer without asking.
  const byTax = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Dana', companyName: 'Acme Ltd', email: 'new@example.test', taxNumber: '514123456' } }), 'tax lead');
  const dealTax = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Tax deal', leadId: byTax.lead.id, expectedAmountCents: 1000, expectedCloseDate: '2027-01-31', labels: {} } }), 'tax deal');
  const reused = ok(await run(db, crmDealInvoiceCommand, { dealId: dealTax.deal.id }), 'reuse by tax');
  assert.equal(reused.customerId, 'acme');
  assert.equal(reused.customerCreated, false);
  assert.equal(reused.customerName, 'Acme Ltd');

  // Email match under a different name asks instead of silently reusing.
  const byEmail = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Someone', companyName: 'Totally Different', email: 'old@example.test' } }), 'email lead');
  const dealEmail = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Email deal', leadId: byEmail.lead.id, expectedAmountCents: 1000, expectedCloseDate: '2027-01-31', labels: {} } }), 'email deal');
  refused(await run(db, crmDealInvoiceCommand, { dealId: dealEmail.deal.id }), 409, 'CONFLICT', 'different name asks');

  // One short digit never matches a phone.
  db.seed('customers/digit5', { id: 'digit5', workspaceId, uid: owner.uid, name: 'Other Co', phone: '5', status: 'active' });
  const shortLead = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Other Co', phone: '5' } }), 'short phone lead');
  const shortDeal = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Short phone', leadId: shortLead.lead.id, expectedAmountCents: 1000, expectedCloseDate: '2027-01-31', labels: {} } }), 'short phone deal');
  refused(await run(db, crmDealInvoiceCommand, { dealId: shortDeal.deal.id }), 409, 'CONFLICT', 'same name without email or tax asks');
  assert.equal(db.entries('customers').length, 3, 'no customer was made by the refused calls');

  // A real phone match asks even when the name matches.
  db.seed('customers/phoneco', { id: 'phoneco', workspaceId, uid: owner.uid, name: 'Phone Co', phone: '054-123-4567', status: 'active' });
  const phoneLead = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Phone Co', phone: '054-123-4567' } }), 'phone lead');
  const phoneDeal = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Phone deal', leadId: phoneLead.lead.id, expectedAmountCents: 1000, expectedCloseDate: '2027-01-31', labels: {} } }), 'phone deal');
  const answer = await run(db, crmDealInvoiceCommand, { dealId: phoneDeal.deal.id });
  refused(answer, 409, 'CONFLICT', 'phone match asks');
  assert.match(String(answer.message), /Phone Co \(phoneco\)/);
  const chosen = ok(await run(db, crmDealInvoiceCommand, { dealId: phoneDeal.deal.id, customerId: 'phoneco' }), 'choose on phone match');
  assert.equal(chosen.customerId, 'phoneco');
  assert.equal(chosen.customerName, 'Phone Co');
});

function wholeInvoiceFor(db: MemoryDb, estimateId: string, number = 'INV-1001') {
  const est = db.read(`estimates/${estimateId}`)!;
  const { id: _id, uid: _uid, workspaceId: _ws, ...draft } = convertEstimateToInvoice(est as never);
  return {
    ...draft,
    id: `invoice-${number.toLowerCase()}`,
    uid: owner.uid,
    workspaceId,
    createdAt: '2026-12-28T10:00:00.000Z',
    number,
    currency: String(est.currency || 'USD'),
    metadata: { convertedFromEstimateId: est.id, convertedFromEstimateNumber: est.number },
  };
}

async function convertEstimate(db: MemoryDb, estimateId: string, invoice: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const input = { id: estimateId, invoice, postingDay: '2026-12-28', ...extra };
  return runRegisteredCommand(fakeRequest(owner, { workspaceId, input }), { definition: estimateConvertCommand, workspaceId, input }, runnerDependencies(db));
}

test('deal invoice after the estimate screen converted it returns and links that invoice, never a second draft', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const lead = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Dana Levi', companyName: 'Northwind Ltd', email: 'dana@example.test' } }), 'lead');
  const created = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Office refit', leadId: lead.lead.id, expectedAmountCents: 250000, expectedCloseDate: '2027-01-31', labels: {} } }), 'deal');
  const estimate = ok(await run(db, crmDealEstimateCommand, { dealId: created.deal.id }), 'estimate');
  const estimateId = String(estimate.estimateId);
  const converted = await convertEstimate(db, estimateId, wholeInvoiceFor(db, estimateId));
  assert.equal(converted.ok, true, JSON.stringify(converted));
  const firstInvoiceId = (converted as { data: { invoiceId: string } }).data.invoiceId;
  assert.equal(db.entries('invoices').length, 1);
  assert.equal(db.read(`estimates/${estimateId}`)?.status, 'converted');

  const answer = ok(await run(db, crmDealInvoiceCommand, { dealId: created.deal.id }), 'deal invoice');
  assert.equal(answer.created, false, 'no second invoice');
  assert.equal(answer.invoiceId, firstInvoiceId);
  assert.equal(db.entries('invoices').length, 1, 'one draft only');
  assert.deepEqual(db.read(`deals/${created.deal.id}`)?.invoiceIds, [firstInvoiceId], 'the deal links the invoice made on the estimate screen');
  const again = ok(await run(db, crmDealInvoiceCommand, { dealId: created.deal.id }), 'press again');
  assert.equal(again.created, false);
  assert.equal(again.invoiceId, firstInvoiceId);
  assert.equal(db.entries('invoices').length, 1);
});

test('deal invoice first makes the invoice from the living estimate through shared conversion, so it becomes converted', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const workspace = db.read(`workspaces/${workspaceId}`) || {};
  const dims = Array.isArray(workspace.dimensions) ? workspace.dimensions as Array<{ id: string; isWorld?: boolean }> : [];
  const axis = dims.find(dim => !dim.isWorld)?.id;
  if (axis) {
    db.seed(`dimensionNodes/n1`, { id: 'n1', workspaceId, dimensionId: axis, description: 'Alpha', status: 'active' });
    db.seed(`dimensionNodes/n2`, { id: 'n2', workspaceId, dimensionId: axis, description: 'Beta', status: 'active' });
  }
  const labels = axis ? { [axis]: 'n1' } : {};
  const lead = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Dana Levi', companyName: 'Northwind Ltd', email: 'dana@example.test' } }), 'lead');
  const created = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Office refit', leadId: lead.lead.id, expectedAmountCents: 250000, expectedCloseDate: '2027-01-31', labels } }), 'deal');
  const estimate = ok(await run(db, crmDealEstimateCommand, { dealId: created.deal.id }), 'estimate');
  const estimateId = String(estimate.estimateId);
  const beforeEstimate = db.read(`estimates/${estimateId}`)!;
  db.seed(`estimates/${estimateId}`, { ...beforeEstimate, amountCents: 180000, lines: [{ description: 'What the customer saw', quantity: 2, unitPriceCents: 90000, amountCents: 180000, ...(axis ? { dimensions: labels } : {}) }] });

  const invoice = ok(await run(db, crmDealInvoiceCommand, { dealId: created.deal.id }), 'deal invoice');
  assert.equal(invoice.created, true);
  assert.equal(invoice.number, db.read(`invoices/${invoice.invoiceId}`)?.number);
  const doc = db.read(`invoices/${invoice.invoiceId}`)!;
  const docItems = doc.items as Array<Record<string, unknown>>;
  assert.equal(doc.amountCents, 180000, 'the invoice uses the estimate lines and total, not the expected amount');
  assert.equal(docItems[0]?.description, 'What the customer saw');
  assert.deepEqual(docItems[0]?.dimensions, axis ? labels : undefined);
  assert.equal((doc.metadata as Record<string, unknown>).convertedFromEstimateId, estimateId);
  assert.equal((doc.metadata as Record<string, unknown>).crmDealId, created.deal.id);
  const storedEstimate = db.read(`estimates/${estimateId}`)!;
  assert.equal(storedEstimate.status, 'converted');
  assert.equal(storedEstimate.convertedInvoiceId, invoice.invoiceId);
  assert.deepEqual(db.read(`deals/${created.deal.id}`)?.invoiceIds, [invoice.invoiceId]);
  const again = ok(await run(db, crmDealInvoiceCommand, { dealId: created.deal.id }), 'press again');
  assert.equal(again.created, false);
  assert.equal(again.invoiceId, invoice.invoiceId);
  assert.equal(db.entries('invoices').length, 1);
  // The estimate screen now gets the same invoice back and cannot bill it again.
  const screen = await convertEstimate(db, estimateId, wholeInvoiceFor(db, estimateId, 'INV-1002'));
  assert.equal(screen.ok, true, JSON.stringify(screen));
  const screenData = (screen as { data: { created: boolean; invoiceId: string } }).data;
  assert.equal(screenData.created, false);
  assert.equal(screenData.invoiceId, invoice.invoiceId);
  assert.equal(db.entries('invoices').length, 1);
});

test('deal invoice returns and links a part of an order billed on another screen', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const lead = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Dana Levi', companyName: 'Northwind Ltd', email: 'dana@example.test' } }), 'lead');
  const created = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Chair order', leadId: lead.lead.id, expectedAmountCents: 100000, expectedCloseDate: '2027-01-31', labels: {} } }), 'deal');
  const estimate = ok(await run(db, crmDealEstimateCommand, { dealId: created.deal.id }), 'estimate');
  const estimateId = String(estimate.estimateId);
  const estimateDoc = db.read(`estimates/${estimateId}`)!;
  db.seed(`estimates/${estimateId}`, { ...estimateDoc, status: 'accepted', orderedAt: '2026-12-20T10:00:00.000Z', orderedBy: owner.uid, amountCents: 100000, lines: [{ description: 'Chairs', quantity: 2, unitPriceCents: 50000, amountCents: 100000 }] });
  const order = db.read(`estimates/${estimateId}`)!;
  const part = { mode: 'amount' as const, cents: 40000 };
  const draft = orderPartInvoice(order as never, orderProgress(order as never, []), 40000, partLabel(part, order as never, orderProgress(order as never, [])), part);
  const partInvoice = {
    ...draft,
    id: 'inv-part-1',
    uid: owner.uid,
    workspaceId,
    number: 'INV-P1',
    status: 'draft',
    currency: 'USD',
    metadata: draft.metadata,
  };
  const billed = await convertEstimate(db, estimateId, partInvoice, { partCents: 40000 });
  assert.equal(billed.ok, true, JSON.stringify(billed));
  assert.equal(db.entries('invoices').length, 1);

  const answer = ok(await run(db, crmDealInvoiceCommand, { dealId: created.deal.id }), 'deal invoice');
  assert.equal(answer.created, false, 'no second invoice for the same order');
  assert.equal(answer.invoiceId, 'inv-part-1');
  assert.equal(db.entries('invoices').length, 1);
  assert.deepEqual(db.read(`deals/${created.deal.id}`)?.invoiceIds, ['inv-part-1']);
  const storedEstimate = db.read(`estimates/${estimateId}`)!;
  assert.equal(storedEstimate.status, 'accepted', 'a part does not convert the whole order');
});

test('a voided invoice made from the estimate is replaced once; the estimate stays converted and links the replacement', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const lead = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Dana Levi', companyName: 'Northwind Ltd', email: 'dana@example.test' } }), 'lead');
  const created = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Retainer', leadId: lead.lead.id, expectedAmountCents: 100000, expectedCloseDate: '2027-01-31', labels: {} } }), 'deal');
  const estimate = ok(await run(db, crmDealEstimateCommand, { dealId: created.deal.id }), 'estimate');
  const estimateId = String(estimate.estimateId);
  const first = ok(await run(db, crmDealInvoiceCommand, { dealId: created.deal.id }), 'first invoice');
  db.seed(`invoices/${first.invoiceId}`, { ...db.read(`invoices/${first.invoiceId}`), status: 'void' });
  const second = ok(await run(db, crmDealInvoiceCommand, { dealId: created.deal.id }), 'replacement invoice');
  assert.equal(second.created, true, 'a void invoice is not alive');
  assert.notEqual(second.invoiceId, first.invoiceId);
  assert.equal(db.read(`estimates/${estimateId}`)?.status, 'converted');
  assert.equal(db.read(`estimates/${estimateId}`)?.convertedInvoiceId, second.invoiceId);
  assert.deepEqual(db.read(`deals/${created.deal.id}`)?.invoiceIds, [first.invoiceId, second.invoiceId]);
  const again = ok(await run(db, crmDealInvoiceCommand, { dealId: created.deal.id }), 'press again');
  assert.equal(again.created, false);
  assert.equal(again.invoiceId, second.invoiceId);
  assert.equal(db.entries('invoices').length, 2, 'never a third invoice');
});

test('previews use shared money format in USD, JPY and KWD and show names instead of ids', async () => {
  const { crmDealCreateCommand } = await import('../areas/crm/commands/deals');
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const workspace = db.read(`workspaces/${workspaceId}`)!;
  const previewCtx = { db, workspace, workspaceId, user: owner } as never;
  const add = await crmDealCreateCommand.preview!(previewCtx, { deal: { title: 'Yen job', expectedAmountCents: 250000, currency: 'JPY', expectedCloseDate: '2027-01-31', labels: {} } } as never);
  assert.match(add.lines[1], /¥?250,000|JPY 250,000/, `JPY preview: ${add.lines[1]}`);
  assert.equal(/\b250000\b/.test(add.lines[1]), false);
  const kne = await crmDealCreateCommand.preview!(previewCtx, { deal: { title: 'Dinar job', expectedAmountCents: 250000, currency: 'KWD', expectedCloseDate: '2027-01-31', labels: {} } } as never);
  assert.match(kne.lines[1], /250\.000/, `KWD preview: ${kne.lines[1]}`);
  assert.equal(/\b250000\b/.test(kne.lines[1]), false);
  const usd = await crmDealCreateCommand.preview!(previewCtx, { deal: { title: 'Dollar job', expectedAmountCents: 250000, currency: 'USD', expectedCloseDate: '2027-01-31', labels: {} } } as never);
  assert.match(usd.lines[1], /2,500\.00/, `USD preview: ${usd.lines[1]}`);

  const customer = ok(await run(db, (await import('../server/commands/customers')).customerCreateCommand, { customer: { name: 'Northwind Ltd', email: 'n@example.test' } }), 'customer');
  const customerId = String(customer.customer?.id);
  const lead = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Dana', companyName: 'Northwind Ltd', email: 'dana@example.test' } }), 'lead');
  const deal = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Office refit', leadId: lead.lead.id, expectedAmountCents: 250000, expectedCloseDate: '2027-01-31', labels: {} } }), 'deal');
  const convert = await crmDealEstimateCommand.preview!(previewCtx, { dealId: deal.deal.id, customerId } as never);
  assert.match(convert.lines[0], /(\$|USD )?2,500\.00/, `convert preview: ${convert.lines[0]}`);
  assert.equal(convert.lines[1], 'Customer: Northwind Ltd');
  assert.equal(convert.lines.some(line => line.includes(customerId)), false);
  const update = await crmDealUpdateCommand.preview!(previewCtx, { id: deal.deal.id, data: { title: 'Renamed' } } as never);
  assert.equal(update.title, 'Change deal Office refit');
  assert.equal(update.title.includes(deal.deal.id), false);
});

test('an assistant kept to one company reads only the deals of that company, by the axis these books call their company', async () => {
  const { getRecord, listRecords, searchRecords } = await import('../server/services/sandboxTools');
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { dimensions: [{ id: 'entity', isWorld: true }, { id: 'world' }], assistantWorldScope: 'north' });
  const row = (id: string, labels: Record<string, string>) => db.seed(`deals/${id}`, { id, workspaceId, title: `Deal ${id}`, currency: 'USD', expectedAmountCents: 100, stage: 'new', labels });
  row('mine', { entity: 'north' });
  row('other', { entity: 'south', world: 'north' });
  row('none', {});
  const listed = await listRecords(db as never, workspaceId, { collection: 'deals' }, 'live-assistant', 'north');
  assert.deepEqual(listed.records.map(record => record.id), ['mine']);
  const found = await searchRecords(db as never, workspaceId, { text: 'Deal', collections: ['deals'] }, 'live-assistant', 'north');
  assert.deepEqual(found.matches.map(match => match.id), ['mine']);
  await assert.doesNotReject(getRecord(db as never, workspaceId, { collection: 'deals', id: 'mine' }, 'live-assistant', 'north'));
  for (const id of ['other', 'none']) await assert.rejects(getRecord(db as never, workspaceId, { collection: 'deals', id }, 'live-assistant', 'north'), /No such record/);
});

test('no estimate after the invoice: it could become a second invoice for the same work', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const deal = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Invoice first', expectedAmountCents: 5000, expectedCloseDate: '2027-01-31', labels: {} } }), 'deal').deal;
  const invoice = ok(await run(db, crmDealInvoiceCommand, { dealId: deal.id }), 'invoice');
  const answer = await run(db, crmDealEstimateCommand, { dealId: deal.id });
  refused(answer, 409, 'CONFLICT', 'estimate after the invoice');
  assert.match(answer.message ?? '', new RegExp(String(invoice.number)));
  assert.equal(db.entries('estimates').length, 0);
  const stored = db.read(`invoices/${invoice.invoiceId}`)!;
  db.seed(`invoices/${invoice.invoiceId}`, { ...stored, status: 'void' });
  ok(await run(db, crmDealEstimateCommand, { dealId: deal.id }), 'after the invoice is voided an estimate is fine');
});

test('a draft step of an assistant kept to one company touches only the deals of that company, and no lead that is there', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  for (const id of ['north', 'south']) db.seed(`dimensionNodes/${id}`, { id, workspaceId, dimensionId: 'entity', description: id, status: 'active' });
  seedWorkspace(db, workspaceId, { ...(db.read(`workspaces/${workspaceId}`) || {}), currency: 'USD', assistantWorldScope: 'north', dimensions: [{ id: 'entity', name: 'Company', isWorld: true }] });
  const make = async (title: string, place: string) => ok(await run(db, crmDealCreateCommand, { deal: { title, expectedAmountCents: 5000, expectedCloseDate: '2027-01-31', labels: { entity: place } } }), title).deal.id;
  const mine = await make('Mine', 'north'), other = await make('Other', 'south');
  const lead = ok(await run(db, crmLeadCreateCommand, { lead: { name: 'Dana Levi' } }), 'lead').lead.id;
  const workspace = db.read(`workspaces/${workspaceId}`)!;
  // the way a draft step runs a command: its own handler, over the draft session's database
  const draft = Object.assign(Object.create(db) as MemoryDb, { sandboxId: 'draft-1' });
  const step = (definition: { handler: unknown }, input: Record<string, unknown>) => db.runTransaction(async tx =>
    (definition.handler as (ctx: unknown, tx: unknown, input: unknown) => Promise<unknown>)(
      { db: draft, workspaceId, workspace, actor: owner.uid, user: owner, role: 'owner', afterCommit() {} }, tx, input));
  const missing = (definition: { handler: unknown }, input: Record<string, unknown>, label: string) =>
    assert.rejects(step(definition, input), (error: { code?: string }) => error.code === 'NOT_FOUND', label);
  const { dealScope, leadScopeOrMissing } = await import('../areas/crm/server/shared');
  assert.deepEqual(dealScope({ db: draft as never }, workspace), { dimensionId: 'entity', value: 'north' });
  await assert.doesNotReject(step(crmDealUpdateCommand, { id: mine, data: { title: 'Mine 2' } }));
  await missing(crmDealUpdateCommand, { id: other, data: { title: 'x' } }, 'another company');
  await missing(crmDealUpdateCommand, { id: mine, data: { labels: { entity: 'south' } } }, 'moving it to another company');
  await missing(crmDealEstimateCommand, { dealId: other }, 'making a document of it');
  await missing(crmLeadUpdateCommand, { id: lead, data: { source: 'x' } }, 'a lead has no company');
  assert.doesNotThrow(() => leadScopeOrMissing({ db: db as never }, workspace));
  ok(await run(db, crmDealUpdateCommand, { id: other, data: { title: 'A person may' } }), 'a person');
});

test('a stage move that would put back a colleague\'s newer one is refused; without `opened`, or with the newest copy, it goes on', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const id = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Office refit', expectedAmountCents: 1000, expectedCloseDate: '2027-01-10', stage: 'new', labels: {} } }), 'create deal').deal.id;
  const opened = { ...db.read(`deals/${id}`), updatedAt: '2026-01-01T00:00:00.000Z' };
  ok(await run(db, crmDealStageCommand, { dealId: id, stage: 'won' }), 'a colleague wins it');
  refused(await run(db, crmDealStageCommand, { dealId: id, stage: 'qualified', opened }), 409, 'CONFLICT', 'the older screen does not reopen it');
  assert.equal((db.read(`deals/${id}`) as Row).stage, 'won');
  ok(await run(db, crmDealStageCommand, { dealId: id, stage: 'qualified', opened: db.read(`deals/${id}`) as Row }), 'from the newest copy');
});

test('stage and details in one change: all is saved or nothing, with the closing details', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const id = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Office refit', expectedAmountCents: 1000, expectedCloseDate: '2027-01-10', stage: 'new', labels: {} } }), 'create deal').deal.id;
  const opened = { ...db.read(`deals/${id}`), updatedAt: '2026-01-01T00:00:00.000Z' };
  ok(await run(db, crmDealUpdateCommand, { id, data: { title: 'A colleague renamed it' } }), 'colleague');
  refused(await run(db, crmDealUpdateCommand, { id, opened, data: { title: 'Mine', stage: 'won' } }), 409, 'CONFLICT', 'the title changed meanwhile');
  assert.equal((db.read(`deals/${id}`) as Row).stage, 'new', 'the stage was not moved either');
  refused(await run(db, crmDealUpdateCommand, { id, data: { stage: 'lost' } }), 400, 'INVALID_INPUT', 'lost needs a reason');
  refused(await run(db, crmDealUpdateCommand, { id, data: { lostReason: 'Price' } }), 400, 'INVALID_INPUT', 'a reason needs its stage');
  const lost = ok(await run(db, crmDealUpdateCommand, { id, data: { title: 'Mine', stage: 'lost', lostReason: 'Price' } }), 'lost').deal;
  assert.ok(lost.closedAt);
  assert.deepEqual([lost.title, lost.stage, lost.lostReason], ['Mine', 'lost', 'Price']);
  const back = ok(await run(db, crmDealUpdateCommand, { id, data: { stage: 'qualified' } }), 'open again').deal;
  assert.deepEqual([back.closedAt, back.lostReason], [undefined, undefined]);
});

test('after an estimate is declined, the deal makes a new one', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const id = ok(await run(db, crmDealCreateCommand, { deal: { title: 'Office refit', expectedAmountCents: 1000, expectedCloseDate: '2027-01-10', stage: 'new', labels: {} } }), 'create deal').deal.id;
  const first = ok(await run(db, crmDealEstimateCommand, { dealId: id }), 'first estimate');
  assert.equal(ok(await run(db, crmDealEstimateCommand, { dealId: id }), 'still open').estimateId, first.estimateId);
  for (const status of ['declined', 'expired']) {
    const open = ok(await run(db, crmDealEstimateCommand, { dealId: id }), 'the open one');
    db.seed(`estimates/${open.estimateId}`, { ...db.read(`estimates/${open.estimateId}`), status });
    const next = ok(await run(db, crmDealEstimateCommand, { dealId: id }), `after ${status}`);
    assert.equal(next.created, true);
    assert.notEqual(next.estimateId, open.estimateId);
  }
});
