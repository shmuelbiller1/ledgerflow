import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncAllSteps } from '../areas/banking/domain/bankSyncSteps';
import { readSyncPages } from '../server/routes/plaidRoutes';

// AU-1: /transactions/sync is read page by page from the saved cursor; the new cursor comes back
// only when every page arrived, and a mid-read change restarts from the same starting cursor.
type Page = { added: unknown[]; modified: unknown[]; removed: { transaction_id?: string }[]; next_cursor: string; has_more: boolean };
const page = (p: Partial<Page>): { data: Page } => ({ data: { added: [], modified: [], removed: [], next_cursor: '', has_more: false, ...p } });

test('all pages are read, from the saved cursor, and the last cursor is returned', async () => {
  const seen: (string | undefined)[] = [];
  const pages = [page({ added: [{ id: 'a' }], next_cursor: 'c1', has_more: true }), page({ modified: [{ id: 'm' }], removed: [{ transaction_id: 'r' }], next_cursor: 'c2' })];
  const call = async (req: { cursor?: string }) => { seen.push(req.cursor); return pages.shift()!; };
  const out = await readSyncPages(call as never, 'tok', 'c0');
  assert.deepEqual(seen, ['c0', 'c1']);
  assert.deepEqual(out, { added: [{ id: 'a' }], modified: [{ id: 'm' }], removed: ['r'], cursor: 'c2', more: false, startedOver: false });
});

test('a change during paging throws the partial pages away and starts again from the same cursor', async () => {
  const seen: (string | undefined)[] = [];
  let calls = 0;
  const call = async (req: { cursor?: string }) => {
    seen.push(req.cursor);
    calls += 1;
    if (calls === 1) return page({ added: [{ id: 'old' }], next_cursor: 'x', has_more: true });
    if (calls === 2) throw Object.assign(new Error('mutation'), { response: { data: { error_code: 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' } } });
    return page({ added: [{ id: 'new' }], next_cursor: 'done' });
  };
  const out = await readSyncPages(call as never, 'tok', undefined);
  assert.deepEqual(seen, [undefined, 'x', undefined]);
  assert.deepEqual(out.added, [{ id: 'new' }], 'nothing from the half-read run');
  assert.equal(out.cursor, 'done');
});

test('another error is passed on and no cursor comes back', async () => {
  const call = async () => { throw Object.assign(new Error('x'), { response: { data: { error_code: 'ITEM_LOGIN_REQUIRED' } } }); };
  await assert.rejects(readSyncPages(call as never, 'tok', 'c0'));
});

// LB-09: a history longer than one request can hold is read in steps, each keeping its place
test('a long history is read step by step; a change part-way starts over from where the whole read began', async () => {
  const seen: (string | undefined)[] = [];
  const at = (cursor?: string) => Number((cursor || 'c0').slice(1));
  let changed = false;
  const call = async (req: { cursor?: string }) => {
    seen.push(req.cursor);
    if (changed) { changed = false; throw Object.assign(new Error('mutation'), { response: { data: { error_code: 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' } } }); }
    const n = at(req.cursor) + 1;
    return page({ added: [{ id: `t${n}` }], next_cursor: `c${n}`, has_more: n < 5 });
  };
  const first = await readSyncPages(call as never, 'tok', undefined, '', 2);
  assert.deepEqual([first.added.length, first.cursor, first.more], [2, 'c2', true]);
  const second = await readSyncPages(call as never, 'tok', first.cursor, '', 2);
  assert.deepEqual([second.cursor, second.more], ['c4', true]);
  const third = await readSyncPages(call as never, 'tok', second.cursor, '', 2);
  assert.deepEqual([third.added, third.cursor, third.more], [[{ id: 't5' }], 'c5', false]);
  changed = true; seen.length = 0;
  const again = await readSyncPages(call as never, 'tok', 'c4', '', 2);
  assert.deepEqual(seen, ['c4', undefined, 'c1']);
  assert.deepEqual([again.cursor, again.more, again.startedOver, first.startedOver], ['c2', true, true, false]);
});

test('a bank that says "more" without moving on is an error, not an endless read', async () => {
  const call = async () => page({ next_cursor: 'same', has_more: true });
  await assert.rejects(readSyncPages(call as never, 'tok', 'same'), /did not move on/);
});

test('one press of Sync asks again until every step is in, only for the banks that have more', async () => {
  const bank = (bankId: string) => ({ bankId, institutionName: bankId });
  const answers = [
    { success: true, synced: 1, storedLines: 2500, more: [bank('long'), bank('later')], needsReconnect: [bank('expired')] },
    { success: true, synced: 2, storedLines: 2400, more: [bank('long')], failed: [] },
    { success: false, synced: 1, storedLines: 0, more: [], busy: [bank('other')] },
  ];
  const asked: Array<string[] | undefined> = [];
  const all = await syncAllSteps(async bankIds => { asked.push(bankIds); return answers[asked.length - 1]; });
  assert.deepEqual(asked, [undefined, ['long', 'later'], ['long']]);
  assert.deepEqual([all.storedLines, all.success, all.needsReconnect, all.busy, all.more], [4900, true, [bank('expired')], [bank('other')], []], 'what the first step said is not lost');
  const late = [{ success: true, synced: 1, more: [bank('long')] }, { success: true, synced: 5, storedLines: 12, more: [] }];
  assert.equal((await syncAllSteps(async () => late.shift()!)).storedLines, 12, 'a number only a later step gives is not lost');
  let calls = 0;
  await syncAllSteps(async () => { calls += 1; return { synced: calls === 1 ? 1 : 0, busy: [bank('long')], more: [bank('long')] }; });
  assert.equal(calls, 2, 'a busy bank is not asked in a loop');
  assert.deepEqual(await syncAllSteps(async () => ({ error: 'no' })), { error: 'no', more: undefined });
});
