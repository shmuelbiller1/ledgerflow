/**
 * TB-7: a group keeps books per Company value, so an entry must balance within each Company it names,
 * never only overall. These pure helpers are the one rule for posting, Data Health, check_the_books
 * and the month-end close checklist.
 */
import type { ChartAccount, DimensionDefinition, DimensionNode, Transaction } from '../../../types';
import { storedLineDimension, resolveDimensionLabel } from '../../../lib/dimensionUtils';
import { worldAxisIdOf } from '../../../lib/periodLock';
import { holdsMoney, resolveAccountRole } from '../../../lib/accountUtils';

export type CompanyBalanceGap =
  | { kind: 'missing-company'; line: number }
  | { kind: 'unbalanced'; company: string; cents: number };

/** The Company (world) axis of these books, or null when the books have no world axis. */
export function companyAxisId(dimensions: DimensionDefinition[] | undefined): string | null {
  return worldAxisIdOf({ dimensions } as { dimensions?: DimensionDefinition[] } | undefined);
}

/** The Company value a line carries, or '' when it carries none. */
export function companyValueOfLine(line: Transaction['lines'][number], tx: Transaction, axis: string): string {
  const value = storedLineDimension(line, tx, axis);
  if (typeof value !== 'string') return '';
  const written = value.trim();
  return written && written !== 'Unassigned' ? written : '';
}

/** Company values that do not balance within an entry, or lines missing a Company when others have one. */
export function companyBalanceGaps(tx: Transaction, dimensions: DimensionDefinition[] | undefined, nodes?: DimensionNode[]): CompanyBalanceGap[] {
  const axis = companyAxisId(dimensions);
  const lines = tx.lines || [];
  if (!axis || !lines.length) return [];
  const values = lines.map(line => companyValueOfLine(line, tx, axis));
  const labelled = values.filter(Boolean).length;
  if (!labelled) return [];
  // a Company label on one side only: the other side paid for no company at all
  const missing = values.findIndex(value => !value);
  if (missing >= 0) return [{ kind: 'missing-company', line: missing + 1 }];
  const net = new Map<string, { native: number; home: number; label: string }>();
  lines.forEach((line, index) => {
    const company = values[index];
    const native = Number(line.amountCents) || 0;
    const home = Number.isInteger(line.baseAmountCents) ? Number(line.baseAmountCents) : native;
    const label = resolveDimensionLabel(nodes, axis, company);
    const key = label.normalize('NFC').toLowerCase().trim();
    const at = net.get(key) || { native: 0, home: 0, label };
    net.set(key, { native: at.native + native, home: at.home + home, label: at.label });
  });
  return [...net.entries()]
    .filter(([, sums]) => sums.native !== 0 || sums.home !== 0)
    .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    .map(([, sums]) => ({ kind: 'unbalanced' as const, company: sums.label, cents: sums.native !== 0 ? sums.native : sums.home }));
}

/** Why a new journal entry is refused, or null when every Company it names balances. */
export function companyBalanceRefusal(tx: Transaction, dimensions: DimensionDefinition[] | undefined, nodes?: DimensionNode[]): string | null {
  const gaps = companyBalanceGaps(tx, dimensions, nodes);
  const first = gaps[0];
  if (!first) return null;
  if (first.kind === 'missing-company') {
    return `Every line of an entry that names a Company must name one: line ${first.line} has no Company label. Nothing was saved.`;
  }
  return `The entry does not balance for Company "${first.company}": its lines are off by ${Math.abs(first.cents)} minor units. Each Company's debits must equal its credits. Nothing was saved.`;
}

/** An entry where a cash/bank line is labelled to one Company and an expense line to another. */
export function crossCompanyCosts(tx: Transaction, dimensions: DimensionDefinition[] | undefined, accounts: Pick<ChartAccount, 'id' | 'name' | 'type' | 'category' | 'subtype' | 'role'>[]): Array<{ payer: string; company: string }> {
  const axis = companyAxisId(dimensions);
  if (!axis || !tx.lines?.length) return [];
  const accountOf = (id: string) => accounts.find(account => account.id === id);
  const paidBy = new Map<string, string>();
  const costs = new Map<string, string>();
  for (const line of tx.lines) {
    const company = companyValueOfLine(line, tx, axis);
    if (!company) continue;
    const account = accountOf(line.accountId);
    if (!account) continue;
    const full = account as ChartAccount;
    if (holdsMoney(full)) paidBy.set(company, line.accountId);
    else if (resolveAccountRole(full) === 'expense') costs.set(company, line.accountId);
  }
  // A correctly balanced intercompany entry can include due-to/due-from lines.
  if (!companyBalanceGaps(tx, dimensions).length) return [];
  const found: Array<{ payer: string; company: string }> = [];
  for (const [payer, paidAccount] of paidBy) {
    for (const [company, costAccount] of costs) {
      if (payer !== company && paidAccount !== costAccount) found.push({ payer, company });
    }
  }
  return found;
}
