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
  const rows = await readPosted(db, t, collection,
    `select id, data::text as data from ${db.tableSource(collection, 'posted')} where id = $1 and workspace_id = $2`,
    [id, workspaceId]);
  return rows[0] ? JSON.parse(rows[0].data) as DocumentData : undefined;
}

/** Posted rows matching one field value (dotted paths read inside `data`), scoped to the workspace. */
export async function postedWhere(
  db: Firestore, t: unknown, collection: string, workspaceId: string, field: string, value: string,
): Promise<Array<{ id: string; data: DocumentData }>> {
  const rows = await readPosted(db, t, collection,
    `select id, data::text as data from ${db.tableSource(collection, 'posted')} where workspace_id = $1 and data #>> $2::text[] = $3`,
    [workspaceId, field.split('.'), value]);
  return rows.map(row => ({ id: row.id, data: JSON.parse(row.data) as DocumentData }));
}

/** A live document's posted row when it exists, else the draft row the caller read. */
export async function effectiveDocument(
  db: Firestore, t: unknown, workspaceId: string, collection: string, id: string, draft: DocumentData,
): Promise<{ doc: DocumentData; posted: boolean }> {
  const posted = await postedDocument(db, t, collection, id, workspaceId);
  return posted ? { doc: posted, posted: true } : { doc: draft, posted: false };
}
