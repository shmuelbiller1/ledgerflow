import { currencySign } from '../../lib/currencySign';
import { useEntryOriginText } from '../../hooks/useEntryOriginText';
import { rateUsedId, rateUsedText, type RateUsed } from '../../lib/rateUsed';
import React, { useState } from 'react';
import { X, Calendar, FileText, Building2, Trash2, Plus, ShieldAlert, Hash, Sliders, RefreshCcw } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { toast } from 'sonner';
import { auth } from '../../firebase';
import { formatDate, amountStep, formatCurrency, formatDecimal, getLocalDateISO, parseAmountToCents, cn } from '../../lib/utils';
import CategoryWhyPopover from '../common/CategoryWhyPopover';
import { DimensionValueActions, InlineAddDimensionAxis } from '../common/DimensionValueActions';
import { getLineDimension, extractUniqueDimensionPaths } from '../../lib/dimensionUtils';
import { requiredLabelRules } from '../../lib/requiredLabels';
import { buildTransactionLineDimensionPatch } from '../../lib/dimensionNodeActions';
import { useLedgerStore } from '../../stores/useLedgerStore';
import TagInput from './TagInput';
import AsyncButton from '../ui/AsyncButton';
import ExchangeDifferenceReview from './ExchangeDifferenceReview';
import EntryLinks from './EntryLinks';
import EntryQuestions from './EntryQuestions';
import AttachmentsPanel from '../common/AttachmentsPanel';
import type { TransactionEditModalModel } from './TransactionEditModal';
import { isExpenseAccount } from '../../lib/txFilters';
import { runCommand } from '../../lib/runCommand';
import { safeEmbeddedDocumentUrl } from '../../lib/documentUrl';
import { fillNodes } from '../../locales/fillNodes';
import { useArea } from '../../locales/useArea';
import { transactionsWords } from '../../locales/areas/transactions';
import { useUIStore } from '../../stores/useUIStore';
import { entrySource } from '../../lib/entrySource';

const OPEN_SOURCE = {
  invoice: 'transactionEditModalView.openInvoice', bill: 'transactionEditModalView.openBill', payment: 'transactionEditModalView.openPayment',
} as const;

/** Presentation modal for editing or reversing a multi-line ledger transaction and its dimension labels. */
export function TransactionEditModalView({ refreshError, onRetryRefresh, fxPreview, fxAccounts, fxAccountId, setFxAccountId, fxLabels, setFxLabelsChosen, fxApproved, setFxApprovedKey, fxPreviewKey, transaction, accounts, vendors, lockDate, onClose, onReverseAndCorrect, withOccurrenceKeys, formId, baseCurrency, isDocBacked, dimensionNodes, isReverseMode, setIsReverseMode, reversalDate, setReversalDate, correctionReason, setCorrectionReason, date, setDate, description, setDescription, payee, setPayee, type, setType, status, setStatus, project, setProject, isCleared, setIsCleared, isFlagged, setIsFlagged, fileUrls, setFileUrls, originalCurrency, setOriginalCurrency, exchangeRate, setExchangeRate, isFetchingRate, setIsFetchingRate, transactions, payeeChoices, guessedPayee, projectChoices, rankedAccounts, guessedAccountId, activeDimensions, lines, lineKeys, isLocked, totalAmountCents, sumLines, handleAddLine, handleRemoveLine, handleLineChange, handleSave, dialogProps, titleId }: TransactionEditModalModel) {
  const t = useArea(transactionsWords);
  const source = entrySource(transaction);
  const workspaceProjects = useLedgerStore(s => s.projects || []);
  const { label: enteredLabel, originText } = useEntryOriginText();
  // Manual journals created by JournalEntryModal store already-converted home
  // amounts, retaining originalCurrency only as an FX reference. Display those
  // figures in their stored currency rather than relabeling them as foreign.
  const homeNativeFx = originalCurrency !== baseCurrency &&
    transaction.currency === baseCurrency &&
    Boolean(transaction.lines?.length) &&
    transaction.lines.every(line => Number.isSafeInteger(line.baseAmountCents) &&
      line.amountCents === line.baseAmountCents);
  const displayCurrency = homeNativeFx
    ? transaction.currency
    : (originalCurrency || transaction.currency || baseCurrency);
  const currencyOptions = Array.from(new Set([baseCurrency, originalCurrency, 'USD', 'EUR', 'GBP', 'ILS', 'JPY', 'CAD', 'KWD'].filter(Boolean)));
  // EASY-5: books that use no labels are not asked for one on every line; one button brings the fields
  const [labelsWanted, setLabelsWanted] = useState(false);
  const labelAxes = activeDimensions.filter(d => d.id !== 'category');
  const labelsInUse = workspaceProjects.length > 0 || (dimensionNodes || []).some(n => n.status !== 'archived') || requiredLabelRules(activeDimensions).length > 0
    || labelAxes.some(d => extractUniqueDimensionPaths([transaction, ...transactions], d.id).length > 0);
  const shownAxes = labelsWanted || labelsInUse ? labelAxes : [];
  return (
    <AnimatePresence>
      <div {...dialogProps} className="fixed inset-0 z-[210] flex items-center justify-center p-4">
        {/* Backdrop overlay */}
        <motion.button
          type="button"
          role="button"
          aria-label={t('splitEditor.close')}
          aria-hidden="true"
          tabIndex={-1}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="absolute inset-0 bg-[var(--surface)]/70 backdrop-blur-sm"
        />

        {/* Modal Sheet panel */}
        <motion.div
          initial={{ opacity: 0, scale: 0.98, y: 15 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.98, y: 15 }}
          className="relative w-full max-w-4xl bg-[var(--surface)] rounded-xl shadow-2xl border border-[var(--line)] overflow-hidden flex flex-col max-h-[90dvh]"
        >
          {/* Header with audit indicators */}
          <div className="px-6 py-5 border-b border-[var(--line)] flex items-center justify-between bg-[var(--ink)]/50">
            <div className="flex items-center gap-3">
              <div className={cn(
                "w-10 h-10 rounded-xl flex items-center justify-center shadow-md",
                isReverseMode ? "bg-[var(--brass)] text-[var(--on-brass)] shadow-indigo-600/20" : "bg-[var(--contrast-bg)] text-[var(--contrast-fg)] shadow-zinc-800/10"
              )}>
                {isReverseMode ? <RefreshCcw aria-hidden="true" size={18} className="text-[var(--on-brass)]" /> : <Sliders aria-hidden="true" size={18} className="text-[var(--faint)]" />}
              </div>
              <div>
                <h2 id={titleId} className="text-lg font-bold text-[var(--text)] tracking-tight flex items-center gap-2">
                  {isReverseMode ? t('transactionEditModalView.reverseCorrectEntry') : t('transactionEditModalView.editLedgerEntryDetails')}
                </h2>
                <p className="text-xs text-[var(--faint)] font-mono uppercase tracking-widest mt-0.5">
                  {t(isReverseMode ? 'transactionEditModalView.idAtomicReversalCorrection' : 'transactionEditModalView.id', { id: transaction.id.slice(0, 12) })}
                </p>
                {!isReverseMode && <p data-testid="entry-origin" className="text-xs text-[var(--muted)] mt-0.5">{enteredLabel}: <bdi>{originText(transaction)}</bdi></p>}
              </div>
            </div>

            <button aria-label={t('splitEditor.close')} 
              type="button"
              onClick={onClose} 
              className="dialog-close btn-quiet btn-icon min-h-0 min-w-0 p-2 rounded-full text-[var(--faint)] hover:text-[var(--text)]"
            ><X aria-hidden="true" size={18} /></button>
          </div>

          {refreshError && <div role="status" className="px-6 py-3">{t('transactionEditModalView.couldNotRefreshEntryYour')} <button type="button" aria-label={t('transactionEditModalView.tryAgainEntryRefresh')} onClick={onRetryRefresh}>{t('transactionEditModalView.tryAgain')}</button></div>}

          {/* Form Content body */}
          <div className="flex-1 overflow-y-auto p-4 md:p-6 lg:p-8 space-y-8">
            
            {/* Reverse & Correct Workflow Alert banner */}
            {isReverseMode && (
              <div className="flex items-start gap-3 p-4 bg-[var(--brass-soft)] border border-[var(--brass-line)] rounded-2xl text-[var(--brass-text)] dark:text-[var(--brass-text)]">
                <RefreshCcw aria-hidden="true" className="shrink-0 mt-0.5 text-[var(--brass-text)] dark:text-[var(--brass-text)]" size={18} />
                <div className="text-xs space-y-1">
                  <p className="font-bold">{t('transactionEditModalView.sanctionedClosedPeriodCorrection')}</p>
                  <p className="text-[var(--brass-text)]/90 dark:text-[var(--brass-text)] leading-relaxed">
                    {fillNodes(t('transactionEditModalView.sanctionedExplained'), { field: <code className="font-mono bg-[var(--brass-soft)] px-1 py-0.5 rounded">reversalEventId</code> })}
                  </p>
                </div>
              </div>
            )}

            {/* Document-backed entry guard banner (#652) */}
            {isDocBacked && !isReverseMode && (
              <div className="flex items-start gap-3 p-4 bg-[var(--warn-soft)] border border-[var(--warn-line)] rounded-2xl text-[var(--warn)]">
                <ShieldAlert aria-hidden="true" className="shrink-0 mt-0.5 text-[var(--warn)]" size={18} />
                <div className="text-xs space-y-1">
                  <p className="font-bold">{t('transactionEditModalView.entryBelongsDocument')}</p>
                  <p className="text-[var(--warn)]/90 leading-relaxed">
                    {t('transactionEditModalView.voidCreditInvoiceBillPayment')}
                  </p>
                  {source && <button type="button" className="btn-tonal min-h-11" onClick={() => { onClose(); useUIStore.getState().openRecord(source); }}>
                    {t(OPEN_SOURCE[source.type])}
                  </button>}
                </div>
              </div>
            )}

            {/* Sealed Alert banner if transaction is period locked (and not yet in reverse mode) */}
            {isLocked && !isDocBacked && !isReverseMode && (
              <div className="flex items-start justify-between gap-3 p-4 bg-[var(--warn-soft)] border border-[var(--warn-line)] rounded-2xl text-[var(--warn)]">
                <div className="flex items-start gap-3">
                  <ShieldAlert aria-hidden="true" className="shrink-0 mt-0.5 text-[var(--warn)]" size={18} />
                  <div className="text-xs space-y-1">
                    <p className="font-bold">{t('transactionEditModalView.periodLockedAbsoluteIntegrityPrinciple')}</p>
                    <p className="text-[var(--warn)]/90 leading-relaxed">
                      {t('transactionEditModalView.transactionDatePriorLockDate', { date: formatDate(date), lockDate: formatDate(lockDate) })}
                    </p>
                  </div>
                </div>
                {onReverseAndCorrect && (
                  <button
                    type="button"
                    onClick={() => setIsReverseMode(true)}
                    className="btn-quiet bg-[var(--warn)] hover:bg-[var(--warn)] text-[var(--on-warn)] border-[var(--warn)] px-3 py-1.5 text-xs font-bold shrink-0 shadow-sm"
                  >
                    {t('transactionEditModalView.reverseCorrect')}
                  </button>
                )}
              </div>
            )}

            {/* Reversal Parameters if in Reverse Mode */}
            {isReverseMode && (
              <div className="p-4 bg-[var(--surface)] dark:bg-[var(--surface)]/50 rounded-2xl border border-[var(--line)] grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label htmlFor={`${formId}-tx-reversal-date`} className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest flex items-center gap-1">
                    <Calendar aria-hidden="true" size={12} /> {t('transactionEditModalView.reversalDateOpenPeriod')}
                  </label>
                  <input
                    id={`${formId}-tx-reversal-date`}
                    type="date"
                    value={reversalDate}
                    onChange={(e) => setReversalDate(e.target.value)}
                    className="input-field w-full mt-1.5 bg-white dark:bg-[var(--surface)] border border-[var(--line)] rounded-xl px-3 py-2 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-[var(--focus)]"
                  />
                </div>
                <div>
                  <label htmlFor={`${formId}-tx-correction-reason`} className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest flex items-center gap-1">
                    <FileText aria-hidden="true" size={12} /> {t('transactionEditModalView.reasonCorrectionAuditNote')}
                  </label>
                  <input
                    id={`${formId}-tx-correction-reason`}
                    type="text"
                    value={correctionReason}
                    onChange={(e) => setCorrectionReason(e.target.value)}
                    placeholder={t('transactionEditModalView.eGReclassifiedCorrectDepartment')}
                    className="input-field w-full mt-1.5 bg-white dark:bg-[var(--surface)] border border-[var(--line)] rounded-xl px-3 py-2 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-[var(--focus)]"
                  />
                </div>
              </div>
            )}

            {/* Crucial Meta Fields */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              
              <div className="space-y-1.5Col">
                <label htmlFor={`${formId}-tx-date`} className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest flex items-center gap-1">
                  <Calendar aria-hidden="true" size={11} /> {t('transactionEditModalView.transactionDate')}
                </label>
                <input
                  id={`${formId}-tx-date`}
                  type="date"
                  disabled={isLocked}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="input-field w-full px-4 py-2.5 bg-[var(--ink)] border border-[var(--line)]/80 rounded-xl focus:ring-2 focus:ring-[var(--line)]/10 focus:border-[var(--line)] focus:bg-[var(--surface)] outline-none transition-all text-sm font-medium text-[var(--text)] disabled:opacity-50"
                />
              </div>

              <div className="md:col-span-2 space-y-1.5">
                <label htmlFor={`${formId}-tx-description`} className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest flex items-center gap-1">
                  <FileText aria-hidden="true" size={11} /> {t('transactionEditModalView.description')}
                </label>
                <input
                  id={`${formId}-tx-description`}
                  type="text"
                  disabled={isLocked}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t('transactionEditModalView.eGAwsProductionVirtual')}
                  className="input-field w-full px-4 py-2.5 bg-[var(--ink)] border border-[var(--line)]/80 rounded-xl focus:ring-2 focus:ring-[var(--line)]/10 focus:border-[var(--line)] focus:bg-[var(--surface)] outline-none transition-all text-sm font-semibold text-[var(--text)] placeholder:text-[var(--faint)] disabled:opacity-50"
                />
              </div>

            </div>

            {/* Secondary Meta details */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              
              <div className="space-y-1.5">
                <label htmlFor={`${formId}-tx-payee`} className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest flex items-center gap-1">
                  <Building2 aria-hidden="true" size={11} /> {t('transactionEditModalView.payeeCounterparty')}
                </label>
                <input
                  id={`${formId}-tx-payee`}
                  type="text"
                  disabled={isLocked}
                  value={payee}
                  list={`${formId}-payee-list`}
                  onChange={(e) => setPayee(e.target.value)}
                  placeholder={t('transactionEditModalView.eGAmazonWebServices')}
                  className="input-field w-full px-4 py-2 bg-[var(--ink)] border border-[var(--line)]/80 rounded-xl focus:ring-2 focus:ring-[var(--line)]/10 focus:border-[var(--line)] focus:bg-[var(--surface)] outline-none transition-all text-xs font-semibold text-[var(--text)]"
                />
                <datalist id={`${formId}-payee-list`}>{payeeChoices.map(p => <option key={p} value={p} data-suggested={p.toLocaleLowerCase() === guessedPayee?.toLocaleLowerCase() ? 'true' : undefined} />)}</datalist>
              </div>

              <div className="space-y-1.5">
                <label htmlFor={`${formId}-tx-project`} className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest flex items-center gap-1">
                  {t('transactionEditModalView.customProjectCode')}
                </label>
                <input
                  id={`${formId}-tx-project`}
                  type="text"
                  disabled={isLocked}
                  value={project}
                  list={`${formId}-project-list`}
                  onChange={(e) => setProject(e.target.value)}
                  placeholder={t('transactionEditModalView.eGPrjMetrics')}
                  className="input-field w-full px-4 py-2 bg-[var(--ink)] border border-[var(--line)]/80 rounded-xl focus:ring-2 focus:ring-[var(--line)]/10 focus:border-[var(--line)] focus:bg-[var(--surface)] outline-none transition-all text-xs font-semibold text-[var(--text)] uppercase"
                />
                <datalist id={`${formId}-project-list`}>{projectChoices.map(p => <option key={p} value={p} />)}</datalist>
              </div>

              <div className="space-y-1.5">
                <label htmlFor={`${formId}-tx-type`} className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">
                  {t('transactionEditModalView.vectorType')}
                </label>
                <select
                  id={`${formId}-tx-type`}
                  disabled={isLocked}
                  value={type}
                  onChange={(e) => setType(e.target.value as unknown as React.SetStateAction<"actual" | "forecast" | "adjustment" | "reversal" | "journal" | "expense" | "income" | "bank_import">)}
                  className="input-field w-full px-3 py-2 bg-[var(--ink)] border border-[var(--line)] hover:border-[var(--line)] rounded-xl text-xs font-semibold text-[var(--text)] outline-none focus:bg-[var(--surface)]"
                >
                  <option value="actual">{t('transactionEditModalView.actualLedgerNode')}</option>
                  <option value="forecast">{t('transactionEditModalView.forecastProjection')}</option>
                  <option value="adjustment">{t('transactionEditModalView.manualAdjustment')}</option>
                  <option value="reversal">{t('transactionEditModalView.reversalEntry')}</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor={`${formId}-tx-status`} className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">
                  {t('transactionEditModalView.processStatus')}
                </label>
                <select
                  id={`${formId}-tx-status`}
                  disabled={isLocked}
                  value={status}
                  onChange={(e) => setStatus(e.target.value as unknown as React.SetStateAction<"draft" | "pending" | "certified" | "completed" | "failed" | "flagged" | "reconciled" | "reviewed" | "overdue" | "approved" | "void">)}
                  className="input-field w-full px-3 py-2 bg-[var(--ink)] border border-[var(--line)] hover:border-[var(--line)] rounded-xl text-xs font-semibold text-[var(--text)] outline-none focus:bg-[var(--surface)]"
                >
                  <option value="completed">{t('transactionEditModalView.completedSigned')}</option>
                  <option value="pending">{t('transactionEditModalView.pendingValidation')}</option>
                  <option value="flagged">{t('transactionEditModalView.flaggedAudit')}</option>
                  {(transaction.status === 'reconciled' || status === 'reconciled') && (
                    <option value="reconciled">{t('transactionEditModalView.reconciledLock')}</option>
                  )}
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor={`${formId}-tx-original-currency`} className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">
                  {t('transactionEditModalView.currencyContext')}
                </label>
                <select
                  id={`${formId}-tx-original-currency`}
                  disabled={isLocked}
                  value={originalCurrency}
                  onChange={(e) => {
                    const nextCurrency = e.target.value;
                    setOriginalCurrency(nextCurrency);
                    if (nextCurrency === baseCurrency) setExchangeRate(1.0);
                  }}
                  className="input-field w-full px-3 py-2 bg-[var(--ink)] border border-[var(--line)] hover:border-[var(--line)] rounded-xl text-xs font-semibold text-[var(--text)] outline-none focus:bg-[var(--surface)]"
                >
                  {currencyOptions.map(cur => (
                    <option key={cur} value={cur}>{cur}</option>
                  ))}
                </select>
              </div>

              {(originalCurrency !== baseCurrency) && (
                <div className="space-y-1.5 md:col-span-3">
                  <div className="flex items-center justify-between">
                    <label htmlFor={`${formId}-exchange-rate`} className="text-xs font-bold text-[var(--pos)] uppercase tracking-widest">
                      {t('transactionEditModalView.historicalRate', { originalCurrency, baseCurrency })}
                    </label>
                    <button
                      type="button"
                      disabled={isFetchingRate || isLocked}
                      onClick={async () => {
                        try {
                          setIsFetchingRate(true);
                          const token = await auth.currentUser?.getIdToken();
                          if (!token) return;
                          
                          // Use the edited transaction date or today, relative to workspace baseCurrency
                          const lookupDate = date || transaction.date || getLocalDateISO();
                          const data = await runCommand<{ success?: boolean; historical?: unknown; quotes?: Record<string, number>; error?: { info?: string } }>({
                            path: `/api/v1/currency/historical?date=${encodeURIComponent(lookupDate)}&source=${encodeURIComponent(baseCurrency)}&currencies=${encodeURIComponent(originalCurrency)}`,
                          }) ?? {};
                          const quoteKey = `${baseCurrency}${originalCurrency}`;
                          if (data.success && data.historical && data.quotes?.[quoteKey]) {
                             // Quote is 1 baseCurrency = X originalCurrency. We need 1 originalCurrency = X baseCurrency (1 / X).
                             const baseRate = 1 / data.quotes[quoteKey];
                             setExchangeRate(Number(baseRate.toFixed(6)));
                             toast.success(t('transactionEditModalView.marketRateSynchronizedFromCurrency'));
                          } else {
                             toast.error(t('transactionEditModalView.failedSyncRate'), { description: data.error?.info || t('transactionEditModalView.unknownError') });
                          }
                        } catch (err) {
                          toast.error(t('transactionEditModalView.failedFetchRate'), { description: (err as Error).message });
                        } finally {
                          setIsFetchingRate(false);
                        }
                      }}
                      className="btn-quiet min-h-0 px-0 text-xs font-bold text-[var(--pos)] hover:text-[var(--pos)] disabled:opacity-50"
                    >
                      <RefreshCcw aria-hidden="true" size={12} className={isFetchingRate ? 'animate-spin' : ''} />
                      {t('transactionEditModalView.syncFromMarket')}
                    </button>
                  </div>
                  <input
                    id={`${formId}-exchange-rate`}
                    type="number"
                    step="0.000001"
                    disabled={isLocked}
                    value={exchangeRate}
                    onChange={(e) => setExchangeRate(Number.parseFloat(e.target.value) || 1.0)}
                    placeholder="e.g. 1.08"
                    className="input-field w-full px-4 py-2 bg-[var(--pos)]/10 border border-[var(--pos)]/30 rounded-xl focus:ring-2 focus:ring-[var(--pos)]/30/10 focus:border-[var(--pos)]/30 outline-none transition-all text-xs font-mono font-bold text-[var(--pos)]"
                  />
                </div>
              )}

            </div>

            <RatesUsed metadata={transaction?.metadata} />

            {/* Structural Double-Entry Ledger Lines splits section */}
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-[var(--line)] pb-2">
                <div>
                  <h3 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider flex items-center gap-1.5">
                    <Hash aria-hidden="true" size={13} className="text-[var(--muted)]" /> {t('transactionEditModalView.ledgerLineDistributionCoordinates')}
                  </h3>
                  <p className="text-xs text-[var(--faint)]">{t('transactionEditModalView.specifyPreciseSplitMappingsEnforce')}</p>
                </div>

                {!isLocked && (
                  <div className="flex flex-wrap items-center gap-2">
                    <InlineAddDimensionAxis disabled={isLocked} />
                    <button
                      type="button"
                      onClick={() => {
                        if (lines.length > 0) {
                           // Set the second line (if exists, or first line) to a Credit Card Liability
                           const cc = accounts.find(a => a.type === 'liability' || a.type === 'asset');
                           if (cc && lines.length === 2) {
                             handleLineChange(0, { accountId: cc.id, accountName: cc.name, description: 'Inter-Account Transfer Link' });
                             toast.success(t('transactionEditModalView.convertedLegTransferPL'));
                           } else {
                             toast.error(t('transactionEditModalView.ensureYouHave2Lines'));
                           }
                        }
                      }}
                      className="btn-tonal min-h-0 px-3 py-1 bg-[var(--pos)]/10 text-[var(--pos)] hover:bg-[var(--pos)]/20 border border-[var(--pos)]/30 text-xs uppercase tracking-widest font-black"
                    >
                      {t('transactionEditModalView.convertTransfer')}
                    </button>
                    <button
                      type="button"
                      onClick={handleAddLine}
                      className="btn-primary min-h-0 px-3 py-1 text-xs font-bold"
                     aria-label={t('transactionEditModalView.addSplitVector')}>
                      <Plus aria-hidden="true" size={12} />
                      <span>{t('transactionEditModalView.addSplitVector')}</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-3">
                {lines.map((line, idx) => (
                  <div 
                    key={lineKeys[idx]}
                    className="grid grid-cols-1 md:grid-cols-12 gap-3 p-3 rounded-xl border border-[var(--line)] bg-[var(--ink)]/20 hover:bg-[var(--ink)]/50 transition-colors"
                  >
                    {/* Top Row: Account & Amount & Delete */}
                    <div className="md:col-span-6 space-y-1">
                      <div className="flex items-center justify-between">
                        <div className="text-xs font-bold text-[var(--faint)] uppercase tracking-wider">{t('transactionEditModalView.chartAccount')}</div>
                        <CategoryWhyPopover 
                          description={description} 
                          accountName={line.accountName} 
                        />
                      </div>
                      <select
                        aria-label={t('transactionEditModalView.chartAccountLine', { idx: idx + 1 })}
                        disabled={isLocked}
                        value={line.accountId}
                        onChange={(e) => {
                          const acc = accounts.find(a => a.id === e.target.value);
                          handleLineChange(idx, { 
                            accountId: e.target.value, 
                            accountName: acc ? acc.name : '',
                            ...(isExpenseAccount(acc) ? {} : { vendorId: undefined, vendorName: undefined }),
                          });
                        }}
                        className="input-field w-full bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--line)] rounded-xl px-2.5 py-1.5 text-xs font-bold text-[var(--text)] outline-none"
                      >
                        <option value="uncategorized">{t('transactionEditModalView.selectAccount')}</option>
                        {rankedAccounts.map(acc => (
                          <option key={acc.id} value={acc.id}>
                            {acc.id === guessedAccountId ? t('transactionEditModalView.suggested', { name: acc.name, code: acc.code, type: acc.type }) : `${acc.name} (${acc.code}) [${acc.type}]`}
                          </option>
                        ))}
                      </select>
                      {isExpenseAccount(accounts.find(a => a.id === line.accountId)) && (
                        <div className="space-y-1 pt-1">
                          <div className="text-xs font-bold text-[var(--faint)] uppercase tracking-wider">{t('transactionEditModalView.vendor')}</div>
                          <select
                            aria-label={t('transactionEditModalView.vendorLine', { idx: idx + 1 })}
                            disabled={isLocked}
                            value={line.vendorId || ''}
                            onChange={(e) => {
                              const vendor = vendors.find(v => v.id === e.target.value);
                              handleLineChange(idx, { vendorId: e.target.value || undefined, vendorName: vendor?.name || undefined });
                            }}
                            className="input-field w-full bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--line)] rounded-xl px-2.5 py-1.5 text-xs font-bold text-[var(--text)] outline-none"
                          >
                            <option value="">{t('transactionEditModalView.noVendor')}</option>
                            {vendors.map(vendor => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
                            {line.vendorId && !vendors.some(vendor => vendor.id === line.vendorId) && <option value={line.vendorId}>{line.vendorName || line.vendorId}</option>}
                          </select>
                        </div>
                      )}
                    </div>

                    <div className="md:col-span-5 space-y-1">
                      <div className="text-xs font-bold text-[var(--faint)] uppercase tracking-wider text-right">{t('inlineEntryRow.amount')}</div>
                      <div className="relative">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-[var(--faint)] font-mono">{currencySign(displayCurrency)}</span>
                        <input
                          aria-label={t('transactionEditModalView.amountLine', { idx: idx + 1 })}
                          type="number"
                          step={amountStep(displayCurrency)}
                          placeholder={formatDecimal(0, displayCurrency)}
                          disabled={isLocked}
                          value={line.amountCents === 0 ? '' : formatDecimal(line.amountCents, displayCurrency)}
                          onChange={(e) => {
                            // MU-01: the line's own currency decides the minor units (¥ whole, KWD three decimals)
                            handleLineChange(idx, { amountCents: parseAmountToCents(e.target.value, { currency: displayCurrency }) });
                          }}
                          className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded-xl pl-6 pr-2.5 py-1.5 text-xs text-right text-[var(--text)] font-mono font-bold outline-none"
                        />
                      </div>
                    </div>

                    <div className="md:col-span-1 pt-4 text-center">
                      {!isLocked && (
                        <button
                          aria-label={t('transactionEditModalView.removeDistributionLine', { idx: idx + 1 })}
                          type="button"
                          onClick={() => handleRemoveLine(idx)}
                          className="btn-quiet btn-icon min-h-0 min-w-0 p-1 px-2.5 text-[var(--neg)] hover:bg-[var(--neg)]/10 hover:text-[var(--neg)]"
                          title={t('transactionEditModalView.removeDistributionVector')}
                        >
                          <Trash2 aria-hidden="true" size={14} />
                        </button>
                      )}
                    </div>

                    {/* Bottom Row: Additional Dimensions */}
                    {shownAxes.map(dim => {
                      const dimVal = getLineDimension(line, transaction, dim.id, dimensionNodes);
                      const resolvedDimVal =
                        dim.id === 'project' && dimVal !== 'Unassigned'
                          ? workspaceProjects.find(p => p.id === dimVal)?.name || dimVal
                          : dimVal;
                      const displayVal = resolvedDimVal === 'Unassigned' ? '' : resolvedDimVal;
                      const pathOptions = Array.from(new Set([
                        ...(dimensionNodes || [])
                          .filter(n => n.dimensionId === dim.id && n.status !== 'archived')
                          .map(n => n.description),
                        ...(dim.id === 'project' ? workspaceProjects.map(p => p.name) : []),
                        ...extractUniqueDimensionPaths(transactions, dim.id)
                      ]));
                      return (
                        <div key={dim.id} className="md:col-span-2 space-y-1">
                          <div className="text-xs font-bold text-[var(--faint)] uppercase tracking-wider">{dim.name}</div>
                          <div className="relative">
                            <input
                              aria-label={t('transactionEditModalView.line', { name: dim.name, idx: idx + 1 })}
                              list={`${formId}-dim-list-${idx}-${dim.id}`}
                              value={displayVal}
                              disabled={isLocked}
                              onChange={(e) => {
                                handleLineChange(
                                  idx,
                                  current =>
                                    buildTransactionLineDimensionPatch(
                                      current,
                                      dim.id,
                                      e.target.value,
                                      dimensionNodes,
                                      workspaceProjects,
                                    ),
                                  lineKeys[idx],
                                );
                              }}
                              placeholder={t('exchangeDifferenceReview.typeSelect', { name: dim.name.toLowerCase() })}
                              className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded-xl px-2.5 py-1.5 text-xs text-[var(--text)] outline-none focus:border-[var(--line)]"
                            />
                            <datalist id={`${formId}-dim-list-${idx}-${dim.id}`}>
                              {pathOptions.map(p => <option key={p} value={p}>{p}</option>)}
                            </datalist>
                            <DimensionValueActions
                              dimensionId={dim.id}
                              dimensionName={dim.name}
                              value={displayVal}
                              lineNumber={idx + 1}
                              disabled={isLocked}
                              onSelectNode={node => {
                                handleLineChange(
                                  idx,
                                  current =>
                                    buildTransactionLineDimensionPatch(
                                      current,
                                      dim.id,
                                      node.id,
                                      useLedgerStore.getState().dimensionNodes,
                                      useLedgerStore.getState().projects,
                                    ),
                                  lineKeys[idx],
                                );
                              }}
                              onRenamed={node => {
                                handleLineChange(
                                  idx,
                                  current =>
                                    buildTransactionLineDimensionPatch(
                                      current,
                                      dim.id,
                                      node.id,
                                      useLedgerStore.getState().dimensionNodes,
                                      useLedgerStore.getState().projects,
                                    ),
                                  lineKeys[idx],
                                );
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}

                    {shownAxes.length < labelAxes.length && !isLocked && idx === 0 && <div className="md:col-span-2 flex items-end">
                      <button type="button" onClick={() => setLabelsWanted(true)} className="btn-quiet min-h-11">{t('transactionEditModalView.addLabels')}</button>
                    </div>}

                    <div className="md:col-span-3 space-y-1">
                      <div className="text-xs font-bold text-[var(--faint)] uppercase tracking-wider">{t('tagInput.tags')}</div>
                      <TagInput
                        aria-label={t('transactionEditModalView.tagsLine', { idx: idx + 1 })}
                        tags={line.tags || []}
                        onChange={(tags) => handleLineChange(idx, { tags })}
                        disabled={isLocked}
                        placeholder={t('transactionEditModalView.addTagPressEnter')}
                      />
                    </div>

                    <div className="md:col-span-3 space-y-1">
                      <div className="text-xs font-bold text-[var(--faint)] uppercase tracking-wider">{t('transactionEditModalView.lineNotes')}</div>
                      <input
                        aria-label={t('transactionEditModalView.lineNotesLine', { idx: idx + 1 })}
                        type="text"
                        placeholder={t('transactionEditModalView.optionalDetails')}
                        disabled={isLocked}
                        value={line.description || ''}
                        onChange={(e) => handleLineChange(idx, { description: e.target.value })}
                        className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded-xl px-2.5 py-1.5 text-xs text-[var(--text)] outline-none focus:border-[var(--line)]"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Reconciliation and Balance audit strip */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-[var(--ink)] p-4 rounded-xl border border-[var(--line)]">
              <div className="space-y-1">
                <span className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('transactionEditModalView.reconciliationChecklist')}</span>
                <div className="flex gap-4 items-center">
                  <label htmlFor={`${formId}-cleared`} className="flex items-center gap-1.5 cursor-pointer select-none">
                    <input 
                      id={`${formId}-cleared`}
                      type="checkbox"
                      disabled={isLocked}
                      checked={isCleared}
                      onChange={(e) => setIsCleared(e.target.checked)}
                      className="rounded text-[var(--text)] focus:ring-[var(--line)]/10 cursor-pointer accent-zinc-900"
                    />
                    <span className="text-xs text-[var(--muted)] font-medium">{t('transactionEditModalView.clearedVerified')}</span>
                  </label>
                  
                  <label htmlFor={`${formId}-flagged`} className="flex items-center gap-1.5 cursor-pointer select-none">
                    <input 
                      id={`${formId}-flagged`}
                      type="checkbox"
                      disabled={isLocked}
                      checked={isFlagged}
                      onChange={(e) => setIsFlagged(e.target.checked)}
                      className="rounded text-[var(--text)] focus:ring-[var(--line)]/10 cursor-pointer accent-zinc-900"
                    />
                    <span className="text-xs text-[var(--warn)] font-medium">{t('transactionEditModalView.flagDeepAuditing')}</span>
                  </label>
                </div>
              </div>

              <div className="text-right flex flex-col justify-center space-y-0.5">
                <span className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('transactionEditModalView.totalTransactionSum')}</span>
                <div className="text-sm font-mono font-black text-[var(--text)]">
                  {formatCurrency(totalAmountCents, displayCurrency)}
                </div>
                {sumLines !== 0 && (
                  <p className="text-xs text-[var(--warn)] font-medium tabular-nums">
                    {t('transactionEditModalView.trialBalanceVarianceOffset', { amount: formatCurrency(sumLines, displayCurrency) })}
                  </p>
                )}
              </div>
            </div>

            {/* Document Management Section */}
            <div className="bg-[var(--ink)]/50 p-4 rounded-xl border border-[var(--line)] space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider flex items-center gap-1.5">
                    <FileText aria-hidden="true" size={13} className="text-[var(--muted)]" /> {t('transactionEditModalView.sourceDocumentsReceipts')}
                  </h3>
                  <p className="text-xs text-[var(--faint)]">{t('transactionEditModalView.attachUnderlyingEvidenceSpecificVector')}</p>
                </div>
                <label htmlFor={`${formId}-documents`} className="flex items-center gap-1 px-3 py-1 bg-[var(--surface)] hover:bg-[var(--surface)] text-[var(--text)] border border-[var(--line)] text-xs font-bold rounded-lg transition-all cursor-pointer">
                  <Plus aria-hidden="true" size={12} />
                  <span>{t('transactionEditModalView.attachDocument')}</span>
                  <input
                    id={`${formId}-documents`}
                    type="file"
                    className="hidden"
                    accept="image/*,application/pdf"
                    multiple
                    disabled={isLocked}
                    onChange={(e) => {
                      if (!e.target.files) return;
                      const files = Array.from(e.target.files);
                      e.target.value = '';
                      
                      files.forEach(file => {
                        const reader = new FileReader();
                        reader.readAsDataURL(file);
                        reader.onload = () => {
                          setFileUrls(prev => [...prev, reader.result as string]);
                        };
                      });
                    }}
                  />
                </label>
              </div>

              {fileUrls.length > 0 && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3">
                  {withOccurrenceKeys(fileUrls, url => url).map(({ item: url, key }, i) => {
                    const safeUrl = safeEmbeddedDocumentUrl(url);
                    const safeImageSrc = safeUrl && safeUrl.startsWith('data:image/') ? safeUrl : null;
                    return (
                    <div key={key} className="relative group rounded-xl border border-[var(--line)] overflow-hidden bg-[var(--surface)] h-24 flex items-center justify-center">
                      {safeImageSrc ? (
                        <img src={safeImageSrc} alt={t('transactionEditModalView.attachedReceipt')} className="w-full h-full object-cover opacity-90 group-hover:opacity-100 transition-opacity" />
                      ) : (
                        <div className="flex flex-col items-center gap-1 text-[var(--faint)]">
                          <FileText aria-hidden="true" size={24} />
                          <span className="text-xs uppercase font-bold tracking-widest">{t('transactionEditModalView.document')}</span>
                        </div>
                      )}
                      
                      {!isLocked && (
                        <button aria-label={t('transactionEditModalView.removeAttachedDocument')}
                          onClick={() => setFileUrls(prev => prev.filter((_, index) => index !== i))}
                          className="btn-danger btn-icon absolute top-1 right-1 min-h-0 min-w-0 bg-[var(--neg)]/80 hover:bg-[var(--neg)] text-[var(--on-neg)] rounded-md p-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                        >
                          <Trash2 aria-hidden="true" size={12} />
                        </button>
                      )}
                    </div>
                    );
                  })}
                </div>
              )}
            </div>

          {fxPreview && !isLocked && !isReverseMode && !isDocBacked && (
            <ExchangeDifferenceReview {...{ fxPreview, fxAccounts, fxAccountId, setFxAccountId, fxLabels, setFxLabelsChosen, fxApproved,
              setFxApprovedKey, fxPreviewKey, accounts, baseCurrency, lineKeys, activeDimensions, dimensionNodes, transaction, transactions, formId }} />
          )}

            {!isReverseMode && transaction.id && (
              <AttachmentsPanel
                target={{
                  collection: 'transactions',
                  id: transaction.id,
                  label: `Entry ${transaction.description || transaction.id.slice(0, 8)}`.trim(),
                }}
              />
            )}
            {!isReverseMode && transaction.id && <EntryQuestions transactionId={transaction.id} />}
            {!isReverseMode && transaction.id && <EntryLinks transactionId={transaction.id} />}
          </div>

          {/* Actions footer */}
          <div className="px-6 py-4 bg-[var(--ink)] border-t border-[var(--line)] flex items-center justify-end gap-3 shrink-0">
            <button
              onClick={onClose}
              type="button"
              className="btn-quiet min-h-0 px-4 py-2 text-xs font-semibold"
             aria-label={t('entryLinks.cancel')}>
              {t('entryLinks.cancel')}
            </button>
            <AsyncButton
              role="button"
              variant={isReverseMode ? 'primary' : 'secondary'}
              onClick={handleSave}
              disabled={isLocked}
              loadingText={isReverseMode ? t('transactionEditModalView.postingReversalCorrection') : t('transactionEditModalView.recording')}
              className={cn(
                "px-5 py-2 rounded-xl text-xs font-bold transition-all shadow-md disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)] disabled:shadow-none",
                isReverseMode 
                  ? "bg-[var(--brass)] text-[var(--on-brass)] hover:bg-[var(--brass-hover)] shadow-indigo-600/20" 
                  : "bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--surface)] shadow-zinc-800/15"
              )}
            >
              {isReverseMode ? t('transactionEditModalView.postReversalCorrection') : t('transactionEditModalView.recordSynchronizedChanges')}
            </AsyncButton>
          </div>

        </motion.div>
      </div>
    </AnimatePresence>
  );
}

/** BM-06: the exchange rates this entry was converted at (one, or two on a payment: the document's and the day's). */
function RatesUsed({ metadata }: { metadata?: Record<string, unknown> | null }) {
  const t = useArea(transactionsWords);
  const rates = ((metadata?.ratesUsed as RateUsed[] | undefined) || (metadata?.rateUsed ? [metadata.rateUsed as RateUsed] : []))
    .filter(r => r && typeof r.rate === 'number' && typeof r.currency === 'string');
  if (rates.length === 0) return null;
  return <section aria-label={t('transactionEditModalView.exchangeRatesUsed')} className="text-xs text-[var(--text)] space-y-1">
    <h3 className="font-bold uppercase tracking-wider text-xs text-[var(--muted)]">{t('transactionEditModalView.exchangeRatesUsed')}</h3>
    <ul className="list-disc ps-5">{rates.map(r => <li key={rateUsedId(r)}>{rateUsedText(r)}</li>)}</ul>
  </section>;
}
