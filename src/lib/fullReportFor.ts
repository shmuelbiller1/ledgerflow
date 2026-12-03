import type { LedgerKey } from './ledgerCollections';

/**
 * F-2: when a list in the browser is cut at its limit, the screen's totals may be incomplete; these reports are worked
 * out by the server over every record, so the warning points at the one that covers the cut list.
 */
const CUSTOMERS = { tab: 'customer-balance-summary', label: 'Customer Balance Summary' };
const VENDORS = { tab: 'vendor-balance-summary', label: 'Vendor Balance Summary' };

// payments hold both customer receipts and bill payments, so a cut payments list points at both summaries
const FULL_REPORT: Partial<Record<LedgerKey, Array<{ tab: string; label: string }>>> = {
  transactions: [{ tab: 'reports', label: 'Reports' }],
  invoices: [CUSTOMERS],
  payments: [CUSTOMERS, VENDORS],
  customers: [CUSTOMERS],
  creditNotes: [CUSTOMERS],
  bills: [VENDORS],
  vendors: [VENDORS],
  vendorCredits: [VENDORS],
  inventory: [{ tab: 'inventory-valuation', label: 'Inventory Valuation' }],
};

/** The full reports for these cut lists, each once, in the order the lists are given. */
export function fullReportsFor(keys: readonly LedgerKey[]): Array<{ tab: string; label: string }> {
  const seen = new Set<string>();
  return keys.flatMap(key => (FULL_REPORT[key] || []).filter(report => {
    if (seen.has(report.tab)) return false;
    seen.add(report.tab);
    return true;
  }));
}
