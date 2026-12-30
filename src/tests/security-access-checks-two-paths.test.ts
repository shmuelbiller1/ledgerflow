import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { RequestUser } from '../server/auth/requestUser';
import { CommandRegistry } from '../server/commands/registry';
import { twoPersonCommand, twoStepCommand } from '../server/commands/workspaceHousekeeping';
import { twoStepPolicyRouter } from '../server/routes/twoStepPolicyRoutes';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { MemoryDb, runnerDependencies, type TestCounters } from './helpers/commandTestUtils';
import { setRequireTwoStep, setTwoPersonRule } from '../server/services/twoStepPolicyService';
import { emailInvoice, thankForPayment } from '../server/services/documentEmailService';
import { prepareDocumentPost, commitPreparedDocumentPost } from '../server/services/documentPostService';
import { estimateSaveCommand } from '../server/commands/estimates';
import { recordSaveCommand } from '../server/commands/plainRecords';
import { createPaymentInTransaction } from '../server/services/paymentService';

const OWNER = 'owner-1';
const OWNER_B = 'owner-2';
const WS_A = 'ws-sec-a';
const WS_B = 'ws-sec-b';

function seed(db: MemoryDb): void {
  db.seed(`workspaces/${WS_A}`, {
    id: WS_A,
    uid: OWNER,
    name: 'Workspace A',
    currency: 'USD',
    members: [OWNER],
    roles: { [OWNER]: 'owner' },
  });
  db.seed(`workspaces/${WS_B}`, {
    id: WS_B,
    uid: OWNER_B,
    name: 'Workspace B',
    currency: 'USD',
    members: [OWNER_B],
    roles: { [OWNER_B]: 'owner' },
  });
  db.seed(`customers/cust_a`, {
    id: 'cust_a',
    workspaceId: WS_A,
    name: 'Customer A',
    email: 'cust.a@example.test',
  });
  db.seed(`customers/cust_b`, {
    id: 'cust_b',
    workspaceId: WS_B,
    name: 'Customer B',
    email: 'cust.b@example.test',
  });
  db.seed(`vendors/vend_a`, {
    id: 'vend_a',
    workspaceId: WS_A,
    name: 'Vendor A',
    email: 'vend.a@example.test',
  });
  db.seed(`vendors/vend_b`, {
    id: 'vend_b',
    workspaceId: WS_B,
    name: 'Vendor B',
    email: 'vend.b@example.test',
  });
  db.seed(`chartAccounts/acc_cash`, {
    id: 'acc_cash',
    workspaceId: WS_A,
    name: 'Cash',
    code: '1000',
    type: 'asset',
  });
  db.seed(`chartAccounts/acc_opex`, { id: 'acc_opex', workspaceId: WS_A, name: 'Operating Expense', code: '6000', type: 'expense' });
  db.seed(`chartAccounts/acc_ap`, { id: 'acc_ap', workspaceId: WS_A, name: 'Accounts Payable', code: '2000', type: 'liability' });
  db.seed(`chartAccounts/acc_rev`, {
    id: 'acc_rev',
    workspaceId: WS_A,
    name: 'Revenue',
    code: '4000',
    type: 'revenue',
  });
  db.seed(`chartAccounts/acc_ar`, {
    id: 'acc_ar',
    workspaceId: WS_A,
    name: 'Accounts Receivable',
    code: '1100',
    type: 'asset',
  });
  db.seed(`chartAccounts/acc_ap`, {
    id: 'acc_ap',
    workspaceId: WS_A,
    name: 'Accounts Payable',
    code: '2000',
    type: 'liability',
  });
}

test('security settings: security.twostep and security.twoperson refuse API keys with 403 PERSON_ONLY', async () => {
  const db = new MemoryDb();
  seed(db);
  const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
  const dependencies = runnerDependencies(db, counters);
  const registry = new CommandRegistry();
  registry.register(twoStepCommand);
  registry.register(twoPersonCommand);

  const apiKeyUser: RequestUser = {
    uid: OWNER,
    email: 'owner@example.test',
    developerWorkspaceId: WS_A,
    usedApiKeyId: 'key-123',
    aal: 'aal1',
  };

  const outcomeTwoStep = await runRegisteredCommand(
    { user: apiKeyUser } as never,
    { definition: twoStepCommand, workspaceId: WS_A, input: { workspaceId: WS_A, required: true } },
    dependencies,
  );
  assert.equal(outcomeTwoStep.ok, false);
  assert.equal(outcomeTwoStep.status, 403);
  assert.equal((outcomeTwoStep as { code?: string }).code, 'PERSON_ONLY');

  const outcomeTwoPerson = await runRegisteredCommand(
    { user: apiKeyUser } as never,
    { definition: twoPersonCommand, workspaceId: WS_A, input: { workspaceId: WS_A, on: true } },
    dependencies,
  );
  assert.equal(outcomeTwoPerson.ok, false);
  assert.equal(outcomeTwoPerson.status, 403);
  assert.equal((outcomeTwoPerson as { code?: string }).code, 'PERSON_ONLY');
});

test('security settings: legacy REST routes /two-step and /two-person block API keys with 403', async () => {
  const db = new MemoryDb();
  seed(db);

  const app = express();
  app.use(express.json());
  const user: RequestUser = {
    uid: OWNER,
    email: 'owner@example.test',
    developerWorkspaceId: WS_A,
    usedApiKeyId: 'key-123',
    aal: 'aal1',
  };
  app.use((req, _res, next) => {
    (req as unknown as { user: RequestUser; db: typeof db }).user = user;
    (req as unknown as { db: typeof db }).db = db;
    next();
  });
  app.use('/api/v1/workspaces/:workspaceId/security', twoStepPolicyRouter);

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const resStep = await fetch(`${base}/api/v1/workspaces/${WS_A}/security/two-step`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ required: true }),
    });
    assert.equal(resStep.status, 403);
    const bodyStep = await resStep.json() as { message?: string };
    assert.match(String(bodyStep.message), /signed-in person/);

    const resPerson = await fetch(`${base}/api/v1/workspaces/${WS_A}/security/two-person`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ on: true }),
    });
    assert.equal(resPerson.status, 403);
    const bodyPerson = await resPerson.json() as { message?: string };
    assert.match(String(bodyPerson.message), /signed-in person/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('security settings: setRequireTwoStep and setTwoPersonRule require aal2 for turning on AND off', async () => {
  const db = new MemoryDb();
  seed(db);

  // Turning on without aal2 -> 409
  await assert.rejects(
    setRequireTwoStep(db as never, { workspaceId: WS_A, uid: OWNER, aal: 'aal1', required: true }),
    (e: unknown) => (e as { status?: number }).status === 409,
  );

  // Turning off without aal2 -> 409
  await assert.rejects(
    setRequireTwoStep(db as never, { workspaceId: WS_A, uid: OWNER, aal: 'aal1', required: false }),
    (e: unknown) => (e as { status?: number }).status === 409,
  );

  // Turning on with aal2 -> 200
  const on = await setRequireTwoStep(db as never, { workspaceId: WS_A, uid: OWNER, aal: 'aal2', required: true });
  assert.equal(on.required, true);

  // Turning off with aal2 -> 200
  const off = await setRequireTwoStep(db as never, { workspaceId: WS_A, uid: OWNER, aal: 'aal2', required: false });
  assert.equal(off.required, false);

  // Turning on two-person without aal2 -> 409
  await assert.rejects(
    setTwoPersonRule(db as never, { workspaceId: WS_A, uid: OWNER, aal: 'aal1', on: true }),
    (e: unknown) => (e as { status?: number }).status === 409,
  );

  // Turning off two-person without aal2 -> 409
  await assert.rejects(
    setTwoPersonRule(db as never, { workspaceId: WS_A, uid: OWNER, aal: 'aal1', on: false }),
    (e: unknown) => (e as { status?: number }).status === 409,
  );
});

test('documentEmailService: cross-workspace customer is treated as not found and not leaked', async () => {
  const db = new MemoryDb();
  seed(db);

  // Invoice in Workspace A points to Customer B (which is in Workspace B)
  db.seed(`invoices/inv_foreign`, {
    id: 'inv_foreign',
    workspaceId: WS_A,
    status: 'sent',
    customerId: 'cust_b',
    amountCents: 50000,
    amountPaidCents: 0,
    number: 'INV-001',
    currency: 'USD',
    date: '2026-12-01',
    dueDate: '2026-12-31',
  });

  // emailInvoice without explicit 'to' should fail because foreign customer email is not read
  await assert.rejects(
    emailInvoice(db as never, {
      workspaceId: WS_A,
      uid: OWNER,
      invoiceId: 'inv_foreign',
      template: 'invoice',
      baseUrl: 'https://app.example.test',
    }),
    (e: unknown) => (e as { status?: number }).status === 400,
  );

  // thankForPayment should treat foreign customer as no email
  db.seed(`workspaces/${WS_A}`, {
    id: WS_A,
    uid: OWNER,
    name: 'Workspace A',
    currency: 'USD',
    members: [OWNER],
    roles: { [OWNER]: 'owner' },
    reminderSettings: { thankYou: true },
  });
  const receiptResults = await thankForPayment(db as never, {
    workspaceId: WS_A,
    id: 'pay_1',
    allocations: [{ documentId: 'inv_foreign', documentType: 'invoice', amountCents: 50000 }],
  });
  assert.equal(receiptResults[0]?.result, 'no email');
});

test('documentPostService: refuses customerId or vendorId from another workspace on create and update', async () => {
  const db = new MemoryDb();
  seed(db);

  const user: RequestUser = {
    uid: OWNER,
    email: 'owner@example.test',
    aal: 'aal2',
  };

  // the existing party check runs inside the save's commit
  const saveDocument = async (input: Parameters<typeof prepareDocumentPost>[2]) =>
    commitPreparedDocumentPost(db as never, user, await prepareDocumentPost(db as never, user, input));

  // Creating invoice in WS_A with cust_b (belongs to WS_B)
  await assert.rejects(
    saveDocument({
      collection: 'invoices',
      docId: 'inv_new_1',
      workspaceId: WS_A,
      action: 'create',
      data: {
        number: 'INV-NEW-1',
        date: '2026-12-15',
        dueDate: '2027-01-15',
        amountCents: 10000,
        currency: 'USD',
        status: 'draft',
        customerId: 'cust_b',
        items: [{ description: 'Item 1', quantity: 1, rateCents: 10000, amountCents: 10000, accountId: 'acc_rev' }],
      },
    }),
    (e: unknown) => (e as { status?: number }).status === 403,
  );

  // Creating bill in WS_A with vend_b (belongs to WS_B)
  await assert.rejects(
    saveDocument({
      collection: 'bills',
      docId: 'bill_new_1',
      workspaceId: WS_A,
      action: 'create',
      data: {
        number: 'BILL-NEW-1',
        date: '2026-12-15',
        dueDate: '2027-01-15',
        amountCents: 10000,
        currency: 'USD',
        status: 'draft',
        vendorId: 'vend_b',
        splits: [{ description: 'Split 1', amountCents: 10000, accountId: 'acc_rev' }],
      },
    }),
    (e: unknown) => (e as { status?: number }).status === 403,
  );

  // Updating existing draft invoice in WS_A to foreign customer cust_b
  db.seed(`invoices/inv_draft_1`, {
    id: 'inv_draft_1',
    workspaceId: WS_A,
    status: 'draft',
    customerId: 'cust_a',
    amountCents: 10000,
    number: 'INV-DRAFT-1',
    currency: 'USD',
    date: '2026-12-15',
  });
  await assert.rejects(
    saveDocument({
      collection: 'invoices',
      docId: 'inv_draft_1',
      workspaceId: WS_A,
      action: 'update',
      data: {
        customerId: 'cust_b',
      },
    }),
    (e: unknown) => (e as { status?: number }).status === 403,
  );
});

test('estimates and plain records: refuse foreign customerId and vendorId', async () => {
  const db = new MemoryDb();
  seed(db);
  const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
  const dependencies = runnerDependencies(db, counters);

  const outcomeEstimate = await runRegisteredCommand(
    { user: { uid: OWNER, email: 'owner@example.test', aal: 'aal2' } } as never,
    {
      definition: estimateSaveCommand,
      workspaceId: WS_A,
      input: {
        number: 'EST-101',
        customerId: 'cust_b',
        customerName: 'Customer B',
        date: '2026-12-15',
        expiryDate: '2027-01-15',
        amountCents: 50000,
        currency: 'USD',
      },
    },
    dependencies,
  );
  assert.equal(outcomeEstimate.ok, false);
  assert.equal(outcomeEstimate.status, 400);

  const outcomePO = await runRegisteredCommand(
    { user: { uid: OWNER, email: 'owner@example.test', aal: 'aal2' } } as never,
    {
      definition: recordSaveCommand,
      workspaceId: WS_A,
      input: {
        collection: 'purchaseOrders',
        data: {
          vendorId: 'vend_b',
          status: 'draft',
        },
      },
    },
    dependencies,
  );
  assert.equal(outcomePO.ok, false);
  assert.equal(outcomePO.status, 400);
});

test('paymentService: createPaymentInTransaction refuses foreign customerId or vendorId', async () => {
  const db = new MemoryDb();
  seed(db);

  await assert.rejects(
    db.runTransaction(async tx => {
      await createPaymentInTransaction(db as never, tx as never, {
        workspaceId: WS_A,
        uid: OWNER,
        paymentDate: '2026-12-15',
        amountCents: 10000,
        cashAccountId: 'acc_cash',
        customerId: 'cust_b',
        allocations: [],
      });
    }),
    (e: unknown) => String(e).includes('another workspace'),
  );

  await assert.rejects(
    db.runTransaction(async tx => {
      await createPaymentInTransaction(db as never, tx as never, {
        workspaceId: WS_A,
        uid: OWNER,
        paymentDate: '2026-12-15',
        amountCents: 10000,
        cashAccountId: 'acc_cash',
        vendorId: 'vend_b',
        allocations: [],
      });
    }),
    (e: unknown) => String(e).includes('another workspace'),
  );
});
