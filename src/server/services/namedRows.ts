import type { Firestore, Transaction } from '../db/firestore';
import { WORKSPACE_PURGE_ORDER } from '../../constants/collections';

/**
 * The rows of a workspace that name a record by its id, wherever in them it stands. Merging two accounts or two contacts
 * looks here, so a table or a field added later is not left pointing at a record that is gone.
 */

/** History and messages: what happened is kept as it was. */
// Tables a merge never touches. Two reasons to be here: the row names no account and no contact that has to follow (a member,
// an invite, a webhook, or a link the merge moves by itself), or the table is server-only and has no sandbox overlay, so a draft
// preview must not read it at all — the FLO-Q tables (quality records, the access log, grants) are the second kind: a draft has
// no business reading them.
const LEFT_AS_THEY_WERE = new Set(['periods', 'notifications', 'emailEvents', 'errorLogs', 'presence', 'deepAuditJobs', 'clientQueries',
  'idempotencyKeys', 'billingLedgerTraces', 'invites', 'members', 'apiKeys', 'supportTickets', 'supportMessages', 'workspaceShards', 'taxReturns',
  'outboxEvents', 'webhookSubscriptions', 'webhookDeliveries',
  'integrationConnections', 'externalEntityLinks', 'integrationSyncRuns', 'syncExceptions', 'integrationInboxEvents', 'extensionRecords', 'estimateSignLinks', 'publicLinkCodes',
  'floExecutions', 'floFeedback', 'floOpportunities', 'floAccessLog', 'floEmergencyAccess', 'floProposalOutcomes', 'floPreferences',
  // Section D private queue and run progress: server-only, no sandbox overlay, never read by a preview.
  'backgroundJobs', 'agentRuns']);
const TABLES = WORKSPACE_PURGE_ORDER.filter(t => !LEFT_AS_THEY_WERE.has(t));

/**
 * The rows (by table) whose stored data mentions the id as a whole word of its own; the caller checks each one again.
 * Inside a saving, pass its transaction: a row saved at the same moment is not missed, and a draft may only read there.
 */
export async function rowsNaming(db: Firestore, workspaceId: string, recordId: string, tx?: Transaction): Promise<Array<{ table: string; id: string }>> {
  const found: Array<{ table: string; id: string }> = [];
  const needle = JSON.stringify(recordId);
  // a table whose migration is not applied yet is skipped (it has no rows to change)
  const existing = await db.tables();
  for (const table of TABLES.filter(name => existing.has(name))) {
    const rows = await (tx ?? db).readRows<{ id: string }>(
      `select id from ${db.tableSource(table)} where workspace_id = $1 and position($2 in data::text) > 0`,
      [workspaceId, needle],
    );
    for (const r of rows) found.push({ table, id: String(r.id) });
  }
  return found;
}

/** Which of these records another row or a default setting names, looked up for all of them at once. `except`: tables the caller has looked in itself. */
export async function namedElsewhere(db: Firestore, tx: Transaction, workspaceId: string, recordIds: string[], except: string[]): Promise<Set<string>> {
  if (!recordIds.length) return new Set();
  const existing = await db.tables();
  const named = new Set<string>();
  for (const table of TABLES.filter(name => existing.has(name) && !except.includes(name))) {
    // every text in the row and every name of a field: some settings are kept by the record's id. A row naming itself is no use of it.
    const rows = await tx.readRows<{ name: string }>(
      `select distinct w.name from ${db.tableSource(table)} t, lateral (
         select v #>> '{}' as name from jsonb_path_query(t.data, '$.**') v where jsonb_typeof(v) = 'string'
         union all select k #>> '{}' from jsonb_path_query(t.data, '$.** ? (@.type() == "object").keyvalue().key') k
       ) w where t.workspace_id = $1 and w.name = any($2::text[]) and w.name <> t.id`,
      [workspaceId, recordIds],
    );
    rows.forEach(row => named.add(row.name));
  }
  const settings = JSON.stringify((await tx.get(db.collection('workspaces').doc(workspaceId))).data() ?? {});
  recordIds.forEach(id => { if (settings.includes(JSON.stringify(id))) named.add(id); });
  return named;
}
