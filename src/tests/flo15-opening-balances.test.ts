import assert from 'node:assert/strict';
import { after, before, describe, test, type TestContext } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { stepCommand, stepRisk } from '../server/commands/sandboxStepCommands';
import { sandboxFixture } from './helpers/floSandbox';
import { openSandbox, reviewSandbox } from '../server/commands/sandboxReview';
import type { UserRequest } from '../server/auth/requestUser';

test('opening balances require individually confirmed two-step review', () => {
  assert.equal(stepCommand('workspace.openingbalances').name, 'workspace.openingbalances');
  assert.equal(stepRisk('workspace.openingbalances'), 'high');
});
const url = process.env.LF_TEST_DATABASE_URL;
describe('opening-balance draft and replay in PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());
  async function setup(t: TestContext, currency = 'USD') {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-opening', workspace: { currency } });
    for (const [key, name, type, category] of [['loan', 'Bank loan', 'liability', 'Long-term'], ['obe', 'Opening Balance Equity', 'equity', 'Equity'], ['ar', 'Accounts Receivable', 'asset', 'Receivables']]) {
      await live.doc(`chartAccounts/${f.id(key)}`).create({ id: f.id(key), workspaceId: f.workspaceId, name, type, category, code: key, currency });
    }
    return f;
  }
  for (const currency of ['USD', 'JPY', 'KWD']) test(`${currency}: review and post a worked balanced entry, once`, async t => {
    const f = await setup(t, currency);
    const input = { date: '2026-01-01', balances: [{ accountId: f.id('bank'), amountCents: 250000 }, { accountId: f.id('loan'), amountCents: 50000 }] };
    const draft = await f.add('workspace.openingbalances', input);
    const step = draft.steps[0];
    const lines = step.preview.lines.join('\n');
    assert.match(lines, new RegExp(`${currency} minor units`));
    assert.match(lines, /250000/);
    assert.match(lines, /-50000/);
    assert.match(lines, /-200000/);
    assert.match(lines, /Total debits 250000; total credits 250000/);
    assert.equal(await f.count('transactions'), 0);
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.openingBalanceDate, undefined);
    const choice = { kind: 'accept' as const, revision: draft.revision, stepIds: [step.id] };
    await assert.rejects(f.change(choice, f.confirmed), { code: 'SANDBOX_HIGH_RISK_CONFIRM' });
    await assert.rejects(f.change({ ...choice, confirmHighRisk: step.id }), { code: 'TWO_STEP_REQUIRED' });
    assert.equal(await f.count('transactions'), 0);
    assert.equal((await f.change({ ...choice, confirmHighRisk: step.id }, f.confirmed)).outcome, 'accepted');
    const rows = await live.collection('transactions').where('workspaceId', '==', f.workspaceId).get();
    assert.equal(rows.size, 1);
    const entry = rows.docs[0].data();
    assert.equal(entry.currency, currency);
    assert.deepEqual(Object.fromEntries((entry.lines as Array<{accountId: string; amountCents: number}>).map(row => [row.accountId, row.amountCents])), { [f.id('bank')]: 250000, [f.id('loan')]: -50000, [f.id('obe')]: -200000 });
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.openingBalanceDate, input.date);
    const another = await openSandbox({ user: f.owner } as UserRequest, f.workspaceId, live);
    await assert.rejects(reviewSandbox({ user: f.owner } as UserRequest, { workspaceId: f.workspaceId, sandboxId: another.id }, { kind: 'add', command: 'workspace.openingbalances', input }, live));
    assert.equal(await f.count('transactions'), 1);
  });
  test('refuses receivables, unknown accounts, zero-only work, closed periods and bookkeepers', async t => {
    const f = await setup(t);
    for (const balances of [[{ accountId: f.id('ar'), amountCents: 5 }], [{ accountId: 'elsewhere', amountCents: 5 }], [{ accountId: f.id('bank'), amountCents: 0 }], [{ accountId: f.id('bank'), amountCents: 5 }, { accountId: f.id('bank'), amountCents: 0 }]]) {
      await assert.rejects(f.add('workspace.openingbalances', { date: '2026-01-01', balances }));
    }
    const input = { date: '2026-01-01', balances: [{ accountId: f.id('bank'), amountCents: 5 }] };
    await live.doc(`workspaces/${f.workspaceId}`).update({ lockDate: '2026-06-30' });
    await assert.rejects(f.add('workspace.openingbalances', input));
    await live.doc(`workspaces/${f.workspaceId}`).update({ lockDate: null, members: [f.owner.uid, f.id('b')], roles: { [f.id('b')]: 'bookkeeper' } });
    const req = { user: { uid: f.id('b') } } as UserRequest;
    const s = await openSandbox(req, f.workspaceId, live);
    await assert.rejects(reviewSandbox(req, { workspaceId: f.workspaceId, sandboxId: s.id }, { kind: 'add', command: 'workspace.openingbalances', input }, live), { code: 'ROLE_REQUIRED' });
    assert.equal(await f.count('transactions'), 0);
  });
  test('a closed period after review cannot silently post', async t => {
    const f = await setup(t);
    const draft = await f.add('workspace.openingbalances', { date: '2026-01-01', balances: [{ accountId: f.id('bank'), amountCents: 500 }] });
    await live.doc(`workspaces/${f.workspaceId}`).update({ lockDate: '2026-06-30' });
    const step = draft.steps[0];
    const result = await f.change({ kind: 'accept', revision: draft.revision, stepIds: [step.id], confirmHighRisk: step.id }, f.confirmed);
    assert.equal(result.outcome, 'review-changed');
    assert.equal(await f.count('transactions'), 0);
  });
  for (const change of ['currency', 'account', 'setup'] as const) test(`${change} changes after review require a new review`, async t => {
    const f = await setup(t);
    const draft = await f.add('workspace.openingbalances', { date: '2026-01-01', balances: [{ accountId: f.id('bank'), amountCents: 500 }] });
    if (change === 'currency') await live.doc(`workspaces/${f.workspaceId}`).update({ currency: 'JPY' });
    if (change === 'account') await live.doc(`chartAccounts/${f.id('bank')}`).update({ name: 'Renamed bank' });
    if (change === 'setup') await live.doc(`workspaces/${f.workspaceId}`).update({ setupCompletedAt: '2026-01-01T00:00:00.000Z' });
    const step = draft.steps[0];
    const result = await f.change({ kind: 'accept', revision: draft.revision, stepIds: [step.id], confirmHighRisk: step.id }, f.confirmed);
    assert.equal(result.outcome, 'review-changed');
    assert.equal(await f.count('transactions'), 0);
  });
  test('negative equity is disclosed as a debit and rejection does not post', async t => {
    const f = await setup(t);
    const draft = await f.add('workspace.openingbalances', { date: '2026-01-01', balances: [{ accountId: f.id('loan'), amountCents: 500 }] });
    assert.match(draft.steps[0].preview.lines.join(' '), /opening equity -500 \(positive credit, negative debit\)/);
    await f.change({ kind: 'reject', revision: draft.revision, stepIds: [draft.steps[0].id] });
    assert.equal(await f.count('transactions'), 0);
  });

});
