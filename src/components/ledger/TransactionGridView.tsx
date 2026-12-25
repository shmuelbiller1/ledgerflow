

import { ActiveFilterChips } from './ActiveFilterChips';
import InlineEntryRow from '../transactions/InlineEntryRow';
import { Plus, Loader2, ShieldCheck, AlertCircle } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { toast } from 'sonner';

import { cn, formatCurrency } from '../../lib/utils';

import SelectionBar from '../transactions/SelectionBar';

import SplitEditor from '../transactions/SplitEditor';
import TransactionEditModal from '../transactions/TransactionEditModal';
import { TransactionRecordLoadDialog } from './TransactionRecordLoadDialog';
import { useUIStore } from '../../stores/useUIStore';

import { TransactionGridToolbar } from './TransactionGridToolbar';
import { TransactionGridBody } from './TransactionGridBody';
import { SearchedDates } from './SearchedDates';
import type { TransactionGridModel } from './TransactionGrid';
import { copyWithFeedback } from '../../lib/clipboard';
import { inBackground } from '../../lib/inBackground';
import { useEffect, useRef, useState } from 'react';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { baseAbsoluteTotal } from '../../lib/txFilters';

/**
 * Desktop: the card takes the window height from where it starts, so only the table rows scroll and the
 * toolbar and column headers stay in view (owner, 9 Nov). Phones keep the normal page scroll.
 */
function useFillWindowHeight() {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    const measure = () => {
      const node = ref.current;
      if (!node || typeof window === 'undefined' || window.innerWidth < 1024) { setHeight(null); return; }
      const top = node.getBoundingClientRect().top + window.scrollY;
      setHeight(Math.max(420, window.innerHeight - top - 8));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  return { ref, style: height ? { height } : undefined };
}
export function TransactionGridView(model: TransactionGridModel) {
 const words = useArea(ledgerWords);
  const bookCurrency = useBookCurrency();
 const { filterCriteria, onFilterApplied, txActions, onUpdate, isCompactMode, editingDetailsTx, setEditingDetailsTx, isReverseModeModal, setIsReverseModeModal, lockDate, selectedIds, setSelectedIds, parsingQueue, setParsingQueue, splittingTxId, setSplittingTxId, accounts, projects, dragActive, splittingTransaction, selectedTransactions, handleBulkUpdate, bulkBusy, handleDrag, handleDrop } = model;
 const clearFocusRecord = useUIStore(s => s.clearFocusRecord);
 const { ref: fillRef, style: fillStyle } = useFillWindowHeight();
 const visibleDetail = model.focusedTxId ? model.focusedTransaction : editingDetailsTx;
 return (
    <div
      ref={fillRef}
      style={model.viewMode === 'grid' ? fillStyle : undefined}
      onDragEnter={handleDrag}
      onDragLeave={handleDrag}
      onDragOver={handleDrag}
      onDrop={handleDrop}
      className={cn(
        "ledger-card flex flex-col min-h-full transition-all bg-[var(--surface)] border border-[var(--line)] shadow-sm relative",
        isCompactMode && "rounded-none border-none",
        dragActive && "ring-4 ring-[var(--focus)] ring-inset"
      )}
    >
      {dragActive && (
        <div className="absolute inset-0 z-[100] bg-[var(--brass)]/10 backdrop-blur-sm flex items-center justify-center pointer-events-none">
          <div className="p-4 md:p-8 bg-[var(--surface)] rounded-xl shadow-2xl border-2 border-[var(--brass)] flex flex-col items-center gap-4 animate-in fade-in zoom-in slide-in-from-bottom-4">
             <div className="w-16 h-16 rounded-full bg-[var(--brass)]/10 flex items-center justify-center text-[var(--brass-text)]">
                <Plus aria-hidden="true" size={32} />
             </div>
             <div className="text-center">
                <p className="text-xl font-bold text-[var(--text)] uppercase tracking-tight">{words('transactionGridView.dropReceiptsHere')}</p>
                <p className="text-sm text-[var(--muted)]">{words('transactionGridView.aiWillAutoCategorizeBalance')}</p>
             </div>
          </div>
        </div>
      )}

      {/* Parsing Queue Overlay */}
      <AnimatePresence>
        {parsingQueue.length > 0 && (
          <div className="absolute top-4 right-4 z-[80] flex flex-col gap-2 w-72 pointer-events-none">
            {parsingQueue.map(item => (
              <motion.div
                key={item.id}
                initial={{ x: 300, opacity: 0 }}
                animate={{ x: 0, opacity: 1 }}
                exit={{ x: 300, opacity: 0 }}
                className="p-3 bg-[var(--surface)] rounded-xl shadow-2xl border border-white/10 flex items-center gap-3 pointer-events-auto"
              >
                <div className="w-8 h-8 rounded-lg bg-[var(--surface)]/5 flex items-center justify-center">
                  {item.status === 'done' ? (
                    <ShieldCheck aria-hidden="true" size={16} className="text-[var(--pos)]" />
                  ) : item.status === 'error' ? (
                    <AlertCircle aria-hidden="true" size={16} className="text-[var(--neg)]" />
                  ) : (
                    <Loader2 aria-hidden="true" size={16} className="text-[var(--brass-text)] animate-spin" />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest leading-none mb-1">{words('transactionGridView.aiProcessor')}</p>
                  <p className="text-xs font-medium text-[var(--text)] truncate">{item.name}</p>
                </div>
                {item.status === 'error' && (
                  <button
                    aria-label={words('transactionGridView.dismissImportError', { name: item.name })}
                    onClick={() => setParsingQueue(parsingQueue.filter(i => i.id !== item.id))}
                    className="p-1 hover:bg-[var(--surface)]/10 rounded"
                  >
                    <Plus aria-hidden="true" size={10} className="text-[var(--text)] rotate-45" />
                  </button>
                )}
              </motion.div>
            ))}
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {splittingTransaction && (
          <SplitEditor
            transaction={splittingTransaction}
            accounts={accounts}
            projects={projects}
            onSave={(lines) => {
              if (splittingTxId) {
                // the editor closes at once, as before; only the confirmation waits for the save (a handled failure
                // resolves false and has shown its own error), so no pending editor can be edited, re-sent or replaced
                const save = onUpdate?.(splittingTxId, { lines });
                setSplittingTxId(null);
                inBackground(Promise.resolve(save).then(result => {
                  if (result !== false) toast.success(words('transactionGridView.transactionSplitApplied'));
                }));
              }
            }}
            onClose={() => setSplittingTxId(null)}
          />
        )}
      </AnimatePresence>

      <TransactionGridToolbar model={model} />

      <ActiveFilterChips filters={filterCriteria} search={model.searchTerm} onFilters={onFilterApplied} onSearch={model.setSearchTerm} />
      <SearchedDates searching={Boolean(model.searchTerm.trim())} criteria={filterCriteria} onChange={onFilterApplied} />
      {/* add an entry right here: description, amount, Enter (I-22, I-23) */}
      <InlineEntryRow />

      {/* the table scrolls sideways inside its box when the window is narrower than its columns */}
      <TransactionGridBody model={model} />

      <AnimatePresence>
        {selectedIds.size > 0 && (
          <SelectionBar
            selectedCount={selectedIds.size}
            totalAmount={selectedTransactions.reduce((sum, t) => sum + baseAbsoluteTotal(t, bookCurrency), 0)}
            avgAmount={selectedIds.size > 0 ? selectedTransactions.reduce((sum, t) => sum + baseAbsoluteTotal(t, bookCurrency), 0) / selectedIds.size : 0}
            onCopy={() => {
              if (selectedIds.size > 0) {
                const copyText = selectedTransactions.map(t => `${t.date} | ${t.description} | ${formatCurrency(baseAbsoluteTotal(t, bookCurrency), bookCurrency)}`).join('\n');
                void copyWithFeedback(copyText, words('transactionGridView.copiedPayloadStringsLinesClipboard', { count: selectedIds.size }));
              }
            }}
            onClear={() => setSelectedIds(new Set())}
            onBulkUpdate={handleBulkUpdate}
            busy={bulkBusy}
            accounts={accounts}
            formatCurrency={formatCurrency}
          />
        )}
      </AnimatePresence>

      {model.focusedTxId && model.focusedTxMissing && (
        <TransactionRecordLoadDialog key={model.focusedTxId} id={model.focusedTxId}
          health={model.transactionHealth} capped={model.transactionListCapped} current={model.focusCurrent} direct={model.directFocus}
          onClose={() => { setEditingDetailsTx(null); setIsReverseModeModal(false); clearFocusRecord(); }} />
      )}
      {visibleDetail && (
        <TransactionEditModal
          key={visibleDetail.id}
          isOpen={!!visibleDetail}
          transaction={visibleDetail}
          accounts={accounts}
          lockDate={lockDate}
          isReverseAndCorrectMode={isReverseModeModal}
          onClose={() => {
            setEditingDetailsTx(null); setIsReverseModeModal(false);
            if (model.focusedTxId === visibleDetail.id) clearFocusRecord();
          }}
          refreshError={Boolean(model.focusedTxId && model.directFocus.status === 'error')}
          onRetryRefresh={model.directFocus.retry}
          onUpdate={(id, updates, original) => onUpdate ? onUpdate(id, updates, original) : false}
          onReverseAndCorrect={txActions.handleReverseTransaction}
        />
      )}
    </div>
  );
}
