/**
 * E-54 (#1477 Q7): the review/preview computation for an IIF file's TRNS/SPL/ENDTRNS groups.
 *
 * Pure: no stores, no clocks, no account lookup beyond the accounts the caller passes. A group is
 * *ready* when the file read it cleanly, its accounts exist in the workspace and its amount sums to
 * zero; a group with any refusal is refused with its line numbers, never imported and never guessed.
 * Nothing here posts — the posting happens in the screen through /api/v1/transactions/bulk.
 */
import type { IifTransactionGroup } from './iifTransactions';
import { transactionSourceId } from './iifTransactions';

export interface AccountLike {
  id: string;
  name?: string;
}

/** One double-entry line ready to post, with the ledger account it writes. */
export interface ReadyLine {
  accountId: string;
  accountName: string;
  amountCents: number;
}

/** A transaction group ready to post. */
export interface ReadyGroup {
  group: IifTransactionGroup;
  /** TRNS line first, then the splits, in file order — the double-entry rule: they sum to zero. */
  lines: ReadyLine[];
  /** memo || name || type — what the journal shows for this transaction. */
  description: string;
  /** The absolute total size of the transaction (abs TRNS amount, equal to the abs splits). */
  totalCents: number;
}

/** A group that must not be posted, with every reason it was refused. */
export interface RefusedGroup {
  group: IifTransactionGroup;
  reasons: string[];
}

export interface IifTransactionPlan {
  ready: ReadyGroup[];
  refused: RefusedGroup[];
}

/** Account by exact (trimmed, lower-case) name match. Never guessed. */
export function findIifAccount(accounts: readonly AccountLike[], name: string): AccountLike | undefined {
  const needle = String(name || '').trim().toLowerCase();
  if (!needle) return undefined;
  return accounts.find(a => String(a.name || '').trim().toLowerCase() === needle);
}

const descriptionOf = (group: IifTransactionGroup): string => group.memo || group.name || (group.type ? `${group.type} transaction` : 'IIF transaction');

/**
 * Splits a parsed file into the groups that are ready to post and the groups that are refused.
 * Every refusal carries the group's file line numbers (parser refusals kept verbatim).
 */
export function planIifTransactions(groups: readonly IifTransactionGroup[], accounts: readonly AccountLike[]): IifTransactionPlan {
  const ready: ReadyGroup[] = [];
  const refused: RefusedGroup[] = [];
  for (const group of groups) {
    const reasons = [...group.issues];
    const lines: ReadyLine[] = [];

    // Account existence is checked here, once per group, before anything is posted.
    // A missing account stops the group: QuickBooks must never be given a guessed type for it.
    const trnAccount = group.account ? findIifAccount(accounts, group.account) : undefined;
    if (group.account && !trnAccount) reasons.push(`line ${group.line}: account "${group.account}" is not in this workspace`);
    if (trnAccount) lines.push({ accountId: trnAccount.id, accountName: trnAccount.name ?? group.account, amountCents: group.amountCents });

    for (const split of group.splits) {
      const account = split.account ? findIifAccount(accounts, split.account) : undefined;
      if (split.account && !account) reasons.push(`line ${split.line}: account "${split.account}" is not in this workspace`);
      if (account) lines.push({ accountId: account.id, accountName: account.name ?? split.account, amountCents: split.amountCents });
    }

    // A ready group needs its TRNS line and all its splits to exist; anything refused is named.
    if (reasons.length > 0) {
      refused.push({ group, reasons });
    } else {
      ready.push({
        group,
        lines,
        description: descriptionOf(group),
        totalCents: Math.abs(group.amountCents),
      });
    }
  }
  return { ready, refused };
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Stable ledger ids for ready groups: hash of (workspace, source id) plus an occurrence suffix for
 * identical groups. A re-import of the same file replays the same ids, which the server refuses
 * ("Transaction already exists") — the duplicate is detected by its source id, never by guessing.
 */
export async function iifTransactionIds(workspaceId: string, ready: readonly ReadyGroup[]): Promise<string[]> {
  const seen = new Map<string, number>();
  const ids: string[] = [];
  for (const entry of ready) {
    const sourceId = await transactionSourceId(entry.group);
    const key = (await sha256Hex(`${workspaceId}|${sourceId}`)).slice(0, 24);
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    ids.push(`tx-iif-${key}-${occurrence}`);
  }
  return ids;
}

/** What the posting route needs: a flat list of transactions, ready to be chunked and posted. */
export function iifPostingTransactions(
  ready: readonly ReadyGroup[],
  ids: readonly string[],
  meta: { workspaceId: string; userId: string; bookCurrency: string },
): Array<Record<string, unknown>> {
  return ready.map((entry, index) => {
    const { group } = entry;
    return {
      id: ids[index],
      workspaceId: meta.workspaceId,
      uid: meta.userId,
      date: group.date,
      description: entry.description,
      payee: group.name || undefined,
      reference: group.refnum || undefined,
      totalAmountCents: entry.totalCents,
      currency: meta.bookCurrency,
      status: 'completed',
      type: group.type === 'JOURNAL' ? 'journal' : 'actual',
      lines: entry.lines.map(line => ({
        accountId: line.accountId,
        accountName: line.accountName,
        amountCents: line.amountCents,
        description: entry.description,
      })),
      metadata: { importedFrom: 'quickbooks', source: 'iif', originalRef: group.refnum || undefined },
    };
  });
}
