-- ANY-19 (#1319): every save adds a line to its company's history and first asks for the last line's number. No index held
-- that number, so each save read the company's whole history, and past about 32 pages PostgreSQL locked the history of all
-- companies for it: saves of unrelated companies stopped each other. With this index it reads one line.
-- The condition and the order are the ones in src/server/db/pg/auditChain.ts. Changes no saved row. Safe to run twice.
create index if not exists "auditLogs_ws_seq_idx"
  on public."auditLogs" (workspace_id, ((data->>'seq')::bigint) desc)
  where (data->>'seq') ~ '^[0-9]{1,18}$' and jsonb_typeof(data->'entryHash') = 'string';
