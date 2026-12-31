/**
 * TB-7: a group keeps books per Company value, so an entry must balance within each Company it names,
 * never only overall. These pure helpers are the one rule for posting, Data Health, check_the_books
 * and the month-end close checklist.
 */
import type { ChartAccount, DimensionDefinition, DimensionNode, Transaction } from '../../../types';
import { storedLineDimension, resolveDimensionLabel, stableLabelValue } from '../../../lib/dimensionUtils';
import { lineAmount } from '../../../lib/txFilters';
import { lineLabelShares, UNLABELLED } from '../../../lib/labelShares';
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

/** A stored Company value (id, current name or old alias) as its stable node id, or '' when the line names none. */
function companyCode(raw: string | null | undefined, axis: string, nodes?: DimensionNode[]): string {
  if (typeof raw !== 'string') return '';
  const written = raw.trim();
  if (!written || written === 'Unassigned' || written === UNLABELLED) return '';
  const stable = stableLabelValue(written, axis, nodes).trim();
  return stable && stable !== 'Unassigned' ? stable : '';
}

/** Company values that do not balance within an entry, or lines missing a Company when others have one. */
export function companyBalanceGaps(tx: Transaction, dimensions: DimensionDefinition[] | undefined, nodes?: DimensionNode[], baseCurrency?: string): CompanyBalanceGap[] {
  const axis = companyAxisId(dimensions);
  const lines = tx.lines || [];
  if (!axis || !lines.length) return [];
  const perLine = lines.map(line => lineLabelShares(line, tx, axis, baseCurrency));
  const hasCompany = perLine.map(shares => shares.some(share => Boolean(companyCode(share.value, axis, nodes))));
  if (!hasCompany.some(Boolean)) return [];
  // Every nonzero share of a line must name a Company: a split with one unlabelled half is still missing one.
  const fullyLabelled = perLine.map(shares => {
    const nonzero = shares.filter(share => (Number(share.line.amountCents) || 0) !== 0 || (Number(share.line.baseAmountCents) || 0) !== 0);
    return nonzero.every(share => Boolean(companyCode(share.value, axis, nodes)));
  });
  // a Company label on one side only: the other side paid for no company at all
  const missing = fullyLabelled.findIndex(value => !value);
  if (missing >= 0) return [{ kind: 'missing-company', line: missing + 1 }];
  const net = new Map<string, { native: number; home: number; label: string; lines: number }>();
  perLine.forEach(shares => {
    for (const share of shares) {
      const company = companyCode(share.value, axis, nodes);
      if (!company) continue;
      const native = Math.trunc(Number(share.line.amountCents) || 0);
      const home = Number.isInteger(share.line.baseAmountCents)
        ? Number(share.line.baseAmountCents)
        : baseCurrency ? lineAmount(share.line, tx, baseCurrency) : native;
      const key = company.normalize('NFC').toLowerCase();
      const label = resolveDimensionLabel(nodes, axis, company);
      const at = net.get(key) || { native: 0, home: 0, label, lines: 0 };
      net.set(key, { native: at.native + native, home: at.home + home, label: at.label, lines: at.lines + 1 });
    }
  });
  return [...net.entries()]
    .filter(([, sums]) => {
      if (sums.native !== 0) return true;
      if (sums.home === 0) return false;
      // Each converted line can be off by at most half a minor unit by rounding.
      return Math.abs(sums.home) * 2 > sums.lines;
    })
    .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    .map(([, sums]) => ({ kind: 'unbalanced' as const, company: sums.label, cents: sums.native !== 0 ? sums.native : sums.home }));
}

/**
 * TB-7: settle the home-currency rounding cent within each Company before checking its home amounts. A single
 * company's rounding remainder is put on that company's largest line, so a balanced entry stays balanced per company.
 */
export function settleCompanyRounding(tx: Transaction, dimensions: DimensionDefinition[] | undefined, nodes?: DimensionNode[], baseCurrency?: string): void {
  const axis = companyAxisId(dimensions);
  const lines = tx.lines || [];
  if (!axis || !lines.length || !lines.every(line => Number.isInteger(line.baseAmountCents))) return;
  const groups = new Map<string, { native: number; home: number; entries: Array<{ line: Transaction['lines'][number]; home: number }> }>();
  for (const line of lines) {
    const shares = lineLabelShares(line, tx, axis, baseCurrency);
    // A line split across companies has one stored home amount for several slices; leave it to the tolerance above.
    if (shares.length !== 1) return;
    const company = companyCode(shares[0].value, axis, nodes);
    if (!company) return;
    const native = Math.trunc(Number(shares[0].line.amountCents) || 0);
    const home = Math.trunc(Number(shares[0].line.baseAmountCents) || 0);
    const key = company.normalize('NFC').toLowerCase();
    const at = groups.get(key) || { native: 0, home: 0, entries: [] };
    at.native += native;
    at.home += home;
    at.entries.push({ line, home });
    groups.set(key, at);
  }
  for (const group of groups.values()) {
    if (group.native !== 0 || group.home === 0) continue;
    // A gap larger than per-line rounding is a real currency imbalance, not a rounding cent.
    if (Math.abs(group.home) * 2 > group.entries.length) continue;
    const largest = group.entries.reduce((best, entry) => (Math.abs(entry.home) > Math.abs(best.home) ? entry : best), group.entries[0]);
    if (!largest) continue;
    const next = Number(largest.line.baseAmountCents) - group.home;
    if (Number.isSafeInteger(next)) largest.line.baseAmountCents = next;
  }
}

/** Why a new journal entry is refused, or null when every Company it names balances. */
export function companyBalanceRefusal(tx: Transaction, dimensions: DimensionDefinition[] | undefined, nodes?: DimensionNode[], baseCurrency?: string): string | null {
  const gaps = companyBalanceGaps(tx, dimensions, nodes, baseCurrency);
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
