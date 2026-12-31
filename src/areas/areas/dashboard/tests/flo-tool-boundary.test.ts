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
 * 2. What Flo must never do stays out, including commands added to those areas later: who has access
 *    (members, roles, invites, sharing), keys and security settings, accounts and sign-in, webhooks, the
 *    audit trail, deleting or restoring a whole company, unlocking a locked period, links sent to other
 *    people, outright deletes, and Flo's own memory. Everything else that is ordinary work belongs with Flo
 *    (owner, 4 Dec: "what's good it should be able to do, all of it"): FLO-15 opens the rest, and each
 *    addition updates the locked list.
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

/**
 * Areas (the part of a command name before the dot) Flo must never draft in: who can get in and with what
 * (accounts, sign-in, keys, two-step, sharing), outside connections that send data out, and the audit trail.
 */
const NEVER_AREAS = ['account', 'apikey', 'security', 'user', 'groups', 'invite', 'webhook', 'auditlog', 'presence', 'support'];

/**
 * Single actions that stay out: membership and roles, deleting or restoring a whole company, unlocking a
 * locked period, links sent to other people, outright deletes, and Flo's own memory (a poisoned document
 * must not be able to plant instructions in it).
 */
const NEVER_COMMANDS = [
  'workspace.addmember', 'workspace.removemember', 'workspace.invite', 'workspace.revokeinvite', 'workspace.updaterole', 'workspace.budgeteditors', 'autorule.recordalone', 'workspace.scheduledwork', 'workspace.automationstop',
  'workspace.apicreate', 'workspace.correctcurrency', 'workspace.movecurrency', 'workspace.reopenmoved', 'workspace.create', 'workspace.scheduledeletion', 'workspace.canceldeletion', 'workspace.restorebackup',
  'workspace.retention', 'journal.intercompany', 'period.unlock', 'period.relock', 'transaction.reset', 'billing.recordcompute',
  'integration.stripeconnectstart', 'integration.stripeconnectrefresh', 'integration.stripeaccounts', 'invoice.paylinkrevoke', 'portal.linkcreate', 'portal.linkrevoke',
  'vendor.portallinkcreate', 'vendor.portallinkrevoke', 'vendorupload.accept', 'vendorupload.reject',
  'estimate.signlink', 'document.remove', 'record.delete', 'assistant.setmemory', 'assistant.forgetmemory', 'assistant.forgetremembered', 'assistant.makerule', 'assistant.renamechat', 'assistant.deletechat',
];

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
  for (const area of ['apikey', 'security', 'groups', 'invite', 'account', 'user', 'webhook']) {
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


test('every non-admitted command is accounted for once in the candidate and exclusion inventory', () => {
  const inventory = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'docs/security/flo-command-inventory.json'), 'utf8')) as {
    registryCount: number; admittedCount: number; deniedCount: number;
    groups: Array<{ classification: string; reason: string; commands: string[] }>;
  };
  const registry = commandRegistry.list().map(command => String(command.name)).sort();
  const admitted = stepCommandNames();
  const denied = registry.filter(name => !admitted.includes(name));
  const classified = inventory.groups.flatMap(group => group.commands).sort();
  assert.equal(inventory.registryCount, registry.length);
  assert.equal(inventory.admittedCount, admitted.length);
  assert.equal(inventory.deniedCount, denied.length);
  assert.equal(new Set(inventory.groups.map(group => group.classification)).size, inventory.groups.length);
  assert.ok(inventory.groups.every(group => group.reason.trim() && group.commands.length));
  assert.equal(new Set(classified).size, classified.length, 'a denied command must have exactly one triage group');
  assert.deepEqual(classified, denied, 'retriage the missing or newly admitted commands; a candidate is not automatically safe');
});
