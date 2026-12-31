/**
 * BL1c (#1329): a bank line imported with an AI categorisation is stored pending, with the draft
 * entry the import made as its suggestion (`matchedTransactionId` on a pending line, OPEN-148 BL1b).
 * When the line is then matched to a different entry ("create entry & match", pay from the line,
 * split the line, or matching it to an existing entry), that draft stood for the same money. Left
 * in the Inbox it could still be approved, and the bank movement would be booked twice.
 *
 * So whenever a pending line becomes matched to another entry, its suggested draft is voided in the
 * same database transaction, with the reason on the entry. Only a draft is touched: a posted entry,
 * a void one or another workspace's row is never changed here.
 *
 * Two steps, because a Firestore-style transaction reads everything before it writes:
 * `readReplacedSuggestion` (a read) before the caller's first write, `retireReplacedSuggestion`
 * (a write) with the caller's writes.
 */
import type { DocumentData, Firestore } from '../../../server/db/firestore';
import { ledgerMark } from '../../../server/services/ledgerDoor';

export interface ReplacedSuggestion {
  id: string;
  bankLineId: string;
  ref: unknown;
}

/** The suggested draft a match would replace, or null. Pure: no read. */
export function replacedSuggestionId(
  storedLine: { status?: unknown; matchedTransactionId?: unknown },
  nextStatus: unknown,
  nextMatchedId: unknown,
): string | null {
  const previous = storedLine.matchedTransactionId;
  if (storedLine.status !== 'pending' || typeof previous !== 'string' || !previous) return null;
  if (nextStatus !== 'matched' || typeof nextMatchedId !== 'string' || !nextMatchedId || nextMatchedId === previous) return null;
  return previous;
}

interface Readable { get(ref: unknown): Promise<{ exists: boolean; data(): DocumentData | undefined }> }

/** Read the suggested draft a match replaces; null when there is none to retire. */
export async function readReplacedSuggestion(
  db: Firestore,
  t: Readable,
  workspaceId: string,
  bankLineId: string,
  storedLine: { status?: unknown; matchedTransactionId?: unknown },
  nextStatus: unknown,
  nextMatchedId: unknown,
): Promise<ReplacedSuggestion | null> {
  const id = replacedSuggestionId(storedLine, nextStatus, nextMatchedId);
  if (!id) return null;
  const ref = db.collection('transactions').doc(id);
  const snap = await t.get(ref);
  return retirable(snap, workspaceId) ? { id, bankLineId, ref } : null;
}

/** Whether a stored entry is a draft of this workspace — the only kind this module voids. */
export function retirable(snap: { exists?: boolean; data(): DocumentData | undefined } | undefined, workspaceId: string): boolean {
  const entry = snap?.exists ? snap.data() || {} : null;
  return Boolean(entry && entry.workspaceId === workspaceId && entry.status === 'draft');
}

interface Updatable { update(ref: unknown, data: Record<string, unknown>): unknown }

/** Void the replaced draft inside the caller's transaction. */
export function retireReplacedSuggestion(t: Updatable, found: ReplacedSuggestion | null, now = new Date().toISOString()): void {
  if (!found) return;
  ledgerMark(t, found.ref, {
    status: 'void',
    voidedReason: `Replaced: bank line ${found.bankLineId} was matched to another entry, so this suggested draft would have booked the same money twice`,
    voidedAt: now,
    updatedAt: now,
  });
}
