import type { Firestore } from '../../../server/db/firestore';
import type { ChartAccount } from '../../../types';
import { isExpenseAccount } from '../../../lib/txFilters';
import { journalLineVendorPlacementProblem, lineVendorIds, missingPartyProblem } from '../domain/entryInputGuards';

export interface JournalLineVendorProblem {
  message: string;
  status: number;
  code: 'INVALID_INPUT' | 'WRONG_WORKSPACE';
}

/**
 * F-7 (#2086): a supplier named on a journal entry line must exist in these books, and only an
 * expense line may name one. Asked by every door that saves a hand-written entry, in the same
 * words as the other input checks: a missing supplier is a bad input (400), a supplier of another
 * set of books is a wrong reference (403), as an invoice or bill answers for its party.
 */
export async function journalLineVendorRefusal(
  db: Firestore,
  workspaceId: string,
  entry: { lines?: unknown },
  accounts?: Map<string, ChartAccount>,
): Promise<JournalLineVendorProblem | null> {
  const lines = Array.isArray(entry.lines) ? entry.lines as Array<Record<string, unknown>> : [];
  const ids = lineVendorIds(lines as never);
  if (!ids.length) return null;
  let chart = accounts;
  if (!chart) {
    const snap = await db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get();
    chart = new Map(snap.docs.map(doc => [doc.id, { id: doc.id, ...doc.data() } as ChartAccount]));
  }
  const placement = journalLineVendorPlacementProblem(lines as never, id => isExpenseAccount(chart!.get(id)));
  if (placement) return { message: placement, status: 400, code: 'INVALID_INPUT' };
  for (const id of ids) {
    const snap = await db.collection('vendors').doc(id).get();
    const stored = snap.data() as { workspaceId?: unknown } | undefined;
    const inBooks = !!stored && stored.workspaceId === workspaceId;
    const missing = missingPartyProblem('supplier', id, inBooks);
    if (missing) {
      return { message: missing, status: stored ? 403 : 400, code: stored ? 'WRONG_WORKSPACE' : 'INVALID_INPUT' };
    }
  }
  return null;
}
