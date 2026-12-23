import { BRAND_NAME } from '../../config/brand';
import React, { useMemo } from 'react';
import { cn } from '../../lib/utils';
import { useUIStore } from '../../stores/useUIStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';

export default function StatusBar() {
  const t = useArea(layoutWords);
  const isOnline = useUIStore(s => s.isOnline);
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const workspaces = useAuthStore(s => s.workspaces);
  const currentWorkspace = workspaces.find(w => w.id === currentWorkspaceId);
  const homeCurrency = currentWorkspace?.currency || '—';

  const isBalanced = useMemo(() => {
    let imbalance = 0;
    for (const tx of transactions) {
      if (!isPostable(tx)) continue;
      if (Array.isArray(tx.lines)) {
        for (const line of tx.lines) {
          imbalance += lineAmount(line, tx, homeCurrency);
        }
      }
    }
    return Math.abs(imbalance) === 0;
  }, [transactions, homeCurrency]);

  return (
    <div role="contentinfo" aria-label={t('statusBar.statusBar')} className="hidden md:flex h-8 bg-[var(--surface)] border-t border-[var(--line)] items-center justify-between px-6 overflow-hidden text-[var(--faint)] font-mono text-xs relative select-none shrink-0 z-50">
      <div className="flex items-center gap-3 sm:gap-6 shrink-0">
        <div className="flex items-center gap-2">
          <div className={cn(
              "w-1.5 h-1.5 rounded-full",
              isOnline ? "bg-[var(--pos)]" : "bg-[var(--faint)]"
            )} 
          />
          <span className="font-semibold uppercase tracking-wider leading-none text-[var(--muted)]">
            {isOnline ? t('statusBar.online', { product: BRAND_NAME }) : t('statusBar.offlineMode')}
          </span>
        </div>
        <span className="text-[var(--brass-text)]">·</span>
        <span>{accounts.length} {t('statusBar.accountsTransactions', { count: transactions.length })}</span>
      </div>

      <div className="flex items-center gap-4 text-[var(--faint)]">
        <span>{t('statusBar.baseCurrency', { currency: currentWorkspace?.currency || '—' })}</span>
        <span className="text-[var(--brass-text)]">·</span>
        {isBalanced ? (
          <span className="text-[var(--pos)] font-medium">{t('statusBar.doubleEntryBalanced')}</span>
        ) : (
          <span className="text-[var(--warn)] dark:text-[var(--warn)] font-semibold">{t('statusBar.outBalance')}</span>
        )}
      </div>
    </div>
  );
}
