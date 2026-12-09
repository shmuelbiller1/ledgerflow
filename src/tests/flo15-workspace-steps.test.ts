/** FLO-15: three ordinary workspace changes enter individually, not the security-sensitive workspace area. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { sandboxFixture } from './helpers/floSandbox';
import { stepCommand, stepCommandNames } from '../server/commands/sandboxStepCommands';
import { assistantToolsFor, draftableCommands } from '../server/services/assistantCatalog';
import { Firestore } from '../server/db/firestore';
import type { UserRequest } from '../server/auth/requestUser';
import { openSandbox, reviewSandbox } from '../server/commands/sandboxReview';

const admitted = ['workspace.budgetcontrol', 'workspace.dimensionaxes', 'workspace.dimensionnode', 'workspace.dimensionnodes', 'workspace.importmap', 'workspace.modules', 'workspace.restoremaps', 'workspace.settings', 'workspace.setupcomplete'];
test('only the individually reviewed workspace commands enter the sandbox', () => {
  assert.deepEqual(stepCommandNames().filter(name => name.startsWith('workspace.')), admitted);
  for (const name of ['workspace.addmember', 'workspace.updaterole', 'workspace.restorebackup', 'workspace.openingbalances']) {
    assert.throws(() => stepCommand(name), { code: 'SANDBOX_COMMAND_UNAVAILABLE' }, name);
  }
  const workspace = { uid: 'o', members: ['o', 'b', 'v'], roles: { b: 'bookkeeper', v: 'viewer' } };
  const offered = (uid: string) => draftableCommands(workspace, { uid }).map(command => command.name);
  assert.ok(offered('b').includes('workspace.importmap'));
  assert.ok(!offered('b').includes('workspace.modules'));
  assert.equal(offered('v').length, 0);
  const ownerCommands = draftableCommands(workspace, { uid: 'o' });
  assert.ok(assistantToolsFor(ownerCommands, 'Turn off the inventory module')[0].functionDeclarations.some(tool => tool.name === 'propose_workspace_modules'));
});

const url = process.env.LF_TEST_DATABASE_URL;
describe('workspace steps use a real sandbox transaction', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  test('another workspace, viewer and bookkeeper cannot draft owner-only workspace changes', async t => {
    const a = await sandboxFixture(live, t, { prefix: 'flo15-owner' });
    const b = await sandboxFixture(live, t, { prefix: 'flo15-other' });
    const viewer = a.id('viewer');
    const bookkeeper = a.id('bookkeeper');
    await live.doc(`workspaces/${a.workspaceId}`).update({ members: [a.owner.uid, viewer, bookkeeper], roles: { [viewer]: 'viewer', [bookkeeper]: 'bookkeeper' } });
    const intent = { kind: 'add' as const, command: 'workspace.modules', input: { modules: { inventory: false } } };
    await assert.rejects(reviewSandbox({ user: b.owner } as UserRequest, { workspaceId: a.workspaceId, sandboxId: a.sandboxId }, intent, live));
    for (const uid of [viewer, bookkeeper]) {
      await assert.rejects(reviewSandbox({ user: { uid } } as UserRequest, { workspaceId: a.workspaceId, sandboxId: a.sandboxId }, intent, live));
    }
    const bookkeeperRequest = { user: { uid: bookkeeper } } as UserRequest;
    const own = await openSandbox(bookkeeperRequest, a.workspaceId, live);
    await assert.rejects(reviewSandbox(bookkeeperRequest, { workspaceId: a.workspaceId, sandboxId: own.id }, intent, live), { code: 'ROLE_REQUIRED' });
    assert.equal((await a.change({ kind: 'review' })).steps.length, 0);
    assert.equal((await a.data(`workspaces/${a.workspaceId}`))?.modules, undefined);
  });

  test('a person who can write both books still cannot propose a cross-book journal', async t => {
    const a = await sandboxFixture(live, t, { prefix: 'flo15-cross-book-a' });
    const b = await sandboxFixture(live, t, { prefix: 'flo15-cross-book-b' });
    await live.doc(`workspaces/${b.workspaceId}`).update({ members: [b.owner.uid, a.owner.uid], roles: { [a.owner.uid]: 'accountant' } });
    await assert.rejects(a.add('journal.intercompany', { sourceWorkspaceId: a.workspaceId, targetWorkspaceId: b.workspaceId, amountCents: 100 }), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
    assert.equal((await a.change({ kind: 'review' })).steps.length, 0);
    assert.equal(await a.count('transactions'), 0);
    assert.equal(await b.count('transactions'), 0);
    assert.ok(!draftableCommands({ uid: a.owner.uid, members: [a.owner.uid] }, a.owner).some(command => command.name === 'journal.intercompany'));
  });

  test('independent-transaction contact and template commands are not offered until they can draft safely', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-nested-tx', tables: ['documents', 'customers'] });
    const calls = [
      ['contact.delete', { side: 'customer', id: f.id('customer') }],
      ['contact.merge', { side: 'customer', keepId: f.id('keep'), mergeId: f.id('duplicate') }],
      ['journaltemplate.remove', { templateId: f.id('template') }],
      ['journaltemplate.save', { name: 'Rent', lines: [
        { accountId: f.id('bank'), debitCents: 100, creditCents: 0 },
        { accountId: f.id('rent'), debitCents: 0, creditCents: 100 },
      ] }],
    ] as const;
    for (const [command, input] of calls) await assert.rejects(f.add(command, input), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
    assert.equal((await f.change({ kind: 'review' })).steps.length, 0);
    assert.equal(await f.count('documents'), 0);
    assert.equal(await f.count('customers'), 0);
  });

  test('module visibility is drafted, never live until acceptance, then audited', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-modules', workspace: { modules: { inventory: true, budgets: true } } });
    const draft = await f.add('workspace.modules', { modules: { inventory: false, budgets: false } });
    const draftWorkspace = await f.data(`workspaces/${f.workspaceId}`, f.draft);
    assert.equal((draftWorkspace?.modules as Record<string, boolean>).inventory, false);
    assert.match(draft.steps[0].preview.title, /Stock off/);
    assert.match(draft.steps[0].preview.title, /Budgets off/);
    assert.equal(((await f.data(`workspaces/${f.workspaceId}`))?.modules as Record<string, boolean>).inventory, true);
    const done = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(done.outcome, 'accepted');
    assert.equal(done.steps[0].inverse, null, 'undoing a full old module snapshot could erase later changes');
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.modules, { inventory: false, budgets: false });
    const result = await live.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id=$1 and data->>'action'='MODULES_SET'`, [f.workspaceId]);
    assert.equal(result.rows[0].n, 1);
  });

  test('a revoked writer cannot accept the previously drafted module change', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-revoke', workspace: { modules: { inventory: true } } });
    const draft = await f.add('workspace.modules', { modules: { inventory: false } });
    await live.doc(`workspaces/${f.workspaceId}`).update({ uid: f.id('replacement-owner'), members: [f.id('replacement-owner'), f.owner.uid], roles: { [f.owner.uid]: 'viewer' } });
    await assert.rejects(f.change({ kind: 'accept', revision: draft.revision }));
    assert.equal(((await f.data(`workspaces/${f.workspaceId}`))?.modules as Record<string, boolean>).inventory, true);
  });

  test('a CSV mapping stays in the draft, then preserves its fields on accept', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-map' });
    const input = { signature: 'csv_5_1234abcd', columns: { date: 'Posted', debit: 'Debit', credit: 'Credit' }, skipRows: 1 };
    const draft = await f.add('workspace.importmap', input);
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.importColumnMaps, undefined);
    assert.deepEqual(draft.steps[0].preview.lines, ['Add saved layout csv_5_1234abcd', 'Skip 1 header rows', 'credit: Credit', 'date: Posted', 'debit: Debit']);
    const draftMaps = (await f.data(`workspaces/${f.workspaceId}`, f.draft))?.importColumnMaps as Record<string, { columns: unknown; skipRows: number }>;
    assert.deepEqual(draftMaps[input.signature].columns, input.columns);
    const done = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(done.outcome, 'accepted');
    const maps = (await f.data(`workspaces/${f.workspaceId}`))?.importColumnMaps as Record<string, { columns: unknown; skipRows: number }>;
    assert.deepEqual([maps[input.signature].columns, maps[input.signature].skipRows], [input.columns, 1]);
  });

  test('replacement and cap eviction disclose the prior layouts and match the accepted result', async t => {
    const maps = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [
      `csv_5_${i.toString(16).padStart(8, '0')}`,
      { columns: { date: `Date ${i}` }, skipRows: 0, savedAt: `2020-01-${String(1 + Math.floor(i / 2)).padStart(2, '0')}T00:00:00.000Z` },
    ]));
    const f = await sandboxFixture(live, t, { prefix: 'flo15-map-cap', workspace: { importColumnMaps: maps } });
    const signature = 'csv_5_ffffffff';
    const draft = await f.add('workspace.importmap', { signature, columns: { date: 'Posted' }, skipRows: 1 });
    const draftMaps = (await f.data(`workspaces/${f.workspaceId}`, f.draft))?.importColumnMaps as object;
    const removed = Object.keys(maps).filter(key => !Object.hasOwn(draftMaps, key));
    assert.equal(removed.length, 1);
    assert.ok(draft.steps[0].preview.lines.some(line => line.startsWith(`Remove saved layout ${removed[0]}:`)));
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'accepted');
    const committed = (await f.data(`workspaces/${f.workspaceId}`))?.importColumnMaps as Record<string, unknown>;
    assert.equal(Object.hasOwn(committed, removed[0]), false);
    assert.equal(Object.hasOwn(committed, signature), true);
  });

  test('a replacement preview names and describes the former mapping', async t => {
    const signature = 'csv_5_1234abcd';
    const f = await sandboxFixture(live, t, { prefix: 'flo15-map-replace', workspace: { importColumnMaps: {
      [signature]: { columns: { date: 'Old date' }, skipRows: 2, savedAt: '2020-01-01T00:00:00.000Z' },
    } } });
    const draft = await f.add('workspace.importmap', { signature, columns: { date: 'New date' }, skipRows: 0 });
    assert.deepEqual(draft.steps[0].preview.lines, [`Replace saved layout ${signature}: skip 2 rows; date: Old date`, 'Skip 0 header rows', 'date: New date']);
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'accepted');
    const maps = (await f.data(`workspaces/${f.workspaceId}`))?.importColumnMaps as Record<string, { columns: unknown }>;
    assert.deepEqual(maps[signature].columns, { date: 'New date' });
  });

  test('safe settings show old and new values, merge notes and remain draft-only until accepted', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-safe-settings', workspace: { name: 'Old name', paymentTermDays: 30, reportNotes: { pl: 'Old note', balance: 'Keep this' }, invoiceApproval: { enabled: true } } });
    const input = { name: 'New name', paymentTermDays: 45, reportNotes: { pl: 'New note' } };
    const draft = await f.add('workspace.settings', input);
    assert.deepEqual(draft.steps[0].preview.lines, ['Workspace name: Old name → New name', 'Default payment term: 30 → 45 days (future defaults)', 'Report note pl: Old note → New note']);
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.name, 'Old name');
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'accepted');
    const committed = await f.data(`workspaces/${f.workspaceId}`);
    assert.equal(committed?.name, 'New name');
    assert.equal(committed?.paymentTermDays, 45);
    assert.deepEqual(committed?.reportNotes, { pl: 'New note', balance: 'Keep this' });
    assert.deepEqual(committed?.invoiceApproval, { enabled: true });
  });

  test('complete money-display replacement is previewed, staged, accepted and audited without changing currency or amounts', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-money-display', workspace: { currency: 'JPY', moneyDisplay: { locale: 'en-US' } } });
    const next = { locale: 'he-IL', negativeStyle: 'accounting' };
    const draft = await f.add('workspace.settings', { moneyDisplay: next });
    assert.deepEqual(draft.steps[0].preview.lines, ['Replace money display: before {"locale":"en-US","negativeStyle":"minus"}; after {"locale":"he-IL","negativeStyle":"accounting"}. This changes display, not stored amounts or currency.']);
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.moneyDisplay, { locale: 'en-US' });
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`, f.draft))?.moneyDisplay, next);
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'accepted');
    const ws = await f.data(`workspaces/${f.workspaceId}`);
    assert.deepEqual(ws?.moneyDisplay, next);
    assert.equal(ws?.currency, 'JPY');
    assert.equal(await f.count('transactions'), 0);
    const audits = await live.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id=$1 and data->>'action'='WORKSPACE_SETTINGS_CHANGED'`, [f.workspaceId]);
    assert.equal(audits.rows[0].n, 1);
  });

  test('money display rejects malformed or incomplete replacements and unsupported stored data without erasing anything', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-money-refuse', workspace: { moneyDisplay: null } });
    const display = { locale: 'en-GB', negativeStyle: 'minus' };
    for (const moneyDisplay of [display, { locale: 'en-US' }, { ...display, extra: true }, { ...display, locale: 'bad_locale' }, { ...display, locale: '' }, { ...display, negativeStyle: 'invented' }]) {
      await assert.rejects(f.add('workspace.settings', { moneyDisplay }), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
    }
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.moneyDisplay, null);
    assert.equal((await f.change({ kind: 'review' })).steps.length, 0);
  });

  test('money display changing after review cannot be overwritten without re-review', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-money-stale', workspace: { moneyDisplay: { locale: 'en-US' } } });
    const draft = await f.add('workspace.settings', { moneyDisplay: { locale: 'he-IL', negativeStyle: 'accounting' } });
    await live.doc(`workspaces/${f.workspaceId}`).update({ moneyDisplay: { locale: 'ja-JP', negativeStyle: 'minus' } });
    const result = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(result.outcome, 'review-changed');
    assert.ok(result.steps[0].preview.lines.some(line => line.includes('ja-JP')));
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.moneyDisplay, { locale: 'ja-JP', negativeStyle: 'minus' });
  });

  test('safe settings subset refuses security, accounting and deletion fields even when mixed with an allowed field', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-settings-guard' });
    for (const fields of [
      { currency: 'EUR' }, { businessType: 'retail' }, { timezone: 'UTC' }, { fiscalYearStartMonth: 2 }, { taxRounding: 'down' },
      { invoiceApproval: { enabled: false } }, { scheduledReports: [] }, { reminderSettings: {} },
      { aiAnswers: 'on' }, { defaultAccountMappings: {} }, { reportNotes: { pl: null } },
      { name: 'Disguise', invoiceApproval: { enabled: false } }, {},
    ]) await assert.rejects(f.add('workspace.settings', fields), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
    assert.equal((await f.change({ kind: 'review' })).steps.length, 0);
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.name, 'FLO-15 area');
  });

  test('changed settings require a fresh review and owners or accountants only', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-settings-stale' });
    const draft = await f.add('workspace.settings', { name: 'Proposed' });
    await live.doc(`workspaces/${f.workspaceId}`).update({ name: 'Changed elsewhere' });
    const changed = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(changed.outcome, 'review-changed');
    assert.ok(changed.steps[0].preview.lines.includes('Workspace name: Changed elsewhere → Proposed'));
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.name, 'Changed elsewhere');
    const bookkeeper = f.id('bookkeeper');
    await live.doc(`workspaces/${f.workspaceId}`).update({ members: [f.owner.uid, bookkeeper], roles: { [bookkeeper]: 'bookkeeper' } });
    const req = { user: { uid: bookkeeper } } as UserRequest;
    const own = await openSandbox(req, f.workspaceId, live);
    await assert.rejects(reviewSandbox(req, { workspaceId: f.workspaceId, sandboxId: own.id }, { kind: 'add', command: 'workspace.settings', input: { name: 'No' } }, live), { code: 'ROLE_REQUIRED' });
  });

  test('finishing zero-balance setup requires acceptance and changes no entries', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'flo15-setup' });
    const draft = await f.add('workspace.setupcomplete', {});
    assert.ok((await f.data(`workspaces/${f.workspaceId}`, f.draft))?.setupCompletedAt);
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.setupCompletedAt, undefined);
    assert.equal(await f.count('transactions'), 0);
    const done = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(done.outcome, 'accepted');
    assert.ok((await f.data(`workspaces/${f.workspaceId}`))?.setupCompletedAt);
    assert.equal(await f.count('transactions'), 0);
  });
});
