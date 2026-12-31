/** #1335 E14/E16: reading the audit trail as an administrator: bounded, by whole days, and as a file without the books in it. */
import { z } from 'zod';
import type { DocumentData, Firestore, Query } from '../db/firestore';
import { toCsv } from '../../lib/csvExport';

const MAX_PAGE = 500;
const MAX_EXPORT = 10_000;

/** What a screen may ask for at once; a filter left empty arrives as an empty text. */
export const pageLimit = z.preprocess(v => (v === '' || v === undefined ? 50 : v), z.coerce.number().int().min(1).max(MAX_PAGE));
const filterText = z.preprocess(v => (v === '' ? undefined : v), z.string().trim().max(200).optional());
const when = z.preprocess(v => (v === '' ? undefined : v), z.string().refine(v => Number.isFinite(Date.parse(v)), 'Use a valid date').optional());

const filters = { userId: filterText, workspaceId: filterText, action: filterText, startDate: when, endDate: when };
export const AuditFilterSchema = z.object({ ...filters, limit: pageLimit });
export const AuditExportSchema = z.object({ ...filters, reason: z.string().trim().min(8, 'A reason of at least 8 characters is required').max(500) }).strict();
export type AuditFilters = Omit<z.infer<typeof AuditExportSchema>, 'reason'>;

export const WorkspacePageQuerySchema = z.object({
  search: filterText,
  startAfter: filterText,
  limit: z.preprocess(v => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(100).optional()),
});

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Newest first. An end date without a time means the whole of that day. */
export function auditQuery(db: Firestore, f: AuditFilters): Query<DocumentData> {
  let query: Query<DocumentData> = db.collection('auditLogs').orderBy('timestamp', 'desc');
  if (f.userId) query = query.where('userId', '==', f.userId);
  if (f.workspaceId) query = query.where('workspaceId', '==', f.workspaceId);
  if (f.action) query = query.where('action', '==', f.action);
  if (f.startDate) query = query.where('timestamp', '>=', f.startDate);
  if (f.endDate) query = query.where('timestamp', '<=', DAY_ONLY.test(f.endDate) ? `${f.endDate}T23:59:59.999Z` : f.endDate);
  return query;
}

const EXPORT_COLUMNS = ['timestamp', 'action', 'severity', 'actorEmail', 'actorUid', 'workspaceId', 'entityType', 'entityId', 'id', 'seq', 'entryHash'] as const;

/** Who did what kind of thing, where and when. The description and the before/after values stay on the server. */
export async function auditMetadataCsv(db: Firestore, f: AuditFilters): Promise<{ csv: string; rows: number; truncated: boolean }> {
  const snap = await auditQuery(db, f).limit(MAX_EXPORT + 1).get();
  const docs = snap.docs.slice(0, MAX_EXPORT);
  const csv = toCsv([...EXPORT_COLUMNS], docs.map(doc => {
    const row: Record<string, unknown> = { ...doc.data(), id: doc.id };
    return EXPORT_COLUMNS.map(name => {
      const value = row[name];
      return typeof value === 'number' ? value : typeof value === 'string' ? value : '';
    });
  }));
  return { csv, rows: docs.length, truncated: snap.docs.length > MAX_EXPORT };
}
