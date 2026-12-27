import React, { useState } from 'react';
import { Database, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import AsyncButton from '../../../components/ui/AsyncButton';
import { db } from '../../../firebase';
import { backfillDimensionNodesFromTransactions, migrateWorkspaceDimensionNodes } from '../../../lib/dimensionUtils';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { saveDimensionNodes } from '../../../lib/recordWrites';
import { commandErrorMessage, runCommand, ServerCommandError } from '../../../lib/runCommand';
import { settingsRulesWords } from '../../../locales/areas/settings-rules';
import { useArea } from '../../../locales/useArea';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import type { DimensionDefinition, DimensionNode } from '../../../types';

/** Turns label words typed freely on old entries into saved label values. */
export function OldLabelConversion({ dimensions, dimensionNodes, onNodes }: {
  dimensions: DimensionDefinition[]; dimensionNodes: DimensionNode[]; onNodes: (nodes: DimensionNode[]) => void;
}) {
  const t = useArea(settingsRulesWords);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const transactions = useLedgerStore(s => s.transactions);
  const setTransactions = useLedgerStore(s => s.setTransactions);
  const storeSetDimensionNodes = useLedgerStore(s => s.setDimensionNodes);
  const [isMigrating, setIsMigrating] = useState(false);

  const handleRunMigration = async () => {
    if (!currentWorkspaceId) return;
    setIsMigrating(true);
    try {
      const { updatedTransactions, updatedNodes, migrationCount } = migrateWorkspaceDimensionNodes(
        transactions,
        dimensionNodes,
        dimensions
      );

      if (migrationCount === 0 && updatedNodes.length === dimensionNodes.length) {
        toast.info(t('dimensionsSettings.allTransactionDimensionValuesAlready'));
        setIsMigrating(false);
        return;
      }

      // Persist full workspace dimension migration atomically on the server before updating local caches
      if (db) {
        let migrationMissing = false;
        try {
          await runCommand({ path: '/api/v1/transactions/migrate-dimensions', method: 'POST', body: { workspaceId: currentWorkspaceId, dimensions } });
        } catch (err) {
          // 404 is the older server without the bulk migration: fall back to writing in batches
          if (err instanceof ServerCommandError && err.status === 404) migrationMissing = true;
          else throw err;
        }
        if (migrationMissing) {
          const chunkSize = 450;
          const changedTransactions = updatedTransactions.filter((tx, idx) => {
            if (!tx.id) return false;
            const prev = transactions[idx];
            return Boolean(prev && tx !== prev && JSON.stringify(tx.lines) !== JSON.stringify(prev.lines));
          });
          const chunks: Array<Array<{ id: string; data: { lines: typeof updatedTransactions[number]['lines'] } }>> = [];
          for (let i = 0; i < changedTransactions.length; i += chunkSize) {
            const updates = changedTransactions.slice(i, i + chunkSize).map(tx => ({ id: tx.id, data: { lines: tx.lines } }));
            if (updates.length > 0) chunks.push(updates);
          }
          await Promise.all(chunks.map(async updates => {
            await runCommand({ path: '/api/v1/transactions/batch', method: 'POST', body: { workspaceId: currentWorkspaceId, updates } });
          }));
        }
      }

      onNodes(updatedNodes);
      setTransactions(updatedTransactions);

      // Update store slice
      storeSetDimensionNodes(updatedNodes);

      // Update local workspace store
      const allWorkspaces = useAuthStore.getState().workspaces;
      const updated = allWorkspaces.map(w => {
        if (w.id === currentWorkspaceId) {
          return { ...w, dimensions };
        }
        return w;
      });
      setWorkspaces(updated);

      toast.success(t('dimensionsSettings.migrationCompleteConvertedFreeText', { migrationCount }));
    } catch (err) {
      console.error('Migration failed:', err);
      toast.error(t('dimensionsSettings.migrationFailed', { commandErrorMessage: commandErrorMessage(err, uiLanguageNow()) }));
    } finally {
      setIsMigrating(false);
    }
  };

  const handleRunBackfillOnly = async () => {
    if (!currentWorkspaceId) return;
    setIsMigrating(true);
    try {
      const { allNodes, createdCount } = backfillDimensionNodesFromTransactions(
        transactions,
        dimensionNodes,
        dimensions
      );

      if (createdCount === 0) {
        toast.info(t('dimensionsSettings.allHistoricalFreeTextPaths'));
        setIsMigrating(false);
        return;
      }

      onNodes(allNodes);

      if (db) await saveDimensionNodes(currentWorkspaceId, allNodes);

      // Update store slice
      storeSetDimensionNodes(allNodes);

      const allWorkspaces = useAuthStore.getState().workspaces;
      const updated = allWorkspaces.map(w => {
        if (w.id === currentWorkspaceId) {
          return { ...w, dimensions };
        }
        return w;
      });
      setWorkspaces(updated);

      toast.success(t('dimensionsSettings.oneTimeBackfillCompleteMinted', { createdCount }));
    } catch (err) {
      console.error('Backfill failed:', err);
      toast.error(t('dimensionsSettings.backfillFailed', { message: String((err as Error).message || err) }));
    } finally {
      setIsMigrating(false);
    }
  };

  return (
    <div className="p-6 bg-gradient-to-r from-[var(--brass)]/20 border-[var(--brass-line)]/10 to-transparent border border-[var(--brass)]/20 rounded-[28px] flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
      <div className="space-y-1 max-w-xl">
        <div className="inline-flex items-center gap-2 px-2.5 py-0.5 bg-[var(--brass)]/10 text-[var(--brass-text)] dark:text-[var(--brass-text)] rounded-full text-xs font-bold uppercase tracking-widest">
          <Database aria-hidden="true" size={12} /> {t('dimensionsSettings.autoMigrationEngine')}
        </div>
        <h3 className="text-base font-bold text-[var(--text)]">{t('dimensionsSettings.migrateFreeTextLabelsValues')}</h3>
        <p className="text-xs text-[var(--muted)] font-medium">
          {t('dimensionsSettings.scansAllExistingTransactionLines')}
        </p>
      </div>

      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0">
        <AsyncButton
          type="button"
          loading={isMigrating}
          loadingText={t('dimensionsSettings.migrating')}
          onClick={handleRunBackfillOnly}
          className="px-4 py-3 bg-[var(--surface)] border border-[var(--brass)]/40 hover:bg-[var(--brass)]/10 text-[var(--brass-text)] dark:text-[var(--brass-text)] font-bold text-xs rounded-xl shadow-sm transition-all flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <Database aria-hidden="true" size={14} />
          {t('dimensionsSettings.oneTimeValueBackfill')}
        </AsyncButton>

        <AsyncButton
          type="button"
          loading={isMigrating}
          loadingText={t('dimensionsSettings.migrating')}
          onClick={handleRunMigration}
          className="px-6 py-3 bg-[var(--brass)] hover:bg-[var(--brass)] text-[var(--on-brass)] font-bold text-xs rounded-xl shadow-md transition-all flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <RefreshCw aria-hidden="true" size={14} className={isMigrating ? "animate-spin" : ""} />
          {t('dimensionsSettings.runFullMigrationSweep')}
        </AsyncButton>
      </div>
    </div>
  );
}
