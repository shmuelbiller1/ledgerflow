/**
 * Problems the health check and the month-end checklist both look for in the books.
 * Pure: each function reads the records and returns the facts; the callers word them.
 */
import type { DimensionDefinition, Transaction } from '../types';
import { plainDimensionName, storedLineDimension } from './dimensionUtils';
import { isPostable, lineAmount, transactionDate } from './txFilters';

export interface CompanyAxis {
  id: string;
  name: string;
}

/** The company axis when the workspace has one or the entries already use its label. */
export function companyAxisOf(dimensions: DimensionDefinition[] | undefined, transactions: readonly Transaction[]): CompanyAxis | null {
  if (dimensions?.length) {
    const axis = dimensions.find(d => d.isWorld) || dimensions.find(d => d.id === 'world');
    if (axis) return { id: axis.id, name: plainDimensionName(axis) || 'Company' };
  }
  const used = transactions.some(tx => (tx.lines || []).some(line => storedLineDimension(line, tx, 'world') !== null));
  return used ? { id: 'world', name: 'Company' } : null;
}

export interface CompanyBalanceProblem {
  id: string;
  company: string;
  axisName: string;
  cents: number;
  transactionId?: string;
}

/** One company's posted lines do not add to zero: its debits and credits differ. */
export function companyOutOfBalanceProblems(
  transactions: Transaction[],
  dimensions: DimensionDefinition[] | undefined,
  baseCurrency: string,
  end?: string,
): CompanyBalanceProblem[] {
  const axis = companyAxisOf(dimensions, transactions);
  if (!axis) return [];
  const totals = new Map<string, { cents: number; transactionId?: string }>();
  for (const tx of transactions) {
    if (!isPostable(tx)) continue;
    const day = transactionDate(tx);
    if (end && (!day || day > end)) continue;
    for (const line of tx.lines || []) {
      const company = storedLineDimension(line, tx, axis.id);
      if (!company || company === 'Unassigned') continue;
      const row = totals.get(company) || { cents: 0 };
      row.cents += lineAmount(line, tx, baseCurrency);
      if (!row.transactionId) row.transactionId = tx.id;
      totals.set(company, row);
    }
  }
  return [...totals.entries()]
    .filter(([, row]) => row.cents !== 0)
    .map(([company, row]) => ({
      id: `company-out-of-balance-${company}`,
      company,
      axisName: axis.name,
      cents: row.cents,
      transactionId: row.transactionId,
    }));
}

