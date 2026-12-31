import type { Firestore } from '../db/firestore';
import { OLDER_ENTRIES_LIMIT, type OlderEntriesAsk } from '../../lib/olderEntries';
import { CONSIGNMENT_COGS_TYPE } from '../../lib/consignmentSettlement';
import { isPostable } from '../../lib/txFilters';
import type { Transaction } from '../../types';

/** The entries that `own` finds (over the row `o`), and those that take one of them back: a reversal need name only its entry. */
const withReversals = (db: Firestore, own: string): string => `(id in (select o.id from ${db.tableSource('transactions')} o where o.workspace_id = $1 and ${own})
  or coalesce(data->'metadata'->>'reversesTxId', data->'metadata'->>'reversedTransactionId') in (
    select o.id from ${db.tableSource('transactions')} o where o.workspace_id = $1 and ${own}))`;

/** What makes an entry one of those asked for, as SQL over its row; `$3` is the record asked about. */
const MATCH: Record<OlderEntriesAsk['kind'], (db: Firestore) => string> = {
  // the loan's id, or the reference its entries carried before they had one (src/lib/loans.ts)
  loans: () => `(data->'metadata' ? 'loanId' or data->>'reference' like 'LOAN-%')`,
  intercompany: () => `data->'metadata'->'isIntercompany' = 'true'::jsonb`,
  consignment: db => withReversals(db, `o.data->'metadata'->>'type' = '${CONSIGNMENT_COGS_TYPE}'`),
  invoice: db => withReversals(db, `o.data->'metadata'->>'invoiceId' = $3`),
  order: db => withReversals(db, `o.data->'metadata'->>'orderId' = $3`),
  // not on a finished statement of this account (src/areas/banking/domain/bankAgreement.ts); a mark without any statement is from before they were kept
  uncleared: db => {
    const agreed = (more: string) => `exists (select 1 from ${db.tableSource('reconciliations')} r where r.workspace_id = $1 ${more} and r.data->'reconciledTransactionIds' ? "transactions".id)`;
    return `data->'lines' @> jsonb_build_array(jsonb_build_object('accountId', $3::text))
    and not ${agreed(`and r.data->>'accountId' = $3`)}
    and ((data->'reconciled' is distinct from 'true'::jsonb and data->'isReconciled' is distinct from 'true'::jsonb) or ${agreed('')})`;
  },
};

/**
 * The posted entries dated on or before `through` that a screen asked for, newest first, at most `limit`; `more` says
 * that there were others. Read-only.
 */
export async function olderEntriesOf(db: Firestore, workspaceId: string, through: string, ask: OlderEntriesAsk, limit = OLDER_ENTRIES_LIMIT): Promise<{ entries: Transaction[]; more: boolean }> {
  const rows = await db.readRows<{ id: string; data: Omit<Transaction, 'id'> }>(
    `select id, data from ${db.tableSource('transactions')}
      where workspace_id = $1 and data->>'date' <= $2 and coalesce(data->>'status', '') not in ('draft', 'void', 'failed')
        and ${MATCH[ask.kind](db)}
      order by data->>'date' desc, id limit ${Math.trunc(limit) + 1}`,
    [workspaceId, `${through}~`, ...('id' in ask ? [ask.id] : [])],
  );
  return { entries: rows.slice(0, limit).map(r => ({ ...r.data, id: r.id }) as Transaction).filter(t => isPostable(t)), more: rows.length > limit };
}
