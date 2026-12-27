import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test, type TestContext } from 'node:test';
import type { UserRequest } from '../server/auth/requestUser';
import { openSandbox, reviewSandbox, type SandboxReviewIntent } from '../server/commands/sandboxReview';
import { Firestore } from '../server/db/firestore';
import { forgetRemembered, learnedDifferences, listRemembered, makeRuleCommand } from '../server/services/rememberedDecisions';
import { quoteIdent } from '../server/db/pg/sql';

const url = process.env.LF_TEST_DATABASE_URL;
const date = '2026-10-01';
const tables = ['chartAccounts', 'bills', 'transactions', 'dimensionNodes', 'periodBalances', 'auditLogs', 'idempotencyKeys'];

describe('Correcting drafted steps: labels on many bills, and payments (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  async function setup(t: TestContext) {
    const workspaceId = `sbx-correct-${randomUUID()}`;
    const id = (name: string) => `${workspaceId}-${name}`;
    const req = { user: { uid: id('owner'), email: 'owner@example.test' } } as UserRequest;
    t.after(async () => {
      await live.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
      await live.pool.query('delete from assistant."rememberedDecisions" where workspace_id = $1', [workspaceId]);
      for (const table of tables) await live.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = $1`, [workspaceId]);
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({ uid: id('owner'), name: 'Correction test', members: [id('owner')], currency: 'USD', timezone: 'UTC',
      rolloutControls: { review: { enabled: true }, ingestion: { enabled: true }, jobs: { enabled: true }, externalClient: { enabled: true }, bulkApproval: { enabled: true } },
      defaultAccountMappings: { ap: id('ap'), expense: id('exp') } });
    for (const [key, name, type, category] of [['bank', 'Bank', 'asset', 'Cash'], ['ar', 'Receivables', 'asset', 'Receivables'], ['sales', 'Sales', 'revenue', 'Revenue'],
      ['ap', 'Accounts Payable', 'liability', 'Payables'], ['exp', 'Office Expense', 'expense', 'Operating']]) {
      await live.doc(`chartAccounts/${id(key)}`).create({ id: id(key), workspaceId, name, type, category });
    }
    const scope = { workspaceId, sandboxId: (await openSandbox(req, workspaceId, live)).id };
    const change = (intent: SandboxReviewIntent) => reviewSandbox(req, scope, intent, live);
    return { id, scope, change, draft: live.forSandbox(scope.sandboxId), add: (command: string, input: unknown) => change({ kind: 'add', command, input }) };
  }

  const billStep = (f: Awaited<ReturnType<typeof setup>>, number: string, amountCents: number, sourceRef: string) => ({
    command: 'bill.create',
    input: { bill: { vendorId: f.id('vendor'), vendorName: 'Northwind Supplies', number, date: '2026-12-01', dueDate: '2026-12-31', status: 'pending', currency: 'USD',
      amountCents, taxAmountCents: 0, splits: [{ accountId: f.id('exp'), amountCents, description: 'Materials' }], metadata: { sourceRef } } },
  });

  test('#1470 B09: one bulk edit sets any label on every line, all or nothing, and the label reaches the posted entry', { timeout: 20_000 }, async t => {
    const f = await setup(t);
    await live.doc(`workspaces/${f.scope.workspaceId}`).update({ dimensions: [
      { id: 'category', name: 'Category', sortOrder: 0 },
      { id: 'vehicle', name: 'Vehicle', sortOrder: 1, requiredOn: { accountIds: [f.id('exp')], since: '2026-12-01' } },
    ] });
    for (const [node, status] of [['van-1', 'active'], ['van-2', 'active'], ['old-van', 'archived']]) {
      await live.doc(`dimensionNodes/${f.scope.workspaceId}_vehicle_${node}`).create({ workspaceId: f.scope.workspaceId, dimensionId: 'vehicle', id: node, description: `Vehicle ${node}`, status });
    }
    const two = billStep(f, 'B-302', 7_000, 'E-302');
    const split = { accountId: f.id('exp'), description: 'Materials' };
    const added = await f.change({ kind: 'add-batch', steps: [billStep(f, 'B-301', 5_000, 'E-301'),
      { ...two, input: { bill: { ...two.input.bill, splits: [{ ...split, amountCents: 3_000, dimensions: { vehicle: 'van-1', crew: 'night' } }, { ...split, amountCents: 4_000 }] } } }] });
    const ids = added.steps.map(step => step.id);
    assert.deepEqual(added.plan?.categories.needsInput, ids, 'both bills miss the required label, one of them on one line only');
    const patch = (dimensions: Record<string, string>) => f.change({ kind: 'edit-many', revision: added.revision, stepIds: ids, patch: { dimensions } });
    for (const [wrong, why] of [[{ vehicle: 'old-van' }, 'archived'], [{ vehicle: 'van-9' }, 'unknown value'], [{ planet: 'van-1' }, 'unknown label'],
      [{ vehicle: 'van-1', project: f.id('location-1') }, 'the project has its own field']] as const) {
      await assert.rejects(patch(wrong), { code: 'SANDBOX_LINK_NOT_FOUND' }, why);
    }
    assert.deepEqual((await f.change({ kind: 'review' })).steps.map(step => step.input), added.steps.map(step => step.input), 'a refused label changes no bill');

    const done = await patch({ vehicle: 'van-2' });
    const splitsOf = (step: { input: unknown }) => (step.input as { bill: { splits: Array<{ amountCents: number; dimensions?: Record<string, string> }> } }).bill.splits;
    assert.deepEqual(done.steps.map(step => splitsOf(step).map(row => row.dimensions)), [[{ vehicle: 'van-2' }], [{ vehicle: 'van-2', crew: 'night' }, { vehicle: 'van-2' }]], 'every line gets it; other labels stay');
    assert.deepEqual(done.steps.map(step => step.state), ['pending', 'pending'], 'a label does not change the figures, so the bills stay ready');
    assert.deepEqual(done.plan?.readyStepIds, ids);
    const accepted = await f.change({ kind: 'accept', revision: done.revision });
    assert.deepEqual(accepted.accepted, ids);
    const entries = await live.collection('transactions').where('workspaceId', '==', f.scope.workspaceId).get();
    const labels = entries.docs.flatMap(row => (row.data().lines as Array<{ accountId: string; dimensions?: Record<string, string> }>).filter(line => line.accountId === f.id('exp')).map(line => line.dimensions?.vehicle));
    assert.deepEqual(labels, ['van-2', 'van-2', 'van-2']);
  });

  test('#1470 B09: a label on a bill without lines is kept, posts to the same account, and leaves the bill ready', { timeout: 15_000 }, async t => {
    const f = await setup(t);
    await live.doc(`workspaces/${f.scope.workspaceId}`).update({ dimensions: [{ id: 'vehicle', name: 'Vehicle', sortOrder: 1, requiredOn: { accountIds: [f.id('exp')], since: '2026-12-01' } }] });
    await live.doc(`dimensionNodes/${f.scope.workspaceId}_vehicle_van-1`).create({ workspaceId: f.scope.workspaceId, dimensionId: 'vehicle', id: 'van-1', description: 'Vehicle van-1', status: 'active' });
    const { splits: _splits, ...bill } = billStep(f, 'B-401', 5_000, 'E-401').input.bill;
    const added = await f.add('bill.create', { bill });
    const ids = [added.steps[0].id];
    assert.deepEqual(added.plan?.categories.needsInput, ids);
    const done = await f.change({ kind: 'edit-many', revision: added.revision, stepIds: ids, patch: { dimensions: { vehicle: 'van-1' } } });
    assert.equal(done.steps[0].state, 'pending');
    assert.deepEqual(done.plan?.readyStepIds, ids);
    assert.deepEqual((await f.change({ kind: 'accept', revision: done.revision })).accepted, ids);
    const [entry] = (await live.collection('transactions').where('workspaceId', '==', f.scope.workspaceId).get()).docs;
    const lines = entry.data().lines as Array<{ accountId: string; dimensions?: Record<string, string> }>;
    assert.equal(lines.find(line => line.accountId === f.id('exp'))?.dimensions?.vehicle, 'van-1');
  });

  test('#1470 B15: a payment cannot be edited off its last document, which would turn 900 yen into 9 dollars', { timeout: 15_000 }, async t => {
    const f = await setup(t);
    const customerId = (await f.add('customer.create', { customer: { name: 'Acme Design' } })).steps[0].preview.allocatedIds['customers:0'];
    const doc = { customerId, customerName: 'Acme Design', date, dueDate: '2026-11-01', status: 'sent', number: 'TEST-1', amountCents: 900 };
    const invoiceId = (await f.add('invoice.create', { invoice: { ...doc, currency: 'JPY', exchangeRate: 0.01 } })).steps[1].preview.allocatedIds['invoices:0'];
    const allocation = { documentId: invoiceId, documentType: 'invoice', amountCents: 900 };
    const input = { customerId, entityName: 'Acme Design', amountCents: 900, paymentDate: date, cashAccountId: f.id('bank'), allocations: [allocation] };
    const draft = await f.add('payment.receive', input);
    const edit = (allocations: unknown[]) => f.change({ kind: 'edit', revision: draft.revision, stepId: draft.steps[2].id, input: { ...input, allocations } });
    const paymentId = draft.steps[2].preview.allocatedIds['payments:0'];
    assert.equal((await f.draft.doc(`payments/${paymentId}`).get()).data()?.currency, 'JPY');
    await assert.rejects(edit([]), { code: 'SANDBOX_PAYMENT_CURRENCY' });
    await assert.rejects(edit([{ ...allocation, amountCents: 0 }]), { code: 'SANDBOX_PAYMENT_CURRENCY' });
    const kept = await edit([{ ...allocation, amountCents: 400 }]);
    assert.equal(kept.steps[2].state, 'needs-recheck');
    assert.equal((await f.draft.doc(`payments/${paymentId}`).get()).data()?.currency, 'JPY');
  });

  test('OPEN-3507: the same correction twice offers a rule; the rule then only suggests', { timeout: 40_000 }, async t => {
    const f = await setup(t);
    const ws = f.scope.workspaceId;
    await live.doc(`chartAccounts/${f.id('phone')}`).create({ id: f.id('phone'), workspaceId: ws, name: 'Phone expense', type: 'expense', category: 'Operating' });
    const key = { command: 'bill.create', subject: `vendorId:${f.id('vendor')}`, field: 'accountId' as const };
    const input = { ...key, value: f.id('phone') };
    const make = () => live.runTransaction(tx => makeRuleCommand.handler({ db: live, workspaceId: ws } as never, tx as never, input));
    const enter = async (number: string, edit?: (step: { id: string; input: unknown }, revision: string) => Promise<{ revision: string }>) => {
      const added = await f.add('bill.create', billStep(f, number, 5_000, number).input);
      const step = added.steps.find(row => row.state === 'pending')!;
      const { revision } = edit ? await edit(step, added.revision) : added;
      // an edited step is looked at once more before it is accepted, as on the screen
      return f.change({ kind: 'accept', revision, stepIds: [step.id], ...(edit ? { confirmRechecked: [step.id] } : {}) });
    };
    const toPhone = (step: { id: string }, revision: string) => f.change({ kind: 'edit-many', revision, stepIds: [step.id], patch: { accountId: f.id('phone') } });

    assert.equal((await enter('R-1')).ruleOffers, undefined, 'an untouched draft is no correction');
    assert.equal((await enter('R-2', toPhone)).ruleOffers, undefined, 'once is not a habit');
    await assert.rejects(make(), /same correction twice/, 'nobody can make a rule of something corrected once');
    // an edit that ends where it started, and one of the amount only, teach nothing
    await enter('R-3', async (step, revision) => { const there = await toPhone(step, revision);
      return f.change({ kind: 'edit-many', revision: there.revision, stepIds: [step.id], patch: { accountId: f.id('exp') } }); });
    const second = await enter('R-4', toPhone);
    assert.deepEqual(second.ruleOffers, [{ ...input, times: 2, subjectName: 'Northwind Supplies', valueName: 'Phone expense' }]);

    // an assistant that changes its own draft corrects nothing, also when the person then edits another field
    const byItself = { user: { uid: f.id('owner'), email: 'owner@example.test', assistantSandboxId: f.scope.sandboxId }, assistant: { role: 'owner' } } as unknown as UserRequest;
    const alone = await enter('R-8', async (step, revision) => {
      const input = structuredClone(step.input) as { bill: { dueDate: string; splits: Array<{ accountId: string }> } };
      input.bill.splits[0].accountId = f.id('phone');
      const changed = await reviewSandbox(byItself, f.scope, { kind: 'edit', revision, stepId: step.id, input }, live);
      input.bill.dueDate = '2027-01-15';
      return f.change({ kind: 'edit', revision: changed.revision, stepId: step.id, input });
    });
    assert.equal(alone.accepted.length, 1); assert.equal(alone.ruleOffers, undefined);

    const draft = billStep(f, 'R-5', 5_000, 'R-5').input;
    assert.deepEqual(await learnedDifferences(live, ws, 'bill.create', draft), [], 'an offer nobody took suggests nothing');
    await make();
    const [told] = await learnedDifferences(live, ws, 'bill.create', draft);
    assert.deepEqual([told.value, told.valueName, told.label], [f.id('phone'), 'Phone expense', 'from your rule']);
    assert.equal((await enter('R-6', toPhone)).ruleOffers, undefined, 'what is a rule already is not offered again');
    // it only suggests: a draft that goes its own way is accepted as it is
    const own = await enter('R-7');
    const splits = (own.steps.find(step => own.accepted.includes(step.id))?.input as { bill: { splits: Array<{ accountId: string }> } }).bill.splits;
    assert.equal(splits[0].accountId, f.id('exp'));
    // the person's list shows one line with the rule, and an account out of use is not suggested
    const rows = await listRemembered(live.pool, ws);
    assert.deepEqual(rows.map(row => [row.field, row.rule]), [['accountId', f.id('phone')]]);
    await live.doc(`chartAccounts/${f.id('phone')}`).update({ isArchived: true });
    assert.deepEqual(await learnedDifferences(live, ws, 'bill.create', draft), []);
    // forgetting the choice forgets the rule and the count behind it
    await forgetRemembered(live.pool, ws, key);
    assert.equal((await live.pool.query('select 1 from assistant."rememberedDecisions" where workspace_id = $1', [ws])).rowCount, 0);
  });
});
