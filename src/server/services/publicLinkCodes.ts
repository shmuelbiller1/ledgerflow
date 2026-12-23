import crypto from 'crypto';
import type { Firestore, Transaction } from '../db/firestore';

/**
 * The codes in payment links (`/i/<code>`) and customer-portal links (`/c/<code>`). Whoever holds one gets in without
 * signing in, so they are kept in a table only the server reads, not on the invoice and customer rows every member
 * reads (#1513 LB-28). A row with no code means the link was turned off.
 *
 * Codes made before the move are still on their old row (`paymentToken`, `portalToken`); they keep working until the
 * record gets a row of its own here, which then decides.
 */
const TABLE = 'publicLinkCodes';

const KINDS = {
  invoice: { collection: 'invoices', field: 'paymentToken', prefix: 'pay' },
  customer: { collection: 'customers', field: 'portalToken', prefix: 'portal' },
} as const;
export type LinkKind = keyof typeof KINDS;

export interface LinkRow {
  workspaceId: string; kind: LinkKind; recordId: string; code?: string; createdAt?: string; revokedAt?: string;
  /** A portal link narrowed to one world. Kept with its code, so restoring an older customer row cannot widen it. */
  worldId?: string;
}

type Data = Record<string, unknown>;

/** One row per record. The table's ids are at most 200 characters, so a very long record id is hashed. */
export function linkRowId(kind: LinkKind, recordId: string): string {
  const id = `${KINDS[kind].prefix}_${recordId}`;
  return id.length <= 200 ? id : `${KINDS[kind].prefix}_${crypto.createHash('sha256').update(recordId).digest('hex')}`;
}

export const linkRowRef = (db: Firestore, kind: LinkKind, recordId: string) => db.collection(TABLE).doc(linkRowId(kind, recordId));

/** A new code. `bytes` of randomness, after the prefix its public route checks for. */
export function newLinkCode(kind: LinkKind): string {
  return kind === 'invoice' ? `pay_${crypto.randomBytes(32).toString('hex')}` : `cp_${crypto.randomBytes(24).toString('hex')}`;
}

/** The code a record has now: its row when it has one, else the field it used to live in. '' when it has none. */
export function codeFrom(kind: LinkKind, row: Data | undefined, record: Data): string {
  // a row another workspace left behind under the same record id says nothing about this record
  if (row && row.workspaceId === record.workspaceId) return typeof row.code === 'string' ? row.code : '';
  const old = record[KINDS[kind].field];
  return typeof old === 'string' ? old : '';
}

/** The world a customer's portal link is narrowed to (undefined: all of them), by the same rule as its code. */
export function portalWorldFrom(row: Data | undefined, customer: Data): string | undefined {
  const world = row && row.workspaceId === customer.workspaceId ? row.worldId : customer.portalWorldId;
  return typeof world === 'string' && world ? world : undefined;
}

export async function linkCodeOf(db: Firestore, kind: LinkKind, recordId: string, record: Data): Promise<string> {
  return codeFrom(kind, (await linkRowRef(db, kind, recordId).get()).data(), record);
}

/** The invoice's pay code, made and kept if it has none. Callers at the same moment get the same one. */
export async function ensurePayCode(db: Firestore, invoiceId: string, workspaceId: string): Promise<string> {
  const ref = linkRowRef(db, 'invoice', invoiceId);
  const kept = (await ref.get()).data();
  if (kept?.workspaceId === workspaceId && typeof kept.code === 'string') return kept.code;
  const before = (await db.collection('invoices').doc(invoiceId).get()).data();
  const old = typeof before?.paymentToken === 'string' ? before.paymentToken : '';
  const keepsOld = old !== '' && await opensInvoice(db, old, invoiceId);
  return db.runTransaction(async t => {
    const row = (await t.get(ref)).data();
    const invoice = (await t.get(db.collection('invoices').doc(invoiceId))).data();
    if (!invoice || invoice.workspaceId !== workspaceId) throw new Error('The invoice is not in this workspace');
    if (row?.workspaceId === workspaceId && typeof row.code === 'string') return row.code;
    const code = keepsOld && invoice.paymentToken === old ? old : newLinkCode('invoice');
    t.set(ref, { workspaceId, kind: 'invoice', recordId: invoiceId, code, createdAt: new Date().toISOString() } satisfies LinkRow);
    return code;
  });
}

/**
 * Whether an old code is this invoice's to keep. Two invoices can carry one (a copied schedule template): it stays
 * with the one it opens today, which is nobody else's row and the first the field lookup finds.
 */
async function opensInvoice(db: Firestore, code: string, invoiceId: string): Promise<boolean> {
  const row = (await db.collection(TABLE).where('code', '==', code).limit(1).get()).docs[0];
  if (row) return row.id === linkRowId('invoice', invoiceId);
  const first = (await db.collection('invoices').where('paymentToken', '==', code).limit(1).get()).docs[0];
  return !first || first.id === invoiceId;
}

/**
 * A restored backup made before the move carries codes on its rows. They come off, and a record with no row of its
 * own gets one, so a link already sent keeps working; a link turned off or replaced since stays that way. Call before
 * the restore's writes: it reads. Returns the data to write for the records that carried a code; the records given are
 * not changed, so a retried restore sees the codes again.
 */
export async function adoptRestoredCodes<R extends { coll: string; id: string; data: Data }>(db: Firestore, t: Transaction, workspaceId: string, records: Iterable<R>): Promise<Map<R, Data>> {
  const cleaned = new Map<R, Data>();
  const taken = new Set<string>();
  const made: LinkRow[] = [];
  for (const record of [...records].sort((a, b) => a.id.localeCompare(b.id))) {
    const kind = (Object.keys(KINDS) as LinkKind[]).find(k => KINDS[k].collection === record.coll);
    if (!kind) continue;
    const { [KINDS[kind].field]: code, ...rest } = record.data;
    if (code === undefined) continue;
    cleaned.set(record, rest);
    if (typeof code !== 'string' || !code || taken.has(code)) continue;
    if ((await t.get(linkRowRef(db, kind, record.id))).data()?.workspaceId === workspaceId) continue;
    if ((await t.get(db.collection(TABLE).where('code', '==', code).limit(1))).docs[0]) continue;
    taken.add(code);
    const worldId = kind === 'customer' ? portalWorldFrom(undefined, record.data) : undefined;
    made.push({ workspaceId, kind, recordId: record.id, code, createdAt: new Date().toISOString(), ...(worldId ? { worldId } : {}) });
  }
  for (const row of made) t.set(linkRowRef(db, row.kind, row.recordId), row);
  return cleaned;
}

/** The invoice or customer a public code opens, or null. */
export async function recordForCode(db: Firestore, kind: LinkKind, code: string) {
  if (!code) return null;
  const { collection, field } = KINDS[kind];
  const found = (await db.collection(TABLE).where('code', '==', code).limit(1).get()).docs[0];
  if (found) {
    const row = found.data() as LinkRow;
    if (row.kind !== kind) return null;
    const record = await db.collection(collection).doc(row.recordId).get();
    return record.exists && record.data()?.workspaceId === row.workspaceId ? record : null;
  }
  // not moved yet: the field on the record itself (old invoices can sit in the nested collection)
  let old = await db.collection(collection).where(field, '==', code).limit(1).get();
  if (!old.docs.length && kind === 'invoice') old = await db.collectionGroup(collection).where(field, '==', code).limit(1).get();
  const record = old.docs[0];
  if (!record) return null;
  const row = (await linkRowRef(db, kind, record.id).get()).data();
  // a row for this record holds another code, or none: the old one was replaced or turned off
  return row && row.workspaceId === record.data()?.workspaceId ? null : record;
}
