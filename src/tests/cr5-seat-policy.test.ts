/**
 * CR5 (#1423) + #1335 B7/A4: one seat-policy answer for every entry point.
 * The Free plan's seat limit is 1 everywhere (CR5), an explicit `maxSeats` still wins, paid plans
 * keep their seats, expired grants stop widening the limit before the sweep clears the mirrored
 * plan, the creator is counted once, and pending invitations hold a seat.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveWorkspaceSeatPolicy, pendingInviteSeats } from '../server/services/workspaceSeatPolicy';
import { seatLimitFor, planFor } from '../lib/plans';
import type { Firestore } from '../server/db/firestore';

type Row = Record<string, unknown>;
function fakeDb(rows: { workspaces?: Record<string, Row>; grants?: Record<string, Row>; invites?: Record<string, Row> }) {
  const collection = (name: string) => {
    const table = name === 'platformGrants' ? rows.grants ?? {} : name === 'invites' ? rows.invites ?? {} : {};
    const entry = (id: string) => ({ id, data: () => table[id] });
    const makeQuery = (filters: Array<[string, string]>) => ({
      where: (field: string, _op: string, value: unknown) => makeQuery([...filters, [field, String(value)]]),
      get: async () => ({
        docs: Object.entries(table)
          .filter(([, data]) => filters.every(([key, expected]) => String(data[key]) === expected))
          .map(([id]) => entry(id)),
      }),
    });
    return {
      doc: (id: string) => ({ get: async () => ({ exists: id in table, data: () => table[id] }) }),
      where: (field: string, op: string, value: unknown) => makeQuery([]).where(field, op, value),
    };
  };
  return { collection } as unknown as Firestore;
}

describe('CR5: one seat policy across entry points', () => {
  it('uses the one seatLimitFor rule (Free 1, paid plans unchanged, explicit maxSeats wins)', () => {
    assert.equal(seatLimitFor('free'), 1);
    assert.equal(seatLimitFor('free', null), 1);
    assert.equal(seatLimitFor('free', 2), 2);
    assert.deepEqual(
      [seatLimitFor('growth'), seatLimitFor('pro'), seatLimitFor('enterprise')],
      [5, 25, 1000],
      'paid plans keep their current seat numbers',
    );
    assert.equal(seatLimitFor('growth'), planFor('growth').limits.seats);
    assert.equal(seatLimitFor('pro'), planFor('pro').limits.seats);
    assert.equal(seatLimitFor('enterprise'), planFor('enterprise').limits.seats);
  });

  it('counts the creator once and pending, unexpired invitations as occupied seats', async () => {
    const db = fakeDb({
      invites: {
        inv1: { workspaceId: 'ws1', status: 'pending', expiresAt: '2099-01-01T00:00:00.000Z' },
        inv2: { workspaceId: 'ws1', status: 'pending', expiresAt: '2020-01-01T00:00:00.000Z' },
        inv3: { workspaceId: 'ws1', status: 'accepted', expiresAt: '2099-01-01T00:00:00.000Z' },
        inv4: { workspaceId: 'ws1', status: 'pending', expiresAt: '2099-01-01T00:00:00.000Z' },
        other: { workspaceId: 'ws2', status: 'pending', expiresAt: '2099-01-01T00:00:00.000Z' },
      },
    });
    const ws = { plan: 'free', uid: 'owner', members: ['owner', 'm1'], roles: { owner: 'owner', m1: 'viewer' } };
    const policy = await resolveWorkspaceSeatPolicy(db, 'ws1', ws, new Date('2026-12-21T00:00:00.000Z'));
    assert.equal(policy.maxSeats, 1);
    assert.equal(policy.pendingInvites, 2, 'inv1 and inv4 are pending and unexpired in ws1');
    assert.equal(policy.usedSeats, 4, 'owner + m1 + two pending invitations');
    assert.equal(policy.effectivePlan, 'free');
    assert.equal(policy.bypassed, false);
    // the invitation being accepted does not count against its own seat
    const accepting = await resolveWorkspaceSeatPolicy(db, 'ws1', ws, new Date('2026-12-21T00:00:00.000Z'), undefined, 'inv4');
    assert.equal(accepting.usedSeats, 3);
    // helper exported for the usage meter uses the same invite query
    const count = await pendingInviteSeats(db, 'ws1', q => q.get(), new Date('2026-12-21T00:00:00.000Z'));
    assert.equal(count, 2);
  });

  it('an expired grant does not widen seats before the sweep clears the mirrored plan', async () => {
    const db = fakeDb({
      grants: {
        g1: {
          uid: 'owner', scope: 'selected_workspaces', workspaceIds: ['ws1'], kind: 'complimentary',
          level: 'full', status: 'active', reason: 'expired not swept', grantedAt: '2026-01-01T00:00:00.000Z',
          expiresAt: '2026-06-01T00:00:00.000Z',
        },
      },
    });
    // the mirror still says enterprise; the grant expired in June
    const ws = { plan: 'enterprise', planBeforeGrant: 'free', uid: 'owner', members: ['owner', 'm1'] };
    const policy = await resolveWorkspaceSeatPolicy(db, 'ws1', ws, new Date('2026-12-21T00:00:00.000Z'));
    assert.equal(policy.effectivePlan, 'free', 'the expired grant is inert');
    assert.equal(policy.maxSeats, 1, 'the Free limit applies, not the mirrored enterprise 1,000 seats');
    assert.equal(policy.bypassed, false);
    // one occupied seat reaches the Free cap; the invitation/status surface reports the same 1
    const freeOwner = await resolveWorkspaceSeatPolicy(db, 'ws1', { ...ws, members: ['owner'] }, new Date('2026-12-21T00:00:00.000Z'));
    assert.equal(freeOwner.usedSeats, 1);
    assert.equal(freeOwner.maxSeats, 1);
    assert.equal(freeOwner.usedSeats >= freeOwner.maxSeats, true);
    const full = await resolveWorkspaceSeatPolicy(db, 'ws1', { ...ws, members: ['owner', 'm1', 'm2', 'm3', 'm4'] }, new Date('2026-12-21T00:00:00.000Z'));
    assert.equal(full.usedSeats, 5);
    assert.equal(full.usedSeats >= full.maxSeats, true);
  });

  it('an active covering grant waives the seat cap and keeps the plan meter it grants', async () => {
    const db = fakeDb({
      grants: {
        g1: {
          uid: 'owner', scope: 'all_owned_workspaces', kind: 'complimentary',
          level: 'pro', status: 'active', reason: 'future workspace covered', grantedAt: '2026-12-01T00:00:00.000Z',
          expiresAt: '2099-01-01T00:00:00.000Z',
        },
      },
    });
    // a workspace created after the grant is covered (A4)
    const ws = { plan: 'free', uid: 'owner', members: ['owner', 'm1', 'm2', 'm3', 'm4', 'm5'] };
    const policy = await resolveWorkspaceSeatPolicy(db, 'ws_new_after_grant', ws, new Date('2026-12-21T00:00:00.000Z'));
    assert.equal(policy.bypassed, true);
    assert.equal(policy.effectivePlan, 'pro');
    assert.equal(policy.maxSeats, 25);
  });
});
