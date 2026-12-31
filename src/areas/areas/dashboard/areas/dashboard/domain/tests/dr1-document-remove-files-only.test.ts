/**
 * DR1 (#1322): `document.remove` may delete only files. The shared `documents` collection also holds time
 * entries, hourly rates, journal templates, approval stages and other `kind`-marked rows, which a bookkeeper
 * could previously delete through this command.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { documentRemoveCommand } from '../server/commands/attachments';

const workspaceId = 'ws_dr1';
function ctxWith(rows: Record<string, Record<string, unknown>>) {
  const deleted: string[] = [];
  const doc = (id: string) => ({ id, get: async () => ({ exists: id in rows, data: () => rows[id] }) });
  const db = { collection: (name: string) => { assert.equal(name, 'documents'); return { doc }; } };
  const tx = { get: async (ref: { get: () => Promise<unknown> }) => ref.get(), delete: (ref: { id: string }) => { deleted.push(ref.id); } };
  const ctx = { db, workspaceId, role: 'bookkeeper', actor: 'bk_1', afterCommit: () => {} } as unknown as Parameters<typeof documentRemoveCommand.handler>[0];
  return { ctx, tx: tx as unknown as Parameters<typeof documentRemoveCommand.handler>[1], deleted };
}

test('DR1: document.remove refuses every kind-marked row and still removes a plain file', async () => {
  const rows: Record<string, Record<string, unknown>> = {
    file_1: { workspaceId, uid: 'someone', name: 'receipt.pdf' },
    time_1: { workspaceId, uid: 'someone', kind: 'timeEntry', status: 'invoiced' },
    rates: { workspaceId, kind: 'timeRates' },
    tpl_1: { workspaceId, kind: 'journalTemplate' },
    stage_1: { workspaceId, kind: 'recordStage' },
  };
  const { ctx, tx, deleted } = ctxWith(rows);
  for (const id of ['time_1', 'rates', 'tpl_1', 'stage_1']) {
    await assert.rejects(documentRemoveCommand.handler(ctx, tx, { id }), (e: { code?: string }) => e.code === 'NOT_A_FILE', id);
    await assert.rejects(documentRemoveCommand.preview!(ctx, { id }), (e: { code?: string }) => e.code === 'NOT_A_FILE', `${id} preview`);
  }
  assert.deepEqual(deleted, []);
  await documentRemoveCommand.handler(ctx, tx, { id: 'file_1' });
  assert.deepEqual(deleted, ['file_1']);
});
