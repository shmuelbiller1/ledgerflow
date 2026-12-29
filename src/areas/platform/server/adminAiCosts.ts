/**
 * LedgerFlow's own view of AI cost: provider-reported cost beside credits charged, for each business
 * and month (owner, 27 Dec 2026; docs/design/AI-CREDITS.md, "Who sees the real cost").
 * Only platform administrators may call this. Customer answers never include these fields.
 */
import type { Firestore } from '../../../server/db/firestore';
import { SETUP_TRACE } from '../../../server/services/setupCredit';
import { creditsForCostCents, markupFor } from '../../../lib/aiCredits';

export interface AdminAiCostRow {
  workspaceId: string;
  name: string;
  providerCostCents: number;
  chargedCredits: number;
  turns: number;
  unpricedTurns: number;
}

export interface AdminAiCostReport {
  checkedAt: string;
  month: string;
  rows: AdminAiCostRow[];
}

export async function buildAdminAiCosts(db: Firestore, month: string, now = new Date()): Promise<AdminAiCostReport> {
  const { rows } = await db.pool.query<{
    id: string; name: string; provider_cents: string; credits: string; partial: string;
    legacy_cents: string; turns: number; unpriced: number; ws_data: Record<string, unknown>;
  }>(
    `select w.id, coalesce(w.data->>'name', 'Unnamed workspace') as name,
            coalesce(a.provider_cents, 0)::text as provider_cents,
            coalesce(a.credits, 0)::text as credits,
            coalesce(a.partial, 0)::text as partial,
            coalesce(a.legacy_cents, 0)::text as legacy_cents,
            coalesce(a.turns, 0)::int as turns,
            coalesce(a.unpriced, 0)::int as unpriced,
            w.data as ws_data
       from ${db.tableSource('workspaces')} w
       left join (
         select workspace_id,
                coalesce(sum(case when jsonb_typeof(data->'assistantTurn'->'providerCostCents') = 'number'
                  then (data->'assistantTurn'->>'providerCostCents')::numeric else 0 end), 0) as provider_cents,
                coalesce(sum((data->>'aiCredits')::numeric) filter (where data ? 'aiCredits'), 0) as credits,
                coalesce(sum((data->>'creditHold')::numeric) filter (where data->>'settlementState' = 'partial'), 0) as partial,
                coalesce(sum((data->'assistantTurn'->>'costCents')::numeric) filter (where not data ? 'aiCredits'
                  and coalesce((data->'assistantTurn'->>'ok')::boolean, true)), 0) as legacy_cents,
                count(*)::int as turns,
                -- no cost at all, or a cost for only some of the calls: the sum is then too low, and the page says so
                count(*) filter (where coalesce((data->'assistantTurn'->>'modelCalls')::int, 0) > 0
                  and (jsonb_typeof(data->'assistantTurn'->'providerCostCents') is distinct from 'number'
                    or coalesce((data->'assistantTurn'->>'providerCostCalls')::int, (data->'assistantTurn'->>'modelCalls')::int)
                      < (data->'assistantTurn'->>'modelCalls')::int))::int as unpriced
           from ${db.tableSource('billingLedgerTraces')}
          where data->>'algorithmName' in ('ASSISTANT_TURN', '${SETUP_TRACE}')
            and left(data->>'timestamp', 7) = $1
            and data->'assistantTurn'->>'reserved' is distinct from 'true'
          group by workspace_id
       ) a on a.workspace_id = w.id
      order by coalesce(a.provider_cents, 0) desc, w.data->>'name' asc, w.id asc`,
    [month],
  );
  return {
    checkedAt: now.toISOString(),
    month,
    rows: rows.map(row => {
      const markup = markupFor(row.ws_data);
      const chargedCredits = Number(row.credits) + Number(row.partial) + creditsForCostCents(Number(row.legacy_cents), markup);
      return {
        workspaceId: row.id,
        name: row.name,
        providerCostCents: Number(row.provider_cents),
        chargedCredits,
        turns: row.turns,
        unpricedTurns: row.unpriced,
      };
    }),
  };
}
