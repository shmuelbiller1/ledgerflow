import type { LedgerKey } from './ledgerCollections';

/**
 * F-2: when a list in the browser is cut at its limit, the screen's totals may be incomplete; these reports are worked
 * out by the server over every record, so the warning points at the one that covers the cut list.
 */
const FULL_REPORT: Partial<Record<LedgerKey, { tab: string; label: string }>> = {
  transactions: { tab: 'reports', label: 'Reports' },
  invoices: { tab: 'customer-balance-summary', label: 'Customer Balance Summary' },
  payments: { tab: 'customer-balance-summary', label: 'Customer Balance Summary' },
  customers: { tab: 'customer-balance-summary', label: 'Customer Balance Summary' },
  creditNotes: { tab: 'customer-balance-summary', label: 'Customer Balance Summary' },
  bills: { tab: 'vendor-balance-summary', label: 'Vendor Balance Summary' },
  vendors: { tab: 'vendor-balance-summary', label: 'Vendor Balance Summary' },
  vendorCredits: { tab: 'vendor-balance-summary', label: 'Vendor Balance Summary' },
  inventory: { tab: 'inventory-valuation', label: 'Inventory Valuation' },
};

/** The full reports for these cut lists, each once, in the order the lists are given. */
export function fullReportsFor(keys: readonly LedgerKey[]): Array<{ tab: string; label: string }> {
  const seen = new Set<string>();
  return keys.flatMap(key => {
    const report = FULL_REPORT[key];
    if (!report || seen.has(report.tab)) return [];
    seen.add(report.tab);
    return [report];
  });
}
