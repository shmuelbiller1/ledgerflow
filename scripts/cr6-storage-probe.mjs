/** Read-only storage probe for disposable local PostgreSQL, NOT a production billing meter.
 * NODE_ENV=test LF_TEST_DATABASE_URL=... node scripts/cr6-storage-probe.mjs WORKSPACE_ID
 * Reads public workspace-scoped JSONB tables; measures tuple datum sizes and serialized JSON text.
 * These exclude table/index overhead, WAL, backups, external objects and shared allocations.
 * Document data URL lengths are a subset of JSON text, never add them to JSON totals.
 */
import pg from 'pg';
import { fileURLToPath } from 'node:url';

const quote = name => `"${name.replaceAll('"', '""')}"`;

export async function probeStorage(client, workspaceId, requestedTables) {
  if (process.env.NODE_ENV !== 'test' || !['localhost', '127.0.0.1', '::1'].includes(client.connectionParameters?.host)) throw new Error('Requires a disposable loopback test database');
  if (typeof workspaceId !== 'string' || !workspaceId.trim()) throw new Error('A workspace ID is required');
  if (requestedTables !== undefined && (!Array.isArray(requestedTables) || requestedTables.some(x => typeof x !== 'string'))) throw new Error('Invalid table selection');
  await client.query('begin isolation level repeatable read read only');
  try {
    await client.query("set local statement_timeout = '10s'");
    const { rows: candidates } = await client.query(`select c.relname as name from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute d on d.attrelid = c.oid and d.attname = 'data' and d.atttypid = 'jsonb'::regtype and not d.attisdropped
      join pg_attribute w on w.attrelid = c.oid and w.attname = 'workspace_id' and not w.attisdropped
      where n.nspname = 'public' and c.relkind in ('r','p') and not c.relispartition order by c.relname`);
    const available = new Set(candidates.map(r => r.name));
    if (requestedTables?.some(name => !available.has(name))) throw new Error('Requested table is not a workspace-scoped JSONB table');
    const tables = requestedTables ? [...new Set(requestedTables)] : [...available];
    const measurements = [];
    for (const table of tables) {
      const sql = `select count(*)::text as rows, coalesce(sum(pg_column_size(data)), 0)::text as jsonb_datum_bytes,
        coalesce(sum(octet_length(data::text)), 0)::text as serialized_json_bytes
        ${table === 'documents' ? ", count(*) filter (where data->>'fileUrl' like 'data:%')::text as inline_data_url_rows, coalesce(sum(octet_length(data->>'fileUrl')) filter (where data->>'fileUrl' like 'data:%'), 0)::text as inline_data_url_bytes" : ''}
        from public.${quote(table)} where ${table === 'workspaces' ? 'id' : 'workspace_id'} = $1`;
      const { rows } = await client.query(sql, [workspaceId]);
      const r = rows[0];
      // PostgreSQL bigint values are returned as decimal strings to preserve precision.
      measurements.push({ table, rows: r.rows, jsonbDatumBytes: r.jsonb_datum_bytes, serializedJsonBytes: r.serialized_json_bytes,
        ...(table === 'documents' ? { inlineDataUrlRows: r.inline_data_url_rows, inlineDataUrlBytes: r.inline_data_url_bytes } : {}) });
    }
    await client.query('commit');
    return { measurements, limitations: 'JSONB datum and serialized JSON sizes are not allocated total database bytes; inline document URLs are included in JSON, not additional. External object storage and shared overhead are unknown.' };
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const url = process.env.LF_TEST_DATABASE_URL;
  if (process.env.NODE_ENV !== 'test' || !url || !['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname) || process.argv.length !== 3) {
    throw new Error('Requires NODE_ENV=test, a disposable loopback LF_TEST_DATABASE_URL and one workspace ID');
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { console.log(JSON.stringify(await probeStorage(client, process.argv[2]), null, 2)); }
  finally { await client.end(); }
}
