/**
 * TB-16 (three parts only):
 * 1. Sales by customer is before tax, like sales by product and profit-and-loss.
 * 2. The same bill sent as evidence under a new external id is a duplicate, not new.
 * 3. The month-end checklist counts waiting drafts dated in the month (draft documents and open sandbox steps).
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { MemoryDb } from './helpers/commandTestUtils';
import { startCompanies, type Companies } from './helpers/companyJourney';
import { createBinding, saveStep, type StoredStep } from '../server/db/pg/sandboxReviewStore';
import type { Firestore } from '../server/db/firestore';
import type { AgentGrantContext, AgentGrantRecord } from '../server/auth/agentGrant';
import { salesByCustomerReport } from '../server/services/registeredOperationalReports';
import { salesByProductReport } from '../areas/reports/server/salesByProductReport';
import { submitPartnerEvidence } from '../server/services/agentPartnerEvidence';
import { buildCloseChecklist, type CloseChecklistInput } from '../lib/closeChecklist';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

test('TB-16: sales by customer is before tax and agrees with sales by product', async () => {
  const db = new MemoryDb();
  const ws = 'ws_tb16_sales';
  db.seed(`workspaces/${ws}`, { id: ws, currency: 'USD' });
  db.seed('customers/c1', { id: 'c1', workspaceId: ws, name: 'Alder' });
  db.seed('invoices/i1', {
    id: 'i1', workspaceId: ws, number: 'INV-1', customerId: 'c1', customerName: 'Alder', status: 'sent', date: '2026-12-05',
    currency: 'USD', amountCents: 11800, taxAmountCents: 1800, pricesIncludeTax: true, taxInclusive: true, taxVersion: 2,
    items: [{ id: 'l1', itemId: 'item_a', description: 'Coffee Beans', quantity: 1, rateCents: 11800, amountCents: 11800 }],
  });
  db.seed('inventory/item_a', { id: 'item_a', workspaceId: ws, name: 'Coffee Beans', sku: 'BEAN-1' });
  db.seed('creditNotes/cn1', {
    id: 'cn1', workspaceId: ws, number: 'CN-1', customerId: 'c1', customerName: 'Alder', invoiceId: 'i1', status: 'applied',
    date: '2026-12-06', currency: 'USD', amountCents: 5900, taxAmountCents: 900, taxInclusive: true, taxVersion: 2,
    returnedGoods: [{ invoiceLineId: 'l1', itemId: 'item_a', quantity: 1 }],
  });
  const ctx = { db: db as unknown as Firestore, scope: { workspaceId: ws, baseCurrency: 'USD', timezone: 'UTC' }, workspaceData: {} } as never;
  const params = { startDate: '2026-12-01', endDate: '2026-12-31' };
  const customer = await salesByCustomerReport.compute(ctx, params);
  const product = await salesByProductReport.compute(ctx, params);
  assert.deepEqual(customer.totals, {
    customer: 'Total', invoiceCount: 1, grossSalesCents: 10000, creditNotesCents: 5000, netSalesCents: 5000, shareBps: 10000,
  });
  assert.equal(customer.totals?.netSalesCents, product.totals?.netSalesCents, 'sales by customer agrees with sales by product');
  assert.equal(product.totals?.netSalesCents, 5000, 'the tax is not sales');
});

function evidenceSetup() {
  const ws = 'ws_tb16_evidence';
  const personId = 'person_tb16';
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const day = new Date(now).toISOString();
  const memory = new MemoryDb();
  memory.seed(`workspaces/${ws}`, { id: ws, uid: personId, currency: 'USD', plan: 'free', members: [personId], ownerUids: [personId], requireTwoStep: false });
  const grant: AgentGrantRecord = {
    id: 'grant_tb16', workspaceId: ws, clientId: 'app_tb16', clientName: 'Files App', personId, personEmail: 'owner@example.test', twoStep: true,
    operations: ['capabilities.read', 'evidence.submit', 'status.read'], fields: ['totals'], sources: ['partner-upload'], purpose: 'Hand in files',
    budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 }, status: 'active', policyVersion: 'partner-policy-v1',
    oauthFlow: 'authorization_code_pkce', expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(), createdAt: day, updatedAt: day,
    revokedAt: null, tokenVersion: 1, codeHash: null, codeChallenge: null, codeChallengeMethod: 'S256', codeExpiresAt: null, codeUsedAt: null,
    refreshHash: null, refreshExpiresAt: null, openSandboxId: null, usage: { day: day.slice(0, 10), requests: 0, evidence: 0, proposals: 0 },
    lastAccessAt: null, lastError: null, schedules: [], workRequests: [], drafts: [], questions: [], createdAtBy: personId,
  };
  memory.seed(`agentGrants/${grant.id}`, grant as unknown as Record<string, unknown>);
  memory.seed(`agentClients/client_tb16`, {
    id: 'client_tb16', workspaceId: ws, clientId: grant.clientId, name: grant.clientName, status: 'active', createdBy: personId, createdAt: day, updatedAt: day, grantId: grant.id,
  });
  const context = {
    grant, client: { id: 'client_tb16', workspaceId: ws, clientId: grant.clientId, name: grant.clientName, status: 'active', createdBy: personId, createdAt: day, updatedAt: day, grantId: grant.id },
    workspace: { id: ws, currency: 'USD', plan: 'free', members: [personId], ownerUids: [personId], requireTwoStep: false },
    workspaceId: ws, personId, role: 'owner', plan: 'free', grantOperations: [...grant.operations], tokenScope: [...grant.operations],
    operations: [...grant.operations], fields: ['totals'], sources: ['partner-upload'], purpose: grant.purpose, budget: grant.budget,
    claims: { grantId: grant.id, clientId: grant.clientId, personId, workspaceId: ws, tokenVersion: 1, scope: [...grant.operations], aud: 'ledgerflow-agent-api', iss: 'ledgerflow', iat: 0, exp: 9999999999 },
  } as unknown as AgentGrantContext;
  return { memory, context, now };
}

test('TB-16: a repeated bill with a new external id is a duplicate, not new', async () => {
  const { memory, context, now } = evidenceSetup();
  const bill = {
    source: 'partner-upload', vendorName: 'Northwind Supplies', invoiceNumber: '1001', date: '2026-03-15', dueDate: '2026-04-15',
    amountCents: 12500, currency: 'USD',
  };
  const first = await submitPartnerEvidence(memory as unknown as Firestore, context, {
    ...bill, sourceRef: { externalId: 'inv-1001', version: '1' },
  }, 'tb16-evidence-0001', now);
  assert.equal(first.duplicateStatus, 'new');
  const repeated = await submitPartnerEvidence(memory as unknown as Firestore, context, {
    ...bill, sourceRef: { externalId: 'a-brand-new-external-id', version: '1' },
  }, 'tb16-evidence-0002', now);
  assert.equal(repeated.duplicateStatus, 'duplicate');
  assert.equal(repeated.created, false);
  assert.equal(repeated.evidence.duplicateOfId, first.evidence.id);
});

test('TB-16: the checklist counts waiting drafts dated in the month', () => {
  const input = {
    month: '2026-11', baseCurrency: 'USD', transactions: [], bankLines: [], invoices: [], bills: [],
    creditNotes: [{ id: 'cn-draft', number: 'CN-1', status: 'draft', date: '2026-11-12' }],
    vendorCredits: [{ id: 'vc-draft', number: 'VC-1', status: 'draft', date: '2026-11-13' }],
    payments: [{ id: 'pay-draft', number: 'PAY-1', status: 'draft', date: '2026-11-14' }],
    waitingDrafts: [
      { collection: 'drafts', id: 'step-1', number: 'Draft bill', date: '2026-11-15' },
      { collection: 'drafts', id: 'step-other-month', number: 'Draft bill in December', date: '2026-12-01' },
    ],
  } as unknown as CloseChecklistInput;
  const drafts = buildCloseChecklist(input).find(item => item.id === 'drafts')!;
  assert.equal(drafts.count, 4);
  assert.equal(drafts.status, 'blocker');
  assert.match(drafts.detail, /4 drafts dated in this month/);
});

describe('TB-16 on PostgreSQL', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('tb16'); });
  after(async () => { await app?.stop(); });

  test('TB-16: sales by customer and profit-and-loss agree on a tax-inclusive invoice', async () => {
    const c = await app.company({ name: 'Tax Agreement Books', kinds: ['retail'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Alder' }]);
    await c.invoice('INV-T', 'Alder', '2026-11-10', '2026-12-10', [['4000', 118_00]], {
      taxAmountCents: 18_00, taxInclusive: true, taxVersion: 2, pricesIncludeTax: true, amountCents: 118_00,
    });
    const params = { startDate: '2026-11-01', endDate: '2026-11-30' };
    const customer = await c.report('registry/sales-by-customer', params);
    const pnl = await c.report('profit-and-loss', params);
    assert.equal(customer.totals.netSalesCents, 100_00);
    assert.equal(pnl.income.total, 100_00);
    assert.equal(customer.totals.netSalesCents, pnl.income.total);
  });

  test('TB-16: an open sandbox draft dated in the month blocks the month-end checklist', async () => {
    const c = await app.company({ name: 'Waiting Drafts Books', kinds: ['retail'], currency: 'USD', timezone: 'UTC', labels: {} });
    const sandboxId = crypto.randomUUID();
    const stepId = crypto.randomUUID();
    // createBinding needs a workspace member person row only through the sandbox table itself.
    await createBinding(app.db.pool, { id: sandboxId, workspaceId: c.id, personId: app.owner }, false);
    const step: StoredStep = {
      id: stepId, position: 1, command: 'bill.create', input: { bill: { date: '2026-11-18', vendorName: 'Waiting Vendor' } },
      recordIds: [], dependencies: [], preview: { effectiveDate: '2026-11-18', title: 'Draft bill', lines: [], effects: [], allocatedIds: {} },
      state: 'pending', failureReason: null, inverse: null,
    };
    await saveStep(app.db.pool, sandboxId, step);
    const checklist = await c.get('/api/v1/reports/registry/month-end-checklist', { asOfDate: '2026-11-30' });
    const draftsRow = checklist.rows.find((row: { id?: string }) => row.id === 'drafts');
    const draftRecords = checklist.rows.filter((row: { id?: string }) => String(row.id).startsWith('drafts:'));
    assert.equal(draftsRow.cells.count, 1);
    assert.equal(draftsRow.cells.state, 'blocks closing');
    assert.ok(draftRecords.some((row: { cells?: { record?: string; date?: string } }) => row.cells?.record === 'Draft bill' && row.cells?.date === '2026-11-18'));
    await app.db.pool.query('delete from sandbox."sandboxSteps" where sandbox_id = $1', [sandboxId]).catch(() => {});
    await app.db.pool.query('delete from sandbox.sandboxes where id = $1', [sandboxId]).catch(() => {});
  });
});
