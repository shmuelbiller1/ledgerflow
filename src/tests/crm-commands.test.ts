import test from 'node:test';
import assert from 'node:assert/strict';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import type { CommandDefinition } from '../server/commands/types';
import type { RequestUser } from '../server/auth/requestUser';
import { crmDealCreateCommand, crmDealRemoveCommand, crmDealStageCommand, crmDealUpdateCommand } from '../areas/crm/commands/deals';
import { crmDealEstimateCommand, crmDealInvoiceCommand } from '../areas/crm/commands/convert';
import { crmLeadCreateCommand, crmLeadRemoveCommand, crmLeadUpdateCommand } from '../areas/crm/commands/leads';
import { crmStagesCommand, type CrmStagesResult } from '../areas/crm/commands/stages';
import { crmRouter } from '../areas/crm/server/crmRoutes';
import { MemoryDb, fakeRequest, owner, runnerDependencies, seedBooks, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

type Row = Record<string, unknown>;
interface OutcomeData {
  lead: Row & { id: string; source?: string; metadata?: { recordNotes?: unknown[] } };
  deal: Row & { id: string; stage?: string; closedAt?: string | null; lostReason?: string; expectedAmountCents?: number; currency?: string };
  warnings?: Array<{ type?: string; id?: string; matchedOn?: string }>;
  stages: CrmStagesResult['stages']; previousStages: CrmStagesResult['previousStages'];
  id?: string; created?: boolean; customerCreated?: boolean; customerId?: string; estimateId?: string; invoiceId?: string;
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
  assert.equal(db.read(`estimates/${estimate.estimateId}`)?.status, 'draft');
  refused(await run(db, crmDealInvoiceCommand, { dealId }), 404, 'NOT_FOUND', 'a removed deal cannot convert');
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
