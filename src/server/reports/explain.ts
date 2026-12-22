import { lineHasLabel } from '../../lib/dimensionUtils';
import { lineLabelShares } from '../../lib/labelShares';
import { isPostable, isTransactionInDateRange, lineAmount } from '../../lib/txFilters';
import { openingDebitCents } from '../../lib/accountUtils';
import type { ChartAccount, Transaction } from '../../types';
import { matchingParts, type ResolvedLabelExpression } from '../../lib/labelExpression';

export interface ExplainFilter {
  accountIds: string[];
  startDate?: string;
  endDate?: string;
  label?: { dimensionId: string; value: string };
  homeCurrency?: string;
}

export interface ExplainLine {
  key: string;
  transactionId: string | null;
  date: string;
  description: string;
  payee?: string;
  accountId: string;
  accountName: string;
  amountCents: number;
  document: { type: 'invoice' | 'bill' | 'transaction'; id: string } | null;
  bankMatched: boolean;
  attachments: number;
  opening?: boolean;
}

export interface Explanation {
  filter: ExplainFilter;
  completeness: 'activity' | 'balance' | 'labelled-balance';
  labelScope?: { expression: string; description: string };
  lines: ExplainLine[];
  totalCents: number;
  entries: number;
}

export function explainFigure(accounts: ChartAccount[], transactions: Transaction[], filter: ExplainFilter, labels?: ResolvedLabelExpression | null): Explanation {
  const wanted = new Set(filter.accountIds);
  const names = new Map(accounts.map(a => [a.id, a.name]));
  const lines: ExplainLine[] = [];
  const labelled = Boolean(filter.label || labels);
  if (!filter.startDate && !labelled) {
    for (const acc of accounts) {
      const opening = openingDebitCents(acc);
      if (wanted.has(acc.id) && opening !== 0) {
        lines.push({ key: `opening:${acc.id}`, transactionId: null, date: '', description: 'Opening balance', accountId: acc.id, accountName: acc.name, amountCents: opening, document: null, bankMatched: false, attachments: 0, opening: true });
      }
    }
  }
  for (const tx of transactions) {
    if (!isPostable(tx) || !isTransactionInDateRange(tx, filter.startDate, filter.endDate)) continue;
    for (const [position, whole] of (tx.lines || []).entries()) {
      if (!wanted.has(whole.accountId)) continue;
      const label = filter.label;
      const parts = labels ? matchingParts(whole, tx, labels)
        : label ? lineLabelShares(whole, tx, label.dimensionId, filter.homeCurrency).map(share => share.line).filter(part => lineHasLabel(part, tx, label)).slice(0, 1)
          : [whole];
      const meta = (tx.metadata || {}) as Record<string, unknown>;
      const document = typeof meta.invoiceId === 'string' ? { type: 'invoice' as const, id: meta.invoiceId }
        : typeof meta.billId === 'string' ? { type: 'bill' as const, id: meta.billId }
          : { type: 'transaction' as const, id: tx.id };
      for (const [partIndex, line] of parts.entries()) lines.push({
        key: parts.length > 1 ? `${tx.id}:${position}:${partIndex}` : `${tx.id}:${position}`,
        transactionId: tx.id,
        date: String(tx.date || '').slice(0, 10),
        description: line.description || tx.description || '',
        ...(tx.payee ? { payee: tx.payee } : {}),
        accountId: line.accountId,
        accountName: names.get(line.accountId) || line.accountName || line.accountId,
        amountCents: lineAmount(line, tx, filter.homeCurrency),
        document,
        bankMatched: tx.isCleared === true || tx.status === 'reconciled',
        attachments: 0,
      });
    }
  }
  lines.sort((a, b) => (a.opening === b.opening ? a.date.localeCompare(b.date) : a.opening ? -1 : 1));
  const completeness: Explanation['completeness'] = filter.startDate ? 'activity' : labelled ? 'labelled-balance' : 'balance';
  return {
    filter, completeness,
    ...(labels ? { labelScope: { expression: labels.text, description: labels.description } } : {}),
    lines, totalCents: lines.reduce((s, l) => s + l.amountCents, 0), entries: new Set(lines.map(l => l.transactionId).filter(Boolean)).size };
}
