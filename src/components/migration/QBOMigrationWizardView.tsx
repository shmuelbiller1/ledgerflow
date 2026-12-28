import { RowTable } from '../ui/RowTable';
import { motion, AnimatePresence } from 'motion/react';
import { FileUp, CheckCircle2, Download, Activity, RefreshCw, Loader2, Sparkles } from 'lucide-react';
import { formatCurrency } from '../../lib/utils';
import type { QBOMigrationWizardModel } from './QBOMigrationWizard';

import { BRAND_NAME } from '../../config/brand';
import { migrationWords } from '../../locales/areas/migration';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { stateWord } from '../../lib/stateWord';
export function QBOMigrationWizardView({ readFile, chooseDateOrder, bookCurrency, onClose, withOccurrenceKeys, overlayDialogProps, overlayTitleId, step, setStep, isProcessing, file, readError, isReading, parsedRows, accountMappings, setAccountMappings, accounts, getRootProps, getInputProps, isDragActive, handleLoadSampleQBO, metrics, handleNext }: QBOMigrationWizardModel) {
  const t = useArea(migrationWords);
  return (
    <div {...overlayDialogProps} className="fixed inset-0 z-[600] flex items-center justify-center p-4">
      <motion.div 
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="absolute inset-0 bg-black/60 backdrop-blur-md"
        onClick={onClose}
      />
      
      <motion.div
        initial={{ scale: 0.95, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.95, opacity: 0 }}
        className="relative w-full max-w-4xl bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div className="p-6 md:p-8 border-b border-[var(--line)] bg-[var(--panel)]">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div>
              <div className="inline-flex items-center gap-2 px-3 py-1 bg-[var(--pos)]/10 text-[var(--pos)] rounded-full text-xs font-bold uppercase tracking-widest mb-2">
                <RefreshCw aria-hidden="true" size={14} className={isProcessing ? 'animate-spin' : ''} />
                {t('qBOMigrationWizardView.quickbooksMigrationEngine')}
              </div>
              <h2 id={overlayTitleId} className="text-2xl md:text-3xl font-black text-[var(--text)] tracking-tight">{t('qBOMigrationWizardView.quickbooksSwitcher')}</h2>
              <p className="text-sm text-[var(--muted)] mt-1">{t('qBOMigrationWizardView.importYourHistoricalGeneralLedger')}</p>
            </div>
            
            <div className="flex items-center gap-2 self-end sm:self-center">
              {[1, 2, 3].map(n => (
                <div key={n} className="flex items-center gap-2">
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-xs transition-all ${step >= n ? 'bg-[var(--pos)] text-[var(--on-pos)] shadow-md' : 'bg-[var(--elevated)] text-[var(--muted)]'}`}>
                    {step > n ? <CheckCircle2 aria-hidden="true" size={16} /> : n}
                  </div>
                  {n < 3 && <div className={`w-6 h-0.5 ${step > n ? 'bg-[var(--pos)]' : 'bg-[var(--elevated)]'}`} />}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-6 md:p-8 custom-scrollbar" role="region" aria-label={t('qBOMigrationWizardView.quickbooksSwitcher')} tabIndex={0}>
          <AnimatePresence mode="wait">
            {step === 1 && (
              <motion.div
                key="step1"
                initial={{ opacity: 0, y: 15 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -15 }}
                className="space-y-6"
              >
                <div className="bg-[var(--brass)]/5 border border-[var(--brass)]/20 rounded-xl p-5 flex flex-wrap sm:flex-nowrap gap-4 items-start">
                  <div className="w-10 h-10 rounded-full bg-[var(--brass)]/10 text-[var(--brass-text)] flex items-center justify-center shrink-0">
                    <Download aria-hidden="true" size={20} />
                  </div>
                  <div className="min-w-40 flex-1">
                    <h4 className="font-bold text-[var(--text)] text-sm">{t('qBOMigrationWizardView.quickbooksExportInstructions')}</h4>
                    <p className="text-xs text-[var(--muted)] mt-1 leading-relaxed">
                      {fillNodes(t('qBOMigrationWizardView.quickbooksOnlineDesktopNavigateExport'), { reportsRarrGeneralLedger: <strong>{t('qBOMigrationWizardView.reportsGeneralLedgerTransactionDetail')}</strong>, csv: <strong>{t('qBOMigrationWizardView.csv')}</strong>, xlsx: <strong>{t('qBOMigrationWizardView.xlsx')}</strong> })}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleLoadSampleQBO}
                    className="px-3 py-1.5 bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all shadow-xs shrink-0 cursor-pointer"
                   aria-label={t('qBOMigrationWizardView.trySampleExport')}>
                    <Sparkles aria-hidden="true" size={14} /> {t('qBOMigrationWizardView.trySampleExport')}
                  </button>
                </div>

                <div 
                  {...getRootProps()} 
                  className={`border-2 border-dashed rounded-2xl p-10 text-center transition-all cursor-pointer ${
                    isDragActive ? 'border-[var(--pos)]/30 bg-[var(--pos)]/10' : 'border-[var(--line)] hover:border-[var(--brass-line)] hover:bg-[var(--surface)]/50'
                  }`}
                >
                  <input className="input-field" {...getInputProps()} aria-label={t('qBOMigrationWizardView.uploadQuickbooksExport')} />
                  <div className="w-16 h-16 bg-[var(--elevated)] rounded-full flex items-center justify-center mx-auto mb-4 text-[var(--faint)]">
                    <FileUp aria-hidden="true" size={32} />
                  </div>
                  <h3 className="text-base font-bold text-[var(--text)] mb-1">
                    {file ? file.name : t('qBOMigrationWizardView.dropYourQuickbooksFileHere')}
                  </h3>
                  <p className="text-xs text-[var(--muted)]">{t('qBOMigrationWizardView.supportsCsvXlsxExportsOlder')}</p>
                  
                  {file && !readError && (
                    <div role="status" aria-busy={isReading || undefined} className="mt-4 inline-flex items-center gap-2 px-4 py-1.5 bg-[var(--pos)]/10 text-[var(--pos)] rounded-full text-xs font-bold border border-[var(--pos)]/30/20">
                      {isReading ? (
                        <>
                          <Loader2 aria-hidden="true" size={14} className="animate-spin" />
                          {t('qBOMigrationWizardView.reading', { name: file.name })}
                        </>
                      ) : (
                        <>
                          <CheckCircle2 aria-hidden="true" size={14} />
                          {t('qBOMigrationWizardView.transactionsParsedReadyMapping', { count: parsedRows.length })}
                        </>
                      )}
                    </div>
                  )}
                  {/* J-11 (#903): a refused file is refused in words, in the dialog — with what to do
                      next — and nothing read from an earlier file is left actionable. */}
                  {readError && (
                    <div role="alert" className="mt-4 mx-auto max-w-xl text-left px-4 py-3 bg-[var(--neg)]/10 border border-[var(--neg)]/30/30 rounded-xl">
                      <p className="text-xs font-bold text-[var(--neg)]">{readError}</p>
                      <p className="text-xs text-[var(--muted)] mt-1">
                        {fillNodes(t('qBOMigrationWizardView.nothingFromEarlierFileBeing'), { trySampleExport: <strong>{t('qBOMigrationWizardView.trySampleExport')}</strong> })}
                      </p>
                    </div>
                  )}
                </div>

                {parsedRows.length > 0 && (
                  <div className="p-4 bg-[var(--panel)] rounded-xl border border-[var(--line)]">
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{t('qBOMigrationWizardView.previewParsedDataFirst3')}</span>
                      <span className="text-xs font-mono font-bold text-[var(--brass-text)]">{t('qBOMigrationWizardView.totalRows', { count: parsedRows.length })}</span>
                    </div>
                    {readFile?.facts.datesAmbiguous && (
                      <label className="mb-3 flex flex-wrap items-center gap-2 text-xs text-[var(--text)]">
                        {t('qBOMigrationWizardView.dateOrder')}
                        <select value={readFile.order} onChange={e => chooseDateOrder(e.target.value === 'day' ? 'day' : 'month')} className="input-field min-h-11 text-xs">
                          <option value="month">{t('qBOMigrationWizardView.monthFirst')}</option>
                          <option value="day">{t('qBOMigrationWizardView.dayFirst')}</option>
                        </select>
                      </label>
                    )}
                    {!!readFile?.facts.listedTwice && <p className="mb-2 text-xs text-[var(--muted)]">{t('qBOMigrationWizardView.listedTwice', { count: readFile.facts.listedTwice })}</p>}
                    {!!readFile?.facts.openingRows && <p className="mb-2 text-xs text-[var(--warn)]">{t('qBOMigrationWizardView.openingRows', { count: readFile.facts.openingRows })}</p>}
                    <div className="overflow-x-auto">
                      <RowTable
caption={t('qBOMigrationWizardView.sampleQuickbooksExport')}
captionClassName={"sr-only"}
tableClassName={"w-full text-left text-xs border-collapse"}
headRowClassName={''}
headerRowClassName={"border-b border-[var(--line)] text-[var(--muted)]"}
bodyClassName={"divide-y divide-[var(--line)]"}
rows={withOccurrenceKeys(parsedRows.slice(0, 3), row => JSON.stringify(row))}
rowKey={({ key }) => key}
rowHeaderClassName={'font-normal text-start'}
columns={[
{ header: t('qBOMigrationWizardView.date'), headClassName: "p-2 font-semibold", className: "p-2 font-mono", cell: ({ item: r }) => (r.date) },
{ header: "Payee/Memo", headClassName: "p-2 font-semibold", className: "p-2 truncate max-w-[200px]", cell: ({ item: r }) => (r.payee || r.memo) },
{ header: t('qBOMigrationWizardView.debit'), headClassName: "p-2 font-semibold", className: "p-2 font-medium", cell: ({ item: r }) => [...new Set(r.lines.filter(line => line.amountCents > 0).map(line => line.account))].join(', ') },
{ header: t('qBOMigrationWizardView.credit'), headClassName: "p-2 font-semibold", className: "p-2 font-medium", cell: ({ item: r }) => [...new Set(r.lines.filter(line => line.amountCents < 0).map(line => line.account))].join(', ') },
{ header: t('qBOMigrationWizardView.amount'), headClassName: "p-2 font-semibold text-end", className: "p-2 text-end font-mono", cell: ({ item: r }) => formatCurrency(r.lines.reduce((sum, line) => sum + Math.max(line.amountCents, 0), 0), bookCurrency) }
]}
/>
                    </div>
                  </div>
                )}
              </motion.div>
            )}

            {step === 2 && (
              <motion.div
                key="step2"
                initial={{ opacity: 0, y: 15 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -15 }}
                className="space-y-6"
              >
                <div>
                  <h3 className="text-lg font-bold text-[var(--text)]">{t('qBOMigrationWizardView.chartAccountsMapping')}</h3>
                  <p className="text-xs text-[var(--muted)] mt-0.5">
                    {t('qBOMigrationWizardView.matchAccountsFromYourQuickbooks', { product: BRAND_NAME })}
                  </p>
                </div>

                <div className="relative border border-[var(--line)] rounded-xl overflow-x-auto bg-[var(--panel)]">
                  <RowTable
caption={t('qBOMigrationWizardView.chartAccountsMapping2')}
captionClassName={"sr-only"}
tableClassName={"w-full text-left text-xs border-collapse"}
headRowClassName={''}
headerRowClassName={"border-b border-[var(--line)] bg-[var(--surface)] text-[var(--muted)]"}
bodyClassName={"divide-y divide-[var(--line)]"}
rows={accountMappings.map((m, idx) => ({ m, idx }))}
rowKey={({ m }) => m.qbAccount}
rowHeaderClassName={'font-normal text-start'}
rowClassName={"hover:bg-[var(--surface)] transition-colors"}
columns={[
{ header: t('qBOMigrationWizardView.quickbooksAccount'), headClassName: "p-3 font-bold uppercase tracking-wider", className: "p-3 font-bold text-[var(--text)]", cell: ({ m }) => (m.qbAccount) },
{ header: t('qBOMigrationWizardView.categoryType'), headClassName: "p-3 font-bold uppercase tracking-wider", className: "p-3", cell: ({ m, idx }) => (m.targetAccountId === '__create_new__'
                              ? <select aria-label={t('qBOMigrationWizardView.kindOfAccount', { qbAccount: m.qbAccount })} value={m.detectedType} className="input-field min-h-11 text-xs"
                                  onChange={e => setAccountMappings(accountMappings.map((other, at) => (at === idx ? { ...other, detectedType: e.target.value as typeof m.detectedType } : other)))}>
                                  {(['asset', 'liability', 'equity', 'income', 'expense'] as const).map(kind => <option key={kind} value={kind}>{stateWord(kind)}</option>)}
                                </select>
                              : stateWord(accounts.find(a => a.id === m.targetAccountId)?.type ?? m.detectedType)) },
{ header: t('qBOMigrationWizardView.txCount'), headClassName: "p-3 font-bold uppercase tracking-wider text-center", className: "p-3 text-center font-mono text-[var(--muted)]", cell: ({ m }) => (m.txCount) },
{ header: <>{t('qBOMigrationWizardView.targetAccount', { product: BRAND_NAME })}</>, headClassName: "p-3 font-bold uppercase tracking-wider", className: "p-3", cell: ({ m, idx }) => (<select aria-label={t('qBOMigrationWizardView.targetAccount2', { qbAccount: m.qbAccount })}
                              value={m.targetAccountId}
                              onChange={(e) => {
                                const newMappings = [...accountMappings];
                                newMappings[idx].targetAccountId = e.target.value;
                                setAccountMappings(newMappings);
                              }}
                              className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded-lg px-3 py-1.5 text-xs text-[var(--text)] focus:outline-none focus:border-[var(--focus)] font-medium"
                            >
                              <option value="__create_new__">{t('qBOMigrationWizardView.createNewAccount', { qbAccount: m.qbAccount })}</option>
                              <optgroup label={t('qBOMigrationWizardView.existingAccounts')}>
                                {accounts.map(a => (
                                  <option key={a.id} value={a.id}>
                                    {a.code ? `[${a.code}] ` : ''}{a.name} ({stateWord(a.type)})
                                  </option>
                                ))}
                              </optgroup>
                            </select>) }
]}
/>
                </div>
              </motion.div>
            )}

            {step === 3 && (
              <motion.div
                key="step3"
                initial={{ opacity: 0, y: 15 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -15 }}
                className="space-y-6 text-center py-4"
              >
                <div className="w-16 h-16 bg-[var(--pos)]/10 text-[var(--pos)] rounded-full flex items-center justify-center mx-auto shadow-lg shadow-emerald-500/10">
                  <Activity aria-hidden="true" size={32} />
                </div>
                <div>
                  <h3 className="text-2xl font-black text-[var(--text)] tracking-tight">{t('qBOMigrationWizardView.integrityVerificationComplete')}</h3>
                  <p className="text-sm text-[var(--muted)] max-w-md mx-auto mt-1">
                    {fillNodes(t('qBOMigrationWizardView.weParsedSpanning'), { part: <strong>{t('qBOMigrationWizardView.transactions', { txCount: metrics.txCount })}</strong>, part2: <strong>{t('qBOMigrationWizardView.accounts', { accountCount: metrics.accountCount })}</strong> })}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 max-w-lg mx-auto gap-3 text-left">
                  <div className="p-4 bg-[var(--panel)] rounded-xl border border-[var(--line)]">
                    <div className="text-xs text-[var(--muted)] font-bold uppercase tracking-wider mb-1">{t('qBOMigrationWizardView.totalDebits')}</div>
                    <div className="text-lg font-mono font-bold text-[var(--text)] tabular-nums">
                      {formatCurrency(metrics.totalDebitCents, bookCurrency)}
                    </div>
                  </div>
                  <div className="p-4 bg-[var(--panel)] rounded-xl border border-[var(--line)]">
                    <div className="text-xs text-[var(--muted)] font-bold uppercase tracking-wider mb-1">{t('qBOMigrationWizardView.totalCredits')}</div>
                    <div className="text-lg font-mono font-bold text-[var(--text)] tabular-nums">
                      {formatCurrency(metrics.totalCreditCents, bookCurrency)}
                    </div>
                  </div>
                  <div className="p-4 bg-[var(--panel)] rounded-xl border border-[var(--line)]">
                    <div className="text-xs text-[var(--muted)] font-bold uppercase tracking-wider mb-1">{t('qBOMigrationWizardView.trialBalanceNet')}</div>
                    <div className={`text-lg font-mono font-bold ${metrics.isBalanced ? 'text-[var(--pos)]' : 'text-[var(--warn)]'} tabular-nums`}>
                      {formatCurrency(metrics.netCents, bookCurrency)}
                    </div>
                  </div>
                </div>

                <div className="p-4 bg-[var(--pos)]/5 border border-[var(--pos)]/30/20 rounded-xl max-w-lg mx-auto text-left flex items-center gap-3">
                  <CheckCircle2 aria-hidden="true" className="w-5 h-5 text-[var(--pos)] shrink-0" />
                  <span className="text-xs text-[var(--text)] font-medium">
                    {t('qBOMigrationWizardView.readyCommitTransactionsIntoDouble')}
                  </span>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Footer Controls */}
        <div className="p-5 border-t border-[var(--line)] bg-[var(--panel)] flex justify-between items-center">
          <button
            type="button"
            onClick={step === 1 ? onClose : () => setStep(step - 1)}
            disabled={isProcessing}
            aria-busy={isProcessing || undefined}
            className="px-5 py-2.5 font-bold text-xs text-[var(--muted)] hover:text-[var(--text)] transition-colors cursor-pointer disabled:opacity-50"
          >
            {step === 1 ? t('qBOMigrationWizardView.cancel') : t('qBOMigrationWizardView.back')}
          </button>
          
          <button
            type="button"
            onClick={handleNext}
            disabled={isProcessing || (step === 1 && parsedRows.length === 0)}
            aria-busy={isProcessing || undefined}
            className="px-6 py-2.5 btn-tonal disabled:opacity-50 rounded-xl text-xs font-bold transition-all shadow-md flex items-center gap-2 cursor-pointer">
            {isProcessing ? (
              <><Loader2 aria-hidden="true" size={16} className="animate-spin" /> {t('qBOMigrationWizardView.importingTransactions')}</>
            ) : (
              step === 3 ? t('qBOMigrationWizardView.commitImportLedger') : t('qBOMigrationWizardView.continue')
            )}
          </button>
        </div>
      </motion.div>
    </div>
  );
}
