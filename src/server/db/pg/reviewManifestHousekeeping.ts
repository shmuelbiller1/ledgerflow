import type { Firestore } from '../pgFirestore';

/**
 * Daily cleanup for Section F frozen review manifests. Expired lists nobody approved are deleted
 * with their previews; a list with an accepted receipt is kept as the approval record. The query
 * uses the table's expires_at column and never loads manifests into memory.
 */
export async function pruneExpiredReviewManifests(db: Firestore, now = new Date()): Promise<number> {
  const result = await db.pool.query(
    `delete from public."reviewManifests"
      where expires_at is not null and expires_at <= $1
        and not exists (
          select 1 from jsonb_array_elements(coalesce(data->'receipts', '[]'::jsonb)) receipt
          where receipt->>'status' = 'accepted'
        )`,
    [now.toISOString()],
  );
  return result.rowCount ?? 0;
}
