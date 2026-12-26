/**
 * An entry two companies made with each other: each book has one half, and names the other half by the id it was first posted under.
 * A correction gets an id of its own, so it says which half it stands for (`intercompanyEntryId`); without that the other half looks
 * alone, and a corrected fee stays in the group's income.
 */
import type { ChartAccount, Transaction, TransactionLine } from '../../../types';

const LINK_KEYS = ['isIntercompany', 'targetWorkspaceId', 'targetTxId', 'sourceWorkspaceId', 'sourceTxId', 'sharedIdentityHash'] as const;
const OWN_KEYS = ['intercompanyEntryId', 'intercompanyAccountId'] as const;

type Metadata = Record<string, unknown>;
const metadataOf = (tx: Pick<Transaction, 'metadata'>) => (tx.metadata ?? {}) as Metadata;
const text = (value: unknown) => (typeof value === 'string' ? value : '');

export const isIntercompanyAccount = (account: Pick<ChartAccount, 'name'> & { role?: string }) => account.role === 'intercompany' || /intercompany/i.test(account.name || '');

/** The id the other half knows this entry by. */
export const halfId = (tx: Pick<Transaction, 'id' | 'metadata'>): string => text(metadataOf(tx).intercompanyEntryId) || tx.id;

/** The id of the other half, as it was first posted. */
export const otherHalfId = (tx: Pick<Transaction, 'metadata'>): string => text(metadataOf(tx).targetTxId) || text(metadataOf(tx).sourceTxId);

/**
 * What a correction of such an entry carries on. A correction that no longer holds anything with the other company is not a half
 * any more. Whatever the caller sent under these keys is not used.
 */
export function carriedLink(original: Transaction, lines: readonly Pick<TransactionLine, 'accountId'>[], accountOf: (id: string) => (Pick<ChartAccount, 'name'> & { role?: string }) | undefined): Metadata {
  const meta = metadataOf(original);
  const isBetween = (id: string) => { const account = accountOf(id); return Boolean(account && isIntercompanyAccount(account)); };
  // the account that held it stays the one, else the line is on another of the same kind
  const before = clearingLine(original)?.accountId;
  const held = lines.find(line => line.accountId === before && isBetween(line.accountId)) ?? lines.find(line => isBetween(line.accountId));
  if (meta.isIntercompany !== true || !held) return {};
  const link = Object.fromEntries(LINK_KEYS.filter(key => meta[key] !== undefined).map(key => [key, meta[key]]));
  return { ...link, intercompanyEntryId: halfId(original), intercompanyAccountId: held.accountId };
}

export const INTERCOMPANY_LINK_KEYS: readonly string[] = [...LINK_KEYS, ...OWN_KEYS];

/** The line that holds what the other company owes, or is owed. */
export function clearingLine(tx: Transaction): TransactionLine | undefined {
  const lines = tx.lines || [];
  const held = text(metadataOf(tx).intercompanyAccountId);
  return lines.find(line => held && line.accountId === held)
    ?? lines.find(line => /^due (from|to) /i.test(line.description || ''))
    ?? lines.find(line => /intercompany/i.test(line.accountName || '') || /due /i.test(line.description || ''))
    ?? lines[0];
}
