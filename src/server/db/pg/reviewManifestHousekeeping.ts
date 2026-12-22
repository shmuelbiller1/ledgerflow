import type { Firestore } from '../pgFirestore';

export async function pruneReviewManifests(db: Firestore, now = new Date()): Promise<number> {
  return (await db.pool.query(`delete from public."reviewManifests" where expires_at <= $1 and not exists (select 1 from jsonb_array_elements(coalesce(data->'receipts','[]'::jsonb)) x where x->>'status'='accepted')`, [now.toISOString()])).rowCount ?? 0;
}
