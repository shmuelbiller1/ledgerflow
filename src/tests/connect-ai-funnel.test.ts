import test from 'node:test';
import assert from 'node:assert/strict';
import { recordConnectAiEvent } from '../areas/connect-ai/server/funnel';

test('Connect your AI counts store one anonymous row per person and stage, with no book data', async () => {
  const saved: Array<{ id: string; data: Record<string, unknown> }> = [];
  const db = {
    collection(name: string) {
      assert.equal(name, 'connectAiEvents');
      return {
        doc(id: string) {
          return { set: async (data: Record<string, unknown>) => { saved.push({ id, data }); } };
        },
      };
    },
  };
  await recordConnectAiEvent(db as never, 'books-1', 'person-1', 'seen');
  await recordConnectAiEvent(db as never, 'books-1', 'person-1', 'started');
  await recordConnectAiEvent(db as never, 'books-1', 'person-1', 'finished');

  assert.equal(saved.length, 3);
  assert.deepEqual(saved.map(row => row.data.stage), ['seen', 'started', 'finished']);
  assert.equal(new Set(saved.map(row => row.data.personKey)).size, 1);
  for (const row of saved) {
    assert.equal(row.data.personKey === 'person-1', false, 'the person id is stored only as a hash');
    assert.deepEqual(Object.keys(row.data).sort(), ['at', 'personKey', 'stage', 'workspaceId']);
    assert.equal('email' in row.data, false);
    assert.equal('amountCents' in row.data, false);
  }
});
