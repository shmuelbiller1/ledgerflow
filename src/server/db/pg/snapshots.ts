import { FieldPath, FirestoreError, Timestamp, readPath, toSegments } from './values';
import type { DocumentData, FieldValueAny, Precondition, SetOptions, WriteResult } from './values';
import type { DocRow } from './sql';
import { buildCreate, buildDelete, buildSet, buildUpdate, type WriteOp } from './writes';
import type { DocumentReference, Firestore, Query } from '../pgFirestore';

export class DocumentSnapshot<T = DocumentData> {
  constructor(
    readonly ref: DocumentReference<T>,
    private readonly raw: string | null,
    readonly createTime: Timestamp | undefined,
    readonly updateTime: Timestamp | undefined,
    readonly readTime: Timestamp,
  ) {}
  get id(): string { return this.ref.id; }
  get exists(): boolean { return this.raw !== null; }
  /** A fresh copy on every call, like firebase-admin (callers may mutate it). */
  data(): T | undefined {
    return this.raw === null ? undefined : (JSON.parse(this.raw) as T);
  }
  get(field: string | FieldPath): FieldValueAny {
    return this.raw === null ? undefined : readPath(JSON.parse(this.raw), toSegments(field));
  }
  isEqual(other: DocumentSnapshot<T>): boolean {
    return other instanceof DocumentSnapshot && other.ref.isEqual(this.ref) && other.raw === this.raw;
  }
}

export class QueryDocumentSnapshot<T = DocumentData> extends DocumentSnapshot<T> {
  data(): T { return super.data() as T; }
}

export interface DocumentChange<T = DocumentData> {
  type: 'added';
  doc: QueryDocumentSnapshot<T>;
  oldIndex: number;
  newIndex: number;
}

export class QuerySnapshot<T = DocumentData> {
  constructor(readonly query: Query<T>, readonly docs: QueryDocumentSnapshot<T>[], readonly readTime: Timestamp) {}
  get size(): number { return this.docs.length; }
  get empty(): boolean { return this.docs.length === 0; }
  forEach(callback: (doc: QueryDocumentSnapshot<T>) => void, thisArg?: unknown): void {
    this.docs.forEach(callback, thisArg);
  }
  docChanges(): DocumentChange<T>[] {
    return this.docs.map((doc, newIndex) => ({ type: 'added', doc, oldIndex: -1, newIndex }));
  }
}

export interface AggregateQuerySnapshot {
  data(): { count: number };
  readTime: Timestamp;
}

export class AggregateQuery<T = DocumentData> {
  constructor(private readonly query: Query<T>) {}
  async get(): Promise<AggregateQuerySnapshot> {
    const count = await this.query.firestore.countQuery(this.query, null);
    const readTime = Timestamp.now();
    return { data: () => ({ count }), readTime };
  }
}

export function snapshotFromRow<T>(ref: DocumentReference<T>, row: DocRow | undefined, readTime: Timestamp): DocumentSnapshot<T> {
  if (!row) return new DocumentSnapshot<T>(ref, null, undefined, undefined, readTime);
  return new DocumentSnapshot<T>(ref, row.data, Timestamp.fromDate(row.created_at), Timestamp.fromDate(row.updated_at), readTime);
}

export class WriteBatch {
  private readonly ops: WriteOp[] = [];
  private committed = false;
  constructor(private readonly firestore: Firestore) {}
  set<T>(ref: DocumentReference<T>, data: DocumentData, options?: SetOptions): WriteBatch {
    this.ops.push(buildSet(ref, data, options));
    return this;
  }
  update<T>(ref: DocumentReference<T>, dataOrField: DocumentData | string | FieldPath, ...more: unknown[]): WriteBatch {
    this.ops.push(buildUpdate(ref, dataOrField, more));
    return this;
  }
  create<T>(ref: DocumentReference<T>, data: DocumentData): WriteBatch {
    this.ops.push(buildCreate(ref, data));
    return this;
  }
  delete<T>(ref: DocumentReference<T>, precondition?: Precondition): WriteBatch {
    this.ops.push(buildDelete(ref, precondition));
    return this;
  }
  async commit(): Promise<WriteResult[]> {
    if (this.committed) throw new FirestoreError(9, 'This batch has already been committed');
    this.committed = true;
    return this.firestore.applyWrites(this.ops);
  }
}
