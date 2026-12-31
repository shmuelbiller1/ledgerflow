import { getLocalDateISO } from '../lib/calendarDate';
import { settlementsMatter, type PartySettlements } from '../lib/partySettlements';
import { useAuthStore } from '../stores/useAuthStore';
import { collectionStamp, useServerOperationalReport } from './useServerOperationalReport';

type Row = { currency?: string; refundedCents?: number };

/**
 * What the server knows about settlements (`PartySettlements`), for screens that work out balances of customers and suppliers
 * themselves. Asked for only when it can change them: money in another currency, or a credit paid back in cash.
 */
export function usePartySettlements(books: string, ...settling: ReadonlyArray<ReadonlyArray<Row>>): PartySettlements | undefined {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const needed = Boolean(workspaceId) && settling.some(rows => settlementsMatter(rows, books));
  return useServerOperationalReport<PartySettlements>(
    needed,
    needed ? `/api/v1/reports/party-balances?${new URLSearchParams({ workspaceId: workspaceId!, asOfDate: getLocalDateISO() })}` : '',
    needed ? JSON.stringify([workspaceId, collectionStamp(...settling)]) : '',
    body => (body.settled && typeof body.settled === 'object' ? (body.settled as PartySettlements) : undefined),
  ) ?? undefined;
}
