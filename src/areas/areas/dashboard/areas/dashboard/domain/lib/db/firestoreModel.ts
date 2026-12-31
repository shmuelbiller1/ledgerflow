import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabase } from './client';
import { guestSession } from './guestDatabase';

type FieldValueAny = ReturnType<typeof JSON.parse>;
export type DocumentData = { [field: string]: FieldValueAny };
export type WhereFilterOp =
  | '<' | '<=' | '==' | '!=' | '>=' | '>'
  | 'array-contains' | 'in' | 'not-in' | 'array-contains-any';
export type OrderByDirection = 'asc' | 'desc';
export type Unsubscribe = () => void;

export interface Firestore {
  readonly type: 'firestore';
  readonly client: () => SupabaseClient;
}

export class FirestoreError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'FirebaseError';
  }
}

let defaultDb: Firestore | null = null;

export function getFirestore(client: () => SupabaseClient = getSupabase): Firestore {
  if (client === getSupabase) {
    if (!defaultDb) defaultDb = { type: 'firestore', client };
    return defaultDb;
  }
  return { type: 'firestore', client };
}

type SentinelKind = 'serverTimestamp' | 'delete' | 'increment' | 'arrayUnion' | 'arrayRemove';

export class FieldValue {
  constructor(readonly kind: SentinelKind, readonly operand?: unknown) {}
  isEqual(other: FieldValue): boolean {
    return other instanceof FieldValue && other.kind === this.kind
      && JSON.stringify(other.operand) === JSON.stringify(this.operand);
  }
}

export const serverTimestamp = () => new FieldValue('serverTimestamp');
export const deleteField = () => new FieldValue('delete');
export const increment = (n: number) => new FieldValue('increment', n);
export const arrayUnion = (...elements: unknown[]) => new FieldValue('arrayUnion', elements);
export const arrayRemove = (...elements: unknown[]) => new FieldValue('arrayRemove', elements);

export class CollectionReference<T = DocumentData> {
  readonly type = 'collection' as const;
  constructor(readonly firestore: Firestore, readonly id: string, readonly guest = guestSession()) {}
  get path(): string { return this.id; }
  readonly _t?: T;
}

export class DocumentReference<T = DocumentData> {
  readonly type = 'document' as const;
  constructor(readonly firestore: Firestore, readonly collectionId: string, readonly id: string, readonly guest = guestSession()) {}
  get path(): string { return `${this.collectionId}/${this.id}`; }
  get parent(): CollectionReference<T> { return new CollectionReference<T>(this.firestore, this.collectionId, this.guest); }
  readonly _t?: T;
}

export interface Filter { field: string; op: WhereFilterOp; value: unknown }
export interface Order { field: string; direction: OrderByDirection }

export class Query<T = DocumentData> {
  readonly type = 'query' as const;
  constructor(
    readonly firestore: Firestore,
    readonly collectionId: string,
    readonly filters: Filter[] = [],
    readonly orders: Order[] = [],
    readonly limitCount?: number,
    readonly guest = guestSession(),
  ) {}
  readonly _t?: T;
}

export type QueryConstraint =
  | { kind: 'where'; filter: Filter }
  | { kind: 'orderBy'; order: Order }
  | { kind: 'limit'; count: number };

export const where = (field: string, op: WhereFilterOp, value: unknown): QueryConstraint =>
  ({ kind: 'where', filter: { field, op, value } });
export const orderBy = (field: string, direction: OrderByDirection = 'asc'): QueryConstraint =>
  ({ kind: 'orderBy', order: { field, direction } });
export const limit = (count: number): QueryConstraint => ({ kind: 'limit', count });

function splitPath(path: string, segments: string[]): string[] {
  return [path, ...segments].flatMap(p => p.split('/')).filter(Boolean);
}

export function collection(db: Firestore, path: string, ...segments: string[]): CollectionReference {
  const parts = splitPath(path, segments);
  if (parts.length !== 1) {
    throw new FirestoreError('invalid-argument', `Only top-level collections are supported (got "${parts.join('/')}")`);
  }
  return new CollectionReference(db, parts[0]);
}

export function doc(dbOrCollection: Firestore | CollectionReference, path?: string, ...segments: string[]): DocumentReference {
  if (dbOrCollection instanceof CollectionReference) {
    return new DocumentReference(dbOrCollection.firestore, dbOrCollection.id, path || autoId(), dbOrCollection.guest);
  }
  const parts = splitPath(path || '', segments);
  if (parts.length !== 2) {
    throw new FirestoreError('invalid-argument', `A document path needs a collection and an id (got "${parts.join('/')}")`);
  }
  return new DocumentReference(dbOrCollection, parts[0], parts[1]);
}

export function query<T = DocumentData>(base: CollectionReference<T> | Query<T>, ...constraints: QueryConstraint[]): Query<T> {
  const start = base instanceof Query
    ? base
    : new Query<T>(base.firestore, base.id, [], [], undefined, base.guest);
  const filters = [...start.filters];
  const orders = [...start.orders];
  let limitCount = start.limitCount;
  for (const c of constraints) {
    if (c.kind === 'where') filters.push(c.filter);
    else if (c.kind === 'orderBy') orders.push(c.order);
    else limitCount = c.count;
  }
  return new Query<T>(start.firestore, start.collectionId, filters, orders, limitCount, start.guest);
}

const AUTO_ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export function autoId(): string {
  const bytes = new Uint8Array(20);
  globalThis.crypto.getRandomValues(bytes);
  let id = '';
  for (const b of bytes) id += AUTO_ID_CHARS[b % AUTO_ID_CHARS.length];
  return id;
}

const NO_PENDING = Object.freeze({ hasPendingWrites: false, fromCache: false });

export class DocumentSnapshot<T = DocumentData> {
  readonly metadata = NO_PENDING;
  constructor(readonly ref: DocumentReference<T>, private readonly _data: T | undefined) {}
  get id(): string { return this.ref.id; }
  exists(): this is QueryDocumentSnapshot<T> { return this._data !== undefined; }
  data(): T | undefined { return this._data; }
  get(field: string): unknown {
    return field.split('.').reduce<unknown>(
      (acc, key) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[key] : undefined),
      this._data,
    );
  }
}

export class QueryDocumentSnapshot<T = DocumentData> extends DocumentSnapshot<T> {
  data(): T { return super.data() as T; }
}

export class QuerySnapshot<T = DocumentData> {
  readonly metadata = NO_PENDING;
  constructor(readonly query: Query<T>, readonly docs: QueryDocumentSnapshot<T>[]) {}
  get size(): number { return this.docs.length; }
  get empty(): boolean { return this.docs.length === 0; }
  forEach(cb: (doc: QueryDocumentSnapshot<T>) => void): void { this.docs.forEach(cb); }
}

function encodeValue(value: unknown, inSet: boolean): unknown {
  if (value instanceof FieldValue) {
    if (value.kind === 'serverTimestamp') return new Date().toISOString();
    if (inSet && value.kind === 'increment') return value.operand;
    if (inSet && value.kind === 'arrayUnion') return value.operand;
    if (inSet && value.kind === 'arrayRemove') return [];
    throw new FirestoreError('invalid-argument', `${value.kind}() is only allowed at the top level of an update`);
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(v => encodeValue(v, inSet)).filter(v => v !== undefined);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown> & { toDate?: () => Date };
    if (typeof obj.toDate === 'function' && Object.keys(obj).length <= 2) {
      return obj.toDate().toISOString();
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) continue;
      if (v instanceof FieldValue && v.kind === 'delete') continue;
      out[k] = encodeValue(v, inSet);
    }
    return out;
  }
  return value;
}

export interface EncodedSet { data: Record<string, unknown>; unset: string[] }
export interface EncodedUpdate {
  set: Record<string, unknown>;
  unset: string[];
  inc: Record<string, number>;
  union: Record<string, unknown[]>;
  remove: Record<string, unknown[]>;
}

export function encodeSet(data: DocumentData, merge: boolean): EncodedSet {
  const unset: string[] = [];
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    if (v instanceof FieldValue && v.kind === 'delete') {
      if (merge) unset.push(k);
      continue;
    }
    out[k] = encodeValue(v, true);
  }
  return { data: out, unset };
}

export function encodeUpdate(data: DocumentData): EncodedUpdate {
  const enc: EncodedUpdate = { set: {}, unset: [], inc: {}, union: {}, remove: {} };
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    if (v instanceof FieldValue) {
      if (v.kind === 'delete') enc.unset.push(k);
      else if (v.kind === 'increment') enc.inc[k] = Number(v.operand);
      else if (v.kind === 'arrayUnion') enc.union[k] = encodeValue(v.operand, false) as unknown[];
      else if (v.kind === 'arrayRemove') enc.remove[k] = encodeValue(v.operand, false) as unknown[];
      else enc.set[k] = encodeValue(v, false);
      continue;
    }
    enc.set[k] = encodeValue(v, false);
  }
  return enc;
}

export function updateArgsFrom(fieldOrData: string | DocumentData, rest: unknown[]): DocumentData {
  if (typeof fieldOrData !== 'string') return fieldOrData;
  const out: DocumentData = { [fieldOrData]: rest[0] };
  for (let i = 1; i + 1 < rest.length; i += 2) out[String(rest[i])] = rest[i + 1];
  return out;
}

export interface DbError { message?: string; code?: string; details?: string | null; hint?: string | null }

export function toFirestoreError(err: DbError | Error, path: string): FirestoreError {
  const e = err as DbError;
  const code = e.code === '42501' || /permission denied|row-level security/i.test(e.message || '')
    ? 'permission-denied'
    : e.code === 'P0002' ? 'not-found'
    : e.code === 'PGRST301' || e.code === '401' ? 'unauthenticated'
    : 'unknown';
  return new FirestoreError(code, `${e.message || 'Database error'} (${path})`);
}
