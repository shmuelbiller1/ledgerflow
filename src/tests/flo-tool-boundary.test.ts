/**
 * Flo's boundary (owner, 4 Dec: "a test that makes sure Flo has access to all it needs and not to what it
 * should not have").
 *
 * Flo drafts actions in a sandbox for the person to review; the actions it may draft are the sandbox step
 * commands (`stepCommandNames`, src/server/commands/sandboxStepCommands.ts). This test locks that set:
 *
 * 1. It equals `docs/security/flo-allowed-commands.json` exactly. Adding an action to Flo, or losing one,
 *    turns CI red until the list is updated on purpose (and AI #1 reviews the added line). Regenerate with
 *      npx tsx -e "import fs from 'node:fs'; import { stepCommandNames } from './src/server/commands/sandboxStepCommands';
 *        const p='docs/security/flo-allowed-commands.json'; const f=JSON.parse(fs.readFileSync(p,'utf8'));
 *        f.commands=stepCommandNames(); fs.writeFileSync(p, JSON.stringify(f,null,2)+'\n');"
 * 2. Whole areas Flo must never touch stay out, including every command added to them later: who has
 *    access (members, roles, invites, sharing), keys and security settings, accounts and sign-in, period
 *    close, payroll, bank connections, webhooks and integrations, billing, support, and Flo's own memory.
 * 3. The everyday book-keeping actions stay in, so Flo cannot quietly lose what it needs.
 * 4. Flo's runtime offer (draftableCommands) never goes beyond the locked list, for any role.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { stepCommand, stepCommandNames } from '../server/commands/sandboxStepCommands';
import { draftableCommands } from '../server/services/assistantCatalog';

const locked = (JSON.parse(fs.readFileSync(path.join(process.cwd(), 'docs/security/flo-allowed-commands.json'), 'utf8')) as { commands: string[] }).commands;

/** Areas (the part of a command name before the dot) Flo must never draft in. */
const NEVER_AREAS = [
  'workspace', 'invite', 'groups', 'apikey', 'security', 'account', 'user', 'period', 'payroll', 'bank', 'webhook',
  'integration', 'billing', 'support', 'assistant', 'portal', 'presence', 'auditlog', 'audit', 'stages',
];

/** Single actions in allowed areas that still stay out: they reach other people or delete outright. */
const NEVER_COMMANDS = ['estimate.signlink', 'document.remove', 'record.delete'];

/** What Flo needs for everyday book-keeping. */
const MUST_HAVE = [
  'customer.create', 'vendor.create', 'invoice.create', 'bill.create', 'payment.receive', 'journal.create',
  'creditnote.create', 'estimate.save', 'chartaccount.create', 'inventory.adjust', 'project.create', 'tasks.create',
];

test('Flo may draft exactly the locked list of actions (docs/security/flo-allowed-commands.json)', () => {
  const now = stepCommandNames();
  const added = now.filter(name => !locked.includes(name));
  const removed = locked.filter(name => !now.includes(name));
  assert.deepEqual({ added, removed }, { added: [], removed: [] },
    'Flo\'s actions changed. If on purpose, regenerate the list (see the top of this file) and say so in the PR for AI #1 to review.');
});

test('areas Flo must never touch stay out, including commands added to them later', () => {
  const areas = new Set(commandRegistry.list().map(command => String(command.name).split('.')[0]));
  for (const area of ['workspace', 'apikey', 'security', 'groups', 'invite', 'account', 'period', 'payroll']) {
    assert.ok(areas.has(area), `the registry still has the ${area} area (or this list needs updating)`);
  }
  for (const command of commandRegistry.list()) {
    const name = String(command.name);
    if (!NEVER_AREAS.includes(name.split('.')[0]) && !NEVER_COMMANDS.includes(name)) continue;
    assert.ok(!locked.includes(name), `${name} must not be in Flo's list`);
    assert.throws(() => stepCommand(name), { code: 'SANDBOX_COMMAND_UNAVAILABLE' }, `${name} must be refused as a Flo step`);
  }
});

test('the everyday book-keeping actions stay available to Flo', () => {
  for (const name of MUST_HAVE) {
    assert.ok(commandRegistry.get(name), `${name} exists`);
    assert.ok(locked.includes(name), `${name} is in Flo's list`);
  }
});

test('what Flo is offered at run time never goes beyond the locked list, for any role', () => {
  for (const role of ['owner', 'admin', 'accountant', 'bookkeeper', 'viewer']) {
    const workspace = { uid: 'owner-1', members: ['owner-1', 'u-1'], roles: { 'u-1': role } };
    const uid = role === 'owner' ? 'owner-1' : 'u-1';
    for (const command of draftableCommands(workspace, { uid, email: 'x@example.test' })) {
      assert.ok(locked.includes(String(command.name)), `${role} was offered ${command.name}`);
    }
  }
  const viewer = draftableCommands({ uid: 'o', members: ['o', 'v'], roles: { v: 'viewer' } }, { uid: 'v', email: 'v@example.test' });
  assert.equal(viewer.length, 0, 'a viewer is offered nothing to draft');
});
