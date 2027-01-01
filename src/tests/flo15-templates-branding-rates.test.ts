import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { sandboxFixture } from './helpers/floSandbox';
import { draftableCommands, assistantToolsFor } from '../server/services/assistantCatalog';
import { stepCommand } from '../server/commands/sandboxStepCommands';
import { openSandbox, reviewSandbox } from '../server/commands/sandboxReview';
import type { UserRequest } from '../server/auth/requestUser';

const names = ['journaltemplate.save', 'journaltemplate.remove', 'time.rates', 'workspace.branding', 'workspace.brandingprofiles'];
test('Flo offers the reviewed templates, rates and branding subsets', () => {
  for (const name of names) assert.equal(stepCommand(name).name, name);
  const commands = draftableCommands({ uid: 'o', members: ['o'] }, { uid: 'o' });
  assert.ok(assistantToolsFor(commands, 'Change my branding')[0].functionDeclarations.some(x => x.name === 'propose_workspace_branding'));
});
const url = process.env.LF_TEST_DATABASE_URL;
describe('template, rates and branding sandbox with PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  test('create, replace and remove journal templates without posting; disclose all lines', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-template', tables: ['documents'] });
    const input = { name: 'Rent', description: 'Monthly', adjusting: true, lines: [
      { accountId: f.id('rent'), debitCents: 10000, creditCents: 0 },
      { accountId: f.id('bank'), debitCents: 0, creditCents: 10000 },
    ] };
    const first = await f.add('journaltemplate.save', input);
    assert.equal(await f.count('documents'), 0);
    assert.ok(first.steps[0].preview.lines.some(line => line.includes(f.id('rent')) && line.includes('10000')));
    assert.equal((await f.change({ kind: 'accept', revision: first.revision })).outcome, 'accepted');
    const list = await live.collection('documents').where('workspaceId', '==', f.workspaceId).where('kind', '==', 'journalTemplate').get();
    assert.equal(list.size, 1);
    const id = list.docs[0].id;
    const other = await openSandbox({ user: f.owner } as UserRequest, f.workspaceId, live);
    const scope = { workspaceId: f.workspaceId, sandboxId: other.id };
    const next = await reviewSandbox({ user: f.owner } as UserRequest, scope, { kind: 'add', command: 'journaltemplate.save', input: { ...input, description: 'New', lines: input.lines.map(x => ({ ...x, debitCents: x.debitCents * 2, creditCents: x.creditCents * 2 })) } }, live);
    assert.ok(next.steps[0].preview.lines.some(line => line.includes('Monthly') && line.includes('10000')));
    assert.ok(next.steps[0].preview.lines.some(line => line.includes('New') && line.includes('20000')));
    assert.equal((await f.data(`documents/${id}`))?.description, 'Monthly');
    const accepted = await reviewSandbox({ user: f.owner } as UserRequest, scope, { kind: 'accept', revision: next.revision }, live);
    assert.equal(accepted.outcome, 'accepted');
    assert.equal((await f.data(`documents/${id}`))?.description, 'New');
    const third = await openSandbox({ user: f.owner } as UserRequest, f.workspaceId, live);
    const scope3 = { workspaceId: f.workspaceId, sandboxId: third.id };
    const remove = await reviewSandbox({ user: f.owner } as UserRequest, scope3, { kind: 'add', command: 'journaltemplate.remove', input: { templateId: id } }, live);
    assert.ok(remove.steps[0].preview.lines.some(line => line.includes('New') && line.includes('20000')));
    assert.ok(await f.data(`documents/${id}`));
    assert.equal((await reviewSandbox({ user: f.owner } as UserRequest, scope3, { kind: 'accept', revision: remove.revision }, live)).outcome, 'accepted');
    assert.equal(await f.data(`documents/${id}`), undefined);
    assert.equal(await f.count('transactions'), 0);
  });

  test('two saves of the same template in one sandbox can be accepted together', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-template-double', tables: ['documents'] });
    const lines = [
      { accountId: f.id('rent'), debitCents: 10000, creditCents: 0 },
      { accountId: f.id('bank'), debitCents: 0, creditCents: 10000 },
    ];
    await f.add('journaltemplate.save', { name: 'Rent', description: 'First', lines });
    const draft = await f.add('journaltemplate.save', { name: 'Rent', description: 'Second', lines });
    assert.match(draft.steps[1].preview.lines.join(' '), /First/);
    await new Promise(resolve => setTimeout(resolve, 25));
    const accepted = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(accepted.outcome, 'accepted');
    assert.equal(accepted.accepted.length, 2);
    const saved = await live.collection('documents').where('workspaceId', '==', f.workspaceId).where('kind', '==', 'journalTemplate').get();
    assert.equal(saved.size, 1);
    assert.equal(saved.docs[0].data().description, 'Second');
    assert.equal(await f.count('transactions'), 0);
  });

  test('a timestamp-only live change to a template still requires re-review', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-template-time', tables: ['documents'] });
    const id = f.id('template');
    await live.doc(`documents/${id}`).create({ id, workspaceId: f.workspaceId, kind: 'journalTemplate', name: 'Rent', description: 'Old', lines: [], adjusting: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
    const draft = await f.add('journaltemplate.remove', { templateId: id });
    await live.doc(`documents/${id}`).update({ updatedAt: '2026-02-01T00:00:00.000Z' });
    const result = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(result.outcome, 'review-changed');
    assert.ok(await f.data(`documents/${id}`));
  });

  test('two staged replacements still detect a live timestamp-only change', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-template-two-stale', tables: ['documents'] });
    const id = f.id('template');
    await live.doc(`documents/${id}`).create({ id, workspaceId: f.workspaceId, kind: 'journalTemplate', name: 'Rent', description: 'Old', lines: [], adjusting: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
    const lines = [
      { accountId: f.id('rent'), debitCents: 10000, creditCents: 0 },
      { accountId: f.id('bank'), debitCents: 0, creditCents: 10000 },
    ];
    await f.add('journaltemplate.save', { name: 'Rent', description: 'First', lines });
    const draft = await f.add('journaltemplate.save', { name: 'Rent', description: 'Second', lines });
    await live.doc(`documents/${id}`).update({ updatedAt: '2026-02-01T00:00:00.000Z' });
    const result = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(result.outcome, 'review-changed');
    assert.equal((await f.data(`documents/${id}`))?.description, 'Old');
  });

  test('a save followed by a removal in one sandbox is replayable', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-template-remove-staged', tables: ['documents'] });
    const lines = [
      { accountId: f.id('rent'), debitCents: 10000, creditCents: 0 },
      { accountId: f.id('bank'), debitCents: 0, creditCents: 10000 },
    ];
    await f.add('journaltemplate.save', { name: 'Rent', description: 'Draft', lines });
    const staged = await f.draft.collection('documents').where('workspaceId', '==', f.workspaceId).where('kind', '==', 'journalTemplate').get();
    assert.equal(staged.size, 1);
    const draft = await f.add('journaltemplate.remove', { templateId: staged.docs[0].id });
    await new Promise(resolve => setTimeout(resolve, 25));
    const result = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(result.outcome, 'accepted');
    assert.equal(result.accepted.length, 2);
    assert.equal(await f.count('documents'), 0);
  });

  test('template replay detects a changed live template and refuses another workspace', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-template-stale', tables: ['documents'] });
    const other = await sandboxFixture(live, t, { prefix: 'flo15-template-other', tables: ['documents'] });
    const id = f.id('template');
    await live.doc(`documents/${id}`).create({ id, workspaceId: f.workspaceId, kind: 'journalTemplate', name: 'Rent', description: 'Old', lines: [], adjusting: false });
    await assert.rejects(other.add('journaltemplate.remove', { templateId: id }));
    const draft = await f.add('journaltemplate.remove', { templateId: id });
    await live.doc(`documents/${id}`).update({ description: 'Changed elsewhere' });
    const result = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(result.outcome, 'review-changed');
    assert.ok(result.steps[0].preview.lines.some(line => line.includes('Changed elsewhere')));
    assert.ok(await f.data(`documents/${id}`));
  });

  test('rates preview exact replacement, remain draft-only, and require rereview on changes', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-rates', tables: ['documents'], workspace: { currency: 'JPY' } });
    const path = `documents/${f.workspaceId}_timeRates`;
    await live.doc(path).create({ workspaceId: f.workspaceId, kind: 'timeRates', rates: { projects: { old: 100 } } });
    const next = { projects: { new: 250 }, customers: { acme: 400 } };
    const draft = await f.add('time.rates', { rates: next });
    assert.match(draft.steps[0].preview.lines.join(' '), /JPY minor units/);
    assert.match(draft.steps[0].preview.lines.join(' '), /"old":100/);
    assert.match(draft.steps[0].preview.lines.join(' '), /"acme":400/);
    assert.deepEqual((await f.data(path))?.rates, { projects: { old: 100 } });
    assert.deepEqual((await f.data(path, f.draft))?.rates, next);
    await live.doc(path).update({ rates: { projects: { old: 150 } } });
    const changed = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(changed.outcome, 'review-changed');
    assert.ok(changed.steps[0].preview.lines.some(line => line.includes('150')));
    assert.deepEqual((await f.data(path))?.rates, { projects: { old: 150 } });
  });

  test('rates accept the exact reviewed replacement and cannot undo a stale snapshot', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-rates-accept', tables: ['documents'] });
    const path = `documents/${f.workspaceId}_timeRates`;
    await live.doc(path).create({ workspaceId: f.workspaceId, kind: 'timeRates', rates: { customers: { old: 100 }, weekMinutes: { person1: 2_400 } } });
    const rates = { projects: { project1: 9000 }, people: { person1: 7500 } };
    const draft = await f.add('time.rates', { rates });
    assert.doesNotMatch(draft.steps[0].preview.lines.join(' '), /2400/, 'hours a week are not an amount of money');
    const done = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(done.outcome, 'accepted');
    assert.equal(done.steps[0].inverse, null);
    assert.deepEqual((await f.data(path))?.rates, { ...rates, weekMinutes: { person1: 2_400 } }, 'the hours a week stay');
    assert.equal((await live.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id=$1 and data->>'action'='TIME_RATES_SET'`, [f.workspaceId])).rows[0].n, 1);
  });

  test('changes to branding after review require a fresh review', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-brand-stale', workspace: { branding: { footer: 'Old' } } });
    const draft = await f.add('workspace.branding', { branding: { footer: 'New' } });
    await live.doc(`workspaces/${f.workspaceId}`).update({ branding: { footer: 'Changed elsewhere' } });
    const changed = await f.change({ kind: 'accept', revision: draft.revision, stepIds: [draft.steps[0].id], confirmHighRisk: draft.steps[0].id }, f.confirmed);
    assert.equal(changed.outcome, 'review-changed');
    assert.ok(changed.steps[0].preview.lines.some(line => line.includes('Changed elsewhere')));
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.branding, { footer: 'Changed elsewhere' });
  });

  test('unrecognized saved template fields cannot be silently removed', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-template-unknown', tables: ['documents'] });
    const id = f.id('template');
    await live.doc(`documents/${id}`).create({ id, workspaceId: f.workspaceId, kind: 'journalTemplate', name: 'Rent', lines: [], legacy: 'keep' });
    await assert.rejects(f.add('journaltemplate.remove', { templateId: id }), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
    assert.equal((await f.data(`documents/${id}`))?.legacy, 'keep');
  });

  test('branding and one-label profiles are staged, disclose replacement, and preserve other labels', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-brand', workspace: { branding: { color: '#112233', footer: 'Old' }, brandingProfiles: { labels: { 'property:north': { footer: 'Old north' }, 'property:south': { footer: 'Keep south' } } } } });
    const draft = await f.add('workspace.branding', { branding: { color: '#abcdef', footer: 'New' } });
    assert.ok(draft.steps[0].preview.lines.some(line => line.includes('Old') && line.includes('New') && line.includes('#ABCDEF')));
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.branding, { color: '#112233', footer: 'Old' });
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision, stepIds: [draft.steps[0].id], confirmHighRisk: draft.steps[0].id }, f.confirmed)).outcome, 'accepted');
    const s = await openSandbox({ user: f.owner } as UserRequest, f.workspaceId, live);
    const scope = { workspaceId: f.workspaceId, sandboxId: s.id };
    const next = await reviewSandbox({ user: f.owner } as UserRequest, scope, { kind: 'add', command: 'workspace.brandingprofiles', input: { label: 'property:north', branding: { footer: 'New north' } } }, live);
    assert.ok(next.steps[0].preview.lines.some(line => line.includes('Old north') && line.includes('New north')));
    assert.equal((await reviewSandbox({ user: f.confirmed } as UserRequest, scope, { kind: 'accept', revision: next.revision, stepIds: [next.steps[0].id], confirmHighRisk: next.steps[0].id }, live)).outcome, 'accepted');
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.brandingProfiles, { labels: { 'property:north': { footer: 'New north' }, 'property:south': { footer: 'Keep south' } } });
  });

  test('a company name stays as a person wrote it, and Flo can still change the rest', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-brand-name', workspace: { branding: { footer: 'Old', companyName: 'Copper Kite Ltd' }, brandingProfiles: { labels: { 'brand:north': { companyName: 'North Kite' } } } } });
    const first = await f.add('workspace.branding', { branding: { footer: 'New' } });
    assert.equal((await f.change({ kind: 'accept', revision: first.revision, stepIds: [first.steps[0].id], confirmHighRisk: first.steps[0].id }, f.confirmed)).outcome, 'accepted');
    const draft = await f.add('workspace.brandingprofiles', { label: 'brand:north', branding: { footer: 'North' } });
    const profileStep = draft.steps.at(-1)!;
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision, stepIds: [profileStep.id], confirmHighRisk: profileStep.id }, f.confirmed)).outcome, 'accepted');
    const saved = await f.data(`workspaces/${f.workspaceId}`);
    assert.deepEqual(saved?.branding, { footer: 'New', companyName: 'Copper Kite Ltd' });
    assert.deepEqual(saved?.brandingProfiles, { labels: { 'brand:north': { footer: 'North', companyName: 'North Kite' } } });
  });

  test('payment details stay as the owner wrote them, and Flo is not shown them', async t => {
    const howToPay = { text: 'Kite Bank 12-345' };
    const f = await sandboxFixture(live, t, { prefix: 'flo15-brand-pay', workspace: { branding: { footer: 'Old', howToPay } } });
    const draft = await f.add('workspace.branding', { branding: { footer: 'New' } });
    assert.match(JSON.stringify(draft), /payment details on invoices stay/);
    assert.doesNotMatch(JSON.stringify(draft), /Kite Bank/);
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision, stepIds: [draft.steps[0].id], confirmHighRisk: draft.steps[0].id }, f.confirmed)).outcome, 'accepted');
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.branding, { footer: 'New', howToPay });
  });
  test('unknown branding, images, unsupported rates and unauthorized users are refused', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-brand-guard', tables: ['documents'], workspace: { branding: { logoDataUrl: 'data:image/png;base64,AAAA' } } });
    await assert.rejects(f.add('workspace.branding', { branding: { footer: 'No' } }), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
    await assert.rejects(f.add('workspace.brandingprofiles', { profiles: { labels: {} }, branding: {} }), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
    await assert.rejects(f.add('time.rates', { rates: { projects: { p: 3 }, unknown: {} } }), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
    await assert.rejects(f.add('time.rates', { rates: { people: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [String(i), 2])) } }), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
    const b = f.id('bookkeeper');
    await live.doc(`workspaces/${f.workspaceId}`).update({ members: [f.owner.uid, b], roles: { [b]: 'bookkeeper' } });
    const req = { user: { uid: b } } as UserRequest;
    const sb = await openSandbox(req, f.workspaceId, live);
    for (const [command, input] of [['time.rates', { rates: {} }], ['workspace.branding', { branding: {} }], ['workspace.brandingprofiles', { label: 'property:north', branding: {} }]] as const) {
      await assert.rejects(reviewSandbox(req, { workspaceId: f.workspaceId, sandboxId: sb.id }, { kind: 'add', command, input }, live), { code: 'ROLE_REQUIRED' });
    }
  });
});
