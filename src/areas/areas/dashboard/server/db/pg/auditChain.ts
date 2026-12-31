/**
 * The last numbered line of a workspace's history. The condition and the order are exactly those of the index
 * `auditLogs_ws_seq_idx`: written differently, PostgreSQL reads the whole history instead of one line, and a save then
 * holds up every other company's (ANY-19).
 */
export const auditChainHeadSql = (table: string) => `select data->>'seq' as seq, data->>'entryHash' as hash
  from ${table}
 where workspace_id = $1
   and (data->>'seq') ~ '^[0-9]{1,18}$'
   and jsonb_typeof(data->'entryHash') = 'string'
 order by (data->>'seq')::bigint desc
 limit 1`;
