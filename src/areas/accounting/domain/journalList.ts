import type { JournalListEntry } from '../../../components/ledger/JournalView';
import { canonicalLineDimensions } from '../../../lib/canonicalLineDimensions';
import { normalizeDimensionInputToNodeId, resolveWorkspaceProjectId } from '../../../lib/dimensionNodeActions';
import { recordEntry } from '../../../lib/recordEntries';
import { isPostable, lineAmount } from '../../../lib/txFilters';
import type { ChartAccount, DimensionNode, Project, Transaction } from '../../../types';

/** The posted entries as the general journal lists them, in the books' currency, each account by its name today and each line with its labels. */
export function journalList(transactions: readonly Transaction[], accounts: readonly ChartAccount[], bookCurrency: string): JournalListEntry[] {
  const names = new Map(accounts.map(account => [account.id, account.name]));
  // One amended original shows its latest corrected copy, so the list and the entry links can point at it.
  const correctionsByOriginal = new Map<string, string>();
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    const meta = (tx.metadata || {}) as Record<string, unknown>;
    const originalId = typeof meta.correctsTxId === 'string' ? meta.correctsTxId
      : typeof meta.amendmentOf === 'string' ? meta.amendmentOf : '';
    const isCorrection = meta.isCorrection === true || meta.isAmendment === true || Boolean(originalId);
    if (!originalId || !isCorrection) continue;
    const previous = correctionsByOriginal.get(originalId);
    if (!previous || String(tx.createdAt || tx.date || '').localeCompare(String(transactions.find(t => t.id === previous)?.createdAt || transactions.find(t => t.id === previous)?.date || '')) >= 0) {
      correctionsByOriginal.set(originalId, tx.id);
    }
  }
  return transactions.filter(isPostable).map(tx => {
    const meta = (tx.metadata || {}) as Record<string, unknown>;
    const correctedId = typeof meta.correctsTxId === 'string' ? meta.correctsTxId
      : typeof meta.amendmentOf === 'string' ? meta.amendmentOf : undefined;
    const reversalOf = typeof meta.reversesTxId === 'string' ? meta.reversesTxId : undefined;
    return {
    id: tx.id,
    kind: tx.type,
    isReversal: Boolean(meta.isReversal),
    isCorrection: Boolean(meta.isCorrection || meta.isAmendment || correctedId) && !meta.isReversal,
    correctionOf: correctedId,
    reversalOf,
    amendmentReversalId: typeof meta.amendmentReversalId === 'string' ? meta.amendmentReversalId : undefined,
    amendmentCorrectedId: typeof meta.amendmentCorrectedId === 'string' ? meta.amendmentCorrectedId : undefined,
    amendedBy: correctionsByOriginal.get(tx.id),
    deposit: meta.type === 'bank-deposit',
    refund: meta.type === 'credit-refund',
    undoneElsewhere: Boolean(recordEntry(tx) && !recordEntry(tx)?.reverse),
    reversedBy: (tx as { reversalEventId?: string }).reversalEventId || undefined,
    autoReverseOn: typeof tx.metadata?.autoReverseOn === 'string' ? tx.metadata.autoReverseOn : undefined,
    adjusting: tx.metadata?.adjusting === true,
    foreign: Boolean(tx.currency && tx.currency !== bookCurrency),
    uid: tx.uid || 'system',
    workspaceId: tx.workspaceId || '',
    date: tx.date || '',
    description: tx.description || '',
    reference: tx.reference || tx.id,
    lines: (tx.lines || []).map(l => {
      const amt = lineAmount(l, tx, bookCurrency);
      return {
        accountId: l.accountId,
        accountName: names.get(l.accountId) || l.accountName || '',
        debit: amt > 0 ? amt : 0,
        credit: amt < 0 ? Math.abs(amt) : 0,
        description: l.description,
        dimensions: canonicalLineDimensions(l).dimensions,
      };
    }),
    createdAt: tx.createdAt || ''
    };
  });
}

/** An entry's lines to start a copy with: each label by its name, or by its code where the name would be read as another value. */
export function linesToCopy(lines: JournalListEntry['lines'], nodes: readonly DimensionNode[], projects: readonly Project[]): JournalListEntry['lines'] {
  const said = (label: string, value: string) => {
    const project = label === 'project' ? projects.find(p => p.id === value)?.name : undefined;
    const name = project || nodes.find(node => node.dimensionId === label && node.id === value)?.description;
    if (!name) return value;
    // saving the copy finds a value for the name, and for a project a project too: both must be the ones the entry has
    const saved = normalizeDimensionInputToNodeId(nodes, label, name), sameProject = !project || resolveWorkspaceProjectId([name], [...projects], [...nodes]) === value;
    return sameProject && (saved === value || (Boolean(project) && saved === name)) ? name : value;
  };
  return lines.map(line => ({ ...line, dimensions: Object.fromEntries(Object.entries(line.dimensions || {}).filter(([, value]) => Boolean(value)).map(([label, value]) => [label, said(label, value)])) }));
}
