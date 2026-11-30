/**
 * DB-1 (Issue #1073 §4): Data-layer helper for rebuilding and verifying the relational
 * `public.transaction_lines` projection after a workspace backup restore.
 *
 * Lives under `src/server/db/pg/` because direct `public.*` SQL queries belong strictly
 * to the PostgreSQL data layer (`sandbox-sql-baseline.test.ts`).
 */

export interface SqlQueryPool {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
}

export async function rebuildAndSumWorkspaceTransactionLinesSql(
  pool: SqlQueryPool,
  workspaceId: string,
): Promise<{ projectedLines: number; postableNetBaseCents: number }> {
  const rebuildRes = await pool.query(
    'select public.lf_rebuild_workspace_transaction_lines($1) as projected_lines',
    [workspaceId],
  );
  const projectedLines = Number(rebuildRes.rows[0]?.projected_lines ?? 0);
  const driftRes = await pool.query(
    `select coalesce(sum(base_amount_cents), 0)::bigint as net_base_cents
       from public.transaction_lines
      where workspace_id = $1 and is_postable = true`,
    [workspaceId],
  );
  const postableNetBaseCents = Number(driftRes.rows[0]?.net_base_cents ?? 0);
  return { projectedLines, postableNetBaseCents };
}
