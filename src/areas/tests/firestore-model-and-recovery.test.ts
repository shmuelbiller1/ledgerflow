/**
 * Browser DB model & realtime recovery unit tests (`SEC-13` zero-ceiling browser-db-function coverage + `F-13`).
 *
 * Exercises every exported primitive in `src/lib/db/firestoreModel.ts` (top-level collection/document path
 * boundaries, cryptographic autoId, immutable query builders, sentinel encoding for set/update, and RLS error
 * mapping) plus `reloadAfterOutage` in `src/lib/db/realtimeRecovery.ts`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  FirestoreError,
  arrayRemove,
  arrayUnion,
  autoId,
  collection,
  deleteField,
  doc,
  encodeSet,
  encodeUpdate,
  getFirestore,
  increment,
  limit,
  orderBy,
  query,
  serverTimestamp,
  toFirestoreError,
  updateArgsFrom,
  where,
} from '../lib/db/firestoreModel';
import { reloadAfterOutage } from '../lib/db/realtimeRecovery';

const fakeClient = (() => ({}) as unknown as SupabaseClient);

test('getFirestore returns a singleton for the default client and isolated instances for custom factories', () => {
  const db1 = getFirestore();
  const db2 = getFirestore();
  assert.equal(db1, db2);
  assert.equal(db1.type, 'firestore');

  const customA = getFirestore(fakeClient);
  const customB = getFirestore(() => ({}) as unknown as SupabaseClient);
  assert.notEqual(customA, db1);
  assert.notEqual(customA, customB);
});

test('collection and doc enforce top-level collection boundaries and generate 20-char autoIds', () => {
  const db = getFirestore(fakeClient);
  const wsCol = collection(db, '/workspaces/');
  assert.equal(wsCol.id, 'workspaces');
  assert.equal(wsCol.path, 'workspaces');

  assert.throws(
    () => collection(db, 'workspaces/ws_1/invoices'),
    (err: unknown) => err instanceof FirestoreError && err.code === 'invalid-argument',
  );
  assert.throws(
    () => collection(db, ''),
    (err: unknown) => err instanceof FirestoreError && err.code === 'invalid-argument',
  );

  const bySegments = doc(db, 'workspaces', 'ws_1');
  assert.equal(bySegments.path, 'workspaces/ws_1');
  assert.equal(bySegments.parent.id, 'workspaces');

  const generated = doc(wsCol);
  assert.match(generated.id, /^[A-Za-z0-9]{20}$/);

  const ids = new Set(Array.from({ length: 64 }, () => autoId()));
  assert.equal(ids.size, 64);

  assert.throws(
    () => doc(db, 'workspaces'),
    (err: unknown) => err instanceof FirestoreError && err.code === 'invalid-argument',
  );
  assert.throws(
    () => doc(db, 'workspaces/ws_1/nested/doc_1'),
    (err: unknown) => err instanceof FirestoreError && err.code === 'invalid-argument',
  );
});

test('query, where, orderBy, and limit compose immutably without mutating earlier queries', () => {
  const db = getFirestore(fakeClient);
  const txs = collection(db, 'transactions');

  const q1 = query(txs, where('workspaceId', '==', 'ws_1'));
  const q2 = query(q1, where('amountCents', '>=', 1000), orderBy('date', 'desc'), limit(25));
  const q3 = query(q2, orderBy('id'), limit(10));

  assert.equal(q1.filters.length, 1);
  assert.equal(q1.orders.length, 0);
  assert.equal(q1.limitCount, undefined);

  assert.deepEqual(q2.filters, [
    { field: 'workspaceId', op: '==', value: 'ws_1' },
    { field: 'amountCents', op: '>=', value: 1000 },
  ]);
  assert.deepEqual(q2.orders, [{ field: 'date', direction: 'desc' }]);
  assert.equal(q2.limitCount, 25);

  assert.deepEqual(q3.orders, [
    { field: 'date', direction: 'desc' },
    { field: 'id', direction: 'asc' },
  ]);
  assert.equal(q3.limitCount, 10);
});

test('encodeSet and encodeUpdate handle FieldValue sentinels and reject nested non-settable operators', () => {
  assert.equal(increment(5).isEqual(increment(5)), true);
  assert.equal(increment(5).isEqual(increment(3)), false);
  assert.equal(arrayUnion('a', 'b').isEqual(arrayUnion('a', 'b')), true);
  assert.equal(arrayRemove('x').isEqual(arrayUnion('x')), false);

  const fixedDate = new Date('2026-12-04T10:15:00.000Z');
  const merged = encodeSet(
    {
      title: 'Ledger',
      createdAt: serverTimestamp(),
      reviewedAt: fixedDate,
      obsolete: deleteField(),
      counter: increment(4),
      tags: arrayUnion('vip', 'tax'),
      cleared: arrayRemove('old'),
      ignored: undefined,
    },
    true,
  );
  assert.deepEqual(merged.unset, ['obsolete']);
  assert.equal(merged.data.title, 'Ledger');
  assert.equal(merged.data.reviewedAt, '2026-12-04T10:15:00.000Z');
  assert.equal(merged.data.counter, 4);
  assert.deepEqual(merged.data.tags, ['vip', 'tax']);
  assert.deepEqual(merged.data.cleared, []);
  assert.equal('ignored' in merged.data, false);
  assert.match(String(merged.data.createdAt), /^\d{4}-\d{2}-\d{2}T/);

  const replaced = encodeSet({ obsolete: deleteField(), title: 'Fresh' }, false);
  assert.deepEqual(replaced.unset, []);
  assert.deepEqual(replaced.data, { title: 'Fresh' });

  const upd = encodeUpdate(
    updateArgsFrom('name', ['Updated', 'gone', deleteField(), 'views', increment(2), 'addTags', arrayUnion('a'), 'dropTags', arrayRemove('b')]),
  );
  assert.deepEqual(upd.set, { name: 'Updated' });
  assert.deepEqual(upd.unset, ['gone']);
  assert.deepEqual(upd.inc, { views: 2 });
  assert.deepEqual(upd.union, { addTags: ['a'] });
  assert.deepEqual(upd.remove, { dropTags: ['b'] });
  assert.deepEqual(updateArgsFrom({ direct: true }, []), { direct: true });

  assert.throws(
    () => encodeUpdate({ nested: { bad: increment(1) } }),
    (err: unknown) => err instanceof FirestoreError && err.code === 'invalid-argument',
  );
});

test('toFirestoreError maps PostgreSQL RLS, not-found, and auth failures to canonical codes', () => {
  const rlsCode = toFirestoreError({ code: '42501', message: 'insufficient_privilege' }, 'workspaces/ws_2');
  assert.equal(rlsCode.code, 'permission-denied');
  assert.match(rlsCode.message, /workspaces\/ws_2/);

  const rlsText = toFirestoreError({ message: 'new row violates row-level security policy for table "invoices"' }, 'invoices/inv_1');
  assert.equal(rlsText.code, 'permission-denied');

  const missing = toFirestoreError({ code: 'P0002', message: 'no_data_found' }, 'bills/b_9');
  assert.equal(missing.code, 'not-found');

  const unauth = toFirestoreError({ code: 'PGRST301', message: 'JWT expired' }, 'transactions');
  assert.equal(unauth.code, 'unauthenticated');

  const fallback = toFirestoreError({}, 'customers/c_1');
  assert.equal(fallback.code, 'unknown');
  assert.equal(fallback.message, 'Database error (customers/c_1)');
});

test('F-13 reloadAfterOutage reloads once per outage and once on recovery subscription', () => {
  let reloads = 0;
  const onStatus = reloadAfterOutage(() => {
    reloads += 1;
  });

  // Initial healthy subscription does not trigger a duplicate catch-up reload.
  onStatus('SUBSCRIBED');
  assert.equal(reloads, 0);

  // Outage triggers one reload, and repeated failure states while still down do not spam reloads.
  onStatus('CHANNEL_ERROR');
  assert.equal(reloads, 1);
  onStatus('TIMED_OUT');
  onStatus('CLOSED');
  assert.equal(reloads, 1);

  // Re-subscribing after outage triggers the catch-up reload and resets outage state.
  onStatus('SUBSCRIBED');
  assert.equal(reloads, 2);
  onStatus('SUBSCRIBED');
  assert.equal(reloads, 2);

  // A subsequent outage triggers again cleanly.
  onStatus('TIMED_OUT');
  assert.equal(reloads, 3);
});
