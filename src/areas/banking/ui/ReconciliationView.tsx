

import { ClearSearchButton } from '../../../components/ui/ClearSearchButton';
import { useState, useMemo } from 'react';
import { needYouFirst, reconciliationSummary } from '../domain/reconciliationSummary';
import { CreateFromBankLine } from './CreateFromBankLine';
import BankLineDetails from './BankLineDetails';
import { ArrowLeftRight, Sparkles, Search, AlertCircle, ArrowRight, ShieldCheck, Zap, RefreshCw, Link as LinkIcon, X, Check, Loader2, Lock, History, Info, Layers, Maximize2 } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn, formatCurrency, resolveAccountName, formatDate } from '../../../lib/utils';
import { bankLineAgeGroup, bankLineAgeLabels, oldestBankLinesFirst } from '../domain/bankLineAge';
import { civilMonthDay, getLocalDateISO } from '../../../lib/calendarDate';
import { cashLegForBankLine } from '../domain/reconciliationSuggestions';
import { baseAbsoluteTotal, lineAmount } from '../../../lib/txFilters';


import AsyncButton from '../../../components/ui/AsyncButton';
import BankLineActionDialog from './BankLineActionDialog';
import BankLineName from '../../../components/ui/BankLineName';
import InlineEdit from '../../../components/ui/InlineEdit';
import { runCommand } from '../../../lib/runCommand';
import { guestSession, writeGuestBatch } from '../../../lib/db/guestDatabase';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { hasRoleAtLeast, useCurrentRole } from '../../../hooks/useCurrentRole';
import { useDialog } from '../../../hooks/useDialog';
import { useUIStore } from '../../../stores/useUIStore';

import type { MatchingLedgerItem } from '../domain/matchingEntries';
import type { useReconciliationModel } from './useReconciliationModel';
import { percentWidthStyle } from '../../../lib/percentBar';
import { reconcileWords } from '../../../locales/areas/reconcile';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';
import { useBookCurrency } from '../../../hooks/useBookCurrency';

export function ReconciliationView(model: ReturnType<typeof useReconciliationModel>) {
 const words = useArea(reconcileWords);
 const { accounts, onMatch, onIgnore, onAddFromBank, selectedBankId, setSelectedBankId, selectedLedgerId, setSelectedLedgerId, showAutoConfirm, setShowAutoConfirm, isProcessing, isAutoReconciling, viewMode, setViewMode, searchQuery, setSearchQuery, bankLineAction, setBankLineAction, selectedAccountId, setSelectedAccountId, selectedBatchIds, setSelectedBatchIds, safeTransactions, cashAccounts, cashAccountIds, unmatchedBankLines, matchedBankLines, reconciledPercent, unclearedLedgerTransactions, filteredLedgerItems, optimizedMatches, executeSelectedBatchMatches, handleAutoReconcile, handleUndoAlignment, selectedBankLine, selectedLedgerTx, checkSimilarity, filteredBankFeed, isMatchingLedger, clearingPair, clearPairOnce } = model;
 // Dialog contract (src/components/AGENTS.md): named title, initial focus, trapped Tab,
 // Escape to close, focus restored to the trigger.
 const batchDialog = useDialog<HTMLDivElement>(() => setShowAutoConfirm(false), showAutoConfirm);
 const [clearTarget, setClearTarget] = useState<MatchingLedgerItem | null>(null);
 const clearDialog = useDialog<HTMLDivElement>(() => { if (!clearingPair) setClearTarget(null); }, Boolean(clearTarget));
 const [bankOrder, setBankOrder] = useState<'needs-you' | 'age'>('needs-you');
 const today = getLocalDateISO();
 const workspaceId = useAuthStore(s => s.currentWorkspaceId);
 const homeCurrency = useBookCurrency();
 // bank-line updates, matching, splits, ignores and undo are for ledger writers; a viewer reads only
 const canWrite = hasRoleAtLeast(useCurrentRole(), 'bookkeeper');
 // I-22: the server's bank-line update (reconciliations.bankline) accepts a note; the screen shows it at once
 const saveBankLineNote = async (id: string, notes: string) => {
   // the sample company has no server: its note is written to the session's own copy of the books
   const sampleSession = guestSession();
   if (sampleSession) writeGuestBatch([{ op: 'update', table: 'bankLines', id, data: { notes } }], sampleSession);
   else await runCommand({ path: `/api/v1/transactions/bank-lines/${encodeURIComponent(id)}`, method: 'PATCH', body: { workspaceId, notes } });
   const { bankLines, setBankLines } = useLedgerStore.getState();
   setBankLines(bankLines.map(line => (line.id === id ? { ...line, notes } : line)));
 };
 const [bankLimit, setBankLimit] = useState(100);
 const [ledgerLimit, setLedgerLimit] = useState(100);
 // EU-C5: start from what is done; the lines that need the person come first
 const summary = useMemo(() => reconciliationSummary(matchedBankLines.length, unmatchedBankLines.map(b => b.id), optimizedMatches), [matchedBankLines.length, unmatchedBankLines, optimizedMatches]);
 const orderedBankFeed = useMemo(() => (viewMode !== 'pending' ? filteredBankFeed : bankOrder === 'age' ? oldestBankLinesFirst(filteredBankFeed) : needYouFirst(filteredBankFeed, optimizedMatches)), [filteredBankFeed, optimizedMatches, viewMode, bankOrder]);
 const visibleBankFeed = useMemo(() => {
   if (orderedBankFeed.length <= bankLimit) return orderedBankFeed;
   const sliced = orderedBankFeed.slice(0, bankLimit);
   if (selectedBankId && !sliced.some(b => b.id === selectedBankId)) {
     const selected = orderedBankFeed.find(b => b.id === selectedBankId);
     if (selected) {
       // Keep the selected row reachable without breaking chronological group order.
       if (bankOrder === 'age') return oldestBankLinesFirst([...sliced, selected]);
       sliced.push(selected);
     }
   }
   return sliced;
 }, [orderedBankFeed, bankLimit, selectedBankId, bankOrder]);
 const visibleLedgerItems = useMemo(() => {
   if (filteredLedgerItems.length <= ledgerLimit) return filteredLedgerItems;
   const sliced = filteredLedgerItems.slice(0, ledgerLimit);
   const possibleMatchId = selectedBankId ? optimizedMatches.get(selectedBankId) : undefined;
   for (const id of [selectedLedgerId, possibleMatchId]) {
     if (id && !sliced.some(l => l.id === id)) {
       const found = filteredLedgerItems.find(l => l.id === id);
       if (found) sliced.push(found);
     }
   }
   return sliced;
 }, [filteredLedgerItems, ledgerLimit, selectedLedgerId, selectedBankId, optimizedMatches]);
 return (
    <div className="flex flex-col h-full bg-[var(--surface)] overflow-hidden min-h-0 flex-1 rounded-2xl border border-[var(--line)] shadow-sm">

      {/* Workspace Header Dashboard */}
      <div className="bg-[var(--surface)] p-6 md:p-8 border-b border-[var(--line)] flex flex-col md:flex-row items-stretch md:items-center justify-between gap-6 relative overflow-hidden">

        <div className="relative z-10 flex items-center gap-4 min-w-0">
          <div className="w-12 h-12 bg-[var(--brass-soft)] border border-[var(--brass-line)] rounded-xl flex items-center justify-center text-[var(--brass-text)] shrink-0">
             <ArrowLeftRight aria-hidden="true" size={22} />
          </div>
          <div>
            <h1 className="text-xl md:text-2xl font-bold text-[var(--text)] tracking-tight leading-tight">{words('reconciliationView.smartMatchingBankReconciliation')}</h1>
            <p className="text-sm text-[var(--muted)] mt-1 flex items-center gap-2">
              <span className="inline-block w-2 h-2 rounded-full bg-[var(--pos)]" />
              <span data-testid="reconciliation-summary">{words('reconciliationView.bankLinesMatched', { text: summary.text, reconciledPercent })}</span>
            </p>
          </div>
        </div>

        {/* Dynamic Controls Shell */}
        <div className="relative z-10 flex flex-wrap lg:flex-nowrap items-center gap-3 shrink-0">

           {/* Segment Selector View */}
           <div className="flex bg-[var(--ink)] p-1 border border-[var(--line)] rounded-xl">
             <button
               aria-pressed={viewMode === 'pending'}
               onClick={() => { setViewMode('pending'); setSelectedBankId(null); setSelectedLedgerId(null); }}
               className={cn(
                 "option-state btn-quiet min-h-0 border-0 flex items-center gap-1.5 px-4 py-2 text-xs font-semibold transition-all",
                 viewMode === 'pending'
                   ? "bg-[var(--surface)]! text-[var(--text)] shadow-sm! hover:bg-[var(--elevated)]!"
                   : "text-[var(--muted)] hover:text-[var(--text)]"
               )}
             >
               <Layers aria-hidden="true" size={11} />
               {words('reconciliationView.review', { count: unmatchedBankLines.length })}
             </button>
             <button
               aria-pressed={viewMode === 'history'}
               onClick={() => { setViewMode('history'); setSelectedBankId(null); setSelectedLedgerId(null); }}
               className={cn(
                 "option-state btn-quiet min-h-0 border-0 flex items-center gap-1.5 px-4 py-2 text-xs font-semibold transition-all",
                 viewMode === 'history'
                   ? "bg-[var(--surface)]! text-[var(--text)] shadow-sm! hover:bg-[var(--elevated)]!"
                   : "text-[var(--muted)] hover:text-[var(--text)]"
               )}
             >
               <History aria-hidden="true" size={11} />
               {words('reconciliationView.matched', { count: matchedBankLines.length })}
             </button>
           </div>

           {canWrite && viewMode === 'pending' && Array.from(optimizedMatches.values()).length > 0 && (
             <button
                onClick={() => setShowAutoConfirm(true)}
                className="btn-tonal"
             >
                <Zap aria-hidden="true" size={14} className="fill-[var(--brass)]" />
                {words('reconciliationView.reviewSuggestedMatches', { count: Array.from(optimizedMatches.values()).length })}
             </button>
           )}

           {canWrite && viewMode === 'pending' && (
             <button
               onClick={handleAutoReconcile}
               disabled={isAutoReconciling}
               className="btn-primary min-h-0 h-10 border-0 gap-2 px-5 rounded-xl text-xs font-semibold text-[var(--ink)] shadow-md"
              aria-label={words('reconciliationView.autoMatchAll')}>
               {isAutoReconciling ? <Loader2 aria-hidden="true" size={14} className="animate-spin" /> : <Sparkles aria-hidden="true" size={14} />}
               {words('reconciliationView.autoMatchAll')}
             </button>
           )}

           <button aria-label={words('reconciliationView.reloadReconciliation')} onClick={() => window.location.reload()} className="btn-tonal btn-icon min-h-0 min-w-0 w-11 h-11 rounded-xl text-[var(--muted)] hover:border-[var(--line-strong)] hover:text-[var(--text)]">
             <RefreshCw aria-hidden="true" size={18} className={cn(isProcessing && "animate-spin text-[var(--pos)]")} />
           </button>
        </div>
      </div>

      {/* Verification Filter & Info Stripe */}
      <div className="bg-[var(--ink)] border-b border-[var(--line)] px-6 py-3 flex flex-col md:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-3 text-xs text-[var(--muted)] font-medium">
          <Info aria-hidden="true" size={14} className="text-[var(--brass-text)] shrink-0" />
          <span>
            {viewMode === 'pending' ? words('reconciliationView.pickBankStatementLineThen') : words('reconciliationView.reviewCompletedMatchesClickRow')}
          </span>
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 w-full md:w-auto shrink-0">
          {cashAccounts.length > 0 && (
            <select aria-label={words('reconciliationView.reconciliationAccount')}
              value={selectedAccountId}
              onChange={e => setSelectedAccountId(e.target.value)}
              className="input-field h-9 w-full sm:w-auto px-3 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-xs font-semibold text-[var(--text)] outline-none focus:border-[var(--focus)] transition-all cursor-pointer"
            >
              <option value="all">{words('reconciliationView.allCashAccounts', { count: cashAccounts.length })}</option>
              {cashAccounts.map(acc => (
                <option key={acc.id} value={acc.id}>
                  {acc.code ? `${acc.code} - ${acc.name}` : acc.name}
                </option>
              ))}
            </select>
          )}
          <div className="relative w-full md:w-72">
            <Search aria-hidden="true" className="absolute start-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" size={14} />
            <input aria-label={words('reconciliationView.searchReconciliationAmountsDescriptions')}
              type="text"
              placeholder={words('reconciliationView.searchAmountDescription')}
              className="input-field w-full h-9 ps-9 pe-4 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-xs font-semibold text-[var(--text)] outline-none focus:border-[var(--focus)] transition-all"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />
          </div>
        </div>
      </div>

      {/* MAIN LAYOUT */}
      {viewMode === 'pending' ? (
        /* PENDING ALIGNMENT COLUMN MATRIX */
        <div className="flex-1 grid grid-cols-1 xl:grid-cols-2 overflow-hidden gap-6 p-6 md:p-8 relative">

          {/* Connector Graphic in Gap spacing */}
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-20 pointer-events-none hidden xl:flex">
             <div className="w-14 h-14 bg-[var(--surface)] rounded-full border-4 border-white shadow-xl flex items-center justify-center text-[var(--pos)] ring-2 ring-[var(--line)]">
                <LinkIcon aria-hidden="true" size={20} className={cn(selectedBankId && selectedLedgerId && "animate-pulse text-[var(--brass-text)]")} />
             </div>
          </div>

          {/* Left Column: Input Stream Feed */}
          <div className="bg-[var(--surface)] rounded-xl border border-[var(--line)] overflow-hidden flex flex-col shadow-sm">
             <div className="px-5 py-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--ink)]/50">
                <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{words('reconciliationView.bankStatementLines')}</span>
                <span className="text-xs font-mono font-bold bg-[var(--brass-soft)] text-[var(--brass-text)] px-2 py-0.5 rounded border border-[var(--brass-line)]">{words('reconciliationView.review2', { count: filteredBankFeed.length })}</span>
             </div>
             <div role="region" aria-label={words('reconciliationView.bankStatementLines')} tabIndex={0} className="flex-1 overflow-y-auto p-4 custom-scrollbar space-y-3">{/* NOSONAR: S6845 — focusable scrollable bank-line list */}
                <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
                  {words('reconciliationView.reviewOrder')}
                  <select aria-label={words('reconciliationView.bankLineReviewOrder')} value={bankOrder}
                    onChange={e => { setBankOrder(e.target.value as 'needs-you' | 'age'); setBankLimit(100); }}
                    className="input-field min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-[var(--text)]">
                    <option value="needs-you">{words('reconciliationView.needsYouFirst')}</option>
                    <option value="age">{words('reconciliationView.ageOldestFirst')}</option>
                  </select>
                </label>
                {bankOrder === 'age' && <p className="text-xs text-[var(--muted)]">{words('reconciliationView.ageBasedWhenLineArrived')}</p>}
                {visibleBankFeed.map((btx, index) => {
                  const matchedLedgerId = optimizedMatches.get(btx.id);
                  const isSelected = selectedBankId === btx.id;

                  return (
                    <div key={btx.id} data-bank-line-id={btx.id}>
                    {bankOrder === 'age' && (index === 0 || bankLineAgeGroup(visibleBankFeed[index - 1], today) !== bankLineAgeGroup(btx, today)) && (
                      <h3 className="mb-2 text-sm font-semibold text-[var(--text)]">{bankLineAgeLabels[bankLineAgeGroup(btx, today)]}</h3>
                    )}
                    <motion.div role="presentation"
                      layout
                      onClick={() => setSelectedBankId(btx.id)}
                      className={cn(
                        "p-4 rounded-xl transition-all cursor-pointer border flex items-center justify-between group relative overflow-hidden",
                        isSelected
                          ? "bg-[var(--brass-soft)] text-[var(--text)] border-[var(--brass-line)] shadow-md"
                          : "bg-[var(--surface)] border-[var(--line)] hover:bg-[var(--ink)]/50 hover:border-[var(--line)]"
                      )}
                    >
                      {/* Interactive Match indicator side mark */}
                      {matchedLedgerId && (
                        <div className="absolute top-0 start-0 w-1.5 h-full bg-[var(--pos)]" />
                      )}

                      <div className="flex flex-col gap-1 overflow-hidden min-w-0">
                      <button type="button" aria-pressed={isSelected} className="option-state min-h-11 text-start flex flex-col gap-1 overflow-hidden ps-1 focus-ring-inset">
                        <span className={cn("text-xs font-bold uppercase tracking-wider font-mono", isSelected ? "text-[var(--text)]" : "text-[var(--muted)]")}>
                          {formatDate(btx.date)}
                        </span>
                        <BankLineName text={btx.description} className="text-sm font-bold tracking-tight max-w-[220px] md:max-w-xs" secondaryClassName={isSelected ? "!text-[var(--text)]" : undefined} />
                        {matchedLedgerId && !isSelected && (
                          <div className="flex items-center gap-1.5 mt-2 text-xs font-bold uppercase tracking-wider text-[var(--pos)] bg-[var(--pos)]/10 px-2 py-1 rounded border border-[var(--pos)]/20 w-fit">
                            <Zap aria-hidden="true" size={9} fill="currentColor" />
                            {words('reconciliationView.matchFound')}
                          </div>
                        )}
                      </button>
                      {/* I-22: a note on the bank line, typed in place (the bank's own text stays as the bank sent it) */}
                      <InlineEdit
                        value={btx.notes || ''}
                        placeholder={words('reconciliationView.addNote')}
                        label={words('reconciliationView.noteBankLine', { description: btx.description })}
                        canEdit={canWrite}
                        validate={v => (String(v).length > 1000 ? words('reconciliationView.noteCanBeMost1000') : null)}
                        onSave={v => saveBankLineNote(btx.id, String(v))}
                        className="ps-1 text-xs text-[var(--muted)]"
                      />
                      </div>
                      <div className="flex flex-col items-end shrink-0 ms-4">
                         <span className="text-md font-mono font-bold tabular-nums tracking-tight">
                          <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(btx.amountCents, btx.currency)}</bdi>
                        </span>
                        {canWrite && <div className="flex gap-1 mt-2 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity">
                           <button type="button" onClick={(e) => { e.stopPropagation(); setBankLineAction({ mode: 'pay', line: btx }); }} className="btn-tonal px-2 text-xs font-bold uppercase tracking-wider" title={btx.amountCents > 0 ? words('reconciliationView.depositPaysInvoices') : words('reconciliationView.paymentPaysBills')}>
                             {btx.amountCents > 0 ? words('reconciliationView.invoices') : words('reconciliationView.bills')}
                           </button>
                           <button type="button" onClick={(e) => { e.stopPropagation(); setBankLineAction({ mode: 'categorize', line: btx }); }} className="btn-tonal px-2 text-xs font-bold uppercase tracking-wider" title={words('reconciliationView.categorizeOneAccount')}>
                             {words('reconciliationView.categorize')}
                           </button>
                           <button type="button" onClick={(e) => { e.stopPropagation(); setBankLineAction({ mode: 'split', line: btx }); }} className="btn-tonal px-2 text-xs font-bold uppercase tracking-wider" title={words('reconciliationView.splitOverSeveralAccounts')}>
                             {words('bankLineActionDialog.split')}
                           </button>
                           <button
                             onClick={(e) => { e.stopPropagation(); onIgnore(btx.id); }}
                             className="btn-quiet px-2 text-xs font-bold uppercase tracking-wider hover:text-[var(--neg)]"
                             title={words('reconciliationView.ignoreStatementItem')}
                           >
                             {words('reconciliationView.omit')}
                           </button>
                        </div>}
                      </div>
                    </motion.div>
                    {isSelected && <BankLineDetails line={btx} transactions={safeTransactions} />}
                    </div>
                  );
                })}
                {filteredBankFeed.length > visibleBankFeed.length && (
                  <button
                    type="button"
                    onClick={() => setBankLimit(n => n + 200)}
                    className="btn-tonal w-full"
                  >
                    {words('reconciliationView.showMoreBankLines', { count: visibleBankFeed.length, count2: filteredBankFeed.length })}
                  </button>
                )}
                {filteredBankFeed.length === 0 && (
                  <div className="h-full py-20 flex flex-col items-center justify-center p-10 text-center">
                     <ShieldCheck aria-hidden="true" size={40} className="text-[var(--pos)] mb-3" />
                     <h2 className="font-bold text-sm text-[var(--text)]">{words('reconciliationView.nothingReview')}</h2>
                     <p className="text-xs text-[var(--muted)] dark:text-[var(--muted)] mt-1">{searchQuery ? words('reconciliationView.noBankLinesMatchSearch') : words('reconciliationView.importStatementFromBankConnections')}</p>
                     {searchQuery ? <ClearSearchButton onClear={() => setSearchQuery('')} /> : <button type="button" onClick={() => useUIStore.getState().setActiveTab('banking')} className="btn-tonal mt-4 rounded-xl px-4 py-2 text-xs font-bold">{words('reconciliationView.openBankConnections')}</button>}
                  </div>
                )}
             </div>
          </div>

          {/* Right Column: Internal Registry Validation */}
          <div className="bg-[var(--surface)] rounded-xl border border-[var(--line)] overflow-hidden flex flex-col shadow-sm">
             <div className="px-5 py-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--ink)]/50">
                <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{words('reconciliationView.ledgerEntries')}</span>
                <span className="text-xs font-mono font-bold bg-[var(--brass-soft)] text-[var(--brass-text)] px-2 py-0.5 rounded border border-[var(--brass-line)]">{words('reconciliationView.unclearedItems', { count: filteredLedgerItems.length })}</span>
             </div>
             <div role="region" aria-label={words('reconciliationView.ledgerEntries')} tabIndex={0} className="flex-1 overflow-y-auto p-4 custom-scrollbar space-y-3">{/* NOSONAR: S6845 — focusable scrollable ledger-entry list */}
                {visibleLedgerItems.map(item => {
                  const ltx = item.entry;
                  const isSelected = selectedLedgerId === ltx.id;
                  const isPossibleMatch = selectedBankId && optimizedMatches.get(selectedBankId) === ltx.id;

                  return (
                    <motion.div key={ltx.id} layout
                      data-ledger-item-id={ltx.id}
                      className={cn(
                        "option-state btn-tonal w-full gap-0 whitespace-normal p-5 text-start text-base font-normal flex rounded-xl group relative overflow-hidden",
                        isSelected
                          ? "shadow-lg"
                          : isPossibleMatch
                            ? "bg-[var(--pos)]/10 border-[var(--pos)]/30 ring-2 ring-[var(--pos)]/30/10 hover:bg-[var(--pos)]/10 dark:bg-[var(--panel)] dark:border-[var(--pos)]/30 dark:hover:bg-[var(--panel)]"
                            : "bg-[var(--ink)] border-[var(--line)] hover:border-[var(--line)] hover:bg-[var(--surface)]/50"
                      )}
                    >
                      {isPossibleMatch && (
                        <div className="absolute top-0 start-0 w-1.5 h-full bg-[var(--brass)]" />
                      )}

                      <button type="button" aria-pressed={isSelected} onClick={() => setSelectedLedgerId(ltx.id)}
                        className="flex flex-1 min-w-0 items-center justify-between gap-0 text-start whitespace-normal text-base font-normal">
                        <div className="text-start flex flex-col gap-1 overflow-hidden ps-1">
                          <div className="flex items-center gap-2">
                            <span className={cn("text-xs font-semibold uppercase tracking-wider font-mono", isSelected ? "text-[var(--text)]" : "text-[var(--muted)]")}>
                              {civilMonthDay(ltx.date)} • {resolveAccountName(accounts, ltx.lines?.[0]?.accountId, ltx.lines?.[0]?.accountName)}
                            </span>
                            {isPossibleMatch && !isSelected && <Zap aria-hidden="true" size={10} className="text-[var(--pos)] animate-pulse" />}
                          </div>
                          <span className="text-sm font-extrabold tracking-tight break-words min-w-0 text-[var(--text)]">
                            {ltx.description}
                          </span>
                          {item.paired && (
                            <span className="text-xs font-semibold text-[var(--muted)]">
                              {words('reconciliationView.reversalPairNote')}
                            </span>
                          )}
                        </div>
                        <span className="text-md font-mono font-black tabular-nums tracking-tighter shrink-0 ms-4 text-[var(--text)]">
                          <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(baseAbsoluteTotal(ltx, homeCurrency), homeCurrency)}</bdi>
                        </span>
                      </button>
                      {canWrite && item.paired && (
                        <button type="button" onClick={(e) => { e.stopPropagation(); setClearTarget(item); }}
                          className="btn-quiet ms-2 shrink-0 px-2 text-xs font-bold uppercase tracking-wider"
                          title={words('reconciliationView.clearPairOnceTitle')}>
                          {words('reconciliationView.clearPairOnce')}
                        </button>
                      )}
                    </motion.div>
                  );
                })}
                {filteredLedgerItems.length > visibleLedgerItems.length && (
                  <button
                    type="button"
                    onClick={() => setLedgerLimit(n => n + 200)}
                    className="btn-tonal w-full"
                  >
                    {words('reconciliationView.showMoreLedgerEntries', { count: visibleLedgerItems.length, count2: filteredLedgerItems.length })}
                  </button>
                )}
                {filteredLedgerItems.length === 0 && (
                  <div className="h-full py-20 flex flex-col items-center justify-center p-10 text-center">
                     <ShieldCheck aria-hidden="true" size={40} className="text-[var(--brass-text)] mb-3" />
                     <h2 className="font-extrabold text-sm text-[var(--text)]">{words('reconciliationView.noLedgerEntriesMatch')}</h2>
                     <p className="text-xs text-[var(--muted)] dark:text-[var(--muted)] mt-1">{searchQuery ? words('reconciliationView.clearSearchSeeUnclearedEntries') : words('reconciliationView.allPostedEntriesClearedAdd')}</p>
                  </div>
                )}
             </div>
          </div>
        </div>
      ) : (
        /* HISTORY CLEAR VERIFICATION VIEW */
        <div className="flex-1 p-6 md:p-8">
          <div className="bg-[var(--surface)] rounded-xl border border-[var(--line)] shadow-xs overflow-hidden flex flex-col h-full flex-1 min-h-0">
            <div className="px-5 py-4 border-b border-[var(--line)] bg-[var(--ink)]/50 flex items-center justify-between">
              <div>
                <span className="text-xs font-black text-[var(--text)] uppercase tracking-wider">{words('reconciliationView.matchedHistory')}</span>
                <p className="text-xs text-[var(--muted)] mt-0.5">{words('reconciliationView.bankLinesMatchedLedgerEntries')}</p>
              </div>
              <div className="flex items-center gap-2 text-xs font-bold text-[var(--pos)] bg-[var(--pos)]/10 border border-[var(--pos)]/30 dark:border-[var(--pos)]/30 rounded-xl px-3 py-1">
                 <Lock aria-hidden="true" size={12} />
                 <span>{words('reconciliationView.clearedItemsLocked')}</span>
              </div>
            </div>

            <div role="region" aria-label={words('reconciliationView.matchedHistory')} tabIndex={0} className="flex-1 overflow-y-auto p-4 custom-scrollbar">{/* NOSONAR: S6845 — focusable scrollable matched history */}
               {filteredBankFeed.length === 0 ? (
                 <div className="py-24 text-center text-[var(--muted)] flex flex-col items-center justify-center space-y-3">
                   <History aria-hidden="true" size={36} className="text-[var(--faint)]" />
                   <h3 className="font-extrabold text-sm">{words('reconciliationView.noMatchedItemsYet')}</h3>
                   <p className="text-xs text-[var(--muted)] max-w-xs leading-normal">
                     {words('reconciliationView.useReviewTabMatchBank')}
                   </p>
                 </div>
               ) : (
                 <div className="border border-[var(--line)] rounded-xl overflow-hidden divide-y divide-[var(--line)]">
                    {filteredBankFeed.map(line => {
                      const linkedTx = safeTransactions.find(t => t.id === line.matchedTransactionId);
                      const linkedCashCents = linkedTx
                        ? cashLegForBankLine(linkedTx, cashAccountIds, line, l => lineAmount(l as Parameters<typeof lineAmount>[0], linkedTx, homeCurrency))
                        : null;
                      const isSelected = selectedBankId === line.id;

                      return (
                        <div key={line.id} className="hover:bg-[var(--ink)] transition-all">
                          <div role="presentation"
                             onClick={() => setSelectedBankId(isSelected ? null : line.id)}
                             className="flex flex-col lg:flex-row items-start lg:items-center justify-between p-5 gap-4 cursor-pointer"
                          >
                             {/* Statement Info */}
                             <button type="button" aria-expanded={isSelected} className="btn-quiet w-full flex-col items-start gap-0 whitespace-normal text-start">
                               <div className="flex items-center gap-2 flex-wrap mb-1">
                                 <span className="text-xs font-black uppercase text-[var(--muted)] font-mono tracking-wider">{formatDate(line.date)}</span>
                                 <span className="px-2 py-0.2 bg-[var(--pos)]/10 text-[var(--pos)] border border-[var(--pos)]/30 rounded text-xs font-black uppercase tracking-wider">{words('reconciliationView.cleared')}</span>
                                 {line.bankChange && (
                                   <span role="status" className="px-2 py-0.2 bg-[var(--warn-soft)] text-[var(--warn)] border border-[var(--warn-line)] rounded text-xs font-black uppercase tracking-wider">
                                     {line.bankChange === 'removed' ? words('reconciliationView.bankWithdrewLineReview') : words('reconciliationView.bankChangedLineReview')}
                                   </span>
                                 )}
                               </div>
                               <h4 className="font-extrabold text-sm text-[var(--text)] min-w-0"><BankLineName text={line.description} /></h4>
                               <p className="text-xs text-[var(--muted)] font-mono mt-0.5 tabular-nums">{words('reconciliationView.statementAmount', { amount: formatCurrency(line.amountCents, line.currency) })}</p>
                               {line.bankChange === 'modified' && line.bankCorrection && (
                                 <p className="text-xs text-[var(--warn)] font-mono mt-0.5 tabular-nums">{words('reconciliationView.bankNowSays', { date: formatDate(line.bankCorrection.date), description: line.bankCorrection.description, amount: formatCurrency(line.bankCorrection.amountCents, line.bankCorrection.currency || line.currency) })}</p>
                               )}
                             </button>

                             {/* Connector Node */}
                             <div className="flex shrink-0 items-center gap-2 text-[var(--pos)] lg:px-4">
                               <ArrowRight aria-hidden="true" size={14} className="hidden lg:block animate-pulse rtl:rotate-180" />
                               <LinkIcon aria-hidden="true" size={12} />
                             </div>

                             {/* Internal Ledger Match Info */}
                             <div className="flex-1 min-w-0">
                               <span className="text-xs font-black uppercase text-[var(--brass-text)] dark:text-[var(--brass-text)] font-mono tracking-wider">{words('reconciliationView.matchedLedgerEntry')}</span>
                               <h4 className="font-bold text-sm text-[var(--text)] break-words">{linkedTx?.description || words('reconciliationView.linkedEntryNoLongerFound')}</h4>
                               <p className="text-xs text-[var(--muted)] font-mono mt-0.5 mt-0.5 tabular-nums">{linkedTx ? words('reconciliationView.ledgerAmount', { amount: linkedCashCents === null ? formatCurrency(baseAbsoluteTotal(linkedTx, homeCurrency), homeCurrency) : formatCurrency(linkedCashCents, homeCurrency) }) : words('reconciliationView.ledgerAmountN')}</p>
                             </div>

                             {/* Revert controls directly */}
                             {canWrite && <div className="shrink-0 flex items-center gap-3 w-full lg:w-auto justify-end border-t lg:border-t-0 pt-3 lg:pt-0">
                               <AsyncButton
                                 variant="danger"
                                 onClick={(e) => {
                                   e.stopPropagation();
                                   return handleUndoAlignment(line.id, line.matchedTransactionId);
                                 }}
                                 loadingText={words('reconciliationView.undoing')}
                                 className="text-xs font-black uppercase tracking-wider"
                               >
                                 <X aria-hidden="true" size={10} strokeWidth={2.5} /> {words('reconciliationView.undoMatch')}
                               </AsyncButton>
                             </div>}
                          </div>
                          {isSelected && <BankLineDetails line={line} transactions={safeTransactions} />}
                        </div>
                      );
                    })}
                 </div>
               )}
            </div>
          </div>
        </div>
      )}

      {bankLineAction && <BankLineActionDialog target={bankLineAction} onClose={() => setBankLineAction(null)} />}

      {/* DUAL-VERIFIER ALIGNMENT DIALOG BAR */}
      <AnimatePresence mode="wait">
        {selectedBankLine && (viewMode === 'pending' ? selectedLedgerTx : true) && (
          <motion.div
            initial={{ y: 50, opacity: 0, x: '-50%' }}
            animate={{ y: 0, opacity: 1, x: '-50%' }}
            exit={{ y: 50, opacity: 0, x: '-50%' }}
            className="fixed bottom-20 lg:bottom-10 left-1/2 w-full max-w-6xl z-[80] px-4 md:px-6"
          >
            <div role="region" aria-label={words('reconciliationView.matchConfidence')} tabIndex={0} className="bg-[var(--surface)] text-[var(--text)] p-5 md:p-6 rounded-xl border border-[var(--line)] shadow-2xl flex flex-col gap-5 relative max-h-[calc(100dvh-6rem)] overflow-y-auto overscroll-contain">{/* NOSONAR: S6845 — focusable scrollable comparison bar */}
              {/* Top row - Side-by-side nodes comparison matrix */}
              <div className="grid grid-cols-1 md:grid-cols-5 gap-6 items-center">

                {/* Node A */}
                <div className="md:col-span-2 flex flex-col bg-[var(--ink)]/50 p-4 rounded-xl border border-[var(--line)] relative overflow-hidden group">
                  <div className="absolute top-0 right-0 p-2 opacity-10"><Layers aria-hidden="true" size={36} /></div>
                  <span className="text-xs font-bold text-[var(--pos)] uppercase tracking-wider font-mono">{words('reconciliationView.bankStatement')}</span>
                  <BankLineName text={selectedBankLine.description} className="text-md font-bold mt-1 tracking-tight" />
                  <div className="flex items-center justify-between mt-3 flex-wrap gap-1">
                    <span className="text-xs font-mono text-[var(--muted)]">{formatDate(selectedBankLine.date)}</span>
                    <span className="text-sm font-bold font-mono text-[var(--text)] tabular-nums">{formatCurrency(selectedBankLine.amountCents, selectedBankLine.currency)}</span>
                  </div>
                </div>

                {/* Heuristic Probability Weight Indicator */}
                <div className="text-center flex flex-col items-center justify-center p-2">
                  <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{words('reconciliationView.matchConfidence')}</span>
                  {viewMode === 'pending' ? (
                     <>
                       <div className="text-2xl md:text-3xl font-mono font-bold tracking-tight text-[var(--pos)] animate-pulse mt-1">
                         {checkSimilarity.overall}%
                       </div>

                       {/* Likeness descriptor */}
                       <div className="text-xs font-bold uppercase tracking-wider text-[var(--muted)] mt-2">
                         {checkSimilarity.overall >= 90 ? words('reconciliationView.strongMatch') : checkSimilarity.overall >= 75 ? words('reconciliationView.goodMatch') : words('reconciliationView.checkManually')}
                       </div>

                       {/* Interactive similarity progress tube */}
                       <div className="w-full bg-[var(--ink)] h-1.5 rounded-full mt-2 overflow-hidden max-w-[120px] border border-[var(--line)]">
                         <div className="h-full bg-[var(--pos)] rounded-full transition-all" style={percentWidthStyle(checkSimilarity.overall)} />
                       </div>
                     </>
                  ) : (
                     <>
                        <div className="w-10 h-10 bg-[var(--pos)]/10 border border-[var(--pos)]/20 rounded-full flex items-center justify-center text-[var(--pos)] mt-2">
                          <Lock aria-hidden="true" size={16} />
                        </div>
                        <span className="text-xs text-[var(--pos)] font-bold uppercase mt-2">{words('reconciliationView.cleared')}</span>
                     </>
                  )}
                </div>

                {/* Node B */}
                <div className="md:col-span-2 flex flex-col bg-[var(--ink)]/50 p-4 rounded-xl border border-[var(--line)] relative overflow-hidden group">
                  <div className="absolute top-0 right-0 p-2 opacity-10"><Maximize2 aria-hidden="true" size={36} /></div>
                  <span className="text-xs font-bold text-[var(--brass-text)] uppercase tracking-wider font-mono">{words('reconciliationView.ledgerEntry')}</span>
                  <span className="text-md font-bold break-words mt-1 tracking-tight">{selectedLedgerTx?.description || words('reconciliationView.noLedgerEntrySelected')}</span>
                  <div className="flex items-center justify-between mt-3 flex-wrap gap-1">
                    <span className="text-xs font-mono text-[var(--muted)]">{formatDate(selectedLedgerTx?.date) || 'N/A'}</span>
                    <span className="text-sm font-bold font-mono text-[var(--text)] tabular-nums">
                      {selectedLedgerTx
                        ? checkSimilarity.ledgerCashCents !== null ? formatCurrency(checkSimilarity.ledgerCashCents, homeCurrency) : formatCurrency(baseAbsoluteTotal(selectedLedgerTx, homeCurrency), homeCurrency)
                        : 'N/A'}
                    </span>
                  </div>
                </div>

              </div>

              {/* Sub stripe: discrepancy calculations */}
              {viewMode === 'pending' && selectedLedgerTx && (
                <div className="bg-black/20 p-4 rounded-xl flex flex-col md:flex-row gap-4 justify-between items-center border border-white/5">

                   {/* Verification items list */}
                   <div className="flex items-center gap-6 flex-wrap">
                      {/* Date Offset Indicators */}
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-[var(--brass)]" />
                        <span className="text-xs text-[var(--muted)] font-bold uppercase tracking-tight">
                          {fillNodes(words('reconciliationView.dateDifference'), { part: <strong className={cn(checkSimilarity.dateDiff > 3 ? "text-[var(--warn)]" : "text-[var(--pos)]")}>{checkSimilarity.dateDiff} days</strong> })}
                        </span>
                      </div>

                      {/* Text likeness */}
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-[var(--brass)]" />
                        <span className="text-xs text-[var(--muted)] font-bold uppercase tracking-tight">
                          {fillNodes(words('reconciliationView.descriptionSimilarity'), { part: <strong className="text-[var(--brass-text)]">{checkSimilarity.textScore}%</strong> })}
                        </span>
                      </div>

                      {/* Financial deviation delta */}
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-[var(--brass)]" />
                        <span className="text-xs text-[var(--muted)] font-bold uppercase tracking-tight">
                          {fillNodes(words('reconciliationView.amountDifference'), { value: <strong className={cn((!checkSimilarity.hasMatchingCashLeg || checkSimilarity.amountDiff !== 0) ? "text-[var(--warn)]" : "text-[var(--pos)]", "tabular-nums")}>
                            {!checkSimilarity.hasMatchingCashLeg ? words('reconciliationView.noMatchingCashLeg') : checkSimilarity.amountDiff === 0 ? words('reconciliationView.amountsMatch') : words('reconciliationView.difference', { amount: formatCurrency(Math.abs(checkSimilarity.amountDiff), homeCurrency) })}
                          </strong> })}
                        </span>
                      </div>
                   </div>

                   {/* Alerts / Warnings inside discrepancy state */}
                   {(!checkSimilarity.hasMatchingCashLeg || checkSimilarity.amountDiff !== 0) && (
                     <div className="flex items-center gap-1.5 text-xs font-black uppercase tracking-widest text-[var(--warn)] bg-[var(--warn)]/10 px-3 py-1.5 rounded-lg border border-[var(--warn-line)]/20 leading-none">
                       <AlertCircle aria-hidden="true" size={10} />
                       <span>
                         {!checkSimilarity.hasMatchingCashLeg ? words('reconciliationView.entryHasNoMatchingCash') : words('reconciliationView.differenceMayBeBankFee')}
                       </span>
                     </div>
                   )}
                </div>
              )}

              {/* Action Buttons bar */}
              <div className="flex flex-col sm:flex-row items-center justify-between border-t border-white/10 pt-4 gap-4">
                <button
                  onClick={() => { setSelectedBankId(null); setSelectedLedgerId(null); }}
                  className="btn-quiet w-full sm:w-auto"
                >
                  {words('bankFeedImport.cancel')}
                </button>

                {canWrite && <div className="flex items-center gap-3 w-full sm:w-auto justify-end">
                  {viewMode === 'pending' ? (
                    <button
                      disabled={isMatchingLedger}
                      aria-busy={isMatchingLedger}
                      onClick={() => {
                        if (isMatchingLedger) return;
                        void onMatch(selectedBankId!, selectedLedgerId!);
                        setSelectedBankId(null);
                        setSelectedLedgerId(null);
                      }}
                      className="btn-tonal w-full sm:w-auto"
                    >
                      <ShieldCheck aria-hidden="true" size={18} />
                      {words('reconciliationView.confirmMatch')}
                    </button>
                  ) : (
                    <AsyncButton
                      variant="danger"
                      size="lg"
                      onClick={() => handleUndoAlignment(selectedBankLine!.id, selectedBankLine!.matchedTransactionId)}
                      loadingText={words('reconciliationView.undoing')}
                      className="w-full sm:w-auto text-xs font-black uppercase tracking-[0.2em]"
                    >
                      <X aria-hidden="true" size={18} />
                      {words('reconciliationView.undoMatch')}
                    </AsyncButton>
                  )}
                </div>}
              </div>

            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {canWrite && selectedBankId && !selectedLedgerId && viewMode === 'pending' && (
          <motion.div
            initial={{ y: 50, opacity: 0, x: '-50%' }}
            animate={{ y: 0, opacity: 1, x: '-50%' }}
            exit={{ y: 50, opacity: 0, x: '-50%' }}
            className="fixed bottom-20 lg:bottom-10 left-1/2 w-full max-w-xl z-[80] px-4 md:px-6"
          >
            <div className="bg-[var(--contrast-bg)] text-[var(--contrast-fg)] p-5 rounded-xl border border-white/10 shadow-3xl flex flex-col gap-3">
               <div className="flex items-center gap-3 pl-2">
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--pos)]/10 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[var(--pos)]"></span>
                  </span>
                  <span className="text-xs font-bold text-[var(--faint)]">{words('reconciliationView.selectLedgerEntryMatchCreate')}</span>
               </div>
               {selectedBankLine && (
                 <CreateFromBankLine key={selectedBankLine.id} line={selectedBankLine} accounts={accounts} onCreate={async (choice) => {
                   await onAddFromBank(selectedBankLine, choice);
                   setSelectedBankId(null);
                 }} />
               )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* SMART BATCH VERIFICATION CHECKBOX MODAL */}
      <AnimatePresence>
         {showAutoConfirm && Array.from(optimizedMatches.values()).length > 0 && (
             <>
               <div role="presentation" aria-hidden="true" className="fixed inset-0 bg-[var(--surface)]/50 backdrop-blur-md z-[150]" onClick={() => setShowAutoConfirm(false)} />
               <motion.div
                  {...batchDialog.dialogProps}
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.95 }}
                  className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-4xl z-[200] bg-[var(--surface)] rounded-xl p-6 md:p-8 shadow-[0_45px_110px_-15px_rgba(0,0,0,0.55)] border border-[var(--line)] overflow-hidden flex flex-col max-h-[85dvh]"
               >
                  <div className="flex flex-col md:flex-row items-start md:items-center justify-between border-b border-[var(--line)] pb-5 gap-4">
                    <div className="flex items-center gap-3">
                       <Zap aria-hidden="true" size={24} className="text-[var(--warn)] border-[var(--warn-line)]" />
                       <div>
                         <h2 id={batchDialog.titleId} className="text-xl font-black uppercase tracking-tight text-[var(--text)]">
                            {words('reconciliationView.reviewSuggestedMatches2')}
                         </h2>
                         <p className="text-xs text-[var(--muted)] font-bold uppercase tracking-widest mt-0.5">{words('reconciliationView.chooseMatchesApplyTickIndividual')}</p>
                       </div>
                    </div>
                    {/* Header check/uncheck shortcuts */}
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => {
                          const state: Record<string, boolean> = {};
                          unmatchedBankLines.forEach(b => { if (optimizedMatches.get(b.id)) state[b.id] = true; });
                          setSelectedBatchIds(state);
                        }}
                        className="btn-quiet text-xs font-bold uppercase tracking-wider"
                      >
                        {words('reconciliationView.selectAll')}
                      </button>
                      <button
                        onClick={() => setSelectedBatchIds({})}
                        className="btn-quiet text-xs font-bold uppercase tracking-wider"
                      >
                        {words('reconciliationView.deselectAll')}
                      </button>
                    </div>
                  </div>

                  {/* Checklist matching pairs items list structure */}
                  <div role="region" aria-label={words('reconciliationView.reviewSuggestedMatches2')} tabIndex={0} className="py-5 overflow-y-auto custom-scrollbar flex-1 space-y-3.5 my-3">{/* NOSONAR: S6845 — focusable scrollable match review list */}
                     {unmatchedBankLines.filter(tx => optimizedMatches.get(tx.id)).map(btx => {
                        const matchedLtxId = optimizedMatches.get(btx.id);
                        const matchedLtx = unclearedLedgerTransactions.find(t => t.id === matchedLtxId);
                        if (!matchedLtx) return null;

                        const isChecked = !!selectedBatchIds[btx.id];

                        return (
                           <button type="button" aria-pressed={isChecked}
                             key={btx.id}
                             onClick={() => setSelectedBatchIds(prev => ({ ...prev, [btx.id]: !prev[btx.id] }))}
                             className="option-state btn-tonal w-full justify-start gap-4 p-4 text-start"
                           >
                              {/* Stateful Row Checkbox wrapper */}
                              <div className="shrink-0 flex items-center justify-center">
                                 <div className={cn(
                                   "w-5.5 h-5.5 rounded-lg border flex items-center justify-center transition-all",
                                   isChecked ? "bg-[var(--pos)] border-[var(--pos)]/30 text-[var(--on-pos)]" : "bg-[var(--surface)] border-[var(--line)]"
                                 )}>
                                    {isChecked && <Check aria-hidden="true" size={12} strokeWidth={3} />}
                                 </div>
                              </div>

                              <div className="flex-1 grid grid-cols-1 md:grid-cols-11 gap-4 items-center overflow-hidden">
                                {/* Bank Item info */}
                                <div className="md:col-span-5 overflow-hidden">
                                   <span className="text-xs uppercase tracking-widest font-black text-[var(--muted)] block mb-0.5">{words('reconciliationView.bankStatementLine')}</span>
                                   <div className="font-bold text-[var(--text)] text-sm"><BankLineName text={btx.description} /></div>
                                   <p className="text-xs font-semibold text-[var(--muted)] font-mono mt-0.5">{formatDate(btx.date)} • {formatCurrency(btx.amountCents, btx.currency)}</p>
                                </div>

                                {/* Flow indicator status line */}
                                <div className="hidden md:flex justify-center text-[var(--pos)]">
                                    <ArrowRight aria-hidden="true" size={16} />
                                </div>

                                {/* Mapped registry internal record item info */}
                                <div className="md:col-span-5 overflow-hidden text-right">
                                   <span className="text-xs uppercase tracking-widest font-black text-[var(--muted)] block mb-0.5">{words('reconciliationView.ledgerEntry')}</span>
                                   <p className="font-bold text-[var(--text)] break-words text-sm">{matchedLtx.description}</p>
                                   <p className="text-xs font-semibold text-[var(--muted)] font-mono mt-0.5">{formatDate(matchedLtx.date)} • {formatCurrency(baseAbsoluteTotal(matchedLtx, homeCurrency), homeCurrency)}</p>
                                   {Math.abs(btx.amountCents) !== baseAbsoluteTotal(matchedLtx, homeCurrency) && (
                                     <span className="text-xs text-[var(--warn)] font-bold uppercase tracking-wider block mt-1 bg-[var(--warn-soft)] inline-block px-1.5 py-0.5 rounded border border-[var(--warn-line)] tabular-nums">
                                       {words('reconciliationView.diff', { amount: formatCurrency(Math.abs(Math.abs(btx.amountCents) - baseAbsoluteTotal(matchedLtx, homeCurrency)), homeCurrency) })}
                                     </span>
                                   )}

                                </div>
                              </div>
                           </button>
                        );
                     })}
                  </div>

                  {/* Batch validation button stripe */}
                  <div className="border-t pt-5 flex items-center justify-between shrink-0">
                     <button onClick={() => setShowAutoConfirm(false)} className="btn-quiet">
                        {words('bankFeedImport.cancel')}
                     </button>
                     {canWrite && <button
                        onClick={executeSelectedBatchMatches}
                        disabled={isProcessing}
                        className="btn-tonal"
                      aria-label={words('reconciliationView.applySelectedMatches')}>
                        {isProcessing ? <Loader2 aria-hidden="true" size={16} className="animate-spin" /> : <ShieldCheck aria-hidden="true" size={16} />}
                        {words('reconciliationView.applySelectedMatches2', { count: Object.values(selectedBatchIds).filter(Boolean).length })}
                     </button>}
                  </div>
               </motion.div>
             </>
         )}
      </AnimatePresence>

      {/* ONE SHORT REVIEW BEFORE A REVERSAL + NEW POSTING PAIR IS CLEARED TOGETHER */}
      <AnimatePresence>
        {clearTarget && (
          <>
            <div role="presentation" aria-hidden="true" className="fixed inset-0 bg-[var(--surface)]/50 backdrop-blur-md z-[150]" onClick={() => { if (!clearingPair) setClearTarget(null); }} />
            <motion.div
              {...clearDialog.dialogProps}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-xl z-[200] bg-[var(--surface)] rounded-xl p-6 shadow-2xl border border-[var(--line)]"
            >
              <h2 id={clearDialog.titleId} className="text-lg font-bold text-[var(--text)]">{words('reconciliationView.clearPairReviewTitle')}</h2>
              <p className="mt-2 text-sm text-[var(--muted)]">{words('reconciliationView.clearPairReviewBody')}</p>
              <ul className="mt-4 space-y-2 border-t border-[var(--line)] pt-4">
                {clearTarget.entries.map(entry => (
                  <li key={entry.id} className="flex items-start justify-between gap-3 text-sm">
                    <span className="min-w-0 break-words text-[var(--text)]">
                      {entry.description}
                      <span className="block text-xs font-mono text-[var(--muted)]">{formatDate(entry.date)}</span>
                    </span>
                    <span className="shrink-0 font-mono tabular-nums text-[var(--text)]">
                      <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(baseAbsoluteTotal(entry, homeCurrency), homeCurrency)}</bdi>
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mt-6 flex items-center justify-end gap-3">
                <button type="button" className="btn-quiet" disabled={clearingPair} onClick={() => setClearTarget(null)}>
                  {words('bankFeedImport.cancel')}
                </button>
                <button type="button" className="btn-primary" disabled={clearingPair} aria-busy={clearingPair}
                  onClick={async () => {
                    if (clearingPair) return;
                    const done = await clearPairOnce(clearTarget.clearIds);
                    if (done) setClearTarget(null);
                  }}>
                  {clearingPair ? <Loader2 aria-hidden="true" size={14} className="animate-spin" /> : null}
                  {words('reconciliationView.clearPairConfirm', { count: clearTarget.clearIds.length })}
                </button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
