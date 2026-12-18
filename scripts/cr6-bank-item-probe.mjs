/** Local disposable PostgreSQL evidence only, not a Plaid billable-Item meter.
 * NODE_ENV=test LF_TEST_DATABASE_URL=... node scripts/cr6-bank-item-probe.mjs WORKSPACE_ID
 * Never reads or emits access tokens, institution names, account IDs or Item IDs. Local rows can
 * be stale, duplicated, missing, or disagree with the provider's billable Item inventory.
 */
import pg from 'pg';
import { fileURLToPath } from 'node:url';

export async function probeBankItems(client, workspaceId) {
  if (process.env.NODE_ENV !== 'test' || !['localhost', '127.0.0.1', '::1'].includes(client.connectionParameters?.host)) throw new Error('Requires disposable loopback PostgreSQL');
  if (typeof workspaceId !== 'string' || !workspaceId.trim()) throw new Error('A workspace ID is required');
  await client.query('begin isolation level repeatable read read only');
  try {
    await client.query("set local statement_timeout = '10s'");
    const { rows } = await client.query(`select count(*)::text as rows,
      count(*) filter (where data->>'status' = 'active')::text as active_rows,
      count(*) filter (where data->>'status' = 'login_required')::text as login_required_rows,
      count(*) filter (where coalesce(data->>'status', '') not in ('active', 'login_required'))::text as other_status_rows,
      count(*) filter (where jsonb_typeof(data->'item_id') is distinct from 'string' or nullif(trim(data->>'item_id'), '') is null)::text as missing_item_rows,
      count(distinct data->>'item_id') filter (where jsonb_typeof(data->'item_id') = 'string' and nullif(trim(data->>'item_id'), '') is not null)::text as distinct_local_items
    from public.banks where workspace_id = $1`, [workspaceId]);
    const r = rows[0];
    await client.query('commit');
    return { localRows: r.rows, activeRows: r.active_rows, loginRequiredRows: r.login_required_rows, otherStatusRows: r.other_status_rows,
      missingItemRows: r.missing_item_rows, distinctLocalItems: r.distinct_local_items,
      limitations: 'Local rows are not proof of active or billable Plaid Items, provider billing periods, orphaned provider Items, or subscription scope.' };
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const url = process.env.LF_TEST_DATABASE_URL;
  if (process.env.NODE_ENV !== 'test' || !url || !['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname) || process.argv.length !== 3) throw new Error('Requires a disposable loopback database and workspace ID');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { console.log(JSON.stringify(await probeBankItems(client, process.argv[2]), null, 2)); }
  finally { await client.end(); }
}
