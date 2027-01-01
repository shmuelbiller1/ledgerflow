import { randomUUID } from 'node:crypto';
import { BRAND } from '../../config/brand';
import { FieldValue, requireLiveDb } from '../db/firestore';
import type { Firestore, Transaction } from '../db/firestore';
import { digestEmail, noticeEmail } from '../../lib/noticeEmailBody';
import { emailMode, type NotificationEmailMode } from '../../lib/notificationEmail';
import { configuredMailProvider, isMailConfigured, mailProviderHonorsIdempotency, MailRejected, sendMail } from './mailer';
import { sha256Sync } from '../../lib/algorithms';
import { getTrustedAppUrl } from '../utils/urlHelper';
import { logger } from '../utils/logger';
import { noticeIn, personLanguage } from './noticeWords';
import { assertEmailAllowance, PlanLimitError } from './planLimitEnforcement';
import { booksAtRest } from '../../lib/scheduledWork';
import { NOTIFICATION_TYPES, notificationRecipients, workspaceMemberIds, type NotificationPrefs, type NotificationType } from '../../lib/notifications';

/**
 * Notices by email (S-18). The choice is kept on the person's user record (`notificationEmail`,
 * written by the server: GET/PUT /api/v1/account/notification-email). "Each as it happens" is sent
 * by notify() right after the notice is stored; "one a day" is the nightly digest of what they have
 * not read since the last one. Nothing is sent when no email provider is set up; a failed email never
 * stops the notice itself.
 */
export async function getNotificationEmail(db: Firestore, uid: string): Promise<NotificationEmailMode> {
  return emailMode((await db.collection('users').doc(uid).get()).data()?.notificationEmail);
}

/** The write of setNotificationEmail inside a given transaction (registered command `account.setnotificationemail`). */
export async function setNotificationEmailInTransaction(db: Firestore, tx: Transaction, uid: string, mode: NotificationEmailMode): Promise<{ mode: NotificationEmailMode; previousMode: NotificationEmailMode }> {
  const ref = db.collection('users').doc(uid);
  const current = (await tx.get(ref)).data();
  const previousMode = emailMode(current?.notificationEmail);
  tx.set(ref, { ...(current || {}), uid, notificationEmail: mode, updatedAt: new Date().toISOString() });
  return { mode, previousMode };
}

export async function setNotificationEmail(db: Firestore, uid: string, mode: NotificationEmailMode): Promise<NotificationEmailMode> {
  return (await db.runTransaction(t => setNotificationEmailInTransaction(db, t, uid, mode))).mode;
}

const appUrl = () => { try { return getTrustedAppUrl(); } catch { return `https://${BRAND.domain}`; } };

async function logNoticeEmail(db: Firestore, event: Record<string, unknown>) {
  const ref = db.collection('emailEvents').doc();
  await ref.set({ id: ref.id, ...event, recipient: String(event.recipient || '').toLowerCase(), timestamp: new Date().toISOString() });
}

/** Re-read the books at the email boundary; a recipient list captured earlier may be stale. */
async function currentRecipientWorkspace(
  db: Firestore,
  workspaceId: string,
  uid: string,
  kind?: NotificationType,
  preferences?: NotificationPrefs | null,
): Promise<Record<string, unknown> | undefined> {
  const snap = await db.collection('workspaces').doc(workspaceId).get();
  const workspace = snap.data();
  if (!snap.exists || !workspace || booksAtRest(workspace) || !workspaceMemberIds(workspace).includes(uid)) return undefined;
  const preferencesByUid = new Map<string, NotificationPrefs | null | undefined>([[uid, preferences]]);
  if (kind && !notificationRecipients(workspace, kind, preferencesByUid, undefined).includes(uid)) return undefined;
  return workspace;
}

/** Called by notify() with the people just told and their user records. */
export async function emailNoticeNow(
  db: Firestore,
  recipients: Array<{ uid: string; user?: Record<string, unknown> }>,
  notice: { workspaceId: string; workspace: Record<string, unknown>; workspaceName: string; title: string; message: string; kind?: NotificationType },
) {
  if (!isMailConfigured() || booksAtRest(notice.workspace)) return 0;
  let sent = 0;
  for (const { uid, user } of recipients) {
    const to = typeof user?.email === 'string' ? user.email : '';
    if (!to || emailMode(user?.notificationEmail) !== 'immediate') continue;
    try {
      // Membership and role are per recipient, so each person gets a fresh check.
      const current = await currentRecipientWorkspace(db, notice.workspaceId, uid, notice.kind,
        user?.notificationPrefs as NotificationPrefs | null | undefined);
      if (!current) continue;
      await assertEmailAllowance(db, notice.workspaceId, current);
      const language = personLanguage(user);
      const translated = noticeIn(language, notice);
      const result = await sendMail({ to, ...noticeEmail({
        workspaceName: String(current.name || notice.workspaceName),
        title: translated.title,
        message: translated.message,
      }, appUrl(), language) });
      await logNoticeEmail(db, {
        workspaceId: notice.workspaceId, event: 'sent', kind: 'notice', uid,
        provider: result.provider, messageId: result.messageId || null,
      });
      sent++;
    } catch (err) {
      logger.warn('notice email failed', { uid, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return sent;
}

const DIGEST_PAGE_SIZE = 200;
const DIGEST_CURSORS_FIELD = 'notificationDigestCursors';
// The delivery cursor names the last row actually rendered. The scan cursor can be farther
// ahead because it also covers rows which were ineligible or deferred; the retry list is what
// makes those older rows eligible again without sending an already-rendered row twice.
const DIGEST_SCAN_CURSORS_FIELD = 'notificationDigestScanCursors';
const DIGEST_RETRY_FIELD = 'notificationDigestRetry';
const DIGEST_INITIALIZED_FIELD = 'notificationDigestInitialized';
const DIGEST_DELIVERY_POINTER_FIELD = 'notificationDigestDeliveryId';
const DIGEST_DELIVERY_EVENT = 'digest-delivery';
const DIGEST_LOCK_FIELD = 'notificationDigestLock';
/** A crashed worker releases its lease by expiry; normal workers release it in `finally`. */
const DIGEST_LOCK_MS = 15 * 60_000;

type DigestNoticeRow = {
  id: string;
  uid?: string;
  workspace_id: string;
  kind: string;
  title: string;
  message: string;
  created: string;
};
type DigestCursor = { createdAt: string; id: string };
type DigestCursors = Record<string, DigestCursor>;
type DigestRetryRow = DigestCursor & { workspaceId: string };
type DigestCheckpoint = {
  cursors: DigestCursors;
  scanCursors: DigestCursors;
  retry: DigestRetryRow[];
  lastDigestAt: string;
  initialized: boolean;
};
type DigestDeliveryStatus = 'prepared' | 'sending' | 'sent' | 'failed' | 'ambiguous';
type DigestDelivery = {
  id: string;
  uid: string;
  status: DigestDeliveryStatus;
  idempotencyKey: string;
  provider?: string;
  startedAt: string;
  completedAt?: string;
  email: { to: string; subject: string; html: string; text: string };
  checkpoint: DigestCheckpoint;
  workspaceIds: string[];
  /** Exact notices in the rendered payload; required before an unsent retry can be trusted. */
  noticeKeys?: string[];
};
type DigestPerson = { id: string; data: Record<string, unknown> };

const validDigestTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));

/** Only an explicit unread value is a request to email. Unknown metadata is not guessed as unread. */
function digestReadState(value: unknown): 'unread' | 'read' | 'malformed' {
  if (value === true || value === 'true') return 'read';
  if (value === false || value === 'false' || value === undefined || value === null) return 'unread';
  return 'malformed';
}

function readDigestCursor(value: unknown): DigestCursor | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  if (!validDigestTimestamp(candidate.createdAt) || typeof candidate.id !== 'string') return undefined;
  // An empty id is the inclusive recovery cursor used for a workspace which could not be
  // checked. It is deliberately different from a normal keyset cursor, whose id is nonempty.
  return { createdAt: candidate.createdAt, id: candidate.id };
}

function readDigestCursors(value: unknown): DigestCursors {
  const cursors: DigestCursors = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return cursors;
  for (const [workspaceId, cursorValue] of Object.entries(value as Record<string, unknown>)) {
    const cursor = readDigestCursor(cursorValue);
    if (cursor && workspaceId) cursors[workspaceId] = cursor;
  }
  return cursors;
}

function readDigestRetry(value: unknown): DigestRetryRow[] {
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

function digestRowKey(row: DigestNoticeRow): string {
  return `${row.workspace_id}\u0000${row.id}`;
}

function digestRetryKey(row: DigestRetryRow): string {
  return `${row.workspaceId}\u0000${row.id}`;
}

function normalizeDigestRow(row: Record<string, unknown>): DigestNoticeRow {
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
function compareDigestInstants(left: string, right: string): number {
  const leftTime = Date.parse(left);
  const rightTime = Date.parse(right);
  if (!Number.isFinite(leftTime) || !Number.isFinite(rightTime)) return left.localeCompare(right);
  return leftTime === rightTime ? 0 : leftTime < rightTime ? -1 : 1;
}

function compareDigestRows(left: DigestNoticeRow, right: DigestNoticeRow): number {
  return compareDigestInstants(left.created, right.created) || left.id.localeCompare(right.id);
}

function afterDigestCursor(row: DigestNoticeRow, cursor: DigestCursor): boolean {
  const order = compareDigestInstants(row.created, cursor.createdAt);
  if (order !== 0) return order > 0;
  // Empty-id cursors are inclusive recovery checkpoints, not a request to skip every row at
  // the same instant. Normal cursors use the document id as the tie breaker, even when two
  // rows store the same instant in different formats.
  return cursor.id ? row.id > cursor.id : true;
}

function inDigestWindow(row: DigestNoticeRow, options: { since?: string; cursor?: DigestCursor; inclusiveSince?: boolean }): boolean {
  if (options.cursor) return afterDigestCursor(row, options.cursor);
  if (!options.since) return true;
  const order = compareDigestInstants(row.created, options.since);
  return options.inclusiveSince ? order >= 0 : order > 0;
}

function compareDigestCursors(left: DigestCursor, right: DigestCursor): number {
  const order = compareDigestInstants(left.createdAt, right.createdAt);
  if (order !== 0) return order;
  if (left.id === right.id) return 0;
  // The empty id is an inclusive recovery boundary, before a real document at the same instant.
  if (!left.id) return -1;
  if (!right.id) return 1;
  return left.id < right.id ? -1 : 1;
}

async function readDigestPagesSql(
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

type DigestCollectionPage = { rows: DigestNoticeRow[]; sourceRows: number };

/** The in-memory Firestore-compatible handle has no SQL pool. Read through its collection API. */
async function readDigestPagesCollection(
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

function rawDigestPool(db: Firestore): { query: (...args: never[]) => unknown; connect?: unknown } | undefined {
  try {
    const pool = (db as unknown as { pool?: { query?: unknown; connect?: unknown } }).pool;
    return pool && typeof pool.query === 'function' ? pool as never : undefined;
  } catch { return undefined; }
}

function hasCollectionReader(db: Firestore): boolean {
  try {
    const collection = db.collection('notifications') as unknown as { get?: unknown; where?: unknown };
    return typeof collection.get === 'function' || typeof collection.where === 'function';
  } catch { return false; }
}

async function readDigestPages(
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

async function readDailyPeople(db: Firestore): Promise<DigestPerson[]> {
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
async function saveDigestCheckpoint(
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
async function saveDigestIntent(db: Firestore, uid: string, delivery: DigestDelivery): Promise<void> {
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

async function updateDigestDelivery(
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

function parseDigestCheckpoint(value: unknown): DigestCheckpoint | undefined {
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

function readDigestNoticeKeys(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 50) return undefined;
  if (value.some(key => typeof key !== 'string' || !key)) return undefined;
  const keys = value as string[];
  if (new Set(keys).size !== keys.length) return undefined;
  return [...keys];
}

async function readDigestDelivery(db: Firestore, uid: string, id: string): Promise<DigestDelivery | undefined> {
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
    ...(typeof raw.completedAt === 'string' ? { completedAt: raw.completedAt } : {}),
    email: { to: email.to, subject: email.subject, html: email.html, text: email.text },
    checkpoint,
    workspaceIds: Array.isArray(raw.workspaceIds) ? raw.workspaceIds.filter((item): item is string => typeof item === 'string' && Boolean(item)) : [],
    ...(noticeKeys ? { noticeKeys } : {}),
  };
}

type DigestWorkspaceResult = {
  allowedRows: DigestNoticeRow[];
  /** Rows which may become eligible later and therefore must remain in the retry set. */
  retryRows: DigestNoticeRow[];
  name: string;
  status: 'checked' | 'deferred' | 'missing';
};

/** Re-read authorization and the allowance at the email boundary; never infer access from a notice. */
async function checkDigestWorkspace(
  db: Firestore,
  uid: string,
  workspaceId: string,
  rows: DigestNoticeRow[],
  now: Date,
  preferences?: NotificationPrefs | null,
): Promise<DigestWorkspaceResult> {
  const validRows = rows.filter(row => row.kind && Object.hasOwn(NOTIFICATION_TYPES, row.kind));
  // Unknown kinds and rows without a workspace are malformed/permanently ineligible for this
  // run. They are not sent, but need not remain in the retry set forever.
  if (validRows.length === 0) return { allowedRows: [], retryRows: [], name: '', status: 'checked' };
  const retryValidRows = (): DigestWorkspaceResult => ({
    allowedRows: [], retryRows: validRows, name: '', status: 'deferred',
  });
  try {
    const snap = await db.collection('workspaces').doc(workspaceId).get();
    const workspace = snap.data();
    // A missing workspace is permanently ineligible. A read exception below is different: it
    // retains every valid row for a later retry.
    if (!snap.exists || !workspace) return { allowedRows: [], retryRows: [], name: '', status: 'missing' };
    const name = String(workspace.name || '');
    if (booksAtRest(workspace)) {
      // A frozen book can become active again. Retry its rows without blocking other books.
      return { allowedRows: [], retryRows: validRows, name, status: 'deferred' };
    }
    try {
      await assertEmailAllowance(db, workspaceId, workspace, now);
    } catch (err) {
      if (err instanceof PlanLimitError && err.code === 'EMAIL_CAPACITY_EXCEEDED') {
        logger.warn('notice digest workspace skipped at email cap', { uid, workspaceId });
        return { allowedRows: [], retryRows: validRows, name, status: 'deferred' };
      }
      throw err;
    }
    const preferencesByUid = new Map<string, NotificationPrefs | null | undefined>([[uid, preferences]]);
    const allowedRows = validRows.filter(row =>
      notificationRecipients(workspace, row.kind as NotificationType, preferencesByUid, undefined).includes(uid));
    const allowedKeys = new Set(allowedRows.map(digestRowKey));
    // Membership and role can change. Keep a valid-kind row which is not currently receivable
    // in the retry set, even when another kind in the same workspace is sendable.
    const retryRows = validRows.filter(row => !allowedKeys.has(digestRowKey(row)));
    return { allowedRows, retryRows, name, status: 'checked' };
  } catch (err) {
    // A transient read/authorization failure retains this workspace's rows. Other workspaces
    // can still send, and their scan cursors prevent a duplicate retry.
    logger.warn('notice digest workspace could not be checked', { uid, workspaceId, error: err instanceof Error ? err.message : String(err) });
    return retryValidRows();
  }
}

function renderDigestEmail(
  person: Record<string, unknown>,
  rows: DigestNoticeRow[],
  names: Map<string, string>,
): ReturnType<typeof digestEmail> {
  const language = personLanguage(person);
  return digestEmail(rows.map(row => ({
    workspaceName: names.get(row.workspace_id) || '',
    ...noticeIn(language, row),
    createdAt: row.created,
  })), appUrl(), language);
}

type DigestRetryDecision = 'send' | 'cancel' | 'defer';

/**
 * A saved payload is not an authorization grant. Re-read its exact notices and the current
 * workspace before a known-unsent retry. A missing/read notice, a role/membership change, or a
 * changed rendering cancels the intent; the ordinary scanner will build a fresh delivery later.
 * A reader failure defers instead, because there is not enough evidence to cancel safely.
 */
async function revalidateDigestDelivery(
  db: Firestore,
  uid: string,
  person: Record<string, unknown>,
  delivery: DigestDelivery,
  now: Date,
): Promise<DigestRetryDecision> {
  if (emailMode(person.notificationEmail) !== 'daily') return 'cancel';
  const to = typeof person.email === 'string' ? person.email : '';
  if (!to || delivery.email.to !== to) return 'cancel';
  // Intents written before exact notice refs were saved cannot be proven still eligible. Do not
  // send their rendered contents; the next ordinary scan can recreate them from current rows.
  if (!delivery.noticeKeys?.length || delivery.workspaceIds.length === 0) return 'cancel';

  let allRows: DigestNoticeRow[];
  try {
    allRows = await readDigestPages(db, uid, {});
  } catch (err) {
    logger.warn('notice digest retry could not re-read notices', { uid, error: err instanceof Error ? err.message : String(err) });
    return 'defer';
  }
  const rowsByKey = new Map(allRows.map(row => [digestRowKey(row), row]));
  const expectedWorkspaces = new Set(delivery.workspaceIds);
  if (expectedWorkspaces.size !== delivery.workspaceIds.length) return 'cancel';
  const savedRows: DigestNoticeRow[] = [];
  for (const key of delivery.noticeKeys) {
    const row = rowsByKey.get(key);
    if (!row || !expectedWorkspaces.has(row.workspace_id)) return 'cancel';
    savedRows.push(row);
  }
  const actualWorkspaces = new Set(savedRows.map(row => row.workspace_id));
  if (actualWorkspaces.size !== expectedWorkspaces.size
    || [...actualWorkspaces].some(workspaceId => !expectedWorkspaces.has(workspaceId))) return 'cancel';

  const groups = new Map<string, DigestNoticeRow[]>();
  for (const row of savedRows) {
    const group = groups.get(row.workspace_id);
    if (group) group.push(row);
    else groups.set(row.workspace_id, [row]);
  }
  const names = new Map<string, string>();
  for (const [workspaceId, rows] of groups) {
    const result = await checkDigestWorkspace(db, uid, workspaceId, rows, now,
      person.notificationPrefs as NotificationPrefs | null | undefined);
    if (result.name) names.set(workspaceId, result.name);
    if (result.status === 'deferred') return 'defer';
    if (result.status === 'missing' || result.allowedRows.length !== rows.length) return 'cancel';
  }

  const sortedRows = [...savedRows].sort(compareDigestRows);
  const currentEmail = renderDigestEmail(person, sortedRows, names);
  if (!currentEmail || currentEmail.subject !== delivery.email.subject
    || currentEmail.html !== delivery.email.html || currentEmail.text !== delivery.email.text) return 'cancel';
  return 'send';
}

function digestReceiptId(deliveryId: string, workspaceId: string): string {
  return `digest-receipt-${sha256Sync(`${deliveryId}\u0000${workspaceId}`)}`;
}

/** Write one durable, idempotent allowance receipt per workspace and exact delivery. */
async function logDigestWorkspaces(db: Firestore, delivery: DigestDelivery, result: { provider: string; messageId?: string }): Promise<boolean> {
  let complete = true;
  for (const workspaceId of new Set(delivery.workspaceIds)) {
    const ref = db.collection('emailEvents').doc(digestReceiptId(delivery.id, workspaceId));
    try {
      const existing = await ref.get();
      if (existing.exists) {
        const receipt = existing.data();
        if (receipt?.event === 'sent' && receipt.deliveryId === delivery.id) continue;
        throw new Error('A digest receipt id belongs to a different delivery');
      }
      await ref.create({
        id: ref.id,
        workspaceId,
        event: 'sent',
        kind: 'digest',
        uid: delivery.uid,
        deliveryId: delivery.id,
        provider: result.provider,
        messageId: result.messageId || null,
        recipient: delivery.email.to.toLowerCase(),
        timestamp: delivery.completedAt || new Date().toISOString(),
      });
    } catch (err) {
      // Another worker may have won the create race. Its receipt is the same durable receipt.
      if ((err as { code?: unknown })?.code === 6) continue;
      complete = false;
      logger.warn('notice digest event log failed after send', { uid: delivery.uid, workspaceId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return complete;
}

async function finalizeDigestDelivery(db: Firestore, delivery: DigestDelivery, result: { provider: string; messageId?: string }): Promise<boolean> {
  // Keep the intent and user pointer until the allowance receipts are durable. A retry finalizes
  // this record without sending again, and the deterministic receipt ids make logging idempotent.
  if (!await logDigestWorkspaces(db, delivery, result)) return false;
  try {
    await saveDigestCheckpoint(db, delivery.uid, delivery.checkpoint, true, delivery.id);
  } catch (err) {
    logger.warn('notice digest checkpoint failed after send', { uid: delivery.uid, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
  // The user row no longer points at this intent. Removing the payload is best-effort; an
  // orphaned server-only event is safer than losing the recovery record before the checkpoint.
  await db.collection('emailEvents').doc(delivery.id).delete().catch(() => undefined);
  return true;
}

/** Cancel only the known-unsent intent which was revalidated, without clearing a newer claim. */
async function cancelDigestDelivery(db: Firestore, delivery: DigestDelivery): Promise<boolean> {
  const userRef = db.collection('users').doc(delivery.uid);
  const eventRef = db.collection('emailEvents').doc(delivery.id);
  const matches = (current: Record<string, unknown> | undefined, event: Record<string, unknown> | undefined) =>
    current?.[DIGEST_DELIVERY_POINTER_FIELD] === delivery.id
    && (!event || (event.event === DIGEST_DELIVERY_EVENT && event.uid === delivery.uid
      && event.deliveryStatus === delivery.status));
  if (typeof db.runTransaction === 'function') {
    try {
      return await db.runTransaction(async tx => {
        // Both reads precede both writes, as required by Firestore transactions.
        const current = (await tx.get(userRef)).data() || {};
        const event = (await tx.get(eventRef)).data();
        if (!matches(current, event)) return false;
        tx.set(userRef, {
          ...current,
          uid: current.uid || delivery.uid,
          [DIGEST_DELIVERY_POINTER_FIELD]: FieldValue.delete(),
        });
        tx.delete(eventRef);
        return true;
      });
    } catch (err) {
      logger.warn('notice digest unsent intent could not be cancelled', { uid: delivery.uid, error: err instanceof Error ? err.message : String(err) });
      return false;
    }
  }
  try {
    const current = (await userRef.get()).data() || {};
    const event = (await eventRef.get()).data();
    if (!matches(current, event)) return false;
    // The fallback is for small Firestore-compatible fakes without transactions. Null is the
    // same cleared-pointer representation used by the existing non-transactional checkpoint path.
    await userRef.set({ ...current, uid: current.uid || delivery.uid, [DIGEST_DELIVERY_POINTER_FIELD]: null }, { merge: true });
    await eventRef.delete();
    return true;
  } catch (err) {
    logger.warn('notice digest unsent intent could not be cancelled', { uid: delivery.uid, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** Retry a pending intent, or send it for the first time. Every retry revalidates the exact
 * saved notices and current recipient eligibility. Only a known-unsent attempt may be retried on
 * a transport without idempotency; an interrupted Resend send may use the same operation key. */
async function deliverDigest(
  db: Firestore,
  uid: string,
  person: Record<string, unknown>,
  delivery: DigestDelivery,
  now: Date,
  isRetry = false,
): Promise<number> {
  const provider = configuredMailProvider();
  const knownUnsent = delivery.status === 'prepared' || delivery.status === 'failed';
  const uncertain = delivery.status === 'sending' || delivery.status === 'ambiguous';
  if (delivery.status === 'sent' || (!isRetry && !knownUnsent)) return 0;
  const idempotentUncertainRetry = uncertain && delivery.provider === 'resend' && provider === 'resend'
    && mailProviderHonorsIdempotency(provider);

  // A saved payload is never an authorization grant, including when Resend can deduplicate the
  // retry. Re-read the exact rows and current preferences before any further provider call.
  if (isRetry) {
    const decision = await revalidateDigestDelivery(db, uid, person, delivery, now);
    if (decision === 'defer') {
      if (delivery.status === 'sending') {
        await updateDigestDelivery(db, delivery.id, {
          deliveryStatus: 'ambiguous', provider: delivery.provider || provider || undefined, completedAt: now.toISOString(),
        }).catch(err => logger.warn('notice digest ambiguous state was not recorded', { uid, error: err instanceof Error ? err.message : String(err) }));
      }
      return 0;
    }
    if (decision === 'cancel') {
      if (uncertain) {
        // Ineligibility does not prove that the earlier provider call was unsent. Keep the
        // ambiguous intent for reconciliation; a later idempotent retry still uses its old key.
        if (delivery.status === 'sending') {
          await updateDigestDelivery(db, delivery.id, {
            deliveryStatus: 'ambiguous', provider: delivery.provider || provider || undefined, completedAt: now.toISOString(),
          }).catch(err => logger.warn('notice digest ambiguous state was not recorded', { uid, error: err instanceof Error ? err.message : String(err) }));
        }
        return 0;
      }
      await cancelDigestDelivery(db, delivery);
      return 0;
    }
  }

  if (uncertain && !idempotentUncertainRetry) {
    // Without a provider operation key there is no safe way to determine whether the first
    // attempt landed. Leave the intent for reconciliation rather than sending a duplicate.
    if (delivery.status === 'sending') {
      await updateDigestDelivery(db, delivery.id, {
        deliveryStatus: 'ambiguous', provider: delivery.provider || provider || undefined, completedAt: now.toISOString(),
      }).catch(err => logger.warn('notice digest ambiguous state was not recorded', { uid, error: err instanceof Error ? err.message : String(err) }));
    }
    return 0;
  }
  if (!knownUnsent && !idempotentUncertainRetry) return 0;

  const to = typeof person.email === 'string' ? person.email : '';
  if (!to || delivery.email.to !== to) {
    logger.warn('notice digest pending recipient changed; delivery left pending', { uid });
    return 0;
  }
  if (knownUnsent || idempotentUncertainRetry) {
    try {
      await updateDigestDelivery(db, delivery.id, {
        deliveryStatus: 'sending', provider: provider || delivery.provider || undefined, startedAt: now.toISOString(),
      });
    } catch (err) {
      logger.warn('notice digest send intent could not be updated', { uid, error: err instanceof Error ? err.message : String(err) });
      return 0;
    }
  }
  let result: Awaited<ReturnType<typeof sendMail>>;
  try {
    result = await sendMail({ ...delivery.email, idempotencyKey: delivery.idempotencyKey });
  } catch (err) {
    const notSent = err instanceof MailRejected && err.notSent;
    await updateDigestDelivery(db, delivery.id, {
      // A refusal on an uncertain retry does not prove that the earlier attempt was unsent.
      deliveryStatus: knownUnsent && notSent ? 'failed' : 'ambiguous',
      provider: provider || delivery.provider || undefined,
      completedAt: now.toISOString(),
    }).catch(updateErr => logger.warn('notice digest failure state was not recorded', { uid, error: updateErr instanceof Error ? updateErr.message : String(updateErr) }));
    return 0;
  }
  // The send happened. Record that fact separately before attempting the user checkpoint: if
  // the latter fails, the next run can finalize without sending a duplicate.
  await updateDigestDelivery(db, delivery.id, {
    deliveryStatus: 'sent', provider: result.provider, completedAt: now.toISOString(),
  }).catch(err => logger.warn('notice digest sent state was not recorded', { uid, error: err instanceof Error ? err.message : String(err) }));
  const sentDelivery = { ...delivery, status: 'sent' as const, provider: result.provider, completedAt: now.toISOString() };
  await finalizeDigestDelivery(db, sentDelivery, result);
  return 1;
}

async function sendNewDigest(db: Firestore, uid: string, person: Record<string, unknown>, now: Date): Promise<number> {
  const to = typeof person.email === 'string' ? person.email : '';
  if (!to) return 0;
  const rawSince = person.lastDigestAt;
  if (rawSince && !validDigestTimestamp(rawSince)) {
    // A corrupt legacy timestamp must not disable the digest permanently. Use the same bounded
    // fallback as a new daily recipient; valid workspace cursors below still recover their own
    // older backlog rather than being hidden by this global timestamp.
    logger.warn('notice digest checkpoint timestamp is invalid; using the fallback window', { uid });
  }
  const fallbackSince = new Date(now.getTime() - 86_400_000).toISOString();
  const since = validDigestTimestamp(rawSince) ? rawSince : fallbackSince;
  const cursors = readDigestCursors(person[DIGEST_CURSORS_FIELD]);
  const storedScanCursors = readDigestCursors(person[DIGEST_SCAN_CURSORS_FIELD]);
  const storedRetry = readDigestRetry(person[DIGEST_RETRY_FIELD]);
  const recoveryCursors: DigestCursors = {};

  // An invalid saved cursor is an inclusive recovery point, not permission to skip the
  // workspace's unread rows. The next run will read from this point again.
  for (const [field, parsed] of [[DIGEST_CURSORS_FIELD, cursors], [DIGEST_SCAN_CURSORS_FIELD, storedScanCursors]] as const) {
    const raw = person[field];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    for (const [workspaceId, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!workspaceId || parsed[workspaceId]) continue;
      const savedAt = value && typeof value === 'object' ? (value as Record<string, unknown>).createdAt : undefined;
      const start = validDigestTimestamp(savedAt) ? savedAt : since;
      recoveryCursors[workspaceId] = { createdAt: start, id: '' };
    }
  }
  const hasStoredCursorState = Object.keys(cursors).length > 0 || Object.keys(storedScanCursors).length > 0;
  const initialized = person[DIGEST_INITIALIZED_FIELD] === true || hasStoredCursorState || Boolean(rawSince && !validDigestTimestamp(rawSince));

  // The delivery cursor is the last row actually rendered. The scan cursor may be farther ahead
  // because it also covers deferred/ineligible rows; the explicit retry set keeps those rows
  // recoverable without selecting (and resending) rows already rendered before the scan cursor.
  // For an intent written by the earlier cursor-only format, the delivery cursor is the safest
  // available scan boundary.
  const effectiveScanCursors: DigestCursors = { ...storedScanCursors };
  for (const [workspaceId, cursor] of Object.entries(cursors)) {
    if (!effectiveScanCursors[workspaceId]) effectiveScanCursors[workspaceId] = cursor;
  }
  for (const [workspaceId, cursor] of Object.entries(recoveryCursors)) {
    if (!effectiveScanCursors[workspaceId]) effectiveScanCursors[workspaceId] = cursor;
  }

  // Discover unread rows in keyset pages, then apply each workspace's own scan cursor. An empty
  // reader window is intentional here: retry rows can be older than the legacy global timestamp,
  // and a workspace with no cursor still needs that legacy window applied below. Passing only
  // `since` to the reader would discard those older retry rows before they could be recovered.
  let allRows: DigestNoticeRow[];
  try {
    allRows = await readDigestPages(db, uid, {});
  } catch (err) {
    // Do not advance any checkpoint after an incomplete discovery scan.
    logger.warn('notice digest scan failed', { uid, error: err instanceof Error ? err.message : String(err) });
    return 0;
  }

  const retryByKey = new Map(storedRetry.map(row => [digestRetryKey(row), row]));
  const groups = new Map<string, DigestNoticeRow[]>();
  const nextScanCursors: DigestCursors = { ...effectiveScanCursors };
  for (const row of allRows) {
    const workspaceId = row.workspace_id;
    if (!workspaceId || (row.uid && row.uid !== uid)) continue;
    const key = digestRowKey(row);
    const scanCursor = effectiveScanCursors[workspaceId];
    const inNewScan = scanCursor
      ? inDigestWindow(row, { cursor: scanCursor })
      : inDigestWindow(row, { since, inclusiveSince: initialized });
    // Advancing the scan cursor is safe only with a durable retry record for rows which were
    // not rendered. Update it for every row examined, including a deferred one.
    if (inNewScan) nextScanCursors[workspaceId] = { createdAt: row.created, id: row.id };
    if (!inNewScan && !retryByKey.has(key)) continue;
    const group = groups.get(workspaceId);
    if (group) group.push(row);
    else groups.set(workspaceId, [row]);
  }

  const allowedRows: DigestNoticeRow[] = [];
  const names = new Map<string, string>();
  // Start with the durable retry set, not only rows rediscovered by this scan. A stored retry can
  // be older than the legacy window, hidden by a scan cursor, or temporarily absent from a reader;
  // dropping it here would lose the retry even though another workspace sent successfully.
  const nextRetryByKey = new Map<string, DigestRetryRow>(storedRetry.map(row => [digestRetryKey(row), row]));
  for (const [workspaceId, inputRows] of groups) {
    const rows = [...new Map(inputRows.map(row => [digestRowKey(row), row])).values()]
      .sort(compareDigestRows);
    const result = await checkDigestWorkspace(db, uid, workspaceId, rows, now,
      person.notificationPrefs as NotificationPrefs | null | undefined);
    if (result.name) names.set(workspaceId, result.name);
    const allowedKeys = new Set(result.allowedRows.map(digestRowKey));
    const retryKeys = new Set(result.retryRows.map(digestRowKey));
    for (const row of rows) {
      const key = digestRowKey(row);
      if (allowedKeys.has(key)) {
        allowedRows.push(row);
      } else if (retryKeys.has(key)) {
        nextRetryByKey.set(key, { workspaceId, createdAt: row.created, id: row.id });
      } else {
        // A row which was retryable earlier can become permanently ineligible (for example a
        // deleted workspace or an unknown kind). Clear its old retry record as well; retaining it
        // would pin the legacy checkpoint forever even though there is nothing left to retry.
        nextRetryByKey.delete(key);
      }
    }
  }

  const allowedByKey = new Map(allowedRows.map(row => [digestRowKey(row), row]));
  const sortedAllowed = [...allowedByKey.values()].sort(compareDigestRows);
  // The renderer and the checkpoint must describe the same batch. In particular, do not put
  // 55 notices in the email's count while advancing only the first 50 cursors.
  const includedRows = sortedAllowed.slice(0, 50);
  // Eligible rows beyond the email cap remain retryable. They are not lost when the scan
  // cursor advances, and they are not rendered a second time because they were never included.
  for (const row of sortedAllowed.slice(includedRows.length)) {
    nextRetryByKey.set(digestRowKey(row), { workspaceId: row.workspace_id, createdAt: row.created, id: row.id });
  }
  for (const row of includedRows) nextRetryByKey.delete(digestRowKey(row));

  const includedByWorkspace = new Map<string, DigestNoticeRow[]>();
  for (const row of includedRows) {
    const group = includedByWorkspace.get(row.workspace_id);
    if (group) group.push(row);
    else includedByWorkspace.set(row.workspace_id, [row]);
  }

  // Keep the delivery cursor at the high-water mark of rows actually rendered for compatibility
  // and for a precise audit boundary. An older deferred row can become eligible after a newer
  // row was sent; rendering that retry must not move the cursor backwards and make an old intent
  // look like it can replay the newer row. The separate scan cursor permits backlog progress.
  const nextCursors: DigestCursors = { ...cursors };
  for (const workspaceId of groups.keys()) {
    const included = includedByWorkspace.get(workspaceId) || [];
    if (included.length > 0) {
      const last = included[included.length - 1];
      const renderedCursor = { createdAt: last.created, id: last.id };
      const previous = nextCursors[workspaceId];
      if (!previous || compareDigestCursors(renderedCursor, previous) > 0) {
        nextCursors[workspaceId] = renderedCursor;
      }
    } else if (!nextCursors[workspaceId]) {
      nextCursors[workspaceId] = effectiveScanCursors[workspaceId] || recoveryCursors[workspaceId]
        || { createdAt: since, id: '' };
    }
  }
  const nextRetry = [...nextRetryByKey.values()].sort((a, b) =>
    compareDigestCursors(a, b) || a.workspaceId.localeCompare(b.workspaceId) || a.id.localeCompare(b.id));

  // The reader has exhausted the unread keyset, and every row which still needs an eligibility
  // or cap retry is in `nextRetry`. Rows before a legacy timestamp were already covered by that
  // checkpoint; keeping the timestamp pinned forever because of those old rows would be wrong.
  // The scan/retry state is authoritative, so a complete batch may advance the legacy timestamp.
  const completeScan = nextRetry.length === 0;
  const checkpoint: DigestCheckpoint = {
    cursors: nextCursors,
    scanCursors: nextScanCursors,
    retry: nextRetry,
    // With no render there is no reason to move the legacy timestamp, even when malformed or
    // permanently ineligible rows were safely passed. A later run can retry eligibility changes.
    lastDigestAt: includedRows.length > 0 && completeScan ? now.toISOString() : since,
    initialized: true,
  };

  if (includedRows.length === 0) {
    // Persist scan/retry progress even when there is nothing to send. This is what lets a
    // permanent backlog be passed without hiding a row which later becomes eligible.
    if (allRows.length > 0 || storedRetry.length > 0) {
      try { await saveDigestCheckpoint(db, uid, checkpoint); }
      catch (err) { logger.warn('notice digest checkpoint failed without send', { uid, error: err instanceof Error ? err.message : String(err) }); }
    }
    return 0;
  }

  const email = renderDigestEmail(person, includedRows, names);
  if (!email) return 0;

  const payload = { to, subject: email.subject, html: email.html, text: email.text };
  const noticeKeys = includedRows.map(digestRowKey).sort((a, b) => a.localeCompare(b));
  const idempotencyKey = `notification-digest:${sha256Sync(JSON.stringify({ uid, notices: noticeKeys, email: payload }))}`.slice(0, 256);
  const deliveryId = `notification-digest-${sha256Sync(`${uid}\u0000${idempotencyKey}`)}`;
  const delivery: DigestDelivery = {
    id: deliveryId,
    uid,
    status: 'prepared',
    idempotencyKey,
    startedAt: now.toISOString(),
    email: payload,
    checkpoint,
    workspaceIds: [...new Set(includedRows.map(row => row.workspace_id).filter(Boolean))],
    noticeKeys,
  };
  try {
    await saveDigestIntent(db, uid, delivery);
  } catch (err) {
    logger.warn('notice digest intent could not be saved', { uid, error: err instanceof Error ? err.message : String(err) });
    return 0;
  }
  return deliverDigest(db, uid, person, delivery, now);
}

type DigestLock = { token: string; expiresAt: string };

function readDigestLock(value: unknown): DigestLock | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const lock = value as Record<string, unknown>;
  if (typeof lock.token !== 'string' || !lock.token || !validDigestTimestamp(lock.expiresAt)) return undefined;
  return { token: lock.token, expiresAt: lock.expiresAt };
}

/** A database-backed lease coordinates separate server processes as well as cron calls in one. */
async function claimDigestPerson(db: Firestore, uid: string, token: string): Promise<boolean> {
  const ref = db.collection('users').doc(uid);
  const until = new Date(Date.now() + DIGEST_LOCK_MS).toISOString();
  return db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data() || {};
    const existing = readDigestLock(current[DIGEST_LOCK_FIELD]);
    if (existing && existing.token !== token && Date.parse(existing.expiresAt) > Date.now()) return false;
    tx.set(ref, {
      ...current,
      uid: current.uid || uid,
      [DIGEST_LOCK_FIELD]: { token, expiresAt: until },
    });
    return true;
  });
}

async function releaseDigestPerson(db: Firestore, uid: string, token: string): Promise<void> {
  const ref = db.collection('users').doc(uid);
  try {
    await db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data() || {};
      if (readDigestLock(current[DIGEST_LOCK_FIELD])?.token !== token) return;
      tx.set(ref, { ...current, [DIGEST_LOCK_FIELD]: FieldValue.delete() });
    });
  } catch (err) {
    // The lease expires even if this cleanup loses a database race; never clear a newer owner's lock.
    logger.warn('notice digest lease cleanup failed', { uid, error: err instanceof Error ? err.message : String(err) });
  }
}

async function runDigestPerson(db: Firestore, listed: DigestPerson, now: Date): Promise<number> {
  const ref = db.collection('users').doc(listed.id);
  const snap = await ref.get();
  let person = snap.data();
  if (!person) return 0;
  const pendingId = typeof person[DIGEST_DELIVERY_POINTER_FIELD] === 'string' ? person[DIGEST_DELIVERY_POINTER_FIELD] as string : '';
  if (pendingId) {
    const delivery = await readDigestDelivery(db, listed.id, pendingId);
    if (!delivery) {
      logger.warn('notice digest pending intent is invalid; leaving it untouched', { uid: listed.id });
      return 0;
    }
    // The retry must use the current email mode, address and per-type choices, not the profile
    // snapshot which happened to discover the pending pointer.
    const latest = await ref.get();
    const latestPerson = latest.data();
    if (!latestPerson) return 0;
    person = latestPerson;
    if (delivery.status !== 'sent') return deliverDigest(db, listed.id, person, delivery, now, true);
    const finalized = await finalizeDigestDelivery(db, delivery, { provider: delivery.provider || 'test' });
    if (!finalized) return 0;
    person = (await ref.get()).data();
    if (!person) return 0;
  }
  if (emailMode(person.notificationEmail) !== 'daily') return 0;
  return sendNewDigest(db, listed.id, person, now);
}

// Cron can be invoked by more than one HTTP request in the same process. Serialize runs per
// database handle and re-read each person after the preceding run, so a stale people snapshot
// cannot send the same batch twice.
const digestRunTails = new WeakMap<Firestore, Promise<unknown>>();

async function runNotificationDigestUnlocked(db: Firestore, now: Date): Promise<number> {
  requireLiveDb(db, 'Notification digest');
  if (!isMailConfigured()) return 0;
  const people = await readDailyPeople(db);
  let sent = 0;
  for (const person of people) {
    const token = randomUUID();
    let claimed = false;
    try {
      claimed = await claimDigestPerson(db, person.id, token);
      if (!claimed) continue;
      sent += await runDigestPerson(db, person, now);
    } catch (err) {
      logger.warn('notice digest failed', { uid: person.id, error: err instanceof Error ? err.message : String(err) });
    } finally {
      if (claimed) await releaseDigestPerson(db, person.id, token);
    }
  }
  return sent;
}

/** The nightly digest: for each person who chose it, the notices they have not read since the last one (or a day). */
export async function runNotificationDigest(db: Firestore, now = new Date()): Promise<number> {
  const previous = digestRunTails.get(db) || Promise.resolve();
  const run = previous.catch(() => undefined).then(() => runNotificationDigestUnlocked(db, now));
  digestRunTails.set(db, run);
  try {
    return await run;
  } finally {
    if (digestRunTails.get(db) === run) digestRunTails.delete(db);
  }
}

export async function runDailyNotificationDigest() {
  const { getDb } = await import('../db/firestore');
  return runNotificationDigest(getDb());
}
