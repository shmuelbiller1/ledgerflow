/** Local-only, read-only evidence about workspace emailEvents; not a billing meter.
 * NODE_ENV=test LF_TEST_DATABASE_URL=... node scripts/cr6-email-activity-probe.mjs WORKSPACE_ID YYYY-MM
 * It reports aggregate rows, not recipients, message IDs or contents. Many sends do not use this
 * log; provider retries, retention and unassociated webhooks can change or obscure the total.
 */
import pg from 'pg';
import { fileURLToPath } from 'node:url';

export async function probeEmailActivity(client, workspaceId, month) {
  if (process.env.NODE_ENV !== 'test' || !['localhost', '127.0.0.1', '::1'].includes(client.connectionParameters?.host)) throw new Error('Requires disposable loopback PostgreSQL');
  if (typeof workspaceId !== 'string' || !workspaceId.trim()) throw new Error('A workspace ID is required');
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month.startsWith('0000')) throw new Error('A valid UTC month YYYY-MM is required');
  await client.query('begin isolation level repeatable read read only');
  try {
    await client.query("set local statement_timeout = '10s'");
    const { rows } = await client.query(`with scoped as (
      select case when jsonb_typeof(data->'event') = 'string' then data->>'event' end as event,
        case when jsonb_typeof(data->'messageId') = 'string' then data->>'messageId' end as message_id,
        case when jsonb_typeof(data->'timestamp') = 'string'
          and data->>'timestamp' ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$'
          and pg_input_is_valid(data->>'timestamp', 'timestamp with time zone')
          then substring(data->>'timestamp' from 1 for 7) else null end as utc_month
      from public."emailEvents" where workspace_id = $1
    ) select
      count(*) filter (where utc_month = $2)::text as rows_in_month,
      count(*) filter (where utc_month is null)::text as unknown_timestamp_rows,
      count(*) filter (where utc_month = $2 and event = 'sent')::text as sent_rows,
      count(distinct message_id) filter (where utc_month = $2 and event = 'sent' and nullif(trim(message_id), '') is not null)::text as sent_distinct_message_ids,
      count(*) filter (where utc_month = $2 and event = 'sent' and nullif(trim(message_id), '') is null)::text as sent_without_message_id,
      count(*) filter (where utc_month = $2 and event = 'failed')::text as failed_rows,
      count(*) filter (where utc_month = $2 and event in ('pending','ambiguous','retry-authorized'))::text as unresolved_or_retry_rows,
      count(*) filter (where utc_month = $2 and event in ('delivered','bounced','complaint'))::text as delivery_report_rows,
      count(*) filter (where utc_month = $2 and coalesce(event, '') not in ('sent','failed','pending','ambiguous','retry-authorized','delivered','bounced','complaint'))::text as other_rows
    from scoped`, [workspaceId, month]);
    const r = rows[0];
    await client.query('commit');
    return { month, rowsInMonth: r.rows_in_month, unknownTimestampRows: r.unknown_timestamp_rows,
      sentRows: r.sent_rows, sentDistinctMessageIds: r.sent_distinct_message_ids, sentWithoutMessageId: r.sent_without_message_id,
      failedRows: r.failed_rows, unresolvedOrRetryRows: r.unresolved_or_retry_rows, deliveryReportRows: r.delivery_report_rows, otherRows: r.other_rows,
      limitations: 'Logged rows are not provider sends, billable recipients or complete workspace email usage. Timestamp uncertainty, other send paths, retries, retention and unassociated reports prevent reconciliation. Distinct IDs do not establish provider billing or successful delivery.' };
  } catch (error) { await client.query('rollback'); throw error; }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const url = process.env.LF_TEST_DATABASE_URL;
  if (process.env.NODE_ENV !== 'test' || !url || !['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname) || process.argv.length !== 4) throw new Error('Requires disposable loopback database, workspace ID and UTC month');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { console.log(JSON.stringify(await probeEmailActivity(client, process.argv[2], process.argv[3]), null, 2)); }
  finally { await client.end(); }
}
