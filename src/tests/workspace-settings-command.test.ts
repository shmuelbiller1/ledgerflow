/**
 * `workspace.settings` — the settings row, written as one command instead of sixteen `updateDoc` calls.
 *
 * The panels each wrote the `workspaces` document straight from the browser. These tests hold the command to what
 * that could not promise: only an owner or accountant may change a setting, a field outside the allowlist cannot be
 * written at all (the currency — which rewrites how every stored amount reads — is deliberately outside it), a
 * report note is merged by key and an emptied note is removed rather than stored empty, and a change leaves an
 * audit line.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { executeCommand } from '../server/utils/commandExecutor';
import { workspaceSettingsCommand, workspaceSettingsInput } from '../server/commands/workspaceSettingsPanel';
import { captureResponse, fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

const run = (input: unknown, db: MemoryDb, user = owner) =>
  executeCommand(fakeRequest(user, { workspaceId, input }), captureResponse().response,
    { definition: workspaceSettingsCommand, workspaceId, input }, runnerDependencies(db));

test('payment terms save as a canonical list; invalid or scalar values are refused', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { paymentTermDays: [7, 90] });
  const parsed = workspaceSettingsInput.parse({ paymentTermDays: [90, 10] });
  assert.deepEqual(parsed.paymentTermDays, [10, 90]);
  const outcome = await run(parsed, db);
  assert.equal(outcome.ok, true);
  assert.deepEqual(db.read(`workspaces/${workspaceId}`)?.paymentTermDays, [10, 90]);
  assert.equal(workspaceSettingsInput.safeParse({ paymentTermDays: 30 }).success, false);
  assert.equal(workspaceSettingsInput.safeParse({ paymentTermDays: [0, 366] }).success, false);
  assert.deepEqual(workspaceSettingsInput.parse({ paymentTermDays: [60, 15, 60] }).paymentTermDays, [15, 60]);
});

test('assistant world boundary accepts only a world node from this workspace and can be cleared', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { dimensions: [{ id: 'world', name: 'World', isWorld: true }] });
  db.seed('dimensionNodes/world-node-a', { id: 'world-a', dimensionId: 'world', workspaceId });
  db.seed('dimensionNodes/world-node-other', { id: 'foreign-world', dimensionId: 'world', workspaceId: 'other' });
  const saved = await run({ assistantWorldScope: 'world-a' }, db);
  assert.equal(saved.ok, true, !saved.ok ? saved.message : '');
  assert.equal(db.read(`workspaces/${workspaceId}`)?.assistantWorldScope, 'world-a');
  const foreign = await run({ assistantWorldScope: 'foreign-world' }, db);
  assert.equal(foreign.ok, false);
  const cleared = await run({ assistantWorldScope: null }, db);
  assert.equal(cleared.ok, true, !cleared.ok ? cleared.message : '');
  assert.equal(db.read(`workspaces/${workspaceId}`)?.assistantWorldScope, null);
});

test('a changed setting is written, and the workspace says when', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { timezone: 'UTC', fiscalYearStartMonth: 1 });
  const input = workspaceSettingsInput.parse({ timezone: 'America/New_York', fiscalYearStartMonth: 4 });
  const outcome = await run(input, db);
  assert.equal(outcome.ok, true);
  assert.equal(db.read(`workspaces/${workspaceId}`)?.timezone, 'America/New_York');
  assert.equal(db.read(`workspaces/${workspaceId}`)?.fiscalYearStartMonth, 4);
  assert.equal(typeof db.read(`workspaces/${workspaceId}`)?.updatedAt, 'string');
  assert.deepEqual((outcome as unknown as { data: { changed: string[] } }).data.changed.sort(), ['fiscalYearStartMonth', 'timezone']);
});

test('invoice settings save through workspace.settings and read back; nested fields merge and bad shapes are refused', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { invoicePrefix: 'OLD-', defaultNotes: 'Old notes', invoiceSettings: { invoicePrefix: 'OLD-', defaultNotes: 'Old notes' } });
  const saved = await run(workspaceSettingsInput.parse({
    defaultNotes: 'Thank you for your business.',
    invoiceSettings: { defaultNotes: 'Thank you for your business.' },
  }), db);
  assert.equal(saved.ok, true, !saved.ok ? saved.message : '');
  const stored = db.read(`workspaces/${workspaceId}`);
  assert.equal(stored?.invoicePrefix, 'OLD-', 'the prefix is numbering.update\'s to change');
  assert.equal(stored?.defaultNotes, 'Thank you for your business.');
  assert.deepEqual(stored?.invoiceSettings, { invoicePrefix: 'OLD-', defaultNotes: 'Thank you for your business.' });

  const merged = await run(workspaceSettingsInput.parse({ invoiceSettings: { defaultNotes: 'Pay on receipt.' } }), db);
  assert.equal(merged.ok, true, !merged.ok ? merged.message : '');
  assert.deepEqual(db.read(`workspaces/${workspaceId}`)?.invoiceSettings, { invoicePrefix: 'OLD-', defaultNotes: 'Pay on receipt.' });
  assert.equal(db.read(`workspaces/${workspaceId}`)?.defaultNotes, 'Pay on receipt.', 'the field screens read follows a nested-only change');

  assert.equal(workspaceSettingsInput.safeParse({ invoicePrefix: 'ACME-' }).success, false, 'a prefix is changed with numbering.update');
  assert.equal(workspaceSettingsInput.safeParse({ defaultNotes: 'x'.repeat(501) }).success, false);
  assert.equal(workspaceSettingsInput.safeParse({ invoiceSettings: { invoicePrefix: 'ACME-' } }).success, false);
  assert.equal(workspaceSettingsInput.safeParse({ invoiceSettings: { surprise: true } }).success, false);
});

test('the label axes and the books cannot be changed through this command', async () => {
  assert.equal(workspaceSettingsInput.safeParse({ currency: 'EURO' }).success, false, 'the currency is three letters');
  assert.equal(workspaceSettingsInput.safeParse({ dimensions: [] }).success, false, 'the axes have workspace.dimensionaxes');
  assert.equal(workspaceSettingsInput.safeParse({ lockDate: '2026-01-01' }).success, false, 'the books are not a setting panel');
  assert.equal(workspaceSettingsInput.safeParse({ timezone: 'UTC', surprise: true }).success, false, 'an unknown key is refused');
});

test('the home currency changes only while the books are empty', async () => {
  const empty = new MemoryDb();
  seedWorkspace(empty, workspaceId, { currency: 'USD' });
  const onboarding = await run(workspaceSettingsInput.parse({ currency: 'gbp' }), empty);
  assert.equal(onboarding.ok, true, `refused: ${JSON.stringify(onboarding)}`);
  assert.equal(empty.read(`workspaces/${workspaceId}`)?.currency, 'GBP', 'and it is stored the way the rest of the app reads it');

  const used = new MemoryDb();
  seedWorkspace(used, workspaceId, { currency: 'USD' });
  used.seed('invoices/inv-1', { id: 'inv-1', workspaceId, status: 'sent', amountCents: 100 });
  const refused = await run(workspaceSettingsInput.parse({ currency: 'EUR' }), used);
  assert.equal(refused.ok, false);
  assert.equal((refused as unknown as { code?: string }).code, 'CONFLICT');
  assert.equal(used.read(`workspaces/${workspaceId}`)?.currency, 'USD', 'a workspace with entries keeps its home currency');

  // saving the currency it already has is not a change, and is never refused
  const same = await run(workspaceSettingsInput.parse({ currency: 'USD' }), used);
  assert.equal(same.ok, true);
});

test('a value out of range is refused before anything is written', async () => {
  const db = new MemoryDb();
  seedWorkspace(db);
  assert.equal(workspaceSettingsInput.safeParse({ fiscalYearStartMonth: 13 }).success, false);
  assert.equal(workspaceSettingsInput.safeParse({ matchingThreshold: 1.5 }).success, false);
  assert.equal(workspaceSettingsInput.safeParse({ paymentTermDays: -1 }).success, false);
  assert.equal(workspaceSettingsInput.safeParse({ paymentTermDays: 366 }).success, false);
  assert.deepEqual(workspaceSettingsInput.parse({ paymentTermDays: [7, 7] }).paymentTermDays, [7]);
  assert.deepEqual(workspaceSettingsInput.parse({ paymentTermDays: [30] }).paymentTermDays, [30]);
  assert.equal(db.read(`workspaces/${workspaceId}`)?.currency, 'USD', 'nothing was written');
});

test('a report note is merged by key, and an emptied note is removed rather than stored empty', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { reportNotes: { 'profit-loss:2026-01': 'Checked', 'balance-sheet:2026-01': 'Old' } });
  const input = workspaceSettingsInput.parse({
    reportNotes: { 'balance-sheet:2026-01': null, 'cash-flow:2026-01': 'New note' },
  });
  const outcome = await run(input, db);
  assert.equal(outcome.ok, true);
  const notes = db.read(`workspaces/${workspaceId}`)?.reportNotes as Record<string, string>;
  assert.deepEqual(notes, { 'profit-loss:2026-01': 'Checked', 'cash-flow:2026-01': 'New note' });
});

test('a viewer or bookkeeper cannot change settings, and the row is untouched', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, {
    uid: 'someone-else',
    roles: { [owner.uid]: 'bookkeeper' },
  });
  const input = workspaceSettingsInput.parse({ taxRounding: 'half_even' });
  const outcome = await run(input, db);
  assert.equal(outcome.ok, false);
  assert.equal((outcome as unknown as { code?: string }).code, 'ROLE_REQUIRED');
  assert.equal(db.read(`workspaces/${workspaceId}`)?.taxRounding, undefined);
});

test('an empty patch is a no-op that writes nothing and audits nothing', async () => {
  const db = new MemoryDb();
  seedWorkspace(db);
  const before = db.read(`workspaces/${workspaceId}`)?.updatedAt;
  const outcome = await run(workspaceSettingsInput.parse({}), db);
  assert.equal(outcome.ok, true);
  assert.deepEqual((outcome as unknown as { data: { changed: string[] } }).data.changed, []);
  assert.equal(db.read(`workspaces/${workspaceId}`)?.updatedAt, before);
  assert.equal(workspaceSettingsCommand.audit(workspaceSettingsInput.parse({}), { workspaceId, changed: [], updatedAt: 'now' }), null);
});

test('a workspace that is gone is refused instead of writing a row nobody owns', async () => {
  const db = new MemoryDb();
  const outcome = await run(workspaceSettingsInput.parse({ timezone: 'UTC' }), db);
  assert.equal(outcome.ok, false);
  // the runner refuses first with its own code; the command's NOT_FOUND is what a reader of the definition sees
  assert.ok(['NOT_FOUND', 'WORKSPACE_NOT_FOUND'].includes((outcome as unknown as { code?: string }).code || ''));
  assert.equal(db.read(`workspaces/${workspaceId}`), undefined);
});

test('#841: the currency is a real ISO code and the tax rounding one of the three modes', () => {
  for (const code of ['ZZZ', '123', 'abc']) assert.equal(workspaceSettingsInput.safeParse({ currency: code }).success, false, code);
  assert.equal(workspaceSettingsInput.parse({ currency: 'ils' }).currency, 'ILS');
  assert.equal(workspaceSettingsInput.safeParse({ currency: 'KWD' }).success, true);
  for (const mode of ['half_up', 'half_even', 'down']) assert.equal(workspaceSettingsInput.safeParse({ taxRounding: mode }).success, true, mode);
  assert.equal(workspaceSettingsInput.safeParse({ taxRounding: 'banker' }).success, false);
});

/** A row in the given path keeps the home currency: the JPY change is refused and the book stays USD. */
async function homeCurrencyKept(path: string, fields: Record<string, unknown>): Promise<void> {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { currency: 'USD' });
  db.seed(path, { id: path.split('/')[1], workspaceId, ...fields });
  const refused = await run(workspaceSettingsInput.parse({ currency: 'JPY' }), db);
  assert.equal((refused as unknown as { code?: string }).code, 'CONFLICT', path);
  assert.equal(db.read(`workspaces/${workspaceId}`)?.currency, 'USD', path);
}

test('#841: a credit note, a payment, an asset, stock, a bank line, a recurring rule, a budget or an opening balance keeps the home currency', async () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['creditNotes/c1', { amountCents: 100 }], ['payments/p1', { amountCents: 100 }], ['assets/a1', { costCents: 100_000 }],
    ['inventory/i1', { unitCostCents: 100 }], ['bankLines/b1', { amountCents: -100 }], ['loans/l1', { principalCents: 100 }],
    ['chartAccounts/acc1', { name: 'Cash', openingBalanceCents: 100_000 }],
    ['recurring/r1', { amountCents: 100_000, frequency: 'monthly' }], ['budgets/bu1', { amountCents: 50_000 }],
    ['stockMoves/sm1', { valueCents: 100 }],
  ];
  for (const [path, fields] of cases) await homeCurrencyKept(path, fields);
  // a chart of accounts with no opening balance is a new workspace: the wizard may still choose the currency
  const fresh = new MemoryDb();
  seedWorkspace(fresh, workspaceId, { currency: 'USD' });
  fresh.seed('chartAccounts/acc0', { id: 'acc0', workspaceId, name: 'Cash', openingBalanceCents: 0 });
  assert.equal((await run(workspaceSettingsInput.parse({ currency: 'JPY' }), fresh)).ok, true);
});

test('FX2: an old asset table, an employee rate, a project budget or a document amount keeps the home currency', async () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['fixedAssets/fa1', { costCents: 100_000 }],
    ['employees/e1', { salaryCents: 1_200_000 }],
    ['projects/p1', { budgetLimitCents: 50_000 }],
    ['documents/d1', { amountCents: 100 }],
  ];
  for (const [path, fields] of cases) await homeCurrencyKept(path, fields);
});

test('#841: only the owner changes invoice approval; an accountant still changes the rest', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { uid: 'someone-else', roles: { [owner.uid]: 'accountant' }, invoiceApproval: { enabled: true, thresholdCents: 100_000 } });
  const loosen = await run(workspaceSettingsInput.parse({ invoiceApproval: { enabled: false } }), db);
  assert.equal(loosen.ok, false);
  assert.equal((loosen as unknown as { code?: string }).code, 'FORBIDDEN');
  assert.deepEqual(db.read(`workspaces/${workspaceId}`)?.invoiceApproval, { enabled: true, thresholdCents: 100_000 });
  assert.equal((await run(workspaceSettingsInput.parse({ timezone: 'Asia/Jerusalem' }), db)).ok, true);
});

test('invoice approval is reauthorized with the directory identity at commit', async () => {
  const db = new MemoryDb();
  const uid = 'settings-admin-accountant';
  seedWorkspace(db, workspaceId, {
    uid: 'settings-owner', members: ['settings-owner', uid], roles: { [uid]: 'accountant' },
    invoiceApproval: { enabled: true, thresholdCents: 100_000 },
  });
  db.seed(`admins/${uid}`, { uid, isAdmin: true });
  db.seed(`users/${uid}`, { uid, role: 'admin' });
  const admin = {
    uid, email: 'settings-admin@example.test', aal: 'aal2', auth_time: Math.floor(Date.now() / 1000), admin: true, role: 'admin', platformAdminDirectoryChecked: true,
  };
  db.beforeTransaction = () => {
    db.seed(`admins/${uid}`, { uid, isAdmin: false });
    db.seed(`users/${uid}`, { uid, role: 'client' });
  };
  const outcome = await run(workspaceSettingsInput.parse({ invoiceApproval: { enabled: false } }), db, admin);
  assert.equal(outcome.ok, false);
  assert.equal((outcome as unknown as { code?: string }).code, 'FORBIDDEN');
  assert.deepEqual(db.read(`workspaces/${workspaceId}`)?.invoiceApproval, { enabled: true, thresholdCents: 100_000 });
});

test('G-19 (#893): saving the invoice or PO rule keeps a custom bill limit the screen does not send', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { uid: owner.uid, invoiceApproval: { enabled: true, thresholdCents: 100_000, billThresholdCents: 50_000, raisedClaimsWait: false } });
  assert.equal((await run(workspaceSettingsInput.parse({ invoiceApproval: { enabled: true, thresholdCents: 200_000 } }), db)).ok, true);
  assert.deepEqual(db.read(`workspaces/${workspaceId}`)?.invoiceApproval, { enabled: true, thresholdCents: 200_000, billThresholdCents: 50_000, raisedClaimsWait: false });
  assert.equal((await run(workspaceSettingsInput.parse({ invoiceApproval: { enabled: true, thresholdCents: 200_000, billThresholdCents: 70_000 } }), db)).ok, true);
  assert.equal((db.read(`workspaces/${workspaceId}`)?.invoiceApproval as { billThresholdCents?: number }).billThresholdCents, 70_000);
});
