import type { DocumentData, Firestore } from '../../../server/db/firestore';
import type { FinishedAgreement } from '../domain/bankAgreement';

/**
 * Who has a cash movement: the bank lines matched to an entry, and the finished statements that list it. One movement, an
 * entry's money in one bank account, clears one line and one statement; a transfer moves in two accounts and has one of each.
 */
type Tx = Parameters<Parameters<Firestore['runTransaction']>[0]>[0];

/** A bank line that has an entry: in which account (none: the line names none) and which way the money went. */
export interface MovementOwner { lineId: string; accountId: string | null; sign: number }
export type MovementOwners = Map<string, MovementOwner[]>;

const ownerOf = (lineId: string, line: DocumentData): MovementOwner =>
  ({ lineId, accountId: typeof line.accountId === 'string' && line.accountId ? line.accountId : null, sign: Math.sign(Number(line.amountCents) || 0) });

export function takeMovement(owners: MovementOwners, entryId: string, line: DocumentData, lineId: string): void {
  owners.set(entryId, [...(owners.get(entryId) ?? []), ownerOf(lineId, line)]);
}

/** The bank lines matched to these entries now. */
export async function readMovementOwners(db: Firestore, t: Tx, workspaceId: string, entryIds: Iterable<string>): Promise<MovementOwners> {
  const owners: MovementOwners = new Map();
  for (const entryId of new Set(entryIds)) {
    const lines = await t.get(db.collection('bankLines').where('workspaceId', '==', workspaceId).where('matchedTransactionId', '==', entryId));
    for (const snap of lines.docs) if (snap.data()?.status === 'matched') takeMovement(owners, entryId, snap.data() || {}, snap.id);
  }
  return owners;
}

/**
 * BR-05: another line already has this movement. Lines in `released` give theirs back in the same request. A line that names
 * no account is taken for the same account when the money went the same way: the two sides of a transfer go opposite ways.
 */
export function takenMovementRefusal(owners: MovementOwners, entryId: string, line: DocumentData, lineId: string, released: ReadonlySet<string> = new Set()): string | null {
  const own = ownerOf(lineId, line);
  const same = (o: MovementOwner) => (o.accountId && own.accountId ? o.accountId === own.accountId : o.sign === own.sign);
  const owner = (owners.get(entryId) ?? []).find(o => o.lineId !== lineId && !released.has(o.lineId) && same(o));
  return owner ? `Entry ${entryId} is already matched to bank line ${owner.lineId}; one entry clears one bank line per cash account` : null;
}

/** AF-001: a line in another currency holds that currency's units; it is not matched as the books' own money.
 * An entry kept in that same currency says the line's own amount, so it may clear it (`cashMovementRefusal` compares them). */
export function currencyRefusal(lineId: string, line: DocumentData, home: string, entry?: DocumentData): string | null {
  const own = String(line.currency || '').toUpperCase();
  if (own && own === String(entry?.currency || '').toUpperCase()) return null;
  return own && own !== home.toUpperCase() ? `Bank line ${lineId} is in ${own}, not ${home.toUpperCase()}; it can't be matched until it is converted` : null;
}

/** The finished statements of one account. */
export async function statementsInTransaction(db: Firestore, t: Tx, workspaceId: string, accountId: string): Promise<Array<FinishedAgreement & { id: string }>> {
  const rows = await t.get(db.collection('reconciliations').where('workspaceId', '==', workspaceId).where('accountId', '==', accountId).where('status', '==', 'completed'));
  return rows.docs.map(d => ({ ...d.data() as FinishedAgreement, id: d.id }));
}

/** Of these entries, those on a finished statement of any account. */
export async function onAnyStatement(db: Firestore, t: Tx, workspaceId: string, entryIds: readonly string[]): Promise<Set<string>> {
  if (!entryIds.length) return new Set();
  const rows = await t.get(db.collection('reconciliations').where('workspaceId', '==', workspaceId).where('status', '==', 'completed'));
  const listed = new Set(rows.docs.flatMap(d => (d.data() as FinishedAgreement).reconciledTransactionIds ?? []));
  return new Set(entryIds.filter(id => listed.has(id)));
}
