import assert from 'node:assert/strict';
import test from 'node:test';
import { followReviews, namedAfter, nextPolicies, nextSurfaces, policyOf } from '../../scripts/pins';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { PINNED_COMMAND_POLICY, type PinnedCommandPolicy } from './fixtures/sec13PinnedCommandPolicy';
import type { RecordedSurface, ReviewedCoverage, Surface } from './helpers/authzInventory';

const policy = (roles: PinnedCommandPolicy['roles']): PinnedCommandPolicy => ({ scope: 'workspace', roles, apiKeyScope: 'write:ledger', risk: 'normal' });

test('new commands are added and gone ones dropped, but a changed permission is not taken over by itself', () => {
  const pinned = { 'a.keep': policy(['owner']), 'a.gone': policy(['owner']), 'a.wider': policy(['owner']) };
  const actual = { 'a.keep': { ...policy(['owner']), peopleOnly: false }, 'a.new': policy(['viewer']), 'a.wider': policy(['owner', 'viewer']) };
  const next = nextPolicies(pinned, actual);
  assert.deepEqual([next.added, next.removed, next.changed], [['a.new'], ['a.gone'], ['a.wider']]);
  assert.deepEqual(next.policies, { 'a.keep': pinned['a.keep'], 'a.new': actual['a.new'], 'a.wider': pinned['a.wider'] });
  assert.deepEqual(nextPolicies(pinned, actual, namedAfter(['--accept-changed', 'a.wider'], '--accept-changed')).policies['a.wider'], actual['a.wider']);
});

test('it reads the real commands the way the pinned list states them', () => {
  const actual = Object.fromEntries(commandRegistry.list().map(command => [command.name, policyOf(command as never)]));
  const { added, removed, changed } = nextPolicies(PINNED_COMMAND_POLICY, actual);
  assert.deepEqual([added, removed, changed], [[], [], []]);
});

test('a review follows changed code only when somebody says it was read again, and never changed rules', () => {
  const surface = (id: string, fingerprint: string, who = 'member') => ({ id, fingerprint, policy: who, details: { path: '/x' } }) as unknown as Surface;
  const review = (id: string) => ({ id, fingerprint: 'old', policy: 'member', details: { path: '/x' }, tests: ['t'], assertions: 'a', reviewedAtRevision: 'r' }) as ReviewedCoverage;
  const surfaces = [surface('same', 'old'), surface('moved', 'new'), surface('opened', 'new', 'public')];
  const reviews = ['same', 'moved', 'opened', 'gone'].map(review);
  const first = followReviews(reviews, surfaces);
  assert.deepEqual([first.codeOnly, first.rewrite], [['moved'], ['opened', 'gone']]);
  assert.deepEqual(first.reviews, reviews, 'nothing is changed without --reviewed');
  assert.deepEqual(followReviews(reviews, surfaces, name => name !== 'same').reviews.map(r => r.fingerprint), ['old', 'new', 'old', 'old']);
});

test('a flag without a name accepts nothing', () => {
  assert.equal(namedAfter(['pins', '--reviewed'], '--reviewed')('anything'), false);
  assert.equal(namedAfter(['pins', '--reviewed', '--accept-changed', 'budget.save'], '--reviewed')('budget.save'), false);
  assert.equal(namedAfter(['pins', '--reviewed', 'payments.ts'], '--reviewed')('express-route:src/server/routes/payments.ts:x#1'), true);
});

test('a route that asks for other roles is named and stays as it was recorded until it is accepted', () => {
  const route = (roles: string[], fingerprint: string) => ({ id: 'route#1', policy: 'role-guarded', details: { middleware: roles }, fingerprint }) as unknown as RecordedSurface;
  const was = route(['owner'], 'a'), now = route(['owner', 'viewer'], 'b');
  const held = nextSurfaces([was], [now]);
  assert.deepEqual([held.entries, held.changed.length], [[was], 1]);
  assert.deepEqual(nextSurfaces([was], [now], () => true).entries, [now]);
  assert.deepEqual(nextSurfaces([was], [route(['owner'], 'c')]), { entries: [route(['owner'], 'c')], changed: [] }, 'only the code behind it moved');
});
