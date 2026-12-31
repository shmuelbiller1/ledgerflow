/**
 * Waiting-draft rule: a draft that waits for approval does not reduce what is open.
 *
 * In a sandbox draft the command reads its overlay through sandbox_read. Settlement checks ask what the
 * *posted* books say instead: a live document (public table) plus its live settlements. A document that
 * exists only as a draft has no posted row, so it keeps its own draft row (its full amount is open).
 */
import type { DocumentData, Firestore } from '../../../server/db/firestore';

type PostedRow = { id: string; data: string };
type Reader = { readRows?: (sql: string, params: unknown[]) => Promise<PostedRow[]> };

async function readPosted(db: Firestore, t: unknown, collection: string, sql: string, params: unknown[]): Promise<PostedRow[]> {
  if (!db.sandboxId) return [];
  const reader = t as Reader | null | undefined;
  if (!reader || typeof reader.readRows !== 'function') return [];
  const rows = await reader.readRows(sql, params);
  // Raw SQL bypasses the data layer's read tracking; record the posted rows as dependencies so a
  // later replay against live rows sees the same reads (and a changed live row still asks again).
  if (rows.length) db.recordReads(collection, rows.map(row => row.id));
  return rows;
}

/** The posted row of one collection, or undefined when the record exists only in a draft. */
export async function postedDocument(
  db: Firestore, t: unknown, collection: string, id: string, workspaceId: string,
): Promise<DocumentData | undefined> {
  if (!db.sandboxId) return undefined; // only a draft has a separate posted row
  const rows = await readPosted(db, t, collection,
    `select id, data::text as data from ${db.tableSource(collection, 'posted')} where id = $1 and workspace_id = $2`,
    [id, workspaceId]);
  return rows[0] ? JSON.parse(rows[0].data) as DocumentData : undefined;
}

/** Posted rows matching one field value (dotted paths read inside `data`), scoped to the workspace. */
export async function postedWhere(
  db: Firestore, t: unknown, collection: string, workspaceId: string, field: string, value: string,
): Promise<Array<{ id: string; data: DocumentData }>> {
  if (!db.sandboxId) return []; // only a draft has a separate posted row
  const rows = await readPosted(db, t, collection,
    `select id, data::text as data from ${db.tableSource(collection, 'posted')} where workspace_id = $1 and data #>> $2::text[] = $3`,
    [workspaceId, field.split('.'), value]);
  return rows.map(row => ({ id: row.id, data: JSON.parse(row.data) as DocumentData }));
}

/**
 * Settlement fields a waiting draft may change; the posted row owns these, the overlay owns the rest.
 * The write-off figures belong here too: since TB-21 a write-off keeps its own counters apart from
 * paid, so a waiting write-off (or its reversal) must not change the live amount due or the status
 * a settlement check sees until it is accepted.
 */
const DOCUMENT_BALANCE_FIELDS = ['amountPaidCents', 'settledByRecordsCents', 'settledByRecordsBaseCents', 'writtenOffCents', 'writtenOffBaseCents', 'paidExcludesWriteOff'] as const;
const CREDIT_BALANCE_FIELDS = ['remainingCents', 'refundedCents', 'refundTransactionIds'] as const;

/** A live document's posted settlement state with the draft's lifecycle and approval changes, else the draft row. */
export async function effectiveDocument(
  db: Firestore, t: unknown, workspaceId: string, collection: string, id: string, draft: DocumentData,
): Promise<{ doc: DocumentData; posted: boolean }> {
  const posted = await postedDocument(db, t, collection, id, workspaceId);
  if (!posted) return { doc: draft, posted: false };
  const fields = collection === 'creditNotes' || collection === 'vendorCredits' ? CREDIT_BALANCE_FIELDS : DOCUMENT_BALANCE_FIELDS;
  const doc: DocumentData = { ...draft };
  let settlementChanged = false;
  for (const field of fields) {
    const before = (draft as Record<string, unknown>)[field];
    const after = (posted as Record<string, unknown>)[field];
    if (JSON.stringify(before) !== JSON.stringify(after)) settlementChanged = true;
    if (after === undefined) delete doc[field];
    else doc[field] = after;
  }
  // A waiting settlement also changed the row's status (for example paid or applied). Its posted status
  // wins there, while a lifecycle or approval change in the overlay (draft to sent, bill approved) stays.
  if (settlementChanged && posted.status !== undefined) doc.status = posted.status;
  return { doc, posted: true };
}
