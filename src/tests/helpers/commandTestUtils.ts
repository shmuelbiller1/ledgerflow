import express from 'express';
import type { Request, Response } from 'express';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import type { RequestUser } from '../../server/auth/requestUser';
import type { Firestore } from '../../server/db/firestore';
import type { AnyCommandDefinition, CommandDefinition, CommandRole } from '../../server/commands/types';
import type { CommandRunnerDependencies } from '../../server/utils/commandExecutor';
import { FieldValue } from '../../server/db/firestore';
import { CommandRegistry } from '../../server/commands/registry';
import { createCommandRouter } from '../../server/routes/commandRoutes';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** The memory database stores a server timestamp as a plain ISO string, as the Postgres layer does. */
function plain(value: unknown): unknown {
  if (value instanceof FieldValue) return value.kind === 'serverTimestamp' ? new Date().toISOString() : null;
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, inner]) => [key, plain(inner)]));
  }
  return value;
}

/**
 * A write's fields as stored: a plain object replaces the value it names (as this harness always
 * wrote), `FieldValue.increment` adds to it, and a server timestamp becomes an ISO string.
 */
function merge(current: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value instanceof FieldValue && value.kind === 'increment') {
      merged[key] = Number(merged[key] || 0) + Number(value.operand);
    } else if (value instanceof FieldValue && value.kind === 'delete') {
      delete merged[key];
    } else {
      merged[key] = plain(value);
    }
  }
  return merged;
}

class MemorySnapshot {
  readonly id: string;
  /** The document this snapshot came from: services mark entries through `snap.ref`, as they do in production. */
  readonly ref: MemoryRef | undefined;
  constructor(private readonly value: Record<string, unknown> | undefined, id: string, ref?: MemoryRef) { this.id = id; this.ref = ref; }
  get exists(): boolean { return this.value !== undefined; }
  data(): Record<string, unknown> | undefined { return this.value ? clone(this.value) : undefined; }
}

type StoredWrite = { method: 'set' | 'create' | 'update' | 'delete'; path: string; data?: Record<string, unknown>; merge?: boolean };

export class MemoryDb {
  private readonly documents = new Map<string, Record<string, unknown>>();
  private sequence = 0;
  directWriteCount = 0;
  beforeTransaction?: () => void;

  seed(path: string, data: Record<string, unknown>): void { this.documents.set(path, clone(data)); }
  read(path: string): Record<string, unknown> | undefined {
    const value = this.documents.get(path);
    return value ? clone(value) : undefined;
  }
  entries(collection: string): Array<{ id: string; data: Record<string, unknown> }> {
    const prefix = `${collection}/`;
    return [...this.documents.entries()].filter(([path]) => path.startsWith(prefix))
      .map(([path, data]) => ({ id: path.slice(prefix.length), data: clone(data) }));
  }

  /** `getAll` over several references, as the Postgres layer offers it (account validation reads accounts so). */
  async getAll(...refs: MemoryRef[]): Promise<MemorySnapshot[]> {
    return Promise.all(refs.map(ref => ref.get()));
  }

  collection(name: string): MemoryCollection { return new MemoryCollection(this, name); }

  /** The quoted table name a raw query may use. */
  tableSource(name: string): string { return `"${name}"`; }

  /** Enough of the raw row reader for the focused tests that use it: one table, rows of one workspace. */
  async readRows<R>(sql: string, params: unknown[]): Promise<R[]> {
    const match = /\bfrom\s+"?([A-Za-z0-9_]+)"?/i.exec(sql);
    if (!match) return [];
    const ws = params[0];
    let rows = this.entries(match[1]).filter(({ data }) => ws === undefined || data.workspaceId === ws);
    if (/coalesce\(data->>'status','pending'\)\s*=\s*'pending'/.test(sql)) {
      rows = rows.filter(({ data }) => String(data.status ?? 'pending') === 'pending');
    }
    if (/data->>'amountCents'\s*=\s*\$3/.test(sql) && params[2] !== undefined) {
      rows = rows.filter(({ data }) => String(data.amountCents) === String(params[2]));
    }
    const count = /\bselect\s+count\(\*\)(?:::\s*int)?\s+as\s+([A-Za-z0-9_]+)/i.exec(sql);
    if (count) {
      const event = /data->>'event'\s*=\s*'([^']*)'/i.exec(sql);
      if (event) rows = rows.filter(({ data }) => String(data.event ?? '') === event[1]);
      const monthParam = /left\(data->>'timestamp',\s*7\)\s*=\s*\$(\d+)/i.exec(sql);
      if (monthParam) {
        const month = String(params[Number(monthParam[1]) - 1] ?? '');
        rows = rows.filter(({ data }) => String(data.timestamp ?? '').slice(0, 7) === month);
      }
      return [{ [count[1]]: rows.length }] as R[];
    }
    const limit = /\blimit\s+\$(\d+)/i.exec(sql);
    const max = limit ? Number(params[Number(limit[1]) - 1]) : undefined;
    if (Number.isFinite(max)) rows = rows.slice(0, max);
    return rows.map(({ id, data }) => ({ id, data })) as R[];
  }

  /** There are no SQL tables here, so a search that runs over them finds none to look in. */
  async tables(): Promise<Set<string>> { return new Set(); }

  async runTransaction<T>(handler: (tx: MemoryTransaction) => Promise<T>): Promise<T> {
    this.beforeTransaction?.();
    const tx = new MemoryTransaction(this);
    const result = await handler(tx);
    tx.commit();
    return result;
  }

  recordDirectWrite(write: StoredWrite): void {
    this.directWriteCount++;
    this.apply(write);
  }

  apply(write: StoredWrite): void {
    const current = this.documents.get(write.path);
    if (write.method === 'delete') this.documents.delete(write.path);
    else if (write.method === 'create') {
      if (current) throw Object.assign(new Error(`ALREADY_EXISTS: ${write.path}`), { code: 6 });
      this.documents.set(write.path, clone(write.data || {}));
    } else if (write.method === 'update') {
      if (!current) throw Object.assign(new Error(`NOT_FOUND: ${write.path}`), { code: 5 });
      this.documents.set(write.path, merge(current, write.data || {}));
    } else {
      this.documents.set(write.path, merge(write.merge ? (current || {}) : {}, write.data || {}));
    }
  }
}

export class ReplayOnRetryMemoryDb extends MemoryDb {
  replayRecord?: { key: string; data: Record<string, unknown> };

  override async runTransaction<T>(handler: (tx: MemoryTransaction) => Promise<T>): Promise<T> {
    if (!this.replayRecord) return super.runTransaction(handler);
    const record = this.replayRecord;
    this.replayRecord = undefined;
    await handler(new MemoryTransaction(this)); // a concurrent transaction wins; discard this attempt's writes
    this.seed(`idempotencyKeys/${record.key}`, record.data);
    const retry = new MemoryTransaction(this);
    const result = await handler(retry);
    retry.commit();
    return result;
  }
}

class MemoryRef {
  readonly path: string;
  constructor(private readonly db: MemoryDb, readonly collectionName: string, readonly id: string) { this.path = `${collectionName}/${id}`; }
  async get(): Promise<MemorySnapshot> { return new MemorySnapshot(this.db.read(this.path), this.id, this); }
  async set(data: Record<string, unknown>): Promise<void> { this.db.recordDirectWrite({ method: 'set', path: this.path, data }); }
  async create(data: Record<string, unknown>): Promise<void> { this.db.recordDirectWrite({ method: 'create', path: this.path, data }); }
  async update(data: Record<string, unknown>): Promise<void> { this.db.recordDirectWrite({ method: 'update', path: this.path, data }); }
  async delete(): Promise<void> { this.db.recordDirectWrite({ method: 'delete', path: this.path }); }
}

class MemoryQuery {
  private readonly filters: Array<{ field: string; op: string; value: unknown }>;
  private readonly orders: Array<{ field: string; direction: 'asc' | 'desc' }>;
  constructor(
    private readonly db: MemoryDb,
    private readonly collectionName: string,
    filters: Array<{ field: string; op: string; value: unknown }> = [],
    /** `limit(1)` is how a command asks "is there any of these?" without reading the collection */
    private readonly max?: number,
    orders: Array<{ field: string; direction: 'asc' | 'desc' }> = [],
    private readonly afterCursor?: MemorySnapshot,
  ) {
    this.filters = filters;
    this.orders = orders;
  }
  where(field: string, op: string, value: unknown): MemoryQuery {
    return new MemoryQuery(this.db, this.collectionName, [...this.filters, { field, op, value }], this.max, this.orders, this.afterCursor);
  }
  orderBy(field: string, direction: 'asc' | 'desc' = 'asc'): MemoryQuery {
    return new MemoryQuery(this.db, this.collectionName, this.filters, this.max, [...this.orders, { field, direction }], this.afterCursor);
  }
  limit(count: number): MemoryQuery {
    return new MemoryQuery(this.db, this.collectionName, this.filters, count, this.orders, this.afterCursor);
  }
  startAfter(cursor: MemorySnapshot): MemoryQuery {
    return new MemoryQuery(this.db, this.collectionName, this.filters, this.max, this.orders, cursor);
  }
  count(): { get: () => Promise<{ data: () => { count: number } }> } {
    return {
      get: async () => {
        const snap = await this.get();
        return { data: () => ({ count: snap.size }) };
      },
    };
  }
  async get(): Promise<{ docs: MemorySnapshot[]; size: number; empty: boolean; forEach: (callback: (doc: MemorySnapshot) => void) => void }> {
    const compareValues = (left: unknown, right: unknown): number => {
      if (typeof left === 'number' && typeof right === 'number') return left - right;
      return String(left ?? '').localeCompare(String(right ?? ''));
    };
    const readField = (row: Record<string, unknown>, field: string): unknown => {
      if (field in row) return row[field];
      if (!field.includes('.')) return undefined;
      return field.split('.').reduce<unknown>(
        (cur, part) => (cur !== null && typeof cur === 'object' ? (cur as Record<string, unknown>)[part] : undefined),
        row,
      );
    };
    const matches = (row: { id: string; data: Record<string, unknown> }, filter: { field: string; op: string; value: unknown }) => {
      const current = filter.field === '__name__' ? row.id : readField(row.data, filter.field);
      if (filter.op === 'array-contains') return Array.isArray(current) && current.includes(filter.value);
      if (filter.op === 'in') return Array.isArray(filter.value) && filter.value.includes(current);
      if (filter.op === '!=') return current !== filter.value;
      if (filter.op === '<=') return current !== undefined && current !== null && compareValues(current, filter.value) <= 0;
      if (filter.op === '<') return current !== undefined && current !== null && compareValues(current, filter.value) < 0;
      if (filter.op === '>=') return current !== undefined && current !== null && compareValues(current, filter.value) >= 0;
      if (filter.op === '>') return current !== undefined && current !== null && compareValues(current, filter.value) > 0;
      return current === filter.value;
    };
    const compareRows = (a: { id: string; data: Record<string, unknown> }, b: { id: string; data: Record<string, unknown> }): number => {
      for (const order of this.orders) {
        const cmp = compareValues(a.data[order.field], b.data[order.field]);
        if (cmp !== 0) return order.direction === 'desc' ? -cmp : cmp;
      }
      return a.id.localeCompare(b.id);
    };
    const filtered = this.db.entries(this.collectionName).filter(row => this.filters.every(filter => matches(row, filter)));
    // Production answers in document-id order by default, including a limited first page:
    // sorting only once a cursor appears would make page two skip everything before the
    // first page's last (insertion-ordered) row.
    if (this.orders.length > 0 || this.afterCursor || this.max !== undefined) {
      filtered.sort(compareRows);
    }
    const afterRow = this.afterCursor ? { id: this.afterCursor.id, data: this.afterCursor.data() || {} } : undefined;
    const paged = afterRow ? filtered.filter(row => compareRows(row, afterRow) > 0) : filtered;
    const docs = paged
      .slice(0, this.max ?? undefined)
      // every snapshot carries the reference it came from, as production snapshots do: a service deletes
      // `snap.ref` (`tx.delete(doc.ref)`), and without it a bulk delete fails only in the test harness
      .map(row => new MemorySnapshot(row.data, row.id, new MemoryRef(this.db, this.collectionName, row.id)));
    return { docs, size: docs.length, empty: docs.length === 0, forEach: (callback: (doc: MemorySnapshot) => void) => { docs.forEach(callback); } };
  }
}

class MemoryCollection {
  constructor(private readonly db: MemoryDb, readonly name: string) {}
  doc(id?: string): MemoryRef {
    const nextId = id || `memory-${++(this.db as unknown as { sequence: number }).sequence}`;
    return new MemoryRef(this.db, this.name, nextId);
  }
  where(field: string, op: string, value: unknown): MemoryQuery { return new MemoryQuery(this.db, this.name).where(field, op, value); }
  count(): { get: () => Promise<{ data: () => { count: number } }> } { return new MemoryQuery(this.db, this.name).count(); }
}

class MemoryTransaction {
  // ordered staged writes (a later write to the same path applies after the earlier one at commit)
  private readonly writes: StoredWrite[] = [];
  constructor(private readonly db: MemoryDb) {
    // A sandbox database exposes its open tables to transaction checks; the default memory database does not.
    if ((db as unknown as { sandboxId?: string }).sandboxId) {
      (this as unknown as { tablesExist: (...names: string[]) => Promise<boolean> }).tablesExist = async () => true;
    }
  }
  async get(ref: unknown): Promise<unknown> {
    // the same rule the real transaction enforces (db/pgFirestore.ts): a read once a write is queued
    // throws. Without it a handler that reads after writing passes here and fails in production, which
    // is exactly how the first draft of transaction.reset shipped broken.
    if (this.writes.length > 0) throw new Error('Firestore transactions require all reads to be executed before all writes');
    if (ref instanceof MemoryQuery) return ref.get();
    const path = String((ref as { path?: unknown }).path || '');
    const source = ref instanceof MemoryRef ? ref : undefined;
    return new MemorySnapshot(this.db.read(path), path.split('/').at(-1) || '', source);
  }
  async getAll(...refs: unknown[]): Promise<unknown[]> { return Promise.all(refs.map(ref => this.get(ref))); }
  /** The in-memory database has no SQL; restore's temp-table marker (Postgres-only) is a no-op here. */
  async runLocalSql(): Promise<void> {}
  set(ref: unknown, data: Record<string, unknown>, options?: { merge?: boolean }): this { this.stage('set', ref, data, options?.merge); return this; }
  create(ref: unknown, data: Record<string, unknown>): this { this.stage('create', ref, data); return this; }
  update(ref: unknown, data: Record<string, unknown>): this { this.stage('update', ref, data); return this; }
  delete(ref: unknown): this { this.stage('delete', ref); return this; }
  private stage(method: StoredWrite['method'], ref: unknown, data?: Record<string, unknown>, merge?: boolean): void {
    const path = String((ref as { path?: unknown }).path || '');
    // kept as written: a FieldValue.increment must reach the commit as itself, not as a plain object
    this.writes.push({ method, path, ...(data ? { data } : {}), ...(merge ? { merge: true } : {}) });
  }
  commit(): void { for (const write of this.writes) this.db.apply(write); }
}

// a person who just signed in: real users always carry a sign-in time from token verification (#941)
export const owner: RequestUser = { uid: 'owner-1', email: 'owner@example.test', aal: 'aal2', auth_time: Math.floor(Date.now() / 1000) };
export const workspaceId = 'ws-command-test';

export function seedWorkspace(db: MemoryDb, id = workspaceId, fields: Record<string, unknown> = {}): void {
  db.seed(`workspaces/${id}`, { uid: owner.uid, members: [owner.uid], currency: 'USD', ...fields });
}

/** The books a draft document is prepared against (the A-185 harness): accounts, the customer, open tables. */
export function seedBooks(db: MemoryDb, ws: string, currency?: string): void {
  Object.assign(db, { tablesExist: async () => true });
  if (currency) seedWorkspace(db, ws, { currency, defaultCurrency: currency });
  else seedWorkspace(db, ws);
  const accounts = [
    { id: `${ws}_cash`, name: 'Cash & Cash Equivalents', type: 'asset', category: 'Cash & Cash Equivalents', code: '1000' },
    { id: `${ws}_ar`, name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
    { id: `${ws}_sales`, name: 'Sales Revenue', type: 'income', category: 'Revenue', code: '4000' },
    { id: `${ws}_tax`, name: 'Sales Tax Payable', type: 'liability', category: 'Taxes', code: '2200' },
  ];
  for (const account of accounts) db.seed(`chartAccounts/${account.id}`, { workspaceId: ws, uid: owner.uid, balanceCents: 0, ...account });
  db.seed(`customers/${ws}_c1`, { id: `${ws}_c1`, workspaceId: ws, uid: owner.uid, name: 'Bright Side Co' });
}

/** Serialize commits the way PostgreSQL's SERIALIZABLE isolation does: transactions run one at a time. */
export class SerialDb extends MemoryDb {
  private tail: Promise<unknown> = Promise.resolve();
  override runTransaction<T>(handler: Parameters<MemoryDb['runTransaction']>[0]): Promise<T> {
    const next = this.tail.then(() => super.runTransaction(handler));
    this.tail = next.catch(() => undefined);
    return next as Promise<T>;
  }
}

export function fakeRequest(user: RequestUser, body: unknown, operationId?: string): Request {
  return {
    user,
    body,
    headers: operationId ? { 'idempotency-key': operationId } : {},
    params: {},
    query: {},
    method: 'POST',
    url: '/api/v1/commands/demo.record',
    originalUrl: '/api/v1/commands/demo.record',
  } as unknown as Request;
}

export function captureResponse(): { response: Response; status: number; body: unknown } {
  const captured: { status: number; body: unknown } = { status: 200, body: undefined };
  const response = {
    status(code: number) { captured.status = code; return this; },
    json(body: unknown) { captured.body = body; return this; },
  } as unknown as Response;
  return { response, ...captured };
}

export type TestCounters = { runs: number; previews: number; afterCommit: number; audits: number };
export const testInput = z.object({ workspaceId: z.string(), value: z.string(), date: z.string().optional() }).strict();
export type TestResult = { saved: true; value: string };

export function recordingCommand(counters: TestCounters, name: `${string}.${string}` = 'demo.record', risk: 'normal' | 'high' = 'normal'): CommandDefinition<typeof testInput, TestResult> {
  return {
    name,
    input: testInput,
    roles: ['owner', 'accountant'] as const satisfies readonly CommandRole[],
    dated: 'date',
    async handler(ctx, tx, input) {
      counters.runs++;
      tx.set(ctx.db.collection('commandRecords').doc('last'), { workspaceId: ctx.workspaceId, value: input.value });
      ctx.afterCommit(() => { counters.afterCommit++; return { delivered: true }; });
      return { saved: true, value: input.value };
    },
    async preview(_ctx, input) { counters.previews++; return { title: `Record ${input.value}`, lines: [input.value] }; },
    audit(_input, result) { return { action: 'COMMAND_TEST', entityType: 'commandRecord', entityId: 'last', description: `Recorded ${result.value}` }; },
    inverse() { return null; },
    risk,
    describe: {
      sentence: 'Record a value for the test workspace, and do not use it for financial postings.',
      example: { workspaceId, value: 'example' },
      refusals: [{ code: 'INVALID_INPUT', when: 'Input is malformed.', next: 'Correct it.' }],
    },
  };
}

export function runnerDependencies(db: MemoryDb, counters?: TestCounters): CommandRunnerDependencies {
  return {
    getDb: () => db as unknown as Firestore,
    auditWriter: async () => { if (counters) counters.audits++; return 'audit-test'; },
    outboxWriter: false,
    checkCapacity: async () => {},
  };
}

export const invocationInput = (value = 'first') => ({ workspaceId, value });

export interface CommandHarness {
  db: MemoryDb;
  counters: TestCounters;
  registry: CommandRegistry;
  dependencies: CommandRunnerDependencies;
  /** run a registered command as `uid`; `workspace` is the one named in the body (the seeded one by default) */
  run(uid: string, name: string, input: Record<string, unknown>, workspace?: string): Promise<globalThis.Response>;
  /** ask for a preview: it writes nothing, and the workspace is always the seeded one */
  preview(uid: string, name: string, input: Record<string, unknown>): Promise<globalThis.Response>;
  close(): Promise<void>;
}

/**
 * The command router over HTTP for a test: a memory database seeded by the caller, the runner's
 * dependencies and counters, the commands registered, and `run`/`preview` that ask the same router a
 * route asks. The tests that watch a batch of commands share this rather than rebuild the server.
 */
export async function commandHarness(options: {
  commands: AnyCommandDefinition[];
  /** the workspace the seeded data belongs to; `run` names it unless told otherwise */
  workspaceId: string;
  seed(db: MemoryDb): void;
}): Promise<CommandHarness> {
  const db = new MemoryDb();
  options.seed(db);
  const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
  const dependencies = runnerDependencies(db, counters);
  const registry = new CommandRegistry();
  for (const command of options.commands) registry.register(command);

  const app = express();
  // the API does not announce what it is built with (helmet does this in server.ts); the harness
  // answers as the server does
  app.disable('x-powered-by');
  app.use(express.json());
  app.use((req, _res, next) => {
    const uid = req.header('x-test-uid');
    if (uid) (req as unknown as { user: RequestUser }).user = { uid, email: `${uid}@example.test`, displayName: 'Test Person', aal: 'aal2' };
    next();
  });
  app.use('/api/v1/commands', createCommandRouter(registry, dependencies));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const run = (uid: string, name: string, input: Record<string, unknown>, workspace = options.workspaceId) => fetch(`${base}/api/v1/commands/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-uid': uid },
    body: JSON.stringify({ workspaceId: workspace, input }),
  });
  const preview = (uid: string, name: string, input: Record<string, unknown>) => fetch(`${base}/api/v1/commands/${name}/preview`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-uid': uid },
    body: JSON.stringify({ workspaceId: options.workspaceId, input }),
  });

  return {
    db, counters, registry, dependencies, run, preview,
    async close() { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); },
  };
}
