/**
 * Firestore-compatible data layer on Supabase (browser).
 *
 * Exposes the subset of the `firebase/firestore` API the app uses, so screens keep their code:
 * collection, doc, query, where, orderBy, limit, getDoc(s), setDoc, updateDoc, addDoc,
 * deleteDoc, onSnapshot, writeBatch, runTransaction, serverTimestamp, deleteField,
 * increment, arrayUnion, arrayRemove.
 *
 * Every collection is a Postgres table { id, data jsonb, workspace_id }. Reads go through
 * PostgREST with row level security; writes go through the lf_set / lf_update / lf_delete /
 * lf_batch database functions (see supabase/migrations), which keep Firestore semantics.
 * Live updates use Supabase Realtime plus an immediate local refresh after our own writes.
 */
import { recordRead } from './readCounter';
import { changedSince, latestUpdate, mergeChanges } from './liveQuery';
import type { LiveRow } from './liveQuery';
import { guestSession, assertGuestSession, readGuestTable, queryGuestRows, guestRpc, subscribeGuestDatabase } from './guestDatabase';
import { reloadAfterOutage } from './realtimeRecovery';
import {
  CollectionReference,
  DocumentReference,
  DocumentSnapshot,
  FirestoreError,
  Query,
  QueryDocumentSnapshot,
  QuerySnapshot,
  autoId,
  encodeSet,
  encodeUpdate,
  query,
  toFirestoreError,
  updateArgsFrom,
  type DbError,
  type DocumentData,
  type Filter,
  type Firestore,
  type Unsubscribe,
} from './firestoreModel';

export {
  FirestoreError,
  getFirestore,
  FieldValue,
  serverTimestamp,
  deleteField,
  increment,
  arrayUnion,
  arrayRemove,
  CollectionReference,
  DocumentReference,
  Query,
  where,
  orderBy,
  limit,
  collection,
  doc,
  query,
  autoId,
  DocumentSnapshot,
  QueryDocumentSnapshot,
  QuerySnapshot,
} from './firestoreModel';
export type {
  DocumentData,
  WhereFilterOp,
  OrderByDirection,
  Unsubscribe,
  Firestore,
  QueryConstraint,
} from './firestoreModel';

import { readForRole } from './viewOnlyReads';

const localListeners = new Map<string, Set<(deletedIds: string[]) => void>>();

/** Our own writes refresh the live lists at once; deletes say which rows went. */
function notifyLocalWrite(tables: Iterable<string>, deleted: Array<{ table: string; id: string }> = []): void {
  for (const t of new Set(tables)) {
    const ids = deleted.filter(d => d.table === t).map(d => d.id);
    localListeners.get(t)?.forEach(fn => fn(ids));
  }
}

async function rpc(db: Firestore, fn: string, args: Record<string, unknown>, path: string, expected: object | null): Promise<void> {
  if (expected || guestSession()) {
    assertGuestSession(expected);
    guestRpc(fn, args, expected!);
    return;
  }
  const operations = fn === 'lf_batch' ? args.p_ops as Array<Record<string, unknown>> : [{ table: args.p_table, id: args.p_id, data: args.p_data ?? args.p_set }];
  if (operations.some(op => (op.data as DocumentData | undefined)?.workspaceId === 'guest' || (op.table === 'workspaces' && op.id === 'guest'))) throw new FirestoreError('failed-precondition', 'The sample company is closed.');
  const { error } = await db.client().rpc(fn, args);
  if (error) throw toFirestoreError(error, path);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

function jsonPath(field: string, asText: boolean): string {
  const parts = field.split('.');
  if (parts.length === 1) return `data${asText ? '->>' : '->'}${parts[0]}`;
  const last = parts.pop();
  return `data->${parts.join('->')}${asText ? '->>' : '->'}${last}`;
}

function columnFor(field: string, value: unknown): string {
  if (field === 'workspaceId') return 'workspace_id';
  if (field === '__name__' || field === 'id') return 'id';
  const asText = typeof value === 'string' || (Array.isArray(value) && typeof value[0] === 'string');
  return jsonPath(field, asText);
}

function pgList(values: unknown[]): string {
  return `(${values.map(v => (typeof v === 'string'
    ? `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    : String(v))).join(',')})`;
}

// Loose builder type: PostgREST filter builders are chainable and share these methods.
interface FilterBuilder {
  eq(c: string, v: unknown): FilterBuilder;
  neq(c: string, v: unknown): FilterBuilder;
  lt(c: string, v: unknown): FilterBuilder;
  lte(c: string, v: unknown): FilterBuilder;
  gt(c: string, v: unknown): FilterBuilder;
  gte(c: string, v: unknown): FilterBuilder;
  in(c: string, v: unknown[]): FilterBuilder;
  is(c: string, v: null): FilterBuilder;
  not(c: string, op: string, v: unknown): FilterBuilder;
  filter(c: string, op: string, v: unknown): FilterBuilder;
  or(expr: string): FilterBuilder;
  order(c: string, opts: { ascending: boolean; nullsFirst?: boolean }): FilterBuilder;
  range(from: number, to: number): FilterBuilder;
  then: PromiseLike<{ data: unknown; error: DbError | null }>['then'];
}

function applyFilter(b: FilterBuilder, f: Filter): FilterBuilder {
  const col = columnFor(f.field, f.value);
  switch (f.op) {
    case '==': return f.value === null ? b.is(jsonPath(f.field, true), null) : b.eq(col, f.value);
    case '!=': return f.value === null ? b.not(jsonPath(f.field, true), 'is', null) : b.neq(col, f.value);
    case '<': return b.lt(col, f.value);
    case '<=': return b.lte(col, f.value);
    case '>': return b.gt(col, f.value);
    case '>=': return b.gte(col, f.value);
    case 'in': return b.in(col, f.value as unknown[]);
    case 'not-in': return b.not(col, 'in', pgList(f.value as unknown[]));
    case 'array-contains': return b.filter(jsonPath(f.field, false), 'cs', JSON.stringify([f.value]));
    case 'array-contains-any':
      return b.or((f.value as unknown[]).map(v => `${jsonPath(f.field, false)}.cs.${JSON.stringify([v])}`).join(','));
    default: throw new FirestoreError('invalid-argument', `Unsupported operator ${String(f.op)}`);
  }
}

const PAGE_SIZE = 1000;

interface Row { id: string; data: DocumentData; updated_at?: string }

/** Pages asked for at once after the first (C-20): 20 pages took 20 round trips one after another. */
const PAGES_AT_ONCE = 4;

async function fetchRows(q: Query): Promise<Row[]> {
  if (q.guest || guestSession()) {
    assertGuestSession(q.guest);
    return queryGuestRows(q.collectionId, q.guest!, q.filters, q.orders, q.limitCount);
  }
  const client = q.firestore.client();
  const max = q.limitCount ?? Number.POSITIVE_INFINITY;
  const ask = (source: string, from: number, to: number) => {
    let b = client.from(source).select('id,data,updated_at') as unknown as FilterBuilder;
    for (const f of q.filters) b = applyFilter(b, f);
    for (const o of q.orders) {
      // Firestore leaves out documents that don't have the orderBy field.
      b = b.not(jsonPath(o.field, true), 'is', null);
      b = b.order(jsonPath(o.field, false), { ascending: o.direction === 'asc' });
    }
    // a unique last key keeps the order the same on every page (rows with equal dates would otherwise shift between pages)
    b = b.order('id', { ascending: true });
    return b.range(from, to);
  };
  const page = async (from: number): Promise<Row[]> => {
    const { data, error } = await readForRole(q.collectionId, source => ask(source, from, Math.min(from + PAGE_SIZE, max) - 1));
    if (error) throw toFirestoreError(error, q.collectionId);
    return (data || []) as Row[];
  };
  const rows: Row[] = [];
  const first = await page(0);
  rows.push(...first);
  // most lists fit in one page; a longer one is fetched a few pages at a time instead of one after another
  let more = first.length === Math.min(PAGE_SIZE, max);
  for (let from = PAGE_SIZE; more && from < max;) {
    const starts: number[] = [];
    for (let i = 0; i < PAGES_AT_ONCE && from + i * PAGE_SIZE < max; i++) starts.push(from + i * PAGE_SIZE);
    const pages = await Promise.all(starts.map(page));
    for (let i = 0; i < pages.length; i++) {
      rows.push(...pages[i]);
      if (pages[i].length < Math.min(PAGE_SIZE, max - starts[i])) { more = false; break; }
    }
    from += starts.length * PAGE_SIZE;
  }
  // a row written while the pages were read can show up twice: keep the first
  const seen = new Set<string>();
  const out = rows.filter(r => (seen.has(r.id) ? false : (seen.add(r.id), true))).slice(0, Number.isFinite(max) ? max : undefined);
  recordRead(q.collectionId, rows.length);
  return out;
}

export async function getDoc<T = DocumentData>(ref: DocumentReference<T>): Promise<DocumentSnapshot<T>> {
  if (ref.guest || guestSession()) {
    assertGuestSession(ref.guest);
    const row = readGuestTable(ref.collectionId, ref.guest!).find(r => r.id === ref.id);
    return new DocumentSnapshot<T>(ref, row?.data as T | undefined);
  }
  const { data, error } = await readForRole(ref.collectionId, source => ref.firestore.client()
    .from(source).select('id,data').eq('id', ref.id).maybeSingle());
  if (error) throw toFirestoreError(error, ref.path);
  recordRead(ref.collectionId, data ? 1 : 0);
  return new DocumentSnapshot<T>(ref, data ? ((data as Row).data as T) : undefined);
}

export async function getDocs<T = DocumentData>(q: Query<T> | CollectionReference<T>): Promise<QuerySnapshot<T>> {
  const qq = q instanceof Query ? q : query(q);
  const rows = await fetchRows(qq as unknown as Query);
  return new QuerySnapshot<T>(qq, rows.map(r =>
    new QueryDocumentSnapshot<T>(new DocumentReference<T>(qq.firestore, qq.collectionId, r.id, qq.guest), r.data as T)));
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export interface SetOptions { merge?: boolean; mergeFields?: string[] }

export async function setDoc<T = DocumentData>(ref: DocumentReference<T>, data: DocumentData, options?: SetOptions): Promise<void> {
  const merge = Boolean(options?.merge || options?.mergeFields);
  const enc = encodeSet(data, merge);
  if (enc.unset.length) {
    await rpc(ref.firestore, 'lf_batch', {
      p_ops: [
        { op: 'set', table: ref.collectionId, id: ref.id, data: enc.data, merge },
        { op: 'update', table: ref.collectionId, id: ref.id, data: {}, unset: enc.unset },
      ],
    }, ref.path, ref.guest);
  } else {
    await rpc(ref.firestore, 'lf_set', { p_table: ref.collectionId, p_id: ref.id, p_data: enc.data, p_merge: merge }, ref.path, ref.guest);
  }
  notifyLocalWrite([ref.collectionId]);
}

export async function updateDoc<T = DocumentData>(ref: DocumentReference<T>, fieldOrData: string | DocumentData, ...rest: unknown[]): Promise<void> {
  const enc = encodeUpdate(updateArgsFrom(fieldOrData, rest));
  await rpc(ref.firestore, 'lf_update', {
    p_table: ref.collectionId, p_id: ref.id, p_set: enc.set, p_unset: enc.unset,
    p_inc: enc.inc, p_union: enc.union, p_remove: enc.remove,
  }, ref.path, ref.guest);
  notifyLocalWrite([ref.collectionId]);
}

export async function addDoc<T = DocumentData>(coll: CollectionReference<T>, data: DocumentData): Promise<DocumentReference<T>> {
  const ref = new DocumentReference<T>(coll.firestore, coll.id, autoId(), coll.guest);
  await setDoc(ref, data);
  return ref;
}

export async function deleteDoc<T = DocumentData>(ref: DocumentReference<T>): Promise<void> {
  await rpc(ref.firestore, 'lf_delete', { p_table: ref.collectionId, p_id: ref.id }, ref.path, ref.guest);
  notifyLocalWrite([ref.collectionId], [{ table: ref.collectionId, id: ref.id }]);
}

type BatchOp = Record<string, unknown> & { table: string };

export class WriteBatch {
  private ops: BatchOp[] = [];
  private readonly guest = guestSession();
  constructor(private readonly db: Firestore) {}

  set(ref: DocumentReference, data: DocumentData, options?: SetOptions): WriteBatch {
    this.checkReference(ref);
    const merge = Boolean(options?.merge || options?.mergeFields);
    const enc = encodeSet(data, merge);
    this.ops.push({ op: 'set', table: ref.collectionId, id: ref.id, data: enc.data, merge });
    if (enc.unset.length) this.ops.push({ op: 'update', table: ref.collectionId, id: ref.id, data: {}, unset: enc.unset });
    return this;
  }

  update(ref: DocumentReference, fieldOrData: string | DocumentData, ...rest: unknown[]): WriteBatch {
    this.checkReference(ref);
    const enc = encodeUpdate(updateArgsFrom(fieldOrData, rest));
    this.ops.push({
      op: 'update', table: ref.collectionId, id: ref.id, data: enc.set, unset: enc.unset,
      inc: enc.inc, union: enc.union, remove: enc.remove,
    });
    return this;
  }

  delete(ref: DocumentReference): WriteBatch {
    this.checkReference(ref);
    this.ops.push({ op: 'delete', table: ref.collectionId, id: ref.id });
    return this;
  }

  private checkReference(ref: DocumentReference): void {
    if (ref.guest !== this.guest) throw new FirestoreError('failed-precondition', 'A sample-company reference cannot cross sessions.');
  }

  async commit(): Promise<void> {
    if (this.ops.length === 0) return;
    await rpc(this.db, 'lf_batch', { p_ops: this.ops }, 'batch', this.guest);
    notifyLocalWrite(this.ops.map(o => o.table),
      this.ops.filter(o => o.op === 'delete').map(o => ({ table: o.table, id: String(o.id) })));
  }
}

export const writeBatch = (db: Firestore): WriteBatch => new WriteBatch(db);

export class Transaction {
  constructor(private readonly db: Firestore, private readonly batch: WriteBatch) {}
  get<T = DocumentData>(ref: DocumentReference<T>): Promise<DocumentSnapshot<T>> { return getDoc(ref); }
  set(ref: DocumentReference, data: DocumentData, options?: SetOptions): Transaction { this.batch.set(ref, data, options); return this; }
  update(ref: DocumentReference, fieldOrData: string | DocumentData, ...rest: unknown[]): Transaction {
    this.batch.update(ref, fieldOrData, ...rest); return this;
  }
  delete(ref: DocumentReference): Transaction { this.batch.delete(ref); return this; }
}

/**
 * Reads happen immediately; all writes are applied together in one database transaction
 * at the end. (Unlike Firestore there is no automatic retry on conflicting writes;
 * money-critical transactions run on the server with row locks.)
 */
export async function runTransaction<R>(db: Firestore, fn: (tx: Transaction) => Promise<R>): Promise<R> {
  const batch = new WriteBatch(db);
  const result = await fn(new Transaction(db, batch));
  await batch.commit();
  return result;
}

// ---------------------------------------------------------------------------
// Live updates
// ---------------------------------------------------------------------------

type SnapshotTarget<T> = DocumentReference<T> | Query<T> | CollectionReference<T>;
interface SnapshotObserver<S> { next?: (snap: S) => void; error?: (err: FirestoreError) => void; complete?: () => void }
export interface SnapshotListenOptions { includeMetadataChanges?: boolean }
type OnError = (err: FirestoreError) => void;

let channelCounter = 0;

/** Rows changed since `since` in one workspace, oldest change first; `overflow` when there are more than MAX_CHANGED_ROWS (the caller reloads). */
const MAX_CHANGED_ROWS = 2000;
async function fetchChanged(q: Query, workspaceId: string, since: string): Promise<{ rows: LiveRow[]; overflow: boolean }> {
  const client = q.firestore.client();
  const out: LiveRow[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const ask = (source: string) => (client.from(source).select('id,data,updated_at') as unknown as FilterBuilder)
      .eq('workspace_id', workspaceId)
      .gt('updated_at', since)
      .order('updated_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    const { data, error } = await readForRole(q.collectionId, ask);
    if (error) throw toFirestoreError(error, q.collectionId);
    const page = (data || []) as Row[];
    out.push(...page.map(r => ({ id: r.id, data: r.data, updatedAt: r.updated_at || '' })));
    if (out.length > MAX_CHANGED_ROWS) return { rows: out, overflow: true };
    if (page.length < PAGE_SIZE) return { rows: out, overflow: false };
  }
}

/**
 * A safety net for missed live events: coming back online, or to the tab after more than a
 * minute away, reloads every live list in full.
 */
const fullReloadListeners = new Set<() => void>();
let reloadTriggersInstalled = false;
function installReloadTriggers(): void {
  if (reloadTriggersInstalled || typeof window === 'undefined' || typeof document === 'undefined') return;
  reloadTriggersInstalled = true;
  let hiddenAt = 0, lastActiveAt = Date.now();
  const reloadAll = () => { lastActiveAt = Date.now(); fullReloadListeners.forEach(fn => fn()); };
  const checkWake = () => { const now = Date.now(); if (now - lastActiveAt > 60_000) reloadAll(); else lastActiveAt = now; };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { hiddenAt = hiddenAt || Date.now(); return; }
    if ((hiddenAt && Date.now() - hiddenAt > 60_000) || Date.now() - lastActiveAt > 60_000) reloadAll(); else lastActiveAt = Date.now();
    hiddenAt = 0; });
  window.addEventListener('online', reloadAll); window.addEventListener('focus', checkWake); window.addEventListener('pageshow', (e: PageTransitionEvent) => { if (e.persisted) reloadAll(); else checkWake(); });
}

export function onSnapshot<T = DocumentData>(ref: DocumentReference<T>,
  onNext: (snap: DocumentSnapshot<T>) => void, onError?: OnError): Unsubscribe;
export function onSnapshot<T = DocumentData>(ref: DocumentReference<T>, options: SnapshotListenOptions,
  onNext: (snap: DocumentSnapshot<T>) => void, onError?: OnError): Unsubscribe;
export function onSnapshot<T = DocumentData>(ref: DocumentReference<T>,
  observer: SnapshotObserver<DocumentSnapshot<T>>): Unsubscribe;
export function onSnapshot<T = DocumentData>(q: Query<T> | CollectionReference<T>,
  onNext: (snap: QuerySnapshot<T>) => void, onError?: OnError): Unsubscribe;
export function onSnapshot<T = DocumentData>(q: Query<T> | CollectionReference<T>, options: SnapshotListenOptions,
  onNext: (snap: QuerySnapshot<T>) => void, onError?: OnError): Unsubscribe;
export function onSnapshot<T = DocumentData>(q: Query<T> | CollectionReference<T>,
  observer: SnapshotObserver<QuerySnapshot<T>>): Unsubscribe;
export function onSnapshot<T = DocumentData>(target: SnapshotTarget<T>, ...args: unknown[]): Unsubscribe {
  // Accepts (target, onNext, onError?), (target, observer) and (target, options, onNext, onError?).
  const fnArgs = args.filter(a => typeof a === 'function') as Array<(x: unknown) => void>;
  const observer = args.find(a => a && typeof a === 'object' && ('next' in (a as object) || 'error' in (a as object))) as
    SnapshotObserver<unknown> | undefined;
  const onNext = fnArgs[0] || observer?.next || (() => {});
  const onError = fnArgs[1] || observer?.error || ((err: unknown) => console.error('[db] snapshot listener failed', err));

  if (target.guest || guestSession()) {
    let active = true;
    const publish = async () => {
      try {
        assertGuestSession(target.guest);
        const snap = target instanceof DocumentReference ? await getDoc(target) : await getDocs(target);
        if (active && target.guest === guestSession()) onNext(snap);
      } catch (error) { if (active) onError(error); }
    };
    const unsubscribe = subscribeGuestDatabase(() => { void publish(); });
    void publish();
    return () => { active = false; unsubscribe(); };
  }

  const db = target.firestore;
  const table = target instanceof DocumentReference ? target.collectionId
    : target instanceof Query ? target.collectionId : target.id;
  const q: Query | null = target instanceof DocumentReference ? null
    : (target instanceof Query ? target : query(target)) as unknown as Query;
  // Lists of one workspace fetch only what changed after the first load (liveQuery.ts).
  const wsFilter = q?.filters.find(f => f.field === 'workspaceId' && f.op === '==' && typeof f.value === 'string');
  const incremental = Boolean(q && wsFilter);
  installReloadTriggers();

  let active = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let wantFull = true;
  let wantDelta = false;
  const pendingDeletes = new Set<string>();
  let current: LiveRow[] = [];
  let latest: string | null = null;

  const emitList = () => {
    if (!q) return;
    onNext(new QuerySnapshot(q, current.map(r =>
      new QueryDocumentSnapshot(new DocumentReference(q.firestore, q.collectionId, r.id, q.guest), r.data))));
  };

  // `floor`: a change cursor already processed. A reload reads the state after it, so the cursor never moves back to
  // re-read those changes (which could repeat the delta read and the reload on every notification).
  const fullLoad = async (floor: string | null = null) => {
    if (target instanceof DocumentReference) {
      const snap = await getDoc(target);
      if (active) onNext(snap);
      return;
    }
    if (!q) return;
    if (!incremental) {
      const snap = await getDocs(q);
      if (active) onNext(snap);
      return;
    }
    const rows = await fetchRows(q);
    current = rows.map(r => ({ id: r.id, data: r.data, updatedAt: r.updated_at || '' }));
    latest = latestUpdate(current, floor);
    if (active) emitList();
  };

  const deltaLoad = async () => {
    if (!q || !wsFilter) return;
    const deletes = [...pendingDeletes];
    pendingDeletes.clear();
    let changed: LiveRow[] = [];
    if (latest) {
      const fetched = await fetchChanged(q, String(wsFilter.value), changedSince(latest));
      // Too many changes: reload, with the cursor moved past the changes scanned so the next delta does not rescan them.
      if (fetched.overflow) return fullLoad(latestUpdate(fetched.rows, latest));
      changed = fetched.rows;
    } else if (deletes.length === 0) {
      return fullLoad(); // nothing loaded yet to measure changes from
    }
    const out = mergeChanges(current, changed, deletes, { filters: q.filters, orders: q.orders, limitCount: q.limitCount });
    if (out.rows === null) return fullLoad(latestUpdate(changed, latest));
    latest = latestUpdate(changed, latest);
    if (out.changed) {
      current = out.rows;
      if (active) emitList();
    }
  };

  const run = async () => {
    if (!active || inFlight) return;
    inFlight = true;
    try {
      while (active && (wantFull || wantDelta || pendingDeletes.size > 0)) {
        if (wantFull || !incremental) {
          wantFull = false; wantDelta = false; pendingDeletes.clear();
          await fullLoad();
        } else {
          wantDelta = false;
          await deltaLoad();
        }
      }
    } catch (err) {
      wantFull = true; wantDelta = false; // start over on the next change
      if (active) onError(err instanceof FirestoreError ? err : toFirestoreError(err as Error, table));
    } finally {
      inFlight = false;
    }
  };

  const schedule = () => {
    if (!active) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void run(); }, 150);
  };

  // Our own writes refresh listeners right away (like Firestore's local cache).
  const onLocalWrite = (deletedIds: string[]) => {
    deletedIds.forEach(id => pendingDeletes.add(id));
    wantDelta = true;
    schedule();
  };
  let set = localListeners.get(table);
  if (!set) { set = new Set(); localListeners.set(table, set); }
  set.add(onLocalWrite);

  const reloadAll = () => { wantFull = true; schedule(); };
  fullReloadListeners.add(reloadAll);

  // Changes by other people arrive through Supabase Realtime.
  let filter: string | undefined;
  if (target instanceof DocumentReference) filter = `id=eq.${target.id}`;
  else if (wsFilter) filter = `workspace_id=eq.${String(wsFilter.value)}`;
  const client = db.client();
  const onRealtime = (payload: { eventType?: string; old?: { id?: unknown } }) => {
    if (payload?.eventType === 'DELETE') {
      const id = payload.old?.id;
      if (typeof id === 'string') pendingDeletes.add(id);
      else wantFull = true;
    } else {
      wantDelta = true;
    }
    schedule();
  };
  const channel = client.channel(`lf-${table}-${++channelCounter}`)
    .on('postgres_changes', { event: '*', schema: 'public', table, ...(filter ? { filter } : {}) }, onRealtime)
    .subscribe(reloadAfterOutage(() => { wantFull = true; schedule(); }));

  void run();

  return () => {
    active = false;
    if (timer) clearTimeout(timer);
    const tableListeners = localListeners.get(table);
    if (tableListeners) {
      tableListeners.delete(onLocalWrite);
      if (tableListeners.size === 0) {
        localListeners.delete(table);
      }
    }
    fullReloadListeners.delete(reloadAll);
    void client.removeChannel(channel);
  };
}

/** Diagnostic snapshot of active in-memory listener sets for subscription cleanup verification. */
export function getActiveSnapshotListenerCounts(): {
  tables: number;
  localListeners: number;
  fullReloadListeners: number;
} {
  let localCount = 0;
  for (const set of localListeners.values()) {
    localCount += set.size;
  }
  return {
    tables: localListeners.size,
    localListeners: localCount,
    fullReloadListeners: fullReloadListeners.size,
  };
}
