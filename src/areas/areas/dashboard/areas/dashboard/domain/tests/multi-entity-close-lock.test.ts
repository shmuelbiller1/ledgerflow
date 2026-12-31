/**
 * #1319 review finding 1 and 2:
 * - Path B per-world close and lock inside one workspace: close one world, a posting to that
 *   world is refused and a posting to another open world succeeds; whole-workspace close still
 *   locks every world; reopen one world; drafts tagged to another world do not block the close.
 * - Path A bulk cross-workspace operations on an 18-entity group: close-status view and batch
 *   close, authorized per workspace, with refusals isolated per workspace.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { MemoryDb, owner, seedWorkspace } from './helpers/commandTestUtils';
import type { Firestore } from '../server/db/firestore';
import { closePeriod, partialUnlock, reopenPeriod, PeriodCloseError } from '../server/services/periodCloseService';
import { batchWrites } from '../server/services/ledgerBatchUpdate';
import { periodRelockCommand } from '../server/commands/periods';
import { closeGroupPeriods, groupCloseStatus } from '../server/services/groupBulkService';
import { TransactionValidator } from '../kernel/validation/TransactionValidator';
import { monthCloseState, postingLock } from '../lib/periodLock';

process.env.SYSTEM_SALT ||= 'test-ledgerflow-salt-32b-deterministic';

const db = (memory: MemoryDb) => memory as unknown as Firestore;

const worldWs = {
  uid: owner.uid,
  members: [owner.uid],
  currency: 'USD',
  timezone: 'UTC',
  dimensions: [{ id: 'world', name: 'Entity', isWorld: true }],
};

function accountsMap() {
  return new Map([
    ['cash', { id: 'cash', name: 'Cash', workspaceId: 'ws-world', type: 'asset' }],
    ['rev', { id: 'rev', name: 'Sales', workspaceId: 'ws-world', type: 'revenue' }],
  ]);
}

function posting(world: string, date = '2026-10-15') {
  return {
    id: `t-${crypto.randomBytes(3).toString('hex')}`,
    date,
    description: 'October entry',
    dimensions: { world },
    lines: [
      { id: 'l1', accountId: 'cash', amountCents: 100, dimensions: { world } },
      { id: 'l2', accountId: 'rev', amountCents: -100, dimensions: { world } },
    ],
  };
}

async function validate(memory: MemoryDb, world: string, date = '2026-10-15') {
  const wsData = memory.read('workspaces/ws-world')!;
  return TransactionValidator.validateAndPrepare(posting(world, date), {
    workspaceId: 'ws-world', user: { uid: owner.uid }, wsData: wsData as never, accountsMap: accountsMap(),
  });
}

describe('Path B per-world close and lock (#1319)', () => {
  test('closing one world locks only that world; postings to another open world still succeed', async () => {
    const memory = new MemoryDb();
    seedWorkspace(memory, 'ws-world', worldWs);
    memory.seed('transactions/draft-west', {
      workspaceId: 'ws-world', date: '2026-10-06', status: 'draft', number: 'D-1',
      dimensions: { world: 'west' }, lines: [{ accountId: 'cash', amountCents: 1, dimensions: { world: 'west' } }],
    });

    // Close east alone. The west draft does not block it.
    const closed = await closePeriod(db(memory), { workspaceId: 'ws-world', uid: owner.uid, email: owner.email, month: '2026-10', mode: 'hard', world: 'east' });
    assert.equal(closed.world, 'east');
    assert.equal(closed.softLockDate, '2026-10-31');

    const ws = memory.read('workspaces/ws-world')!;
    assert.equal(ws.lockDate, undefined, 'the whole book stays open');
    assert.deepEqual((ws.worldPeriodLocks as Record<string, { lockDate?: string }>).east.lockDate, '2026-10-31');
    assert.equal(monthCloseState('2026-10', ws as never, 'east'), 'hard');
    assert.equal(monthCloseState('2026-10', ws as never, 'west'), 'open');
    assert.deepEqual(postingLock('2026-10-15', ws as never, owner.uid, ['east']), { kind: 'hard', through: '2026-10-31', world: 'east' });
    assert.equal(postingLock('2026-10-15', ws as never, owner.uid, ['west']), null);

    // The real transaction validator refuses east and accepts west.
    await assert.rejects(validate(memory, 'east'), /Period Locked: 2026-10-15 is in a closed period for world east \(closed through 2026-10-31\)/);
    const ok = await validate(memory, 'west');
    assert.equal(ok.date, '2026-10-15');

    // Closing west now is refused because its own draft is still open.
    await assert.rejects(
      closePeriod(db(memory), { workspaceId: 'ws-world', uid: owner.uid, month: '2026-10', mode: 'soft', world: 'west' }),
      (error: unknown) => error instanceof PeriodCloseError && error.status === 409 && /1 draft is dated in the period being closed/.test(error.message),
    );

    // Reopen east alone: it opens for posting, west was never closed.
    await reopenPeriod(db(memory), { workspaceId: 'ws-world', uid: owner.uid, email: owner.email, month: '2026-10', reason: 'Late statement from east LLC', world: 'east' });
    const reopened = memory.read('workspaces/ws-world')!;
    assert.equal(monthCloseState('2026-10', reopened as never, 'east'), 'open');
    const eastAgain = await validate(memory, 'east');
    assert.equal(eastAgain.date, '2026-10-15');
  });

  test('whole-workspace close still locks every world at once', async () => {
    const memory = new MemoryDb();
    seedWorkspace(memory, 'ws-world', worldWs);
    const closed = await closePeriod(db(memory), { workspaceId: 'ws-world', uid: owner.uid, email: owner.email, month: '2026-10', mode: 'hard' });
    assert.equal(closed.softLockDate, '2026-10-31');
    assert.equal((closed as { world?: string }).world, undefined);
    await assert.rejects(validate(memory, 'east'), /in a closed period \(closed through 2026-10-31\)/);
    await assert.rejects(validate(memory, 'west'), /in a closed period \(closed through 2026-10-31\)/);
    // In a month the whole book closed, a per-world close is refused and cannot loosen it.
    await assert.rejects(
      closePeriod(db(memory), { workspaceId: 'ws-world', uid: owner.uid, month: '2026-10', mode: 'soft', world: 'east' }),
      /2026-10 for world east is already closed/,
    );
  });

  test('a per-world soft close keeps the workspace role rule: owners and accountants post, bookkeepers do not', () => {
    const ws = {
      uid: 'owner-1', roles: { 'acct-1': 'accountant', 'book-1': 'bookkeeper' },
      worldPeriodLocks: { east: { softLockDate: '2026-10-31', updatedAt: '2026-11-01' } },
    };
    assert.equal(postingLock('2026-10-15', ws, 'owner-1', ['east']), null);
    assert.equal(postingLock('2026-10-15', ws, 'acct-1', ['east']), null);
    assert.deepEqual(postingLock('2026-10-15', ws, 'book-1', ['east']), { kind: 'soft', through: '2026-10-31', world: 'east' });
    assert.equal(postingLock('2026-10-15', ws, 'book-1', ['west']), null, 'another world is not soft-closed');
  });

  test('a batch update cannot change an entry in a closed world, from either its stored or proposed world', async () => {
    const memory = new MemoryDb();
    seedWorkspace(memory, 'ws-world', worldWs);
    memory.seed('transactions/t-east', {
      workspaceId: 'ws-world', date: '2026-10-15', status: 'completed', description: 'old', number: 'JE-1',
      dimensions: { world: 'east' }, lines: [{ accountId: 'cash', amountCents: 100, dimensions: { world: 'east' } }, { accountId: 'rev', amountCents: -100, dimensions: { world: 'east' } }],
    });
    memory.seed('transactions/t-west', {
      workspaceId: 'ws-world', date: '2026-10-15', status: 'completed', description: 'old', number: 'JE-2',
      dimensions: { world: 'west' }, lines: [{ accountId: 'cash', amountCents: 100, dimensions: { world: 'west' } }, { accountId: 'rev', amountCents: -100, dimensions: { world: 'west' } }],
    });
    await closePeriod(db(memory), { workspaceId: 'ws-world', uid: owner.uid, email: owner.email, month: '2026-10', mode: 'hard', world: 'east' });
    await assert.rejects(
      batchWrites(db(memory), { workspaceId: 'ws-world', uid: owner.uid }, [{ id: 't-east', data: { description: 'changed' } }]),
      /closed period for world east/,
    );
    // Moving an open-world entry into the closed world is refused too.
    await assert.rejects(
      batchWrites(db(memory), { workspaceId: 'ws-world', uid: owner.uid }, [{ id: 't-west', data: { dimensions: { world: 'east' } } }]),
      /closed period for world east/,
    );
    const ok = await batchWrites(db(memory), { workspaceId: 'ws-world', uid: owner.uid }, [{ id: 't-west', data: { description: 'changed' } }]);
    assert.equal(ok.updated, 1);
    assert.equal(memory.read('transactions/t-east')!.description, 'old');
    assert.equal(memory.read('transactions/t-west')!.description, 'changed');
  });

  test('an accountant cannot reopen a hard-closed world after the owner partially unlocked it; relock forwards the world', async () => {
    const memory = new MemoryDb();
    seedWorkspace(memory, 'ws-world', { ...worldWs, members: [owner.uid, 'acct-1'], roles: { 'acct-1': 'accountant' } });
    await closePeriod(db(memory), { workspaceId: 'ws-world', uid: owner.uid, email: owner.email, month: '2026-10', mode: 'hard', world: 'east' });
    await partialUnlock(db(memory), { workspaceId: 'ws-world', uid: owner.uid, email: owner.email, fromDate: '2026-10-05', toDate: '2026-10-06', reason: 'Fix one entry', world: 'east' });
    await assert.rejects(
      reopenPeriod(db(memory), { workspaceId: 'ws-world', uid: 'acct-1', month: '2026-10', reason: 'Late statement', world: 'east' }),
      (error: unknown) => error instanceof PeriodCloseError && error.status === 403,
    );
    assert.equal(monthCloseState('2026-10', memory.read('workspaces/ws-world') as never, 'east'), 'partly-open', 'the failed reopen changed nothing');

    const ctx = {
      db: db(memory), workspace: memory.read('workspaces/ws-world'), workspaceId: 'ws-world', actor: owner.uid, email: owner.email,
      role: 'owner', user: owner, afterCommit() {},
    } as never;
    await periodRelockCommand.handler(ctx, undefined as never, { world: 'east' });
    const ws = memory.read('workspaces/ws-world')!;
    assert.equal((ws.worldPeriodLocks as Record<string, { lockException?: unknown }>).east.lockException, null);
    assert.equal(monthCloseState('2026-10', ws as never, 'east'), 'hard');
  });

  test('closing a world needs a world axis and a real world value', async () => {
    const memory = new MemoryDb();
    seedWorkspace(memory, 'ws-world', { ...worldWs, dimensions: [] });
    await assert.rejects(
      closePeriod(db(memory), { workspaceId: 'ws-world', uid: owner.uid, month: '2026-10', mode: 'soft', world: 'east' }),
      /no world axis/,
    );
    seedWorkspace(memory, 'ws-world', { ...worldWs, dimensions: [{ id: 'region', name: 'Region' }] });
    await assert.rejects(
      closePeriod(db(memory), { workspaceId: 'ws-world', uid: owner.uid, month: '2026-10', mode: 'soft', world: 'east' }),
      /no world axis/,
    );
  });
});

describe('Path A bulk cross-workspace close for an 18-entity group (#1319)', () => {
  async function seedGroup() {
    const memory = new MemoryDb();
    const ids = Array.from({ length: 18 }, (_, i) => `ws_${String(i + 1).padStart(2, '0')}`);
    for (const [index, id] of ids.entries()) {
      const n = index + 1;
      const fields: Record<string, unknown> = { name: `LLC ${n}`, timezone: 'UTC' };
      if (n === 3) {
        fields.uid = 'other-owner';
        fields.members = ['other-owner'];
      } else if (n === 9) {
        fields.uid = 'other-owner';
        fields.members = [owner.uid];
        fields.roles = { [owner.uid]: 'bookkeeper' };
      } else if (n === 7) {
        fields.lockDate = '2026-10-31';
        fields.softLockDate = '2026-10-31';
      }
      seedWorkspace(memory, id, fields);
    }
    // ws_05 has a draft in October, so its close must fail on its own.
    memory.seed('transactions/draft-05', { workspaceId: 'ws_05', date: '2026-10-10', status: 'draft', number: 'D-5' });
    memory.seed('workspaceGroups/grp18', {
      name: '18 LLCs', ownerUid: owner.uid, ownerEmail: owner.email, workspaceIds: ids,
    });
    return { memory, ids };
  }

  test('status view lists all 18 workspaces with each close state and what the caller can close', async () => {
    const { memory, ids } = await seedGroup();
    const status = await groupCloseStatus(db(memory), { uid: owner.uid, groupId: 'grp18', month: '2026-10' });
    assert.equal(status.rows.length, 18);
    assert.deepEqual(status.rows.map(r => r.workspaceId), ids);
    const byId = Object.fromEntries(status.rows.map(r => [r.workspaceId, r]));
    assert.equal(byId.ws_01.state, 'open');
    assert.equal(byId.ws_01.canClose, true);
    assert.equal(byId.ws_03.state, null);
    assert.equal(byId.ws_03.name, '');
    assert.equal(byId.ws_03.canClose, false);
    assert.equal(byId.ws_03.reason, 'not_open');
    assert.equal(byId.ws_05.state, 'open');
    assert.equal(byId.ws_07.state, 'hard');
    assert.equal(byId.ws_07.canClose, false);
    assert.equal(byId.ws_07.reason, 'already_closed');
    assert.equal(byId.ws_09.state, 'open');
    assert.equal(byId.ws_09.canClose, false);
    assert.equal(byId.ws_09.reason, 'role');
    assert.equal(status.closed, 1);
    assert.equal(status.open, 16);
    assert.equal(status.notOpen, 1);
  });

  test('batch hard close closes only authorized ready workspaces, refuses the rest per workspace, and audits each close', async () => {
    const { memory, ids } = await seedGroup();
    const result = await closeGroupPeriods(db(memory), {
      uid: owner.uid, email: owner.email, groupId: 'grp18', month: '2026-10', mode: 'hard', workspaceIds: ids,
    });
    const byId = Object.fromEntries(result.results.map(r => [r.workspaceId, r]));
    assert.equal(result.closed, 14, '18 minus non-member, bookkeeper, draft, and already closed');
    assert.equal(result.refused, 4);
    assert.equal(byId.ws_01.status, 'closed');
    assert.equal(byId.ws_02.status, 'closed');
    assert.equal(byId.ws_03.status, 'refused');
    assert.equal(byId.ws_03.code, 'ROLE_REQUIRED');
    assert.equal(byId.ws_05.status, 'refused');
    assert.match(String(byId.ws_05.reason), /1 draft is dated in the period/);
    assert.equal(byId.ws_07.status, 'refused');
    assert.equal(byId.ws_07.code, 'CONFLICT');
    assert.equal(byId.ws_09.status, 'refused');
    assert.equal(byId.ws_09.code, 'ROLE_REQUIRED');

    for (const id of ids) {
      const ws = memory.read(`workspaces/${id}`)!;
      if (id === 'ws_07') {
        assert.equal(ws.lockDate, '2026-10-31', 'an already closed workspace is left as it was');
      } else if (['ws_03', 'ws_05', 'ws_09'].includes(id)) {
        // Refused workspaces were not silently changed by the other closes.
        assert.notEqual(ws.lockDate, '2026-10-31', `${id} stays as it was`);
      } else {
        assert.equal(ws.lockDate, '2026-10-31', `${id} closed`);
        assert.equal(ws.softLockDate, '2026-10-31', `${id} soft lock also set`);
      }
    }
    const audits = memory.entries('auditLogs').filter(row => row.data.action === 'PERIOD_CLOSED');
    assert.equal(audits.length, 14, 'one close audit row per closed workspace');
    assert.deepEqual(new Set(audits.map(row => row.data.workspaceId)), new Set(ids.filter(id => !['ws_03', 'ws_05', 'ws_07', 'ws_09'].includes(id))));
    assert.ok(!audits.some(row => ['ws_03', 'ws_05', 'ws_07', 'ws_09'].includes(String(row.data.workspaceId))), 'no audit row for refused workspaces');
  });

  test('a selected subset closes only those workspaces; a non-member id is refused, and a stranger cannot read or run the group', async () => {
    const { memory } = await seedGroup();
    const subset = await closeGroupPeriods(db(memory), {
      uid: owner.uid, email: owner.email, groupId: 'grp18', month: '2026-10', mode: 'soft', workspaceIds: ['ws_01', 'ws_02', 'ws_99'],
    });
    assert.deepEqual(subset.results.map(r => [r.workspaceId, r.status]), [['ws_01', 'closed'], ['ws_02', 'closed'], ['ws_99', 'refused']]);
    assert.equal(subset.results[2].code, 'NOT_IN_GROUP');
    assert.equal(memory.read('workspaces/ws_04')!.softLockDate, undefined, 'an unselected member stays open');
    assert.equal(memory.read('workspaces/ws_01')!.lockDate, undefined, 'a soft close does not hard close');

    await assert.rejects(groupCloseStatus(db(memory), { uid: 'stranger', groupId: 'grp18', month: '2026-10' }), /Group not found/);
    await assert.rejects(
      closeGroupPeriods(db(memory), { uid: 'stranger', groupId: 'grp18', month: '2026-10', mode: 'hard', workspaceIds: ['ws_01'] }),
      /Group not found/,
    );
    assert.equal(memory.read('workspaces/ws_01')!.lockDate, undefined);
  });
});
