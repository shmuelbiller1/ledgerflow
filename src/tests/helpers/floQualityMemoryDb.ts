/**
 * An in-memory Firestore double for the FLO-Q service and route tests.
 *
 * It supports what the quality service actually uses: documents in a Map, where-clauses with the usual
 * comparison operators on plain or dotted field paths, one orderBy, limit/offset, batch writes and a
 * single-document transaction. Writes honour `FieldValue.delete()` (a field disappears, as it does in
 * the real layer), which is what lets the retention sweep prove it never revisits a row it cleared.
 *
 * One copy for every FLO-Q test, so the store behaves the same in all of them.
 */
import type { Firestore } from '../../server/db/firestore';

export type Row = Record<string, unknown>;

/** A document reference as the double exposes it: the shape the service's writes need. */
export interface FakeDocRef {
  id: string;
  get: () => Promise<{ exists: boolean; id: string; data: () => Row | undefined; ref: FakeDocRef }>;
  set: (row: Row, options?: { merge?: boolean }) => Promise<void>;
  /** Firestore `update()`: dotted keys reach into the document and `FieldValue.delete()` removes the path. */
  update: (row: Row) => Promise<void>;
  delete: () => Promise<void>;
}

interface FakeSnapshot {
  docs: Array<{ id: string; exists: true; data: () => Row; ref: FakeDocRef }>;
}

const isDeleteSentinel = (value: unknown) => Boolean(value) && typeof value === 'object'
  && (value as { kind?: unknown }).kind === 'delete';

function readPath(row: Row, field: string): unknown {
  let current: unknown = row;
  for (const segment of field.split('.')) {
    if (!current || typeof current !== 'object') return undefined;
    current = (current as Row)[segment];
  }
  return current;
}

function writePath(row: Row, field: string, value: unknown): void {
  const segments = field.split('.');
  let target = row;
  for (const segment of segments.slice(0, -1)) {
    const next = target[segment];
    if (!next || typeof next !== 'object' || Array.isArray(next)) target[segment] = {};
    target = target[segment] as Row;
  }
  const key = segments.at(-1)!;
  if (value === undefined || isDeleteSentinel(value)) delete target[key];
  else target[key] = value;
}

function compare(left: unknown, right: unknown): number {
  if (left === right) return 0;
  if (left === undefined || left === null) return -1;
  if (right === undefined || right === null) return 1;
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  return String(left) < String(right) ? -1 : 1;
}

function matchesValue(actual: unknown, op: string, expected: unknown): boolean {
  if (op === '==') return actual === expected;
  if (op === '!=') return actual !== expected;
  if (op === 'in') return Array.isArray(expected) && expected.includes(actual);
  // A missing field never satisfies a range: the real layer leaves such documents out of the query.
  if (actual === undefined) return false;
  const order = compare(actual, expected);
  if (op === '<') return order < 0;
  if (op === '<=') return order <= 0;
  if (op === '>') return order > 0;
  if (op === '>=') return order >= 0;
  throw new Error(`Unsupported operator in the test double: ${op}`);
}

export interface FloQualityMemoryDb {
  db: Firestore;
  rows: (collection: string) => Map<string, Row>;
}

export function floQualityMemoryDb(): FloQualityMemoryDb {
  const store = new Map<string, Map<string, Row>>();
  const rows = (collection: string): Map<string, Row> => {
    if (!store.has(collection)) store.set(collection, new Map());
    return store.get(collection)!;
  };

  interface Filter { field: string; op: string; value: unknown }
  interface QueryState { filters: Filter[]; order?: { field: string; direction: 'asc' | 'desc' }; max?: number; skip?: number }

  const applyWrite = (previous: Row | undefined, row: Row, merge: boolean): Row => {
    const next: Row = merge ? { ...(previous ?? {}) } : {};
    for (const [key, value] of Object.entries(row)) {
      // A dotted key is a nested write, exactly as the real layer reads it; a plain key replaces its branch.
      if (key.includes('.')) writePath(next, key, value);
      else if (value === undefined || isDeleteSentinel(value)) delete next[key];
      else next[key] = value;
    }
    return next;
  };

  const docRef = (collection: string, id: string): FakeDocRef => ({
    id,
    get: async () => {
      const row = rows(collection).get(id);
      return { exists: Boolean(row), id, data: () => row, ref: docRef(collection, id) };
    },
    set: async (row: Row, options?: { merge?: boolean }) => {
      rows(collection).set(id, applyWrite(rows(collection).get(id), row, options?.merge === true));
    },
    update: async (row: Row) => {
      const existing = rows(collection).get(id);
      if (!existing) throw new Error(`No document to update: ${collection}/${id}`);
      // No deep merge here: an object value replaces its whole branch, exactly as `lf_set_path` does.
      const next: Row = { ...existing };
      for (const [key, value] of Object.entries(row)) writePath(next, key, value);
      rows(collection).set(id, next);
    },
    delete: async () => { rows(collection).delete(id); },
  });

  const query = (collection: string, incoming?: QueryState) => {
    const state: QueryState = incoming ?? { filters: [] };
    const api = {
      where: (field: string, op: string, value: unknown) => query(collection, { ...state, filters: [...state.filters, { field, op, value }] }),
      orderBy: (field: string, direction: 'asc' | 'desc' = 'asc') => query(collection, { ...state, order: { field, direction } }),
      limit: (count: number) => query(collection, { ...state, max: count }),
      offset: (count: number) => query(collection, { ...state, skip: count }),
      get: async (): Promise<FakeSnapshot> => {
        let docs = [...rows(collection).entries()]
          .filter(([, row]) => state.filters.every(filter => matchesValue(readPath(row, filter.field), filter.op, filter.value)));
        if (state.order) {
          const { field, direction } = state.order;
          docs = docs.sort(([leftId, left], [rightId, right]) => {
            // `__name__` is the document key, as it is in Firestore and in the PostgreSQL layer.
            const order = field === '__name__'
              ? compare(leftId, rightId)
              : compare(readPath(left, field), readPath(right, field));
            return direction === 'desc' ? -order : order;
          });
        }
        if (state.skip) docs = docs.slice(state.skip);
        if (state.max !== undefined) docs = docs.slice(0, state.max);
        return { docs: docs.map(([id, row]) => ({ id, exists: true as const, data: () => row, ref: docRef(collection, id) })) };
      },
    };
    return api;
  };

  const collection = (name: string) => ({
    ...query(name),
    doc: (id: string) => docRef(name, id),
    where: (field: string, op: string, value: unknown) => query(name, { filters: [{ field, op, value }] }),
  });

  const db = {
    collection,
    batch: () => {
      const work: Array<() => Promise<void>> = [];
      return {
        set: (ref: FakeDocRef, row: Row, options?: { merge?: boolean }) => { work.push(() => ref.set(row, options)); },
        delete: (ref: FakeDocRef) => { work.push(() => ref.delete()); },
        commit: async () => { for (const step of work) await step(); },
      };
    },
    runTransaction: async (work: (tx: {
      get: (ref: { get: () => Promise<unknown> }) => Promise<unknown>;
      set: (ref: FakeDocRef, row: Row, options?: { merge?: boolean }) => Promise<void>;
      delete: (ref: FakeDocRef) => Promise<void>;
    }) => Promise<unknown>) => work({
      get: ref => ref.get(),
      set: (ref, row, options) => ref.set(row, options),
      delete: ref => ref.delete(),
    }),
  } as unknown as Firestore;

  return { db, rows };
}
