/**
 * SEC-2e & SEC-10 completion suite:
 *   1. Parent-child & wrong-object cross-workspace mutation attempts across all 8 SEC-2 record
 *      classes (invoices, bills, payments, bank lines, journal entries, attachments, tasks/queries,
 *      and sandbox proposals): Workspace A owner holding valid Workspace A parents is refused when
 *      referencing Workspace B target IDs, leaving Workspace B rows, auditLogs, and outboxEvents
 *      byte-identical.
 *   2. Workspace A viewer read-only enforcement across invoices, bills, payments, bank lines,
 *      journal entries, other users' attachments, workspace AI remembered facts, payroll, and
 *      sandbox proposals.
 *   3. Processor-backed `/payout-run` cross-workspace member, viewer, foreign-vendor, and
 *      foreign-bill refusals with zero Stripe transfer calls or DB writes.
 *   4. SEC-10 two-step (`aal1` vs `aal2`) enforcement across high-risk and policy-toggle write
 *      doors while keeping the offline guest sample (`SAMPLE_WORKSPACE_ID`) completely unaffected.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import type Stripe from 'stripe';
import type { Firestore } from '../server/db/firestore';
import { MemoryDb } from './helpers/commandTestUtils';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { stepCommand } from '../server/commands/sandboxStepCommands';
import { draftableCommands } from '../server/services/assistantCatalog';
import { handlePayoutRun } from '../server/routes/paymentRoutes';
import { setWebhookCommandRuntimeOverridesForTests } from '../server/commands/webhooks';
import { endGuestDatabase, initializeGuestDatabase, SAMPLE_WORKSPACE_ID, startGuestDatabase } from '../lib/db/guestDatabase';
import { readGuestNumbering, saveGuestNumbering } from '../lib/guestNumbering';

interface TestActor {
  uid: string;
  email: string;
  aal?: 'aal1' | 'aal2';
  apiKey?: { keyId: string; workspaceId: string; scopes: string[] };
}

function makeReq(actor: TestActor, body: Record<string, unknown>, idempotencyKey: string): Request {
  const headers: Record<string, string> = { 'idempotency-key': idempotencyKey };
  return {
    user: actor,
    body,
    headers,
    header(name: string) {
      return headers[name.toLowerCase()];
    },
  } as unknown as Request;
}

function makeMockRes(): { res: Response; statusCode: () => number; jsonBody: () => Record<string, unknown> } {
  let code = 200;
  let payload: Record<string, unknown> = {};
  const res = {
    status(next: number) {
      code = next;
      return res;
    },
    json(data: Record<string, unknown>) {
      payload = data;
      return res;
    },
  } as unknown as Response;
  return { res, statusCode: () => code, jsonBody: () => payload };
}

function seedDoc(db: MemoryDb, collection: string, id: string, data: Record<string, unknown>): void {
  db.seed(`${collection}/${id}`, data);
}

function seedTwoTenantFixture(db: MemoryDb) {
  const wsA = 'ws-sec2e-alpha';
  const wsB = 'ws-sec2e-beta';
  const ownerA: TestActor = { uid: 'u-owner-a', email: 'owner-a@alpha.test', aal: 'aal2' };
  const viewerA: TestActor = { uid: 'u-viewer-a', email: 'viewer-a@alpha.test', aal: 'aal2' };
  const bookkeeperA: TestActor = { uid: 'u-bookkeeper-a', email: 'bk-a@alpha.test', aal: 'aal2' };
  const ownerB: TestActor = { uid: 'u-owner-b', email: 'owner-b@beta.test', aal: 'aal2' };

  seedDoc(db, 'workspaces', wsA, {
    id: wsA,
    uid: ownerA.uid,
    name: 'Alpha Co',
    currency: 'JPY',
    plan: 'pro',
    members: [ownerA.uid, viewerA.uid, bookkeeperA.uid],
    roles: { [ownerA.uid]: 'owner', [viewerA.uid]: 'viewer', [bookkeeperA.uid]: 'bookkeeper' },
  });
  seedDoc(db, 'workspaces', wsB, {
    id: wsB,
    uid: ownerB.uid,
    name: 'Beta Co',
    currency: 'KWD',
    plan: 'pro',
    members: [ownerB.uid],
    roles: { [ownerB.uid]: 'owner' },
  });

  // Accounts for Alpha (JPY) and Beta (KWD)
  for (const [ws, cur, sfx] of [[wsA, 'JPY', 'a'], [wsB, 'KWD', 'b']] as const) {
    seedDoc(db, 'chartOfAccounts', `acc-cash-${sfx}`, { id: `acc-cash-${sfx}`, workspaceId: ws, code: '1000', name: 'Cash', type: 'asset', subtype: 'cash', currency: cur, status: 'active' });
    seedDoc(db, 'chartOfAccounts', `acc-ar-${sfx}`, { id: `acc-ar-${sfx}`, workspaceId: ws, code: '1100', name: 'AR', type: 'asset', subtype: 'accounts_receivable', currency: cur, status: 'active' });
    seedDoc(db, 'chartOfAccounts', `acc-ap-${sfx}`, { id: `acc-ap-${sfx}`, workspaceId: ws, code: '2000', name: 'AP', type: 'liability', subtype: 'accounts_payable', currency: cur, status: 'active' });
    seedDoc(db, 'chartOfAccounts', `acc-rev-${sfx}`, { id: `acc-rev-${sfx}`, workspaceId: ws, code: '4000', name: 'Sales', type: 'revenue', subtype: 'operating_revenue', currency: cur, status: 'active' });
    seedDoc(db, 'chartOfAccounts', `acc-exp-${sfx}`, { id: `acc-exp-${sfx}`, workspaceId: ws, code: '5000', name: 'Expense', type: 'expense', subtype: 'operating_expense', currency: cur, status: 'active' });
  }

  // Parents in Alpha
  seedDoc(db, 'customers', 'cust-a', { id: 'cust-a', workspaceId: wsA, name: 'Alpha Customer', status: 'active' });
  seedDoc(db, 'vendors', 'vend-a', {
    id: 'vend-a',
    workspaceId: wsA,
    name: 'Alpha Vendor',
    status: 'active',
    stripeConnectAccountId: 'acct_alpha_connected',
  });
  seedDoc(db, 'invoices', 'inv-a', {
    id: 'inv-a',
    workspaceId: wsA,
    uid: ownerA.uid,
    invoiceNumber: 'INV-A-1',
    customerId: 'cust-a',
    customerName: 'Alpha Customer',
    date: '2026-11-10',
    dueDate: '2026-12-10',
    currency: 'JPY',
    status: 'sent',
    subtotalCents: 15000,
    taxCents: 0,
    totalCents: 15000,
    amountPaidCents: 0,
    items: [{ description: 'Service', quantity: 1, unitPriceCents: 15000, amountCents: 15000, accountId: 'acc-rev-a' }],
  });
  seedDoc(db, 'payments', 'pay-a-unapplied', {
    id: 'pay-a-unapplied',
    workspaceId: wsA,
    uid: ownerA.uid,
    direction: 'received',
    customerId: 'cust-a',
    entityName: 'Alpha Customer',
    paymentDate: '2026-11-12',
    currency: 'JPY',
    amountCents: 15000,
    unappliedCents: 15000,
    cashAccountId: 'acc-cash-a',
    status: 'completed',
    allocations: [],
  });
  seedDoc(db, 'creditNotes', 'cn-a', {
    id: 'cn-a',
    workspaceId: wsA,
    uid: ownerA.uid,
    creditNoteNumber: 'CN-A-1',
    customerId: 'cust-a',
    customerName: 'Alpha Customer',
    date: '2026-11-12',
    currency: 'JPY',
    status: 'open',
    subtotalCents: 5000,
    taxCents: 0,
    totalCents: 5000,
    remainingCents: 5000,
    items: [{ description: 'Adjustment', quantity: 1, unitPriceCents: 5000, amountCents: 5000, accountId: 'acc-rev-a' }],
  });
  seedDoc(db, 'transactions', 'tx-a', {
    id: 'tx-a',
    workspaceId: wsA,
    uid: ownerA.uid,
    date: '2026-11-10',
    description: 'Alpha Entry',
    currency: 'JPY',
    status: 'posted',
    totalAmountCents: 15000,
    entries: [
      { accountId: 'acc-ar-a', debitCents: 15000, creditCents: 0 },
      { accountId: 'acc-rev-a', debitCents: 0, creditCents: 15000 },
    ],
  });
  seedDoc(db, 'documents', 'att-owner-a', {
    id: 'att-owner-a',
    workspaceId: wsA,
    uid: ownerA.uid,
    name: 'owner-contract.pdf',
    fileUrl: 'https://storage.alpha.test/owner-contract.pdf',
    mimeType: 'application/pdf',
    linkedCollection: 'invoices',
    linkedId: 'inv-a',
  });

  // Protected records in Beta (KWD)
  seedDoc(db, 'customers', 'cust-b', { id: 'cust-b', workspaceId: wsB, name: 'Beta Customer', status: 'active' });
  seedDoc(db, 'vendors', 'vend-b', {
    id: 'vend-b',
    workspaceId: wsB,
    name: 'Beta Vendor',
    status: 'active',
    stripeConnectAccountId: 'acct_beta_connected',
  });
  seedDoc(db, 'invoices', 'inv-b', {
    id: 'inv-b',
    workspaceId: wsB,
    uid: ownerB.uid,
    invoiceNumber: 'INV-B-1',
    customerId: 'cust-b',
    customerName: 'Beta Customer',
    date: '2026-11-10',
    dueDate: '2026-12-10',
    currency: 'KWD',
    status: 'draft',
    subtotalCents: 250000,
    taxCents: 0,
    totalCents: 250000,
    amountPaidCents: 0,
    items: [{ description: 'Advisory', quantity: 1, unitPriceCents: 250000, amountCents: 250000, accountId: 'acc-rev-b' }],
  });
  seedDoc(db, 'bills', 'bill-b', {
    id: 'bill-b',
    workspaceId: wsB,
    uid: ownerB.uid,
    billNumber: 'BILL-B-1',
    vendorId: 'vend-b',
    vendorName: 'Beta Vendor',
    date: '2026-11-10',
    dueDate: '2026-12-10',
    currency: 'KWD',
    status: 'open',
    subtotalCents: 125000,
    taxCents: 0,
    totalCents: 125000,
    amountPaidCents: 0,
    items: [{ description: 'Hosting', quantity: 1, unitPriceCents: 125000, amountCents: 125000, accountId: 'acc-exp-b' }],
  });
  seedDoc(db, 'payments', 'pay-b', {
    id: 'pay-b',
    workspaceId: wsB,
    uid: ownerB.uid,
    direction: 'received',
    customerId: 'cust-b',
    entityName: 'Beta Customer',
    paymentDate: '2026-11-12',
    currency: 'KWD',
    amountCents: 250000,
    unappliedCents: 250000,
    cashAccountId: 'acc-cash-b',
    status: 'completed',
    allocations: [],
  });
  seedDoc(db, 'bankLines', 'bline-b', {
    id: 'bline-b',
    workspaceId: wsB,
    bankAccountId: 'acc-cash-b',
    date: '2026-11-12',
    description: 'Beta Wire',
    amountCents: 250000,
    currency: 'KWD',
    status: 'unmatched',
  });
  seedDoc(db, 'transactions', 'tx-b-posted', {
    id: 'tx-b-posted',
    workspaceId: wsB,
    uid: ownerB.uid,
    date: '2026-11-10',
    description: 'Beta Posted Entry',
    currency: 'KWD',
    status: 'posted',
    totalAmountCents: 125000,
    entries: [
      { accountId: 'acc-exp-b', debitCents: 125000, creditCents: 0 },
      { accountId: 'acc-ap-b', debitCents: 0, creditCents: 125000 },
    ],
  });
  seedDoc(db, 'transactions', 'tx-b-draft', {
    id: 'tx-b-draft',
    workspaceId: wsB,
    uid: ownerB.uid,
    date: '2026-11-11',
    description: 'Beta Draft Entry',
    currency: 'KWD',
    status: 'draft',
    totalAmountCents: 50000,
    entries: [
      { accountId: 'acc-exp-b', debitCents: 50000, creditCents: 0 },
      { accountId: 'acc-ap-b', debitCents: 0, creditCents: 50000 },
    ],
  });
  seedDoc(db, 'documents', 'att-b', {
    id: 'att-b',
    workspaceId: wsB,
    uid: ownerB.uid,
    name: 'beta-invoice.pdf',
    fileUrl: 'https://storage.beta.test/beta-invoice.pdf',
    mimeType: 'application/pdf',
    linkedCollection: 'bills',
    linkedId: 'bill-b',
  });
  seedDoc(db, 'documents', 'task-b', {
    kind: 'task',
    assignee: ownerB.uid,
    createdBy: ownerB.uid,
    id: 'task-b',
    workspaceId: wsB,
    title: 'Close Beta November books',
    status: 'open',
  });
  seedDoc(db, 'clientQueries', 'cq-b', {
    id: 'cq-b',
    workspaceId: wsB,
    question: 'Please upload receipt for BILL-B-1',
    status: 'open',
    askedBy: ownerB.uid,
    transactionId: 'tx-b-posted',
    messages: [],
  });

  return { wsA, wsB, ownerA, viewerA, bookkeeperA, ownerB };
}

async function snapshotWorkspaceB(db: MemoryDb, wsB: string): Promise<string> {
  const cols = [
    'workspaces',
    'invoices',
    'bills',
    'payments',
    'bankLines',
    'transactions',
    'documents',
    'clientQueries',
    'auditLogs',
    'outboxEvents',
  ];
  const out: Record<string, unknown[]> = {};
  for (const col of cols) {
    const snap = await db.collection(col).where('workspaceId', '==', wsB).get();
    out[col] = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }
  return JSON.stringify(out);
}

describe('SEC-2e & SEC-10 completion', () => {
  test('parent-child and wrong-object cross-workspace mutations are refused across seven persisted record classes with zero Beta side effects', async () => {
    const db = new MemoryDb();
    const { wsA, wsB, ownerA } = seedTwoTenantFixture(db);
    const asFirestore = db as unknown as Firestore;
    const audits: Array<{ workspaceId: string; action: string }> = [];
    const runnerDeps = {
      getDb: () => asFirestore,
      auditWriter: async (entry: { workspaceId: string; action: string }) => {
        audits.push({ workspaceId: entry.workspaceId, action: entry.action });
        return `aud-${audits.length}`;
      },
      checkCapacity: async () => {},
    };

    const betaBefore = await snapshotWorkspaceB(db, wsB);

    const attempts: Array<{ label: string; command: string; input: Record<string, unknown> }> = [
      // 1. Invoices: Alpha owner updates/deletes Beta invoice while supplying Alpha customer parent
      { label: 'invoice.update foreign id + local customerId', command: 'invoice.update', input: { id: 'inv-b', data: { customerId: 'cust-a', notes: 'hijack' } } },
      { label: 'invoice.delete foreign id', command: 'invoice.delete', input: { id: 'inv-b' } },
      // 2. Bills: Alpha owner updates/deletes Beta bill while supplying Alpha vendor parent
      { label: 'bill.update foreign id + local vendorId', command: 'bill.update', input: { id: 'bill-b', data: { vendorId: 'vend-a', notes: 'hijack' } } },
      { label: 'bill.delete foreign id', command: 'bill.delete', input: { id: 'bill-b' } },
      // 3. Payments: Alpha payment applied to Beta invoice; Beta payment applied to Alpha invoice; Beta payment voided; Alpha credit note applied to Beta invoice
      {
        label: 'payment.apply local payment -> foreign invoice',
        command: 'payment.apply',
        input: { paymentId: 'pay-a-unapplied', date: '2026-11-15', allocations: [{ documentId: 'inv-b', documentType: 'invoice', amountCents: 5000 }] },
      },
      {
        label: 'payment.apply foreign payment -> local invoice',
        command: 'payment.apply',
        input: { paymentId: 'pay-b', date: '2026-11-15', allocations: [{ documentId: 'inv-a', documentType: 'invoice', amountCents: 5000 }] },
      },
      { label: 'payment.void foreign payment', command: 'payment.void', input: { paymentId: 'pay-b', date: '2026-11-15', reason: 'cross-tenant void' } },
      { label: 'payment.creditapply local credit -> foreign invoice', command: 'payment.creditapply', input: { kind: 'customer', creditId: 'cn-a', documentId: 'inv-b', amountCents: 1000 } },
      // 4. Bank lines: Beta bank line matched to Alpha transaction or used to pay Alpha invoice
      { label: 'reconciliations.bankline foreign bankLine -> local tx', command: 'reconciliations.bankline', input: { id: 'bline-b', data: { status: 'matched', matchedTransactionId: 'tx-a' } } },
      {
        label: 'reconciliations.banklinepay foreign bankLine -> local invoice',
        command: 'reconciliations.banklinepay',
        input: { id: 'bline-b', allocations: [{ documentId: 'inv-a', documentType: 'invoice', amountCents: 5000 }] },
      },
      // 5. Journal entries: Beta posted/draft journal edited, reversed, or deleted from Alpha
      { label: 'journal.edit foreign posted tx', command: 'journal.edit', input: { id: 'tx-b-posted', partialUpdate: { description: 'tampered' } } },
      { label: 'journal.delete foreign draft tx', command: 'journal.delete', input: { id: 'tx-b-draft' } },
      { label: 'journal.reverse foreign posted tx', command: 'journal.reverse', input: { id: 'tx-b-posted', reversalDate: '2026-11-20', reason: 'tamper' } },
      // 6. Attachments: Alpha file linked to Beta bill parent; Beta attachment removed from Alpha
      {
        label: 'document.save local upload -> foreign bill parent',
        command: 'document.save',
        input: {
          name: 'spoof.pdf',
          fileUrl: 'https://storage.alpha.test/spoof.pdf',
          mimeType: 'application/pdf',
          linkedCollection: 'bills',
          linkedId: 'bill-b',
        },
      },
      { label: 'document.remove foreign attachment', command: 'document.remove', input: { id: 'att-b' } },
      // 7. Tasks & client-query threads: foreign task status and foreign thread reply
      { label: 'tasks.status foreign task', command: 'tasks.status', input: { taskId: 'task-b', status: 'done' } },
      { label: 'query.reply foreign thread', command: 'query.reply', input: { queryId: 'cq-b', text: 'cross-tenant reply' } },
    ];

    let idx = 0;
    for (const attempt of attempts) {
      idx += 1;
      const def = commandRegistry.get(attempt.command);
      assert.ok(def, `missing command definition: ${attempt.command}`);
      const parsed = def.input.safeParse(attempt.input);
      assert.equal(parsed.success, true, `input must pass schema so refusal is ownership/authz, not schema (${attempt.label}): ${JSON.stringify(!parsed.success && parsed.error.issues)}`);

      const outcome = await runRegisteredCommand(
        makeReq(ownerA, { workspaceId: wsA, ...attempt.input }, `idem-sec2e-xws-${idx}`),
        { definition: def, workspaceId: wsA, input: attempt.input },
        runnerDeps,
      );
      assert.equal(outcome.ok, false, `expected cross-workspace refusal for ${attempt.label}`);
      if (attempt.command === 'document.save') {
        assert.equal(outcome.status, 409);
        assert.equal(!outcome.ok && outcome.code, 'LINK_TARGET_NOT_FOUND');
      } else {
        assert.ok([403, 404].includes(outcome.status), `${attempt.label}: ownership refusal required, got ${JSON.stringify(outcome)}`);
      }
    }

    assert.equal(audits.length, 0, 'refused cross-workspace mutations must write zero audit logs');
    const betaAfter = await snapshotWorkspaceB(db, wsB);
    assert.equal(betaAfter, betaBefore, 'Workspace B records, transactions, auditLogs, and outboxEvents must stay byte-identical');
  });

  test('viewer in Workspace A is refused on ledger, document, someone-else attachment, shared AI memory, payroll, and sandbox draft doors', async () => {
    const db = new MemoryDb();
    const { wsA, viewerA, bookkeeperA } = seedTwoTenantFixture(db);
    const asFirestore = db as unknown as Firestore;
    const audits: string[] = [];
    const runnerDeps = {
      getDb: () => asFirestore,
      auditWriter: async (entry: { action: string }) => {
        audits.push(entry.action);
        return `aud-v-${audits.length}`;
      },
      checkCapacity: async () => {},
    };

    // Viewer gets zero draftable sandbox tools
    assert.deepEqual(draftableCommands((await db.collection('workspaces').doc(wsA).get()).data()!, viewerA), []);

    const viewerForbidden: Array<{ command: string; input: Record<string, unknown>; expectedCode?: string }> = [
      { command: 'invoice.update', input: { id: 'inv-a', data: { notes: 'viewer edit' } } },
      { command: 'bill.delete', input: { id: 'bill-b' } },
      { command: 'payment.void', input: { paymentId: 'pay-a-unapplied', date: '2026-11-15', reason: 'viewer void' } },
      { command: 'reconciliations.bankline', input: { id: 'bline-b', data: { status: 'matched', matchedTransactionId: 'tx-a' } } },
      { command: 'journal.reverse', input: { id: 'tx-a', reversalDate: '2026-11-20', reason: 'viewer reverse' } },
      {
        command: 'document.save',
        input: { name: 'v.pdf', fileUrl: 'https://storage.alpha.test/v.pdf', mimeType: 'application/pdf', linkedCollection: 'invoices', linkedId: 'inv-a' },
      },
      // Viewer CAN call document.remove only on their own uploads; removing ownerA's file must refuse 403 NOT_UPLOADER
      { command: 'document.remove', input: { id: 'att-owner-a' }, expectedCode: 'NOT_UPLOADER' },
      // Viewer cannot delete shared workspace AI remembered facts
      { command: 'assistant.forgetremembered', input: {} },
      { command: 'assistant.makerule', input: { command: 'bill.create', subject: 'vendorId:v1', field: 'accountId', value: 'a1' } },
      // Viewer cannot run payroll
      {
        command: 'payroll.run',
        input: {
          date: '2026-11-30',
          bankAccountId: 'acc-cash-a',
          wagesAccountId: 'acc-exp-a',
          taxExpenseAccountId: 'acc-exp-a',
          liabilitiesAccountId: 'acc-ap-a',
        },
      },
    ];

    let n = 0;
    for (const item of viewerForbidden) {
      n += 1;
      const def = commandRegistry.get(item.command);
      assert.ok(def, `missing command ${item.command}`);
      const outcome = await runRegisteredCommand(
        makeReq(viewerA, { workspaceId: wsA, ...item.input }, `idem-sec2e-viewer-${n}`),
        { definition: def, workspaceId: wsA, input: item.input },
        runnerDeps,
      );
      assert.equal(outcome.ok, false, `viewer must be refused on ${item.command}`);
      if (!outcome.ok) {
        assert.equal(outcome.status, 403, `viewer refusal on ${item.command} must return 403`);
        if (item.expectedCode) assert.equal(outcome.code, item.expectedCode);
      }
    }

    // Bookkeeper is also refused on payroll.run (owner/accountant only)
    const payrollDef = commandRegistry.get('payroll.run')!;
    const bkPayroll = await runRegisteredCommand(
      makeReq(bookkeeperA, { workspaceId: wsA }, 'idem-sec2e-bk-payroll'),
      {
        definition: payrollDef,
        workspaceId: wsA,
        input: {
          date: '2026-11-30',
          bankAccountId: 'acc-cash-a',
          wagesAccountId: 'acc-exp-a',
          taxExpenseAccountId: 'acc-exp-a',
          liabilitiesAccountId: 'acc-ap-a',
        },
      },
      runnerDeps,
    );
    assert.equal(bkPayroll.ok, false);
    if (!bkPayroll.ok) assert.equal(bkPayroll.status, 403);

    // Owner's attachment is still intact after viewer's refused removal
    const ownerAttachment = (await db.collection('documents').doc('att-owner-a').get()).data();
    assert.equal(ownerAttachment?.name, 'owner-contract.pdf');
    assert.equal(audits.length, 0);
  });

  test('sandbox-admitted definitions refuse foreign targets at the shared executor; destructive commands are not admitted', async () => {
    const db = new MemoryDb();
    const { wsA, wsB, ownerA } = seedTwoTenantFixture(db);
    const asFirestore = db as unknown as Firestore;
    const betaBefore = await snapshotWorkspaceB(db, wsB);

    // Destructive commands are not even exposed as sandbox step commands
    assert.throws(() => stepCommand('document.remove'), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
    assert.throws(() => stepCommand('workspace.restorebackup'), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });

    // Sandbox-allowed step commands carrying foreign Beta target IDs fail closed when accepted by Alpha owner
    const stepCases: Array<{ name: string; input: Record<string, unknown> }> = [
      { name: 'invoice.update', input: { id: 'inv-b', data: { notes: 'sandbox cross-ws' } } },
      { name: 'bill.update', input: { id: 'bill-b', data: { notes: 'sandbox cross-ws' } } },
      { name: 'payment.apply', input: { paymentId: 'pay-a-unapplied', date: '2026-11-15', allocations: [{ documentId: 'inv-b', documentType: 'invoice', amountCents: 1000 }] } },
      {
        name: 'document.save',
        input: { name: 'sbx.pdf', fileUrl: 'https://storage.alpha.test/sbx.pdf', mimeType: 'application/pdf', linkedCollection: 'bills', linkedId: 'bill-b' },
      },
    ];

    let s = 0;
    for (const sc of stepCases) {
      s += 1;
      const stepDef = stepCommand(sc.name);
      assert.ok(stepDef, `expected sandbox step command for ${sc.name}`);
      const res = await runRegisteredCommand(
        makeReq(ownerA, { workspaceId: wsA, ...sc.input }, `idem-sec2e-sbx-${s}`),
        { definition: stepDef, workspaceId: wsA, input: sc.input },
        { getDb: () => asFirestore, auditWriter: async () => 'aud-sbx', checkCapacity: async () => {} },
      );
      assert.equal(res.ok, false, `sandbox step ${sc.name} targeting Beta ID must fail closed`);
    }

    assert.equal(await snapshotWorkspaceB(db, wsB), betaBefore);
  });

  test('/payout-run refuses outsider, viewer, foreign vendorId, and foreign billId with zero Stripe transfers', async () => {
    const db = new MemoryDb();
    const { wsA, wsB, ownerA, viewerA, ownerB } = seedTwoTenantFixture(db);
    const asFirestore = db as unknown as Firestore;
    const betaBefore = await snapshotWorkspaceB(db, wsB);

    const transferCalls: unknown[] = [];
    const fakeStripe = {
      transfers: {
        async create(params: unknown) {
          transferCalls.push(params);
          return { id: 'tr_should_never_happen' };
        },
      },
    } as unknown as Stripe;

    // 1. Outsider (Beta owner targeting Alpha workspace) -> 403
    {
      const { res, statusCode } = makeMockRes();
      await handlePayoutRun(
        makeReq(ownerB, {
          workspaceId: wsA,
          cashAccountId: 'acc-cash-a',
          paymentDate: '2026-11-20',
          payouts: [{
            vendorId: 'vend-a',
            vendorName: 'Alpha Vendor',
            amountCents: 10000,
            operationId: 'op_outsider_1',
            allocations: [{ documentId: 'bill-b', documentType: 'bill', amountCents: 10000 }],
          }],
        }, 'idem-p1'),
        res,
        { db: asFirestore, stripe: fakeStripe },
      );
      assert.equal(statusCode(), 403);
    }

    // 2. Viewer in Alpha -> 403
    {
      const { res, statusCode } = makeMockRes();
      await handlePayoutRun(
        makeReq(viewerA, {
          workspaceId: wsA,
          cashAccountId: 'acc-cash-a',
          paymentDate: '2026-11-20',
          payouts: [{
            vendorId: 'vend-a',
            vendorName: 'Alpha Vendor',
            amountCents: 10000,
            operationId: 'op_viewer_1',
            allocations: [{ documentId: 'bill-b', documentType: 'bill', amountCents: 10000 }],
          }],
        }, 'idem-p2'),
        res,
        { db: asFirestore, stripe: fakeStripe },
      );
      assert.equal(statusCode(), 403);
    }

    // 3. Alpha owner supplying Beta's connected vendorId -> item fails before any payment or Stripe transfer
    {
      const { res, statusCode, jsonBody } = makeMockRes();
      await handlePayoutRun(
        makeReq(ownerA, {
          workspaceId: wsA,
          cashAccountId: 'acc-cash-a',
          paymentDate: '2026-11-20',
          payouts: [{
            vendorId: 'vend-b',
            vendorName: 'Beta Vendor',
            amountCents: 125000,
            operationId: 'op_foreign_vendor_1',
            allocations: [{ documentId: 'bill-b', documentType: 'bill', amountCents: 125000 }],
          }],
        }, 'idem-p3'),
        res,
        { db: asFirestore, stripe: fakeStripe },
      );
      assert.equal(statusCode(), 200);
      assert.deepEqual(jsonBody().completed, []);
      assert.equal((jsonBody().failed as unknown[]).length, 1);
    }

    // 4. Alpha owner supplying Alpha's connected vendorId + Beta's billId -> allocation ownership fails before Stripe transfer
    {
      const { res, statusCode, jsonBody } = makeMockRes();
      await handlePayoutRun(
        makeReq(ownerA, {
          workspaceId: wsA,
          cashAccountId: 'acc-cash-a',
          paymentDate: '2026-11-20',
          payouts: [{
            vendorId: 'vend-a',
            vendorName: 'Alpha Vendor',
            amountCents: 125000,
            operationId: 'op_foreign_bill_1',
            allocations: [{ documentId: 'bill-b', documentType: 'bill', amountCents: 125000 }],
          }],
        }, 'idem-p4'),
        res,
        { db: asFirestore, stripe: fakeStripe },
      );
      assert.equal(statusCode(), 200);
      assert.deepEqual(jsonBody().completed, []);
      assert.equal((jsonBody().failed as unknown[]).length, 1);
    }

    assert.equal(transferCalls.length, 0, 'zero Stripe transfers may fire on cross-workspace or viewer payout attempts');
    assert.equal(await snapshotWorkspaceB(db, wsB), betaBefore, 'Beta workspace state must remain untouched');
  });

  test('SEC-10: aal1 owner session is refused across high-risk & two-step enablement doors while guest sample stays unaffected', async () => {
    setWebhookCommandRuntimeOverridesForTests({
      resolver: async () => [{ address: '93.184.216.34', family: 4 }],
    });

    try {
      const db = new MemoryDb();
      const { wsA, ownerA } = seedTwoTenantFixture(db);
      // Enable requireTwoStep on Alpha workspace
      seedDoc(db, 'workspaces', wsA, {
        ...(await db.collection('workspaces').doc(wsA).get()).data(),
        requireTwoStep: true,
      });

      const asFirestore = db as unknown as Firestore;
      const audits: string[] = [];
      const runnerDeps = {
        getDb: () => asFirestore,
        auditWriter: async (entry: { action: string }) => {
          audits.push(entry.action);
          return `aud-2fa-${audits.length}`;
        },
        checkCapacity: async () => {},
      };

      const ownerAal1: TestActor = { ...ownerA, aal: 'aal1' };

      // 1. High-risk commands in a requireTwoStep workspace refuse an aal1 owner session with 403 TWO_STEP_REQUIRED
      const highRiskCalls: Array<{ name: string; input: Record<string, unknown> }> = [
        { name: 'webhook.create', input: { url: 'https://hooks.partner.example/events', events: ['invoice.posted'] } },
        { name: 'workspace.restorebackup', input: { backup: { schemaVersion: 1 } } },
      ];

      let k = 0;
      for (const hr of highRiskCalls) {
        k += 1;
        const def = commandRegistry.get(hr.name)!;
        const res = await runRegisteredCommand(
          makeReq(ownerAal1, { workspaceId: wsA, ...hr.input }, `idem-sec10-hr-${k}`),
          { definition: def, workspaceId: wsA, input: hr.input },
          runnerDeps,
        );
        assert.equal(res.ok, false, `aal1 owner must be refused on ${hr.name}`);
        if (!res.ok) {
          assert.equal(res.status, 403);
          assert.equal(res.code, 'TWO_STEP_REQUIRED');
        }
      }

      // 2. Enabling security.twostep from an aal1 session is refused even before requireTwoStep is on
      const wsPlain = 'ws-sec10-plain';
      seedDoc(db, 'workspaces', wsPlain, {
        id: wsPlain,
        uid: ownerA.uid,
        name: 'Plain Books',
        currency: 'USD',
        members: [ownerA.uid],
        roles: { [ownerA.uid]: 'owner' },
        requireTwoStep: false,
      });
      const twoStepDef = commandRegistry.get('security.twostep')!;
      const enableFromAal1 = await runRegisteredCommand(
        makeReq(ownerAal1, { workspaceId: wsPlain, required: true }, 'idem-sec10-enable-aal1'),
        { definition: twoStepDef, workspaceId: wsPlain, input: { required: true } },
        runnerDeps,
      );
      assert.equal(enableFromAal1.ok, false);
      if (!enableFromAal1.ok) {
        assert.equal(enableFromAal1.status, 403);
        assert.equal(enableFromAal1.code, 'TWO_STEP_REQUIRED');
      }
      assert.equal((await db.collection('workspaces').doc(wsPlain).get()).data()?.requireTwoStep, false);
      assert.equal(audits.length, 0, 'all aal1 refusals must leave zero audit entries');

      // 3. Same webhook.create succeeds once owner completes two-step login (aal2)
      const webhookCreateDef = commandRegistry.get('webhook.create')!;
      const verified = await runRegisteredCommand(
        makeReq(ownerA, { workspaceId: wsA, url: 'https://hooks.partner.example/events', events: ['invoice.posted'] }, 'idem-sec10-aal2-ok'),
        { definition: webhookCreateDef, workspaceId: wsA, input: { url: 'https://hooks.partner.example/events', events: ['invoice.posted'] } },
        runnerDeps,
      );
      assert.equal(verified.ok, true);

      // 4. Offline guest sample (SAMPLE_WORKSPACE_ID) works without any network/auth token or two-step challenge
      startGuestDatabase();
      try {
        initializeGuestDatabase({ workspaces: { [SAMPLE_WORKSPACE_ID]: {
          id: SAMPLE_WORKSPACE_ID, uid: 'guest', name: 'Guest Sample', currency: 'USD',
        } } });
        saveGuestNumbering(SAMPLE_WORKSPACE_ID, 'invoice', { prefix: 'INV-', nextNumber: 7, padding: 4 });
        const guestConfig = readGuestNumbering(SAMPLE_WORKSPACE_ID).find(series => series.type === 'invoice');
        assert.equal(guestConfig?.prefix, 'INV-');
        assert.equal(guestConfig?.nextNumber, 7);
      } finally {
        endGuestDatabase();
      }
    } finally {
      setWebhookCommandRuntimeOverridesForTests({});
    }
  });
});
