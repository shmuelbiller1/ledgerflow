import React from 'react';
import { cn } from '../../lib/utils';

export type SalesSubTab = 'invoices' | 'customers' | 'estimates';

/**
 * The sub-tab strip at the top of Sales. The Estimates tab belongs to its BB-07 module: the caller
 * passes whether the module is on, so a workspace without it sees Invoices and Customers only.
 * Extracted from Sales.tsx (#1333: the screen had to shed lines the quality ratchet counts).
 */
export default function SalesSubTabs({ active, estimatesModuleOn, labels, onSelect }: {
  active: SalesSubTab;
  estimatesModuleOn: boolean;
  labels: Record<'invoices' | 'estimates' | 'customers', string>;
  onSelect: (tab: SalesSubTab) => void;
}) {
  const tab = (id: 'invoices' | 'estimates' | 'customers') => (
    <button
      key={id}
      type="button"
      onClick={() => onSelect(id)}
      aria-pressed={active === id}
      className={cn(
        'option-state min-h-11 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer',
        active === id
          ? 'bg-[var(--elevated)] text-[var(--text)] border border-[var(--line)] font-bold shadow-2xs'
          : 'text-[var(--muted)] hover:text-[var(--text)]',
      )}
    >
      {labels[id]}
    </button>
  );
  return (
    <div className="flex items-center bg-[var(--surface)]/80 p-1 rounded-xl border border-[var(--line)] shadow-inner backdrop-blur-sm">
      {tab('invoices')}
      {estimatesModuleOn && tab('estimates')}
      {tab('customers')}
    </div>
  );
}
