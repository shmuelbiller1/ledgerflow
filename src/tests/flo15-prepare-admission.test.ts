import assert from 'node:assert/strict';
import test from 'node:test';
import { commandHarness, MemoryDb, type CommandHarness } from './helpers/commandTestUtils';
import { workspaceSaveTemplateCommand } from '../server/commands/workspaceAdmin';
import { integrationDismissExceptionCommand } from '../server/commands/integrations';

/**
 * FLO-15 prepare-for-admission: evidence for commands AI #1 must review before any line is added
 * to `flo-allowed-commands.json` / `stepCommandNames()`. These commands are NOT draftable as
 * sandbox steps today (their areas are not admitted), so this suite proves their own contract —
 * the schema, the roles, the truthful preview, the effect, the refusals, and the inverse — through
 * the real command runner, so AI #1 can review the admission with evidence rather than a claim.
 *
 * Two commands are covered here, both workspace-scoped and bounded:
 *
 *  - `integration.dismissexception` (operator-facing, `peopleOnly`, `inverse() { return null }`):
 *    the preview shows the quarantined record and its reason and writes nothing; applying marks it
 *    `ignored` with the actor, time and (PII-scrubbed) note; an already-resolved exception is
 *    refused with `ALREADY_RESOLVED`; a non-admin role is refused.
 *
 *  - `workspace.savetemplate` (the closest candidate to admission, `inverse() { return null }`):
 *    the preview is truthful ("Only active accounts are kept."); applying captures exactly the
 *    active (non-archived, `isActive !== false`) accounts into a `customTemplates` document and
 *    writes nothing to the books; an empty chart is refused with `CONFLICT`; a non-admin role is
 *    refused. The bounded, non-destructive write is what makes it admission-ready.
 */

const OWNER = 'owner-1';
const ACCOUNTANT = 'acct-1';
const BOOKKEEPER = 'book-1';
const WS = 'ws-flo15-prepadmission';

const COMMANDS = [workspaceSaveTemplateCommand, integrationDismissExceptionCommand];

function seed(db: MemoryDb): void {
  db.seed(`workspaces/${WS}`, {
    uid: OWNER, name: 'Prep Co', currency: 'USD', businessType: 'retail',
    members: [OWNER, ACCOUNTANT, BOOKKEEPER],
    roles: { [OWNER]: 'owner', [ACCOUNTANT]: 'accountant', [BOOKKEEPER]: 'bookkeeper' },
  });
  // A chart with one archived and one inactive account, to prove "only active accounts are kept".
  db.seed(`chartAccounts/${WS}-bank`, { id: `${WS}-bank`, workspaceId: WS, code: '1000', name: 'Bank', type: 'asset', category: 'Cash' });
  db.seed(`chartAccounts/${WS}-old`, { id: `${WS}-old`, workspaceId: WS, code: '1100', name: 'Old', type: 'asset', category: 'Cash', archived: true });
  db.seed(`chartAccounts/${WS}-off`, { id: `${WS}-off`, workspaceId: WS, code: '1200', name: 'Off', type: 'asset', category: 'Cash', isActive: false });

  // An open sync quarantine exception for the dismiss command.
  db.seed(`syncExceptions/syncexc_open`, {
    id: 'syncexc_open', workspaceId: WS, connectionId: 'conn_1', provider: 'stripe',
    entityType: 'invoice', externalId: 'INV-99', reasonCode: 'UNMAPPED_ACCOUNT',
    message: 'No account mapped', sanitizedPayload: { amount: 100 }, status: 'open',
    occurrences: 2, firstSeenAt: '2026-12-01T00:00:00.000Z', lastSeenAt: '2026-12-02T00:00:00.000Z',
    resolvedAt: null, resolvedBy: null, resolutionNote: null,
  });
  // An exception that is already resolved, to prove the ALREADY_RESOLVED refusal.
  db.seed(`syncExceptions/syncexc_done`, {
    id: 'syncexc_done', workspaceId: WS, connectionId: 'conn_1', provider: 'stripe',
    entityType: 'bill', externalId: 'BILL-1', reasonCode: 'CURRENCY_MISMATCH',
    message: 'Currency mismatch', sanitizedPayload: {}, status: 'resolved',
    occurrences: 1, firstSeenAt: '2026-12-01T00:00:00.000Z', lastSeenAt: '2026-12-01T00:00:00.000Z',
    resolvedAt: '2026-12-02T00:00:00.000Z', resolvedBy: OWNER, resolutionNote: 'Fixed',
  });
}

const createHarness = () => commandHarness({ commands: COMMANDS, workspaceId: WS, seed });

test('FLO-15 prepare-for-admission: integration.dismissexception is operator-facing and bounded', async t => {
  const harness: CommandHarness = await createHarness();
  t.after(harness.close);
  const { db } = harness;

  assert.equal(integrationDismissExceptionCommand.scope ?? 'workspace', 'workspace');
  assert.equal(integrationDismissExceptionCommand.peopleOnly, true, 'clearing a quarantine queue is a person-only action');
  assert.deepEqual(integrationDismissExceptionCommand.roles, ['owner', 'accountant']);
  assert.equal(integrationDismissExceptionCommand.input.safeParse(integrationDismissExceptionCommand.describe.example).success, true);
  assert.equal(integrationDismissExceptionCommand.inverse?.({ id: 'x' } as never, { exception: {} } as never), null, 'dismissing has no inverse');

  // The preview reads the exception and shows its reason; it writes nothing.
  const preview = await harness.preview(OWNER, 'integration.dismissexception', {
    id: 'syncexc_open', resolutionNote: 'Void test invoice',
  });
  assert.equal(preview.status, 200, await preview.clone().text());
  const previewBody = await preview.json() as { preview: { title: string; lines: string[] } };
  assert.equal(previewBody.preview.title, 'Dismiss quarantined invoice INV-99');
  assert.deepEqual(previewBody.preview.lines, ['Reason: UNMAPPED_ACCOUNT', 'Note: Void test invoice']);
  assert.equal(db.read('syncExceptions/syncexc_open')?.status, 'open', 'preview does not change the exception');

  // Applying marks it ignored with the actor, time and the (scrubbed) note.
  const applied = await harness.run(OWNER, 'integration.dismissexception', {
    id: 'syncexc_open', resolutionNote: 'Void test invoice',
  });
  assert.equal(applied.status, 200, await applied.clone().text());
  const appliedBody = await applied.json() as { data: { exception: { status: string; resolvedBy: string; resolutionNote: string; reasonCode: string } } };
  assert.equal(appliedBody.data.exception.status, 'ignored');
  assert.equal(appliedBody.data.exception.resolvedBy, OWNER);
  assert.equal(appliedBody.data.exception.resolutionNote, 'Void test invoice');
  assert.equal(appliedBody.data.exception.reasonCode, 'UNMAPPED_ACCOUNT');
  assert.equal(db.read('syncExceptions/syncexc_open')?.status, 'ignored');
  assert.equal(harness.counters.audits, 1, 'dismissing writes one audit line (the operator action is traceable)');

  // An already-resolved exception is refused, not double-dismissed.
  const again = await harness.run(OWNER, 'integration.dismissexception', { id: 'syncexc_done' });
  assert.equal(again.status, 409);
  assert.equal((await again.json() as { code: string }).code, 'ALREADY_RESOLVED');
  assert.equal(db.read('syncExceptions/syncexc_done')?.status, 'resolved');

  // A non-admin role is refused before the service runs.
  const forbidden = await harness.run(BOOKKEEPER, 'integration.dismissexception', { id: 'syncexc_open' });
  assert.equal(forbidden.status, 403);
  assert.equal((await forbidden.json() as { code: string }).code, 'ROLE_REQUIRED');
});

test('FLO-15 prepare-for-admission: workspace.savetemplate captures only active accounts and writes nothing to the books', async t => {
  const harness: CommandHarness = await createHarness();
  t.after(harness.close);
  const { db } = harness;

  assert.equal(workspaceSaveTemplateCommand.scope ?? 'workspace', 'workspace');
  assert.deepEqual(workspaceSaveTemplateCommand.roles, ['owner', 'accountant']);
  assert.equal(workspaceSaveTemplateCommand.input.safeParse(workspaceSaveTemplateCommand.describe.example).success, true);
  assert.equal(workspaceSaveTemplateCommand.inverse?.({ name: 'x' } as never, { id: 't' } as never), null, 'saving a template has no inverse');

  // The preview is truthful and writes nothing.
  const preview = await harness.preview(OWNER, 'workspace.savetemplate', { name: 'Signed-up clone' });
  assert.equal(preview.status, 200, await preview.clone().text());
  const previewBody = await preview.json() as { preview: { title: string; lines: string[] } };
  assert.equal(previewBody.preview.title, 'Save this chart as “Signed-up clone”');
  assert.deepEqual(previewBody.preview.lines, ['Only active accounts are kept.']);
  assert.equal(db.entries('customTemplates').length, 0, 'preview does not write a template');

  // Applying captures exactly the active accounts and writes a template, not a book row.
  const applied = await harness.run(OWNER, 'workspace.savetemplate', { name: 'Signed-up clone' });
  assert.equal(applied.status, 200, await applied.clone().text());
  const appliedBody = await applied.json() as { data: { id: string; name: string; accounts: number } };
  assert.equal(appliedBody.data.name, 'Signed-up clone');
  assert.equal(appliedBody.data.accounts, 1, 'only the one active account is captured');
  assert.equal(harness.counters.audits, 1, 'saving the template writes one audit line (the template save is traceable)');
  const templates = db.entries('customTemplates');
  assert.equal(templates.length, 1);
  const accounts = (templates[0].data.accounts as Array<{ code: string; name: string }>);
  assert.deepEqual(accounts.map(a => a.code), ['1000'], 'archived and inactive accounts are not kept');
  // The books are untouched: the chart is unchanged and no template is written into it.
  assert.equal(db.entries('chartAccounts').length, 3, 'saving a template does not touch the chart');

  // An empty chart is refused with CONFLICT.
  const emptyHarness: CommandHarness = await commandHarness({
    commands: COMMANDS, workspaceId: 'ws-flo15-empty',
    seed: d => {
      d.seed('workspaces/ws-flo15-empty', { uid: OWNER, name: 'Empty', currency: 'USD', members: [OWNER], roles: { [OWNER]: 'owner' } });
    },
  });
  t.after(emptyHarness.close);
  const empty = await emptyHarness.run(OWNER, 'workspace.savetemplate', { name: 'Nothing' });
  assert.equal(empty.status, 409);
  assert.equal((await empty.json() as { code: string }).code, 'CONFLICT');

  // A non-admin role is refused.
  const forbidden = await harness.run(BOOKKEEPER, 'workspace.savetemplate', { name: 'Clone' });
  assert.equal(forbidden.status, 403);
  assert.equal((await forbidden.json() as { code: string }).code, 'ROLE_REQUIRED');
});
