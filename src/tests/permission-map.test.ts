import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  collectPermissionMap, pinnedMapOf, nextPinnedMap, baselineProblems, pinnedProblems,
  loadCommittedBaseline, loadCommittedPinned, pinnedActionsOf,
  BASELINE_FILE, PINNED_FILE, type DoorKind,
} from '../../scripts/permission-map/collect';
import { nextPinnedActions, pinExactNames } from '../../scripts/permission-map/pin';
import { evaluateRulebook, rulebookSummary, type PermissionPolicy, type InvariantCatalog } from '../../scripts/permission-map/rulebook';
import { allDeclaredActions } from '../areas/platform/server/authz/declarations';
import { declarationHash } from '../areas/platform/server/authz/declarationHash';
import { parseSensitiveFieldRegistry } from '../areas/platform/domain/authz/sensitiveFields';
import { INVARIANT_IDS } from '../areas/platform/domain/authz/invariants';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { BACKGROUND_JOBS, CRON_SCHEDULES } from '../server/jobs/jobRegistry';
import { PARTNER_OPERATIONS } from '../lib/agentPartnerContract';

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8')) as T;

describe('permission map baseline and pinned snapshot', () => {
  test('the generated map matches the committed baseline and pinned snapshot', async () => {
    const committedBaseline = loadCommittedBaseline();
    const committedPinned = loadCommittedPinned();
    const generated = await collectPermissionMap({ revision: committedBaseline.revision });
    assert.deepEqual(baselineProblems(committedBaseline, generated), []);
    const generatedPinned = pinnedMapOf(generated, allDeclaredActions());
    assert.deepEqual(pinnedProblems(committedPinned, generatedPinned), []);
    assert.ok(fs.existsSync(BASELINE_FILE));
    assert.ok(fs.existsSync(PINNED_FILE));
  });

  test('every door is captured and has an action list, with no review classification in the public baseline', async () => {
    const baseline = loadCommittedBaseline();
    const inventory = readJson<{ runtimeRoutes: Array<{ method: string; path: string }> }>('docs/security/authz-inventory.json');
    assert.equal(baseline.counts.route + baseline.counts.webhook, inventory.runtimeRoutes.length);
    assert.equal(baseline.counts.command, commandRegistry.names().length);
    assert.equal(baseline.counts.command, 290);
    assert.equal(baseline.counts.job, BACKGROUND_JOBS.length + CRON_SCHEDULES.length);
    assert.equal(baseline.counts.partner_operation, PARTNER_OPERATIONS.length);
    assert.equal(baseline.counts.browser_rpc, 4);
    assert.equal(baseline.counts.total, baseline.doors.length);
    assert.equal(new Set(baseline.doors.map(door => door.id)).size, baseline.doors.length);
    for (const door of baseline.doors) {
      assert.ok(!('classification' in door), `${door.id} must not carry a review classification`);
      assert.ok(Array.isArray(door.actions));
    }
    const kinds = new Set(baseline.doors.map(door => door.kind));
    for (const kind of ['route', 'webhook', 'command', 'flo_tool', 'partner_operation', 'job', 'browser_rpc']) {
      assert.ok(kinds.has(kind as DoorKind), `missing door kind ${kind}`);
    }
  });
});


describe('pinned action list', () => {
  test('every declared action is pinned with its declaration hash and door list', () => {
    const pinned = loadCommittedPinned();
    const actions = allDeclaredActions();
    const expected = pinnedActionsOf(actions);
    assert.deepEqual(pinned.actions, expected);
    for (const action of actions) {
      const line = pinned.actions.find(entry => entry.id === action.id);
      assert.ok(line, `missing pinned action ${action.id}`);
      assert.equal(line!.declarationHash, declarationHash(action));
      assert.deepEqual(line!.doorList, action.doors ?? []);
    }
    assert.equal(new Set(pinned.actions.map(action => action.id)).size, pinned.actions.length);
  });

  test('a new or changed declaration fails until accepted by name; regenerating never accepts', () => {
    const current = pinnedActionsOf(allDeclaredActions());
    const changed = current.map(line => line.id === 'vendor.update' ? { ...line, declarationHash: 'changed' } : line);
    const unaccepted = nextPinnedActions(current, changed);
    assert.deepEqual(unaccepted.changed, ['vendor.update']);
    assert.equal(unaccepted.actions.find(line => line.id === 'vendor.update')?.declarationHash, current.find(line => line.id === 'vendor.update')?.declarationHash);
    const accepted = nextPinnedActions(current, changed, pinExactNames(['--accept-action', 'vendor.update'], '--accept-action'));
    assert.deepEqual(accepted.accepted, ['vendor.update']);
    assert.equal(accepted.actions.find(line => line.id === 'vendor.update')?.declarationHash, 'changed');
    const added = nextPinnedActions(current, [...current, { id: 'vendor.new.read', declarationHash: 'x', doorList: [], status: 'approved', effect: 'read', recheckInTransaction: false }]);
    assert.deepEqual(added.added, ['vendor.new.read']);
  });

  test('ordinary regeneration preserves existing action pins until a changed or removed action is accepted by name', () => {
    const baseline = loadCommittedBaseline();
    const actions = allDeclaredActions();
    const existing = pinnedMapOf(baseline, actions);
    const changedActions = actions.map(action => (
      action.id === 'vendor.update' ? { ...action, summary: 'Changed summary for the pin test' } : action
    ));
    const preserved = nextPinnedMap(baseline, changedActions, existing);
    assert.deepEqual(preserved.actions, existing.actions);
    const accepted = nextPinnedMap(baseline, changedActions, existing, pinExactNames(['--accept-action', 'vendor.update'], '--accept-action'));
    assert.notEqual(
      accepted.actions.find(line => line.id === 'vendor.update')?.declarationHash,
      existing.actions.find(line => line.id === 'vendor.update')?.declarationHash,
    );
    const removed = nextPinnedMap(baseline, actions.filter(action => action.id !== 'vendor.update'), existing);
    assert.ok(removed.actions.some(line => line.id === 'vendor.update'));
    const initialized = nextPinnedMap(baseline, actions, undefined);
    assert.deepEqual(initialized.actions, existing.actions);
  });
});

describe('rulebook and catalogs', () => {
  test('the rulebook has 16 rules, all at warn in phase 1', () => {
    const policy = readJson<PermissionPolicy>('docs/security/permission-policy.json');
    assert.equal(policy.rules.length, 16);
    assert.equal(policy.phase, 1);
    for (const rule of policy.rules) assert.equal(rule.severity, 'warn', `${rule.id} must be warn in phase 1`);
  });

  test('rulebook findings stay warnings in phase 1 and every command and money action declares effects', async () => {
    const policy = readJson<PermissionPolicy>('docs/security/permission-policy.json');
    const invariants = readJson<InvariantCatalog>('docs/security/invariants.json');
    const registry = parseSensitiveFieldRegistry(readJson<unknown>('docs/security/sensitive-fields.json'));
    const baseline = loadCommittedBaseline();
    const actions = allDeclaredActions();
    const findings = evaluateRulebook({
      actions, registry, invariants, policy, baseline,
    });
    const summary = rulebookSummary(findings);
    assert.equal(summary.error, 0);
    assert.ok(summary.warn > 0);
    assert.ok(findings.every(finding => finding.severity === 'warn'));
    const commandIds = new Set(baseline.doors.filter(door => door.kind === 'command').flatMap(door => door.actions));
    const missingEffects = findings.filter(finding => finding.ruleId === 'effects-declared');
    const requiredMissing = missingEffects.filter(finding => commandIds.has(finding.actionId ?? '') || actions.find(action => action.id === finding.actionId)?.effect === 'money_out');
    assert.deepEqual(requiredMissing, [], 'commands and money actions must declare effects in phase 1');
    assert.ok(missingEffects.some(finding => finding.actionId === 'vendor.bank_details.read'));
  });

  test('the invariant catalog lists every invariant id and states rules, not gaps', () => {
    const catalog = readJson<InvariantCatalog>('docs/security/invariants.json');
    assert.deepEqual(catalog.invariants.map(entry => entry.id).sort(), [...INVARIANT_IDS].sort());
    for (const entry of catalog.invariants) {
      assert.ok(entry.rule.length > 10);
      assert.ok(entry.enforcedBy.length > 3);
      assert.ok(entry.provedBy.length > 3);
    }
  });
});
