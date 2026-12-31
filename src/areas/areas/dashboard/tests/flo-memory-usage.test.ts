import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryUsage } from '../server/services/conversationStore';

/** OPEN-480: the settings screen shows what memory really sent, beside the estimate. A count only, this person only. */
function fakeDb(rows: Array<{ turns: number; tokens: string; last_at: string | null }>) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  return {
    calls,
    db: {
      tableSource: (collection: string) => `public."${collection}"`,
      query: async (sql: string, values: unknown[] = []) => { calls.push({ sql, values }); return { rows }; },
    } as never,
  };
}

test('memoryUsage counts only this person\'s settled turns that carried remembered history', async () => {
  const { db, calls } = fakeDb([{ turns: 3, tokens: '2400', last_at: '2026-12-30T10:00:00.000Z' }]);
  const usage = await memoryUsage(db, 'ws_1', 'u_1');
  assert.deepEqual(usage, { turns: 3, tokens: 2400, averageTokens: 800, lastUsedAt: '2026-12-30T10:00:00.000Z' });
  const sql = calls[0].sql;
  assert.match(sql, /workspace_id = \$1 and data->>'uid' = \$2/, 'scoped to the workspace and the person');
  assert.match(sql, /ASSISTANT_TURN/);
  assert.match(sql, /reserved' is distinct from 'true'/, 'a turn still running is not counted');
  assert.match(sql, /memoryHistoryTokens/, 'only turns that really sent history are counted');
  assert.deepEqual(calls[0].values, ['ws_1', 'u_1']);
});

test('memoryUsage says nothing was sent when there are no such turns', async () => {
  const { db } = fakeDb([{ turns: 0, tokens: '0', last_at: null }]);
  assert.deepEqual(await memoryUsage(db, 'ws_1', 'u_1'), { turns: 0, tokens: 0, averageTokens: 0, lastUsedAt: null });
});

test('memoryUsage averages across the turns that used it, not across all turns', async () => {
  const { db } = fakeDb([{ turns: 2, tokens: '1000', last_at: null }]);
  assert.equal((await memoryUsage(db, 'ws_1', 'u_1')).averageTokens, 500);
});
