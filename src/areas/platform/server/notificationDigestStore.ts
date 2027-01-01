import { FieldValue } from '../../../server/db/firestore';
import type { Firestore } from '../../../server/db/firestore';
import { sha256Sync } from '../../../lib/algorithms';
import { logger } from '../../../server/utils/logger';

export const DIGEST_PAGE_SIZE = 200;
export const DIGEST_CURSORS_FIELD = 'notificationDigestCursors';
// The delivery cursor names the last row actually rendered. The scan cursor can be farther
// ahead because it also covers rows which were ineligible or deferred; the retry list is what
// makes those older rows eligible again without sending an already-rendered row twice.
export const DIGEST_SCAN_CURSORS_FIELD = 'notificationDigestScanCursors';
export const DIGEST_RETRY_FIELD = 'notificationDigestRetry';
export const DIGEST_INITIALIZED_FIELD = 'notificationDigestInitialized';
export const DIGEST_DELIVERY_POINTER_FIELD = 'notificationDigestDeliveryId';
export const DIGEST_DELIVERY_EVENT = 'digest-delivery';
export const DIGEST_LOCK_FIELD = 'notificationDigestLock';
/** A crashed worker releases its lease by expiry; normal workers release it in `finally`. */
export const DIGEST_LOCK_MS = 15 * 60_000;

export type DigestNoticeRow = {
  id: string;
  uid?: string;
  workspace_id: string;
  kind: string;
  title: string;
  message: string;
  created: string;
};
export type DigestCursor = { createdAt: string; id: string };
export type DigestCursors = Record<string, DigestCursor>;
export type DigestRetryRow = DigestCursor & { workspaceId: string };
export type DigestCheckpoint = {
  cursors: DigestCursors;
  scanCursors: DigestCursors;
  retry: DigestRetryRow[];
  lastDigestAt: string;
  initialized: boolean;
};
export type DigestDeliveryStatus = 'prepared' | 'sending' | 'sent' | 'failed' | 'ambiguous';
export type DigestDelivery = {
  id: string;
  uid: string;
  status: DigestDeliveryStatus;
  idempotencyKey: string;
  provider?: string;
  startedAt: string;
  /** When the first provider attempt began; bounds safe idempotent retries to the provider's key retention. */
  firstAttemptAt?: string;
  completedAt?: string;
  email: { to: string; subject: string; html: string; text: string };
  checkpoint: DigestCheckpoint;
  workspaceIds: string[];
  /** Exact notices in the rendered payload; required before an unsent retry can be trusted. */
  noticeKeys?: string[];
};
export type DigestPerson = { id: string; data: Record<string, unknown> };

export const validDigestTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));

/** Only an explicit unread value is a request to email. Unknown metadata is not guessed as unread. */
export function digestReadState(value: unknown): 'unread' | 'read' | 'malformed' {
  if (value === true || value === 'true') return 'read';
  if (value === false || value === 'false' || value === undefined || value === null) return 'unread';
  return 'malformed';
}

export function readDigestCursor(value: unknown): DigestCursor | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  if (!validDigestTimestamp(candidate.createdAt) || typeof candidate.id !== 'string') return undefined;
  // An empty id is the inclusive recovery cursor used for a workspace which could not be
  // checked. It is deliberately different from a normal keyset cursor, whose id is nonempty.
  return { createdAt: candidate.createdAt, id: candidate.id };
}

export function readDigestCursors(value: unknown): DigestCursors {
  const cursors: DigestCursors = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return cursors;
  for (const [workspaceId, cursorValue] of Object.entries(value as Record<string, unknown>)) {
    const cursor = readDigestCursor(cursorValue);
    if (cursor && workspaceId) cursors[workspaceId] = cursor;
  }
  return cursors;
}

export function readDigestRetry(value: unknown): DigestRetryRow[] {
  if (!Array.isArray(value)) return [];
  const rows: DigestRetryRow[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const candidate = entry as Record<string, unknown>;
    const cursor = readDigestCursor(candidate);
    if (!cursor || typeof candidate.workspaceId !== 'string' || !candidate.workspaceId) continue;
    const row = { workspaceId: candidate.workspaceId, ...cursor };
    const key = `${row.workspaceId}\u0000${row.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
  }
  return rows;
}

export function digestRowKey(row: DigestNoticeRow): string {
  return `${row.workspace_id}\u0000${row.id}`;
}

export function digestRetryKey(row: DigestRetryRow): string {
  return `${row.workspaceId}\u0000${row.id}`;
}

export function normalizeDigestRow(row: Record<string, unknown>): DigestNoticeRow {
  const rawCreated = row.created ?? row.createdAt;
  const created = rawCreated instanceof Date ? rawCreated.toISOString() : String(rawCreated || '');
  if (!validDigestTimestamp(created)) throw new Error('Notification digest row has no valid keyset timestamp');
  const workspaceId = String(row.workspace_id || row.workspaceId || '');
  const kind = String(row.kind || '');
  const title = String(row.title || '');
  const message = String(row.message || '');
  // Some small fake pools predate document ids. Give those rows a stable identity; a full page
  // without real ids still fails closed below instead of pretending that its cursor advanced.
  const id = String(row.id || sha256Sync(JSON.stringify([workspaceId, kind, title, message, created])));
  return {
    id,
    ...(row.uid ? { uid: String(row.uid) } : {}),
    workspace_id: workspaceId,
    kind,
    title,
    message,
    created,
  };
}

/** Compare instants, not their storage representation. Legacy rows may use any Date.parse-valid
 * format, so lexicographic ordering can put a newer row before an older one (and can hide it from
 * the legacy timestamp window). Invalid values never reach these helpers after normalization. */
export function compareDigestInstants(left: string, right: string): number {
  const leftTime = Date.parse(left);
  const rightTime = Date.parse(right);
  if (!Number.isFinite(leftTime) || !Number.isFinite(rightTime)) return left.localeCompare(right);
  return leftTime === rightTime ? 0 : leftTime < rightTime ? -1 : 1;
}

export function compareDigestRows(left: DigestNoticeRow, right: DigestNoticeRow): number {
  return compareDigestInstants(left.created, right.created) || left.id.localeCompare(right.id);
}

export function afterDigestCursor(row: DigestNoticeRow, cursor: DigestCursor): boolean {
  const order = compareDigestInstants(row.created, cursor.createdAt);
  if (order !== 0) return order > 0;
  // Empty-id cursors are inclusive recovery checkpoints, not a request to skip every row at
  // the same instant. Normal cursors use the document id as the tie breaker, even when two
  // rows store the same instant in different formats.
  return cursor.id ? row.id > cursor.id : true;
}

export function inDigestWindow(row: DigestNoticeRow, options: { since?: string; cursor?: DigestCursor; inclusiveSince?: boolean }): boolean {
  if (options.cursor) return afterDigestCursor(row, options.cursor);
  if (!options.since) return true;
  const order = compareDigestInstants(row.created, options.since);
  return options.inclusiveSince ? order >= 0 : order > 0;
}

export function compareDigestCursors(left: DigestCursor, right: DigestCursor): number {
  const order = compareDigestInstants(left.createdAt, right.createdAt);
  if (order !== 0) return order;
  if (left.id === right.id) return 0;
  // The empty id is an inclusive recovery boundary, before a real document at the same instant.
  if (!left.id) return -1;
  if (!right.id) return 1;
  return left.id < right.id ? -1 : 1;
}

export async function readDigestPagesSql(
  db: Firestore,
  uid: string,
  options: { workspaceId?: string; since?: string; cursor?: DigestCursor; inclusiveSince?: boolean },
): Promise<DigestNoticeRow[]> {
  const rows: DigestNoticeRow[] = [];
  // The SQL keyset is the document id, never the raw timestamp text. Timestamp windows are
  // applied after Date.parse normalization below; this keeps valid legacy formats chronological
  // and lets an invalid timestamp be skipped without poisoning the next page.
  let lastId: string | undefined;
  const seenPages = new Set<string>();
  for (let page = 0; ; page++) {
    if (page >= 10_000) throw new Error('Notification digest pagination exceeded its safety limit');
    const params: unknown[] = [uid];
    const clauses = [
      `data->>'uid' = $1`,
      // Legacy rows can contain a non-boolean read value. Compare the text instead of casting it:
      // malformed metadata must not abort the whole digest scan or hide later valid notices.
      `data->>'read' is distinct from 'true'`,
      `data->>'createdAt' is not null`,
    ];
    if (options.workspaceId) {
      params.push(options.workspaceId);
      clauses.push(`data->>'workspaceId' = $${params.length}`);
    }
    if (lastId) {
      params.push(lastId);
      clauses.push(`id > $${params.length}`);
    }
    const { rows: pageRows } = await db.pool.query<Record<string, unknown>>(
      `select id, data->>'uid' as uid, workspace_id, data->>'kind' as kind,
              data->>'title' as title, data->>'message' as message, data->>'createdAt' as created,
              data->>'read' as read
         from ${db.tableSource('notifications')}
        where ${clauses.join(' and ')}
        order by id limit ${DIGEST_PAGE_SIZE}`,
      params,
    );
    if (pageRows.length === 0) break;
    const normalized = pageRows.map(row => {
      // Missing/false (including the legacy string "false") is unread. A true value is excluded
      // by the query; any other value is malformed and is skipped rather than guessed to be unread.
      if (digestReadState(row.read) !== 'unread') {
        if (digestReadState(row.read) === 'malformed') logger.warn('notice digest row has malformed read metadata', { uid, id: row.id });
        return undefined;
      }
      try { return normalizeDigestRow(row); }
      catch (err) {
        // A malformed row is not safe to render, but it must not poison every later row. The raw
        // row still supplies the next keyset cursor below.
        logger.warn('notice digest row has invalid metadata', { uid, error: err instanceof Error ? err.message : String(err) });
        return undefined;
      }
    });
    const pageKey = pageRows.map((row, index) => `${String(row.workspace_id || row.workspaceId || '')}\u0000${String(row.id || normalized[index]?.id || '')}\u0000${String(row.created ?? row.createdAt ?? '')}`).join('\n');
    if (seenPages.has(pageKey)) throw new Error('Notification digest page did not advance');
    seenPages.add(pageKey);
    rows.push(...normalized.filter((row): row is DigestNoticeRow => Boolean(row)));
    if (pageRows.length < DIGEST_PAGE_SIZE) break;
    const rawLast = pageRows[pageRows.length - 1];
    const id = String(rawLast.id || normalized[normalized.length - 1]?.id || '');
    if (!id) throw new Error('Notification digest page has no usable document-id cursor');
    lastId = id;
  }
  return rows.filter(row => inDigestWindow(row, options)).sort(compareDigestRows);
}

export type DigestCollectionPage = { rows: DigestNoticeRow[]; sourceRows: number };

/** The in-memory Firestore-compatible handle has no SQL pool. Read through its collection API. */
export async function readDigestPagesCollection(
  db: Firestore,
  uid: string,
  options: { workspaceId?: string; since?: string; cursor?: DigestCursor; inclusiveSince?: boolean },
): Promise<DigestCollectionPage> {
  const collection = db.collection('notifications') as unknown as {
    where?: (field: string, op: string, value: unknown) => unknown;
    get: () => Promise<{ docs: Array<{ id: string; data: () => Record<string, unknown> }> }>;
  };
  let query: unknown = collection;
  if (typeof collection.where === 'function') {
    query = collection.where('uid', '==', uid);
    if (options.workspaceId && typeof (query as { where?: unknown }).where === 'function') {
      query = (query as { where: (field: string, op: string, value: unknown) => unknown })
        .where('workspaceId', '==', options.workspaceId);
    }
  }
  const snap = await (query as { get: () => Promise<{ docs: Array<{ id: string; data: () => Record<string, unknown> }> }> }).get();
  const scoped = snap.docs.map(doc => ({ id: doc.id, data: doc.data() || {} })).filter(({ data }) => {
    if (data.uid !== uid) return false;
    return !options.workspaceId || data.workspaceId === options.workspaceId;
  });
  const rows: DigestNoticeRow[] = [];
  for (const { id, data } of scoped) {
    // Missing/false (including the legacy string form) is unread. Unknown values are malformed,
    // not permission to email; unknown kinds are handled at the authorization boundary.
    const readState = digestReadState(data.read);
    if (readState === 'read') continue;
    if (readState === 'malformed') {
      logger.warn('notice digest row has malformed read metadata', { uid, id });
      continue;
    }
    if (!data.createdAt) continue;
    let row: DigestNoticeRow;
    try {
      row = normalizeDigestRow({ ...data, id, workspace_id: data.workspaceId, created: data.createdAt });
    } catch (err) {
      logger.warn('notice digest row has invalid metadata', { uid, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    if (inDigestWindow(row, options)) rows.push(row);
  }
  rows.sort(compareDigestRows);
  return { rows, sourceRows: scoped.length };
}

export function rawDigestPool(db: Firestore): { query: (...args: never[]) => unknown; connect?: unknown } | undefined {
  try {
    const pool = (db as unknown as { pool?: { query?: unknown; connect?: unknown } }).pool;
    return pool && typeof pool.query === 'function' ? pool as never : undefined;
  } catch { return undefined; }
}

export function hasCollectionReader(db: Firestore): boolean {
  try {
    const collection = db.collection('notifications') as unknown as { get?: unknown; where?: unknown };
    return typeof collection.get === 'function' || typeof collection.where === 'function';
  } catch { return false; }
}

export async function readDigestPages(
  db: Firestore,
  uid: string,
  options: { workspaceId?: string; since?: string; cursor?: DigestCursor; inclusiveSince?: boolean },
): Promise<DigestNoticeRow[]> {
  const pool = rawDigestPool(db);
  const realSqlPool = Boolean(pool && typeof pool.connect === 'function');
  let rows: DigestNoticeRow[];
  if (realSqlPool) {
    rows = await readDigestPagesSql(db, uid, options);
  } else if (hasCollectionReader(db)) {
    try {
      const collectionPage = await readDigestPagesCollection(db, uid, options);
      // A fixed-row fake pool can be used without seeding its collection. Use that pool only
      // when there are no matching collection rows; a real empty result stays empty.
      rows = collectionPage.sourceRows > 0 || !pool ? collectionPage.rows : await readDigestPagesSql(db, uid, options);
    } catch (err) {
      if (!pool) throw err;
      rows = await readDigestPagesSql(db, uid, options);
    }
  } else {
    if (!pool) throw new Error('Notification digest requires a database reader');
    rows = await readDigestPagesSql(db, uid, options);
  }
  return rows
    .filter(row => (!row.uid || row.uid === uid) && (!options.workspaceId || row.workspace_id === options.workspaceId))
    .sort(compareDigestRows);
}

export async function readDailyPeople(db: Firestore): Promise<DigestPerson[]> {
  const pool = rawDigestPool(db);
  if (pool && typeof pool.connect === 'function') {
    const { rows } = await db.pool.query<DigestPerson>(
      `select id, data from ${db.tableSource('users')} where data->>'notificationEmail' = 'daily'`, [],
    );
    return rows;
  }
  try {
    const collection = db.collection('users') as unknown as {
      where?: (field: string, op: string, value: unknown) => unknown;
      get: () => Promise<{ docs: Array<{ id: string; data: () => Record<string, unknown> }> }>;
    };
    const query = typeof collection.where === 'function' ? collection.where('notificationEmail', '==', 'daily') : collection;
    const snap = await (query as typeof collection).get();
    const people = snap.docs.map(doc => ({ id: doc.id, data: doc.data() || {} }));
    if (people.length > 0 || !pool) return people;
  } catch (err) {
    if (!pool) throw err;
  }
  if (!pool) return [];
  const { rows } = await db.pool.query<DigestPerson>(
    `select id, data from ${db.tableSource('users')} where data->>'notificationEmail' = 'daily'`, [],
  );
  return rows;
}

/** Save cursors and the legacy timestamp together, so a retry cannot advance one without the other. */
export async function saveDigestCheckpoint(
  db: Firestore,
  uid: string,
  checkpoint: DigestCheckpoint,
  clearDelivery = false,
  expectedDeliveryId?: string,
): Promise<void> {
  const ref = db.collection('users').doc(uid);
  const state: Record<string, unknown> = {
    lastDigestAt: checkpoint.lastDigestAt,
    [DIGEST_CURSORS_FIELD]: checkpoint.cursors,
    [DIGEST_SCAN_CURSORS_FIELD]: checkpoint.scanCursors,
    [DIGEST_RETRY_FIELD]: checkpoint.retry,
    [DIGEST_INITIALIZED_FIELD]: checkpoint.initialized,
  };
  if (typeof db.runTransaction === 'function') {
    await db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data() || {};
      const pointer = current[DIGEST_DELIVERY_POINTER_FIELD];
      if (expectedDeliveryId && pointer && pointer !== expectedDeliveryId) {
        throw new Error('Notification digest delivery changed while its checkpoint was being saved');
      }
      tx.set(ref, {
        ...current,
        uid: current.uid || uid,
        ...state,
        ...(clearDelivery ? { [DIGEST_DELIVERY_POINTER_FIELD]: FieldValue.delete() } : {}),
      });
    });
  } else {
    const current = (await ref.get()).data() || {};
    const pointer = current[DIGEST_DELIVERY_POINTER_FIELD];
    if (expectedDeliveryId && pointer && pointer !== expectedDeliveryId) {
      throw new Error('Notification digest delivery changed while its checkpoint was being saved');
    }
    await ref.set({
      ...current,
      uid: current.uid || uid,
      ...state,
      ...(clearDelivery ? { [DIGEST_DELIVERY_POINTER_FIELD]: null } : {}),
    }, { merge: true });
  }
}

/** Claim an exact email payload and its next checkpoint before any external send. */
export async function saveDigestIntent(db: Firestore, uid: string, delivery: DigestDelivery): Promise<void> {
  const userRef = db.collection('users').doc(uid);
  const eventRef = db.collection('emailEvents').doc(delivery.id);
  const event = { event: DIGEST_DELIVERY_EVENT, ...delivery, deliveryStatus: delivery.status, id: eventRef.id };
  if (typeof db.runTransaction === 'function') {
    await db.runTransaction(async tx => {
      const current = (await tx.get(userRef)).data() || {};
      const pointer = current[DIGEST_DELIVERY_POINTER_FIELD];
      if (pointer && pointer !== delivery.id) throw new Error('A notification digest delivery is already pending');
      tx.set(eventRef, event);
      tx.set(userRef, { ...current, uid: current.uid || uid, [DIGEST_DELIVERY_POINTER_FIELD]: eventRef.id });
    });
    return;
  }
  const current = (await userRef.get()).data() || {};
  const pointer = current[DIGEST_DELIVERY_POINTER_FIELD];
  if (pointer && pointer !== delivery.id) throw new Error('A notification digest delivery is already pending');
  await eventRef.set(event);
  try {
    await userRef.set({ ...current, uid: current.uid || uid, [DIGEST_DELIVERY_POINTER_FIELD]: eventRef.id }, { merge: true });
  } catch (err) {
    await eventRef.delete().catch(() => undefined);
    throw err;
  }
}

export async function updateDigestDelivery(
  db: Firestore,
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const ref = db.collection('emailEvents').doc(id);
  if (typeof db.runTransaction === 'function') {
    await db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data();
      if (!current) throw new Error('Notification digest delivery intent is missing');
      tx.set(ref, { ...current, ...patch });
    });
    return;
  }
  const current = (await ref.get()).data() || {};
  await ref.set({ ...current, ...patch });
}

export function parseDigestCheckpoint(value: unknown): DigestCheckpoint | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (!validDigestTimestamp(raw.lastDigestAt) || typeof raw.initialized !== 'boolean') return undefined;
  if (!raw.cursors || typeof raw.cursors !== 'object' || Array.isArray(raw.cursors)) return undefined;
  const cursors: DigestCursors = {};
  for (const [workspaceId, cursorValue] of Object.entries(raw.cursors as Record<string, unknown>)) {
    const cursor = readDigestCursor(cursorValue);
    if (!cursor || !workspaceId) return undefined;
    cursors[workspaceId] = cursor;
  }
  // Intents written before scan/retry state was introduced remain recoverable: their delivery
  // cursor is the best available scan boundary and there are no explicit retry rows to restore.
  if (raw.scanCursors !== undefined && (!raw.scanCursors || typeof raw.scanCursors !== 'object' || Array.isArray(raw.scanCursors))) return undefined;
  if (raw.retry !== undefined && !Array.isArray(raw.retry)) return undefined;
  const scanCursors = raw.scanCursors === undefined ? cursors : readDigestCursors(raw.scanCursors);
  const retry = raw.retry === undefined ? [] : readDigestRetry(raw.retry);
  if ((raw.scanCursors !== undefined && Object.keys(scanCursors).length !== Object.keys(raw.scanCursors).length)
    || (raw.retry !== undefined && retry.length !== raw.retry.length)) return undefined;
  return { cursors, scanCursors, retry, lastDigestAt: raw.lastDigestAt, initialized: raw.initialized };
}

export function readDigestNoticeKeys(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 50) return undefined;
  if (value.some(key => typeof key !== 'string' || !key)) return undefined;
  const keys = value as string[];
  if (new Set(keys).size !== keys.length) return undefined;
  return [...keys];
}

export async function readDigestDelivery(db: Firestore, uid: string, id: string): Promise<DigestDelivery | undefined> {
  const snap = await db.collection('emailEvents').doc(id).get();
  const raw = snap.data();
  if (!raw || raw.event !== DIGEST_DELIVERY_EVENT || raw.uid !== uid) return undefined;
  const statuses = new Set<DigestDeliveryStatus>(['prepared', 'sending', 'sent', 'failed', 'ambiguous']);
  const status = raw.deliveryStatus as DigestDeliveryStatus;
  const checkpoint = parseDigestCheckpoint(raw.checkpoint);
  const email = raw.email as Record<string, unknown> | undefined;
  const noticeKeys = raw.noticeKeys === undefined ? undefined : readDigestNoticeKeys(raw.noticeKeys);
  if (!statuses.has(status) || !checkpoint || !email || typeof email.to !== 'string'
    || typeof email.subject !== 'string' || typeof email.html !== 'string' || typeof email.text !== 'string'
    || typeof raw.idempotencyKey !== 'string' || !raw.idempotencyKey
    || (raw.noticeKeys !== undefined && !noticeKeys)) return undefined;
  return {
    id,
    uid,
    status,
    idempotencyKey: raw.idempotencyKey,
    ...(typeof raw.provider === 'string' ? { provider: raw.provider } : {}),
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '',
    ...(validDigestTimestamp(raw.firstAttemptAt) ? { firstAttemptAt: raw.firstAttemptAt } : {}),
    ...(typeof raw.completedAt === 'string' ? { completedAt: raw.completedAt } : {}),
    email: { to: email.to, subject: email.subject, html: email.html, text: email.text },
    checkpoint,
    workspaceIds: Array.isArray(raw.workspaceIds) ? raw.workspaceIds.filter((item): item is string => typeof item === 'string' && Boolean(item)) : [],
    ...(noticeKeys ? { noticeKeys } : {}),
  };
}
