/**
 * Explain this number (N-12): the lines behind a report figure, read from the full history on the
 * server, with the same rules the reports use (postable entries only, each line's amount in the
 * workspace's currency, the same date range, the account's opening balance when the figure is a
 * balance "as of"). So what is listed adds up to the figure, and a test checks that for the profit
 * and loss, the balance sheet and the trial balance. Each line says the filter that made it, the
 * entry, the document it came from (invoice, bill or the entry itself), whether the bank matched it,
 * and how many files are attached.
 */
import { lineHasLabel } from '../../lib/dimensionUtils';
import { lineLabelShares, UNLABELLED } from '../../lib/labelShares';
import { isPostable, isTransactionInDateRange, lineAmount } from '../../lib/txFilters';
import { openingDebitCents } from '../../lib/accountUtils';
import type { ChartAccount, Transaction } from '../../types';
import { matchingParts, type ResolvedLabelExpression } from '../../lib/labelExpression';
import { computeBudgetActual, type BudgetActualInput, type BudgetActualResult } from './budgetActual';

export interface ExplainFilter {
  accountIds: string[];
  /** YYYY-MM-DD; none = from the beginning (a balance "as of"), which includes opening balances */
  startDate?: string;
  endDate?: string;
  /** only lines with this label value, e.g. { dimensionId: 'project', value: 'P5' } */
  label?: { dimensionId: string; value: string };
  /** CUR-1b: the books' currency, for lines without a stored home amount */
  homeCurrency?: string;
}

export interface ExplainLine {
  /** stable: the entry and the line's place in it, or the account for an opening balance */
  key: string;
  transactionId: string | null;
  date: string;
  description: string;
  payee?: string;
  accountId: string;
  accountName: string;
  /** signed like the books: debits positive, credits negative, in the workspace's currency */
  amountCents: number;
  /** the record it came from */
  document: { type: 'invoice' | 'bill' | 'transaction'; id: string } | null;
  /** the bank statement matched it (reconciled or cleared) */
  bankMatched: boolean;
  /** files attached to its document */
  attachments: number;
  /** an account's opening balance (no entry) */
  opening?: boolean;
}

export interface Explanation {
  filter: ExplainFilter;
  /**
   * RCC-1: what kind of figure this is. `activity`: movements within the period (startDate given), no opening balance
   * involved. `balance`: everything to endDate including the accounts' own opening balances. `labelled-balance`:
   * every labelled line to endDate, without the accounts' own opening balances (they carry no label) — not the
   * account's complete balance.
   */
  completeness: 'activity' | 'balance' | 'labelled-balance';
  /** the label filter in words and in its text form, when there is one */
  labelScope?: { expression: string; description: string };
  lines: ExplainLine[];
  /** the sum of the lines, signed like the books */
  totalCents: number;
  /** distinct entries listed */
  entries: number;
}

export function explainFigure(accounts: ChartAccount[], transactions: Transaction[], filter: ExplainFilter, labels?: ResolvedLabelExpression | null): Explanation {
  const wanted = new Set(filter.accountIds);
  const names = new Map(accounts.map(a => [a.id, a.name]));
  const lines: ExplainLine[] = [];
  const labelled = Boolean(filter.label || labels);
  // an account's own opening balance carries no label: in a balance without a label filter only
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
      // ARCH-6: with a label filter, a split line shows only its share for that value (lineLabelShares);
      // RCC-1: with a label expression, only its allocation parts that meet every clause (labelExpression.ts)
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
        // files are counted by the caller (they live in `documents`, linked to the invoice or bill)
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

/**
 * Section F financial answers: the budget explanation uses the same reader as the budget report,
 * so the report and the explanation can never disagree about the period, currency or variance.
 * Every source line keeps its transaction and line position; totals are always server-calculated.
 */
export function explainBudgetActual(input: BudgetActualInput):
  BudgetActualResult & { filter: { workspaceId?: string; month: string; dimensionId?: string; value?: string }; completeness: 'activity'; lines: BudgetActualResult['rows'][number]['lines']; totalCents: number; entries: number } {
  const report = computeBudgetActual({ ...input, dimension: undefined });
  const byId = new Map(input.transactions.map(tx => [tx.id, tx]));
  const dimension = input.dimension;
  const rows = report.rows.map(row => {
    if (!dimension) return row;
    const lines: BudgetActualResult['rows'][number]['lines'] = [];
    for (const base of row.lines) {
      const tx = byId.get(base.transactionId);
      const whole = tx?.lines?.[base.lineIndex];
      if (!tx || !whole) { lines.push({ ...base, dimensionValue: UNLABELLED }); continue; }
      const hasSplit = Array.isArray(whole.splitAllocations)
        && whole.splitAllocations.some(allocation => allocation?.dimensions?.[dimension.dimensionId]);
      for (const [shareIndex, share] of lineLabelShares(whole, tx, dimension.dimensionId, input.bookCurrency).entries()) {
        const part = Math.max(0, lineAmount(share.line, tx, input.bookCurrency));
        if (!part) continue;
        lines.push({
          ...base, key: hasSplit ? `${base.transactionId}:${base.lineIndex}:${shareIndex}` : base.key, amountCents: part,
          description: share.line.description || base.description, dimensionValue: share.value, ...(hasSplit ? { splitAllocation: true } : {}),
        });
      }
    }
    const byValue = new Map<string, NonNullable<BudgetActualResult['rows'][number]['dimensions']>[number]>();
    for (const line of lines) {
      const value = line.dimensionValue || UNLABELLED;
      const share = byValue.get(value) || { value, actualCents: 0, lines: [] };
      share.actualCents += line.amountCents;
      share.lines.push(line);
      byValue.set(value, share);
    }
    return {
      ...row, lines,
      dimensions: [...byValue.values()].sort((a, b) => a.value === UNLABELLED ? 1 : b.value === UNLABELLED ? -1 : a.value.localeCompare(b.value)),
      unassignedCents: byValue.get(UNLABELLED)?.actualCents || 0,
    };
  });
  const lines = rows.flatMap(row => row.lines);
  const dimensionScope = dimension?.value
    ? {
      dimensionId: dimension.dimensionId, value: dimension.value,
      actualCents: 0, lines: lines.filter(line => (line.dimensionValue || UNLABELLED) === dimension.value),
      note: 'The budget is for the account, not for this dimension value. This is the value\'s share of actual costs only.',
    }
    : undefined;
  if (dimensionScope) dimensionScope.actualCents = dimensionScope.lines.reduce((sum, line) => sum + line.amountCents, 0);
  return {
    ...report, rows,
    ...(dimensionScope ? { dimensionScope } : {}),
    filter: {
      ...(dimension ? { dimensionId: dimension.dimensionId, ...(dimension.value ? { value: dimension.value } : {}) } : {}),
      month: input.month,
    },
    completeness: 'activity',
    lines,
    totalCents: report.totalActual,
    entries: new Set(lines.map(line => line.transactionId)).size,
  };
}
