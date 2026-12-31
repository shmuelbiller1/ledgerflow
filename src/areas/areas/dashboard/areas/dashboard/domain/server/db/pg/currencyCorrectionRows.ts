/**
 * Every row of one set of books that can name a currency, for correcting a home currency picked wrong (#1319 ANY-8 a).
 * The move to another home currency reads the same way, but every row: a balance with an entry missing would be wrong.
 * Data layer: it names tables directly, which code outside src/server/db must not do. Uploaded files are left out (their
 * bytes are large, and what a paper says is not ours to change).
 */
import type { CorrectionRow } from '../../../lib/homeCurrencyCorrection';
import { quoteIdent } from './sql';

/** More rows than this were not picked wrong by accident, and would not fit one save. */
export const MOST_ROWS = 5_000;
type Reader = { readRows(sql: string, params: unknown[]): Promise<Record<string, unknown>[]> };

export async function readCurrencyRows(reader: Reader, workspaceId: string, tables: readonly string[], most = MOST_ROWS, all = false): Promise<{ rows: CorrectionRow[]; tooMany: boolean; openDrafts: number }> {
  const each = [...new Set(tables)].map(table => `(select '${table.replaceAll("'", "''")}' as collection, id, data from public.${quoteIdent(table)}
    where workspace_id = $1 ${all ? '' : "and coalesce(data->>'fileUrl', '') = ''"} limit $2)`);
  const found = await reader.readRows(`${each.join(' union all ')} limit $2`, [workspaceId, most + 1]);
  const [drafts] = await reader.readRows(`select count(*)::int as open from sandbox."sandboxSteps" st join sandbox.sandboxes s on s.id = st.sandbox_id
    where s.workspace_id = $1 and s.status = 'open' and s.expires_at > statement_timestamp() and st.state in ('pending', 'needs-recheck', 'failed')`, [workspaceId]);
  return { rows: found.slice(0, most) as unknown as CorrectionRow[], tooMany: found.length > most, openDrafts: Number(drafts?.open ?? 0) };
}
