/**
 * Firestore-compatible data layer on Postgres (server).
 *
 * The server was written against firebase-admin's Firestore API. This module implements the
 * part of that API the server uses, on the Supabase Postgres database, so routes keep their
 * code: collection / doc / get / set / update / create / delete, queries (where, orderBy,
 * limit, offset, startAfter / startAt / endAt / endBefore, count, stream), getAll, write
 * batches and transactions, FieldValue and Timestamp.
 *
 * Storage: one table per collection { id text, data jsonb, workspace_id (generated from
 * data.workspaceId), created_at, updated_at } (see supabase/migrations). The server logs in
 * with the database password, a role that bypasses row level security, and does its own
 * permission checks, exactly as it did with firebase-admin. Sandbox handles borrow a connection
 * only inside a role-scoped transaction and reuse the same query compiler and patch functions.
 *
 * Semantics kept from Firestore:
 * - set() replaces the document; set(..., { merge: true }) merges nested maps; update() takes
 *   dotted field paths and fails with NOT_FOUND when the document is missing; create() fails
 *   with ALREADY_EXISTS; delete() of a missing document succeeds.
 * - FieldValue.serverTimestamp / delete / increment / arrayUnion / arrayRemove.
 * - Timestamps and Dates are stored as ISO-8601 strings (the app already stores dates that way).
 * - Queries leave out documents that lack an orderBy field, and are ordered by document id
 *   last (Firestore's implicit __name__ order), so cursors page deterministically.
 * - Transactions are SERIALIZABLE and retried on conflicts, like Firestore's: "read a key,
 *   create it if missing" can't run twice concurrently. Writes are buffered and applied at the
 *   end, after the reads, as in Firestore.
 */
import pg from 'pg';
import { timePoolQueries } from './slowQueryLog';
import { Readable } from 'stream';
import {
  FieldPath, FirestoreError, InvalidDocumentId, Timestamp, autoId, invalid, readPath, toSegments,
} from './pg/values';
import type {
  DocumentData, OrderByDirection, Precondition, SetOptions, WhereFilterOp,
  WriteResult,
} from './pg/values';
import {
  COLLECTION_ID, CommitOutcomeUnknown, Params, compileLimit, compileOrder, compileWhere, effectiveOrders,
  isIdField, isAlreadyThere, isLostConnection, isRetryable, translateError,
} from './pg/sql';
import type { Cursor, DocRow, QuerySpec, Runner } from './pg/sql';
import { buildCreate, buildDelete, buildSet, buildUpdate, liveWriteSql, sandboxWriteSql, type WriteOp } from './pg/writes';
import { auditChainHeadSql } from './pg/auditChain';
import { beginBesideOthers, beginOwnTurn } from './pg/ownTurn';
import { enterSandbox, indexReads, tableSource, validateSandboxId } from './pg/sandbox';
import { assertOutsideCommandStage, commandStageId, commandStageReader, recordCommandReads, stageWrites, transactionRunner } from './pg/commandStage';
import { createSandboxBatch, sandboxBatch, type SandboxBatch, type SandboxBatchOptions } from './pg/sandboxBatch';
import {
  AggregateQuery,
  DocumentSnapshot,
  QueryDocumentSnapshot,
  QuerySnapshot,
  WriteBatch,
  snapshotFromRow,
} from './pg/snapshots';

export { FieldPath, FieldValue, FirestoreError, Timestamp, autoId } from './pg/values';
export type {
  DocumentData, OrderByDirection, Precondition, SetOptions, WhereFilterOp, WriteResult,
} from './pg/values';
export {
  AggregateQuery,
  DocumentSnapshot,
  QueryDocumentSnapshot,
  QuerySnapshot,
  WriteBatch,
} from './pg/snapshots';
export type { AggregateQuerySnapshot, DocumentChange } from './pg/snapshots';

// ---------------------------------------------------------------------------
// Queries and references
// ---------------------------------------------------------------------------

type CursorArg = DocumentSnapshot | unknown;

export class Query<T = DocumentData> {
  constructor(
    readonly firestore: Firestore,
    readonly collectionId: string,
    protected readonly spec: QuerySpec = { filters: [], orders: [] },
  ) {}

  private next(change: Partial<QuerySpec>): Query<T> {
    return new Query<T>(this.firestore, this.collectionId, { ...this.spec, ...change });
  }

  /** @internal */
  get querySpec(): QuerySpec { return this.spec; }

  where(field: string | FieldPath, op: WhereFilterOp, value: unknown): Query<T> {
    return this.next({ filters: [...this.spec.filters, { segments: toSegments(field), op, value }] });
  }

  orderBy(field: string | FieldPath, direction: OrderByDirection = 'asc'): Query<T> {
    if (direction !== 'asc' && direction !== 'desc') throw invalid(`Invalid order direction "${String(direction)}"`);
    return this.next({ orders: [...this.spec.orders, { segments: toSegments(field), direction }] });
  }

  limit(n: number): Query<T> {
    if (!Number.isSafeInteger(n) || n < 0) throw invalid('limit() needs a non-negative integer');
    return this.next({ limit: n });
  }

  offset(n: number): Query<T> {
    if (!Number.isSafeInteger(n) || n < 0) throw invalid('offset() needs a non-negative integer');
    return this.next({ offset: n });
  }

  private cursor(args: CursorArg[], inclusive: boolean): Cursor {
    if (args.length === 1 && args[0] instanceof DocumentSnapshot) {
      const snap = args[0];
      this.firestore.assertSameScope(snap.ref.firestore);
      if (!snap.exists) throw invalid('Cannot use a missing document as a query cursor');
      const data = snap.data();
      const values = effectiveOrders(this.spec).map(o =>
        isIdField(o.segments) ? snap.id : (readPath(data, o.segments) ?? null));
      return { values, inclusive };
    }
    return { values: args, inclusive };
  }

  startAt(...args: CursorArg[]): Query<T> { return this.next({ startCursor: this.cursor(args, true) }); }
  startAfter(...args: CursorArg[]): Query<T> { return this.next({ startCursor: this.cursor(args, false) }); }
  endAt(...args: CursorArg[]): Query<T> { return this.next({ endCursor: this.cursor(args, true) }); }
  endBefore(...args: CursorArg[]): Query<T> { return this.next({ endCursor: this.cursor(args, false) }); }

  count(): AggregateQuery<T> { return new AggregateQuery<T>(this); }

  get(): Promise<QuerySnapshot<T>> { return this.firestore.runQuery(this, null); }

  /** Streams matching documents, reading 1,000 at a time. */
  stream(): Readable {
    return Readable.from(streamPages(this, 1000), { objectMode: true });
  }
}

async function* streamPages<T>(base: Query<T>, pageSize: number): AsyncGenerator<QueryDocumentSnapshot<T>> {
  const spec = base.querySpec;
  if (spec.limit !== undefined || spec.offset !== undefined || spec.startCursor || spec.endCursor) {
    yield* (await base.get()).docs;
    return;
  }
  let page = base.limit(pageSize);
  for (;;) {
    const snap = await page.get();
    yield* snap.docs;
    if (snap.size < pageSize) return;
    page = base.limit(pageSize).startAfter(snap.docs[snap.size - 1]);
  }
}

export class CollectionReference<T = DocumentData> extends Query<T> {
  constructor(firestore: Firestore, readonly id: string) {
    super(firestore, id);
  }
  get path(): string { return this.id; }
  get parent(): null { return null; }
  doc(id?: string): DocumentReference<T> {
    if (id === undefined) return new DocumentReference<T>(this.firestore, this.id, commandStageId(this.firestore, this.id, autoId));
    if (String(id).includes('/')) throw new InvalidDocumentId();
    if (typeof id !== 'string' || !id) throw invalid(`Invalid document id "${String(id)}" in ${this.id} (sub-collections are not supported)`);
    return new DocumentReference<T>(this.firestore, this.id, id);
  }
  async add(data: DocumentData): Promise<DocumentReference<T>> {
    const ref = this.doc();
    await ref.create(data);
    return ref;
  }
}

export class DocumentReference<T = DocumentData> {
  constructor(readonly firestore: Firestore, readonly collectionId: string, readonly id: string) {}
  get path(): string { return `${this.collectionId}/${this.id}`; }
  get parent(): CollectionReference<T> { return new CollectionReference<T>(this.firestore, this.collectionId); }
  collection(name: string): never {
    throw invalid(`Sub-collection "${this.path}/${name}" is not supported; use a top-level collection with workspaceId`);
  }
  isEqual(other: DocumentReference<T>): boolean {
    return other instanceof DocumentReference && other.path === this.path && other.firestore.sandboxId === this.firestore.sandboxId;
  }
  async get(): Promise<DocumentSnapshot<T>> {
    const [snap] = await this.firestore.readDocs([this], null);
    return snap;
  }
  set(data: DocumentData, options?: SetOptions): Promise<WriteResult> {
    return this.firestore.applyWrites([buildSet(this, data, options)]).then(r => r[0]);
  }
  update(dataOrField: DocumentData | string | FieldPath, ...more: unknown[]): Promise<WriteResult> {
    return this.firestore.applyWrites([buildUpdate(this, dataOrField, more)]).then(r => r[0]);
  }
  create(data: DocumentData): Promise<WriteResult> {
    return this.firestore.applyWrites([buildCreate(this, data)]).then(r => r[0]);
  }
  delete(precondition?: Precondition): Promise<WriteResult> {
    return this.firestore.applyWrites([buildDelete(this, precondition)]).then(r => r[0]);
  }
}

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

interface TxState { failure: unknown }

export class Transaction {
  private readonly ops: WriteOp[] = [];
  constructor(
    private readonly firestore: Firestore,
    private readonly runner: Runner,
    private readonly state: TxState,
  ) {}

  /**
   * The database the references read through this transaction must come from. A command's step runs on a
   * sandbox `db`, so a service that builds a reference from the transaction it was handed (depreciation) used
   * to read live rows into the draft or throw "a different database scope"; the runner passes its own.
   */
  get db(): Firestore { return this.firestore; }

  get<T = DocumentData>(ref: DocumentReference<T>): Promise<DocumentSnapshot<T>>;
  get<T = DocumentData>(query: Query<T>): Promise<QuerySnapshot<T>>;
  async get<T = DocumentData>(target: DocumentReference<T> | Query<T>): Promise<DocumentSnapshot<T> | QuerySnapshot<T>> {
    if (this.ops.length > 0) throw invalid('Firestore transactions require all reads to be executed before all writes');
    if (target instanceof DocumentReference) {
      const [snap] = await this.firestore.readDocs([target], this.tx());
      return snap;
    }
    return this.firestore.runQuery(target, this.tx());
  }

  async getAll<T = DocumentData>(...refs: DocumentReference<T>[]): Promise<DocumentSnapshot<T>[]> {
    if (this.ops.length > 0) throw invalid('Firestore transactions require all reads to be executed before all writes');
    return this.firestore.readDocs(refs.filter(r => r instanceof DocumentReference), this.tx());
  }

  /**
   * @internal Trusted, parameterized aggregate SELECT that runs on this transaction's own
   * connection (all reads before writes). Returns only the columns the caller asks for, so an
   * aggregate can avoid pulling large JSON bodies into the server.
   */
  readRows<R extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, params: unknown[]): Promise<R[]> {
    if (this.ops.length > 0) throw invalid('Firestore transactions require all reads to be executed before all writes');
    return this.firestore.readRowsInTransaction(this.runner, this.state, sql, params);
  }

  private buffer(op: WriteOp): Transaction {
    commandStageReader(this.firestore, this.runner, this);
    this.ops.push(op);
    return this;
  }
  /** @internal Whether this save adds a line to the history. */
  get writesHistory(): boolean { return this.ops.some(op => op.ref.collectionId === 'auditLogs'); }
  [stageWrites]() { assertOutsideCommandStage(); return this.ops.map(op => op.ref); }
  [transactionRunner](): Runner { return this.runner; }

  set<T>(ref: DocumentReference<T>, data: DocumentData, options?: SetOptions): Transaction {
    return this.buffer(buildSet(ref, data, options));
  }
  update<T>(ref: DocumentReference<T>, dataOrField: DocumentData | string | FieldPath, ...more: unknown[]): Transaction {
    return this.buffer(buildUpdate(ref, dataOrField, more));
  }
  create<T>(ref: DocumentReference<T>, data: DocumentData): Transaction {
    return this.buffer(buildCreate(ref, data));
  }
  delete<T>(ref: DocumentReference<T>, precondition?: Precondition): Transaction {
    return this.buffer(buildDelete(ref, precondition));
  }

  private tx(): { runner: Runner; state: TxState } {
    return { runner: this.runner, state: this.state };
  }

  /** Checks the scoped relations on this transaction's connection, never checking out a second one. */
  tablesExist(...tableNames: string[]): Promise<boolean> {
    return this.firestore.checkTables(tableNames, this.tx());
  }

  /** @internal Applies the buffered writes (called by runTransaction before COMMIT). */
  async flush(): Promise<void> {
    assertOutsideCommandStage();
    await this.firestore.executeOps(this.ops, this.runner, this.state);
  }

  /**
   * Atomically serializes and reads the next audit hash-chain head for `workspaceId`
   * on this transaction's checked-out PostgreSQL client (preserving EG-4 single-connection
   * safety and accounting for any earlier buffered auditLogs writes in `this.ops`).
   */
  async nextAuditChainHead(workspaceId: string, genesisHash: string): Promise<{ seq: number; prevHash: string }> {
    commandStageReader(this.firestore, this.runner, this);
    if (this.state.failure) throw this.state.failure;
    if (this.firestore.sandboxId) throw invalid('A sandbox cannot reserve the live audit chain');
    try {
      await this.runner.query('select pg_advisory_xact_lock(hashtext($1))', [`lf_audit_chain:${workspaceId}`]);
      for (let i = this.ops.length - 1; i >= 0; i--) {
        const op = this.ops[i];
        if (op.ref.collectionId === 'auditLogs' && typeof op.params[1] === 'string') {
          const parsed = JSON.parse(op.params[1]) as { workspaceId?: string; seq?: number; entryHash?: string };
          if (parsed.workspaceId === workspaceId && typeof parsed.seq === 'number' && typeof parsed.entryHash === 'string') {
            return { seq: parsed.seq + 1, prevHash: parsed.entryHash };
          }
        }
      }
      const reg = await this.runner.query<{ ok: boolean }>(`select to_regclass('public."auditLogs"') is not null as ok`, []);
      if (!reg.rows[0]?.ok) return { seq: 1, prevHash: genesisHash };
      const res = await this.runner.query<{ seq?: string; hash?: string }>(
        auditChainHeadSql('public."auditLogs"'),
        [workspaceId],
      );
      const top = res.rows[0];
      if (top?.seq && top?.hash) {
        return { seq: Number(top.seq) + 1, prevHash: top.hash };
      }
      return { seq: 1, prevHash: genesisHash };
    } catch (err) {
      this.state.failure = err;
      throw err;
    }
  }
}

export interface TransactionOptions {
  maxAttempts?: number;
  readOnly?: boolean;
  /** A person waits for this save, so it may take its own turn even when it writes no line in the history. */
  mayTakeTurn?: boolean;
}
interface AttemptOptions extends TransactionOptions {
  /** REPEATABLE READ, for a sandbox batch that only drafts. */
  snapshot?: boolean;
  /** Whether the save writes the history: such a save may take its own turn, as a person's command always may. */
  writesHistory?: () => boolean;
}
// A sandbox review re-runs every draft step in one serializable transaction; 8 attempts ran out under load.
const SANDBOX_BATCH_RETRIES: TransactionOptions = { maxAttempts: 16 };

/**
 * PostgreSQL notes what a serializable save read by index page, and in a small table one page holds many companies, so
 * unrelated saves can stop each other (40001). A save that was stopped this often, or has two tries left, waits for its
 * own turn (`beginOwnTurn`), so that it is certain to finish (ANY-19).
 */
const TRIES_BESIDE_OTHERS = 6;
const SAVE = 'begin isolation level serializable';
/** Everybody else waits during a turn, so a save gets two at most, and one that takes long gets none. */
const MOST_TURNS = 2;
const LONGEST_TURN_MS = 5_000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Connection settings
// ---------------------------------------------------------------------------

import {
  DATABASE_CA_WARNING,
  SERVERLESS_DEFAULT_POOL_MAX,
  STANDALONE_DEFAULT_POOL_MAX,
  poolConfigFromEnv,
  type FirestoreSettings,
} from './pg/poolConfig';

export {
  DATABASE_CA_WARNING,
  SERVERLESS_DEFAULT_POOL_MAX,
  STANDALONE_DEFAULT_POOL_MAX,
  poolConfigFromEnv,
  type FirestoreSettings,
};

// ---------------------------------------------------------------------------
// Firestore
// ---------------------------------------------------------------------------

type ScopedConnection = { id: string; connect: () => Promise<pg.PoolClient> };
type TxContext = { runner: Runner; state: TxState } | null;

export class Firestore {
  private poolInstance: pg.Pool | null = null;
  private resolvedTables: Set<string> | null = null;
  private poolTableList: Promise<Set<string>> | null = null;
  private readonly runnerTableLists = new WeakMap<Runner, Promise<Set<string>>>();
  private readonly warnedCollections = new Set<string>();
  private readonly scopedRunners = new WeakSet<Runner>();

  constructor(private readonly settingsValue: FirestoreSettings = {}, private readonly sandbox?: ScopedConnection) {
    if (settingsValue.pool) {
      this.poolInstance = settingsValue.pool;
      timePoolQueries(settingsValue.pool as never);
    }
  }

  /** firebase-admin compatibility; connection settings come from FirestoreSettings. */
  settings(_settings: unknown): void {}

  get sandboxId(): string | undefined { return this.sandbox?.id; }

  /** Server-internal. The caller must first check sandbox ownership and live workspace access. */
  forSandbox(id: string): Firestore {
    if (this.sandbox) throw invalid('Scope sandboxes from the live database handle');
    return new Firestore({}, { id: validateSandboxId(id), connect: () => this.connect() });
  }

  /** @internal Raw SQL readers must take document table names from this helper. `posted`: the live table only, without this draft's overlay. */
  tableSource(collectionId: string, source: 'read' | 'posted' = 'read'): string { return tableSource(collectionId, source === 'posted' ? undefined : this.sandboxId); }
  recordReads(collectionId: string, ids: Iterable<string>): void { recordCommandReads(this, collectionId, ids); }

  /** @internal Trusted, parameterized SELECTs only. In sandbox mode these run under its local role in a read-only transaction. */
  readRows<R extends pg.QueryResultRow>(sql: string, params: unknown[]): Promise<R[]> {
    assertOutsideCommandStage();
    return this.readInScope(null, async tx => (await this.run<R>(tx, sql, params, 'Reading rows')).rows);
  }

  /** @internal Trusted parameterized SELECT on an existing transaction runner (reads only). */
  async readRowsInTransaction<R extends pg.QueryResultRow>(
    runner: Runner,
    state: { failure: unknown },
    sql: string,
    params: unknown[],
  ): Promise<R[]> {
    if (this.sandbox && !this.scopedRunners.has(runner)) throw invalid('Sandbox queries require a scoped connection');
    return (await this.run<R>({ runner, state }, sql, params, 'Reading rows')).rows;
  }

  tablesExist(...tableNames: string[]): Promise<boolean> {
    return this.checkTables(tableNames);
  }

  /** @internal Shared by the handle and its transactions. */
  checkTables(tableNames: string[], tx: TxContext = null): Promise<boolean> {
    return this.readInScope(tx, async scoped => {
      if (scoped?.state.failure !== undefined) throw scoped.state.failure;
      if (!tableNames.length) return true;
      const checks = tableNames.map((_, i) => `to_regclass($${i + 1}) is not null`).join(' and ');
      const params = tableNames.map(name => this.tableSource(name));
      const { rows } = await this.run<{ ok: boolean }>(scoped, `select (${checks}) as ok`, params, 'Checking tables');
      return Boolean(rows[0]?.ok);
    });
  }

  /** @internal Do not let a mixed reference change which books a read or write targets. */
  assertSameScope(other: { readonly sandboxId?: string }): void {
    if (this.sandboxId !== other.sandboxId) throw invalid('Document or query belongs to a different database scope');
  }

  get pool(): pg.Pool {
    assertOutsideCommandStage();
    if (this.sandbox) throw invalid('A sandbox cannot use the raw database pool');
    if (!this.poolInstance) {
      this.poolInstance = new pg.Pool(poolConfigFromEnv(this.settingsValue));
      timePoolQueries(this.poolInstance as never); // D-22: slow queries are logged by shape
      this.poolInstance.on('error', err => {
        console.error('[Database] Idle connection error:', err.message);
      });
    }
    return this.poolInstance;
  }

  async terminate(): Promise<void> {
    const pool = this.poolInstance;
    this.poolInstance = null;
    this.resolvedTables = null;
    this.poolTableList = null;
    if (pool && !this.settingsValue.pool) await pool.end();
  }

  collection(path: string): CollectionReference {
    if (typeof path !== 'string' || !COLLECTION_ID.test(path)) {
      throw invalid(`Invalid collection "${String(path)}" (only top-level collections are supported)`);
    }
    return new CollectionReference(this, path);
  }

  /** Every collection is top-level here, so a collection group is the collection itself. */
  collectionGroup(collectionId: string): Query {
    return this.collection(collectionId);
  }

  doc(path: string): DocumentReference {
    const parts = String(path).split('/');
    if (parts.length !== 2) throw invalid(`Invalid document path "${path}" (expected "collection/id")`);
    return this.collection(parts[0]).doc(parts[1]);
  }

  batch(): WriteBatch {
    return new WriteBatch(this);
  }

  async getAll(...args: (DocumentReference | { fieldMask?: unknown })[]): Promise<DocumentSnapshot[]> {
    const refs = args.filter((a): a is DocumentReference => a instanceof DocumentReference);
    return this.readDocs(refs, null);
  }

  async [sandboxBatch]<R>(work: (batch: SandboxBatch) => Promise<R>, { draftOnly = false }: SandboxBatchOptions = {}): Promise<R> {
    assertOutsideCommandStage();
    if (this.sandbox) throw invalid('A sandbox batch must start on the server live handle');
    return this.serializable(async runner => {
      await indexReads(runner);
      return work(createSandboxBatch(this, runner, (db, state) => new Transaction(db, runner, state),
        (db, active) => { if (active) db.scopedRunners.add(runner); else db.scopedRunners.delete(runner); }, draftOnly));
      // accepting a draft writes the live books, and with them the history
    }, { ...SANDBOX_BATCH_RETRIES, snapshot: draftOnly, writesHistory: () => !draftOnly });
  }

  async runTransaction<R>(fn: (t: Transaction) => Promise<R>, options: TransactionOptions = {}): Promise<R> {
    assertOutsideCommandStage();
    let writesHistory = false;
    return this.serializable(async (client) => {
      const state: TxState = { failure: undefined };
      const t = new Transaction(this, client, state);
      let result: R;
      try { result = await fn(t); } catch (err) { throw isRetryable(state.failure) ? state.failure : err; /* stopped by the database: tried again in whatever words it came */ } finally { writesHistory ||= t.writesHistory; }
      // COMMIT would silently roll back if the callback caught a failed statement.
      if (state.failure !== undefined) throw state.failure;
      await t.flush();
      return result;
    }, { ...options, writesHistory: () => (writesHistory || options.mayTakeTurn === true) && !this.sandbox });
  }

  private async serializable<R>(work: (runner: Runner) => Promise<R>, options: AttemptOptions = {}): Promise<R> {
    const maxAttempts = Math.max(1, options.maxAttempts ?? 8);
    const begin = options.snapshot ? 'begin isolation level repeatable read' : options.readOnly ? 'begin isolation level serializable read only' : SAVE;
    const besideOthers = Math.max(1, Math.min(TRIES_BESIDE_OTHERS, maxAttempts - 2));
    let tookMs = 0, collided = false;
    for (let attempt = 1, turns = 0; ; attempt++) {
      const ownTurn = attempt > besideOthers && turns < MOST_TURNS && tookMs < LONGEST_TURN_MS && options.writesHistory?.() === true;
      if (ownTurn) turns += 1;
      const started = performance.now();
      try {
        return await this.inTransaction(begin, work, ownTurn);
      } catch (err) {
        tookMs = Math.max(tookMs, performance.now() - started);
        // another save made the same record a moment ago, unseen by this one: once more, and it sees that record and answers
        const justMade: boolean = !collided && isAlreadyThere(err);
        collided ||= justMade;
        if (!(justMade || isRetryable(err)) || attempt >= maxAttempts) throw translateError(err, 'Transaction');
        await sleep(Math.min(1000, 10 * 2 ** attempt) * (0.5 + Math.random())); // NOSONAR: S2245 — Math.random used only for retry backoff jitter
      }
    }
  }

  private async inTransaction<R>(begin: string, work: (runner: Runner) => Promise<R>, ownTurn = false): Promise<R> {
    const client = await this.connect();
    let broken: Error | undefined;
    // the database may end the session between two statements; unheard, that would stop the whole server
    const onLost = (err: Error) => { broken = err; };
    client.on?.('error', onLost);
    try {
      if (ownTurn) await beginOwnTurn(client);
      else if (begin === SAVE) await beginBesideOthers(client);
      else await client.query(begin);
      if (this.sandbox) {
        await enterSandbox(client, this.sandbox.id);
        this.scopedRunners.add(client);
      }
      const result = await work(client);
      // A connection lost while COMMIT was in flight leaves the outcome unknown: PostgreSQL may have
      // committed and only the acknowledgment been lost. Marked so the retry loop never replays the
      // callback (sql.ts CommitOutcomeUnknown / isRetryable) — a second run could apply the write twice —
      // and the connection is not handed back to the pool, since it can no longer be trusted.
      try {
        await client.query('commit');
      } catch (err) {
        if (!isLostConnection(err)) throw err;
        broken = err instanceof Error ? err : new Error(String(err));
        throw new CommitOutcomeUnknown(err);
      }
      return result;
    } catch (err) {
      try {
        await client.query('rollback');
      } catch (rollbackErr) {
        broken = rollbackErr instanceof Error ? rollbackErr : new Error(String(rollbackErr));
      }
      throw err;
    } finally {
      this.scopedRunners.delete(client);
      client.off?.('error', onLost);
      client.release(broken);
    }
  }

  /** Every sandbox operation, including a single read, checks out a role-scoped connection. */
  private async readInScope<R>(tx: TxContext, work: (tx: TxContext) => Promise<R>): Promise<R> {
    const active = commandStageReader(this, tx?.runner);
    if (tx || active || !this.sandbox) return work(tx || active || null);
    try {
      return await this.inTransaction('begin read only', runner => work({ runner, state: { failure: undefined } }));
    } catch (err) {
      throw translateError(err, 'Reading sandbox');
    }
  }

  // ----- internals shared by references, queries, batches and transactions -----

  private async connect(): Promise<pg.PoolClient> {
    try {
      return await (this.sandbox ? this.sandbox.connect() : this.pool.connect());
    } catch (err) {
      throw translateError(err, 'Connecting to the database');
    }
  }

  /** @internal Names of the document tables (from lf_rules, one row per collection). */
  async tables(runner?: Runner, state: TxState | null = null): Promise<Set<string>> {
    const active = commandStageReader(this, runner);
    runner ??= active?.runner;
    state ??= active?.state ?? null;
    if (!runner && this.sandbox) {
      return this.inTransaction('begin read only', scoped => this.tables(scoped));
    }
    const source = runner ?? this.pool;
    if (this.sandbox && !this.scopedRunners.has(source)) throw invalid('Sandbox queries require a scoped connection');
    if (state && state.failure !== undefined) {
      throw translateError(state.failure, 'Loading collections');
    }
    if (this.resolvedTables) {
      return this.resolvedTables;
    }
    if (runner) {
      let pending = this.runnerTableLists.get(source);
      if (!pending) {
        pending = source
          .query<{ table_name: string }>('select table_name from public.lf_rules')
          .then(r => {
            const set = new Set(r.rows.map(row => row.table_name));
            this.resolvedTables = set;
            return set;
          })
          .catch(err => {
            this.runnerTableLists.delete(source);
            if (state && state.failure === undefined) {
              state.failure = err;
            }
            throw translateError(err, 'Loading collections');
          });
        this.runnerTableLists.set(source, pending);
      }
      return pending;
    }
    if (!this.poolTableList) {
      this.poolTableList = this.pool
        .query<{ table_name: string }>('select table_name from public.lf_rules')
        .then(r => {
          const set = new Set(r.rows.map(row => row.table_name));
          this.resolvedTables = set;
          return set;
        })
        .catch(err => {
          this.poolTableList = null;
          throw translateError(err, 'Loading collections');
        });
    }
    return this.poolTableList;
  }

  /** Selects the active transaction runner or rethrows its recorded failure before touching the pool. */
  private runnerForTables(tx: TxContext): { runner: Runner; state: TxState | null } {
    if (tx) {
      if (tx.state.failure !== undefined) {
        throw translateError(tx.state.failure, 'Loading collections');
      }
      return { runner: tx.runner, state: tx.state };
    }
    return { runner: this.pool, state: null };
  }

  /** Checks whether a collection has a backing document table, logging a one-time warning when absent. */
  private async hasTable(collectionId: string, tx: TxContext = null): Promise<boolean> {
    const { runner, state } = this.runnerForTables(tx);
    const known = (await this.tables(runner, state)).has(collectionId);
    if (!known && !this.warnedCollections.has(collectionId)) {
      this.warnedCollections.add(collectionId);
      console.warn(`[Database] Collection "${collectionId}" has no table; reads return nothing.`);
    }
    return known;
  }

  private async run<R extends pg.QueryResultRow>(tx: TxContext, sql: string, params: unknown[], context: string): Promise<pg.QueryResult<R>> {
    try {
      return await (tx ? tx.runner : this.pool).query<R>(sql, params);
    } catch (err) {
      if (tx && tx.state.failure === undefined) tx.state.failure = err;
      throw translateError(err, context);
    }
  }

  /** @internal */
  readDocs<T>(refs: DocumentReference<T>[], tx: TxContext): Promise<DocumentSnapshot<T>[]> {
    return this.readInScope(tx, scoped => this.readDocsInScope(refs, scoped));
  }

  private async readDocsInScope<T>(refs: DocumentReference<T>[], tx: TxContext): Promise<DocumentSnapshot<T>[]> {
    const readTime = Timestamp.now();
    const byCollection = new Map<string, string[]>();
    for (const ref of refs) {
      this.assertSameScope(ref.firestore);
      const ids = byCollection.get(ref.collectionId) || [];
      ids.push(ref.id);
      byCollection.set(ref.collectionId, ids);
    }
    const rows = new Map<string, DocRow>();
    for (const [collectionId, ids] of byCollection) {
      if (!(await this.hasTable(collectionId, tx))) continue;
      const unique = Array.from(new Set(ids));
      recordCommandReads(this, collectionId, unique);
      const sql = unique.length === 1
        ? `select id, data::text as data, created_at, updated_at from ${this.tableSource(collectionId)} where id = $1`
        : `select id, data::text as data, created_at, updated_at from ${this.tableSource(collectionId)} where id = any($1::text[])`;
      const result = await this.run<DocRow>(tx, sql, [unique.length === 1 ? unique[0] : unique], `Reading ${collectionId}`);
      for (const row of result.rows) rows.set(`${collectionId}/${row.id}`, row);
    }
    return refs.map(ref => snapshotFromRow(ref, rows.get(ref.path), readTime));
  }

  /** @internal */
  runQuery<T>(query: Query<T>, tx: TxContext): Promise<QuerySnapshot<T>> {
    return this.readInScope(tx, scoped => this.runQueryInScope(query, scoped));
  }

  private async runQueryInScope<T>(query: Query<T>, tx: TxContext): Promise<QuerySnapshot<T>> {
    this.assertSameScope(query.firestore);
    const readTime = Timestamp.now();
    if (!(await this.hasTable(query.collectionId, tx))) return new QuerySnapshot<T>(query, [], readTime);
    const spec = query.querySpec;
    const p = new Params();
    const sql = `select id, data::text as data, created_at, updated_at from ${this.tableSource(query.collectionId)}`
      + compileWhere(spec, p) + compileOrder(spec) + compileLimit(spec);
    const result = await this.run<DocRow>(tx, sql, p.values, `Querying ${query.collectionId}`);
    recordCommandReads(this, query.collectionId, result.rows.map(row => row.id));
    const collection = new CollectionReference<T>(this, query.collectionId);
    const docs = result.rows.map(row => new QueryDocumentSnapshot<T>(
      collection.doc(row.id), row.data, Timestamp.fromDate(row.created_at), Timestamp.fromDate(row.updated_at), readTime));
    return new QuerySnapshot<T>(query, docs, readTime);
  }

  /** @internal */
  countQuery<T>(query: Query<T>, tx: TxContext): Promise<number> {
    return this.readInScope(tx, scoped => this.countQueryInScope(query, scoped));
  }

  private async countQueryInScope<T>(query: Query<T>, tx: TxContext): Promise<number> {
    this.assertSameScope(query.firestore);
    if (!(await this.hasTable(query.collectionId, tx))) return 0;
    const spec = query.querySpec;
    const p = new Params();
    const inner = `select 1 from ${this.tableSource(query.collectionId)}` + compileWhere(spec, p)
      + (spec.limit !== undefined || spec.offset !== undefined ? compileOrder(spec) + compileLimit(spec) : '');
    const result = await this.run<{ count: string }>(tx, `select count(*) as count from (${inner}) s`, p.values, `Counting ${query.collectionId}`);
    return Number(result.rows[0]?.count || 0);
  }
  /** @internal Runs writes as one database transaction (a batch, or a single write). */
  async applyWrites(ops: WriteOp[]): Promise<WriteResult[]> {
    assertOutsideCommandStage();
    if (ops.length === 0) return [];
    if (this.sandbox) {
      await this.serializable(runner => this.executeOps(ops, runner, { failure: undefined }));
    } else if (ops.length === 1) {
      await this.executeOps(ops, this.pool, null);
    } else {
      try {
        await this.inTransaction('begin', runner => this.executeOps(ops, runner, null));
      } catch (err) {
        throw translateError(err, 'Batch write');
      }
    }
    const writeTime = Timestamp.now();
    return ops.map(() => ({ writeTime }));
  }
  /** @internal */
  async executeOps(ops: WriteOp[], runner: Runner, state: TxState | null): Promise<void> {
    assertOutsideCommandStage();
    if (state && state.failure !== undefined) {
      throw translateError(state.failure, 'Writing document');
    }
    const tx: TxContext = state ? { runner, state } : null;
    for (const op of ops) {
      this.assertSameScope(op.ref.firestore);
      if (!(await this.tables(runner, state)).has(op.ref.collectionId)) {
        throw invalid(`Unknown collection "${op.ref.collectionId}": add a table for it in supabase/migrations`);
      }
      const sql = this.sandbox ? sandboxWriteSql(op) : liveWriteSql(op);
      let result: pg.QueryResult;
      try {
        result = tx ? await this.run(tx, sql, op.params, `Writing ${op.ref.path}`) : await runner.query(sql, op.params);
      } catch (err) {
        const translated = translateError(err, `Writing ${op.ref.path}`);
        if (op.kind === 'create' && translated instanceof FirestoreError && translated.code === 6) {
          throw new FirestoreError(6, `Document already exists: ${op.ref.path}`, { cause: err });
        }
        throw translated;
      }
      if (result.rowCount === 0) {
        if (op.kind === 'create') throw new FirestoreError(6, `Document already exists: ${op.ref.path}`);
        if ('mustExist' in op && op.mustExist) throw new FirestoreError(5, `No document to ${op.kind}: ${op.ref.path}`);
      }
    }
  }
}
