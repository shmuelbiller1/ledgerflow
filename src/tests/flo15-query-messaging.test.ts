import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { stepRisk } from '../server/commands/sandboxStepCommands';
import { sandboxFixture } from './helpers/floSandbox';

const url = process.env.LF_TEST_DATABASE_URL;
test('messages need individual high-risk confirmation', () => {
  assert.equal(stepRisk('query.ask'), 'high');
  assert.equal(stepRisk('query.reply'), 'high');
});
describe('reviewable entry questions and notifications on PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  test('asking shows the message and effect, sends nothing until individually confirmed, then notifies once', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-query-send', tables: ['clientQueries', 'notifications'] });
    const accountant = f.id('accountant');
    await live.doc(`workspaces/${f.workspaceId}`).update({ members: [f.owner.uid, accountant], roles: { [accountant]: 'accountant' } });
    await live.doc(`transactions/${f.id('entry')}`).create({ workspaceId: f.workspaceId, description: 'Office chairs', date: '2026-01-01', currency: 'USD', totalAmountCents: 1200, status: 'posted', lines: [{ accountId: f.id('bank'), amountCents: -1200 }, { accountId: f.id('rent'), amountCents: 1200 }] });
    const draft = await f.add('query.ask', { transactionId: f.id('entry'), question: 'Which receipt is this?' });
    const step = draft.steps[0];
    assert.ok(step.preview.lines.some(line => line.includes('Which receipt is this?')));
    assert.ok(step.preview.lines.some(line => line.includes('email')));
    assert.ok(step.preview.effects.some(effect => effect.kind === 'notification' && effect.action === 'query.asked'));
    assert.equal(await f.count('clientQueries'), 0);
    assert.equal(await f.count('notifications'), 0);
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'review');
    const choice = { kind: 'accept' as const, revision: draft.revision, stepIds: [step.id] };
    await assert.rejects(f.change(choice, f.confirmed), { code: 'SANDBOX_HIGH_RISK_CONFIRM' });
    await assert.rejects(f.change({ ...choice, confirmHighRisk: step.id }), { code: 'TWO_STEP_REQUIRED' });
    assert.equal(await f.count('notifications'), 0);
    const done = await f.change({ ...choice, confirmHighRisk: step.id }, f.confirmed);
    assert.equal(done.outcome, 'accepted');
    assert.equal(await f.count('clientQueries'), 1);
    assert.equal(await f.count('notifications'), 1);
    const notices = await live.collection('notifications').where('workspaceId', '==', f.workspaceId).get();
    assert.equal(notices.docs[0].data().uid, accountant);
    assert.match(String(notices.docs[0].data().message), /Which receipt is this/);
  });

  test('a rejected question sends nothing; another workspace cannot be addressed', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-query-reject', tables: ['clientQueries', 'notifications'] });
    const other = await sandboxFixture(live, t, { prefix: 'flo15-query-foreign', tables: ['clientQueries', 'notifications'] });
    const path = `transactions/${f.id('entry')}`;
    await live.doc(path).create({ workspaceId: f.workspaceId, description: 'Paper', date: '2026-01-01', currency: 'USD', status: 'posted', lines: [{ accountId: f.id('bank'), amountCents: -500 }, { accountId: f.id('rent'), amountCents: 500 }] });
    await assert.rejects(other.add('query.ask', { transactionId: f.id('entry'), question: 'Whose paper?' }));
    const draft = await f.add('query.ask', { transactionId: f.id('entry'), question: 'Whose paper?' });
    assert.ok(draft.steps[0].preview.lines.some(line => line.includes('Paper') && line.includes('USD')));
    await f.change({ kind: 'reject', revision: draft.revision, stepIds: [draft.steps[0].id] });
    assert.equal(await f.count('clientQueries'), 0);
    assert.equal(await f.count('notifications'), 0);
  });

  test('reply shows the question and masked message, with no delivery if the question changed or closes', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-query-reply', tables: ['clientQueries', 'notifications'] });
    const id = f.id('q');
    await live.doc(`clientQueries/${id}`).create({ workspaceId: f.workspaceId, transactionId: f.id('entry'), askedBy: f.id('other'), status: 'open', entry: { description: 'Travel' }, messages: [{ uid: f.id('other'), text: 'What was this?' }] });
    const draft = await f.add('query.reply', { queryId: id, text: 'Train ticket for the meeting' });
    const step = draft.steps[0];
    assert.ok(step.preview.lines.some(line => line.includes('What was this?')));
    assert.ok(step.preview.lines.some(line => line.includes('Train ticket for the meeting')));
    assert.equal(await f.count('notifications'), 0);
    await live.doc(`clientQueries/${id}`).update({ status: 'closed' });
    const result = await f.change({ kind: 'accept', revision: draft.revision, stepIds: [step.id], confirmHighRisk: step.id }, f.confirmed);
    assert.equal(result.outcome, 'review-changed');
    assert.equal(await f.count('notifications'), 0);
    assert.equal(((await f.data(`clientQueries/${id}`))?.messages as unknown[]).length, 1);
  });

  test('a reply is stored and notifies eligible members only after confirmation', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-query-respond', tables: ['clientQueries', 'notifications'] });
    const bookkeeper = f.id('bookkeeper');
    await live.doc(`workspaces/${f.workspaceId}`).update({ members: [f.owner.uid, bookkeeper], roles: { [bookkeeper]: 'bookkeeper' } });
    const id = f.id('q');
    await live.doc(`clientQueries/${id}`).create({ workspaceId: f.workspaceId, transactionId: f.id('entry'), askedBy: bookkeeper, status: 'open', entry: { description: 'Travel' }, messages: [{ uid: bookkeeper, text: 'What was this?' }] });
    const draft = await f.add('query.reply', { queryId: id, text: 'Train ticket' });
    const step = draft.steps[0];
    assert.equal(await f.count('notifications'), 0);
    const done = await f.change({ kind: 'accept', revision: draft.revision, stepIds: [step.id], confirmHighRisk: step.id }, f.confirmed);
    assert.equal(done.outcome, 'accepted');
    assert.equal((await f.data(`clientQueries/${id}`))?.status, 'answered');
    assert.equal(await f.count('notifications'), 1);
    const notices = await live.collection('notifications').where('workspaceId', '==', f.workspaceId).get();
    assert.equal(notices.docs[0].data().uid, bookkeeper);
  });
});
