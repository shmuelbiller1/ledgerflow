import { RowTable } from '../ui/RowTable';

import { Activity, Database, AlertOctagon, Loader2, RefreshCw, Sliders, Calculator } from 'lucide-react';

import { motion, AnimatePresence } from 'motion/react';

import { cn } from '../../lib/utils';

import { Labelled } from '../ui/Labelled';

import type { SystemCommandCenterModel } from './SystemCommandCenter';
import { planFor } from '../../lib/plans';
import { planSourceText } from '../../lib/planSourceText';
import { percentWidthStyle } from '../../lib/percentBar';
import { adminWords } from '../../locales/areas/admin';
import { settingsAccessWords } from '../../locales/areas/settings-access';
import { useArea } from '../../locales/useArea';
import { screenLocale } from '../../lib/monthTitle';
const planOf = (tenant: { effectivePlan?: string; plan: string | null }): string | null => tenant.effectivePlan ?? tenant.plan;

export function SystemTelemetryPanel({ model }: { model: SystemCommandCenterModel & { telemetry: NonNullable<SystemCommandCenterModel['telemetry']> } }) {
 const t = useArea(adminWords);
 useArea(settingsAccessWords); // the plan-source words come from there
 const { workspacesQuery, showWorkspaces, setOpenWorkspaceId, formatPlatformUsdQuota, formId, telemetry, workspacePolicyWritesAvailable, simulatedQueries, setSimulatedQueries, customKeyRatio, setCustomKeyRatio, bulkSyncing, bulkSyncProgress, bulkSyncTotal, bulkSyncStatusText, startEditing, handleBulkApplyBaseline, globalConfig, setGlobalConfig, globalConfigLoaded, updatingGlobal, handleSaveGlobalConfig, totalErrors } = model;
 return (<div className="xl:col-span-2 space-y-8">
            <p role="status" className="text-sm text-[var(--muted)]">
              {t('systemTelemetryPanel.figuresCounted')}{telemetry.checkedAt && <> {t('systemTelemetryPanel.readAt', { time: new Date(telemetry.checkedAt).toLocaleTimeString(screenLocale()) })}</>}
            </p>
            {/* Stat Cards Row */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
              <div className="bg-[var(--surface)] border border-[var(--line)] p-4 md:p-8 rounded-xl shadow-3xs hover:border-[var(--line)] transition-all duration-300 relative overflow-hidden group">
                <div className="absolute top-0 right-0 p-4 md:p-8 opacity-[0.02] pointer-events-none group-hover:opacity-[0.05] transition-all">
                  <Database aria-hidden="true" size={80} />
                </div>
                <div className="flex items-center gap-3 mb-4">
                  <div className="w-10 h-10 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl flex items-center justify-center">
                    <Database aria-hidden="true" size={18} />
                  </div>
                  <h2 className="text-xs font-black text-[var(--muted)] uppercase tracking-widest">{t('systemTelemetryPanel.workspaces')}</h2>
                </div>
                <p className="text-2xl md:text-4xl font-black font-mono text-[var(--text)] tracking-tight">{(telemetry.total ?? telemetry.tenants.length).toLocaleString(screenLocale())}</p>
                <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider mt-2">{t(workspacesQuery.search ? 'systemTelemetryPanel.matchingSearchOnPage' : 'systemTelemetryPanel.allWorkspacesOnPage', { count: telemetry.tenants.length })}</p>
              </div>

              <div className="bg-[var(--surface)] border border-[var(--line)] p-4 md:p-8 rounded-xl shadow-3xs hover:border-[var(--line)] transition-all duration-300 relative overflow-hidden group">
                <div className="absolute top-0 right-0 p-4 md:p-8 opacity-[0.02] pointer-events-none group-hover:opacity-[0.05] transition-all">
                  <Activity aria-hidden="true" size={80} />
                </div>
                <div className="flex items-center gap-3 mb-4">
                  <div className="w-10 h-10 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl flex items-center justify-center">
                    <Activity aria-hidden="true" size={18} />
                  </div>
                  <h2 className="text-xs font-black text-[var(--muted)] uppercase tracking-widest">{t('systemTelemetryPanel.ledgerEntries')}</h2>
                </div>
                <p className="text-2xl md:text-4xl font-black font-mono text-[var(--text)] tracking-tight">{telemetry.tenants.reduce((sum, tenant) => sum + (tenant.txCount ?? 0), 0).toLocaleString(screenLocale())}</p>
                <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider mt-2">{t('systemTelemetryPanel.inWorkspacesOnPage')}</p>
              </div>

              <div className="bg-[var(--surface)] border border-[var(--line)] p-4 md:p-8 rounded-xl shadow-3xs hover:border-[var(--line)] transition-all duration-300 relative overflow-hidden group">
                <div className="absolute top-0 right-0 p-4 md:p-8 opacity-[0.02] pointer-events-none group-hover:opacity-[0.05] transition-all">
                  <AlertOctagon aria-hidden="true" size={80} />
                </div>
                <div className="flex items-center gap-3 mb-4">
                  <div className="w-10 h-10 bg-[var(--neg)]/10 text-[var(--neg)] rounded-xl flex items-center justify-center">
                    <AlertOctagon aria-hidden="true" size={18} />
                  </div>
                  <h2 className="text-xs font-black text-[var(--muted)] uppercase tracking-widest">{t('systemTelemetryPanel.apiIncidents500')}</h2>
                </div>
                <p className="text-2xl md:text-4xl font-black font-mono text-[var(--neg)] tracking-tight">{totalErrors}</p>
                <p className="text-xs font-bold text-[var(--neg)] uppercase tracking-wider mt-2">{t('systemTelemetryPanel.serverErrorsLiveLog')}</p>
              </div>
            </div>

            {/* Global Pricing Overrides Panel & Bulk Updater */}
            <div className="bg-[var(--contrast-bg)] border border-[var(--line)] text-[var(--contrast-fg)] rounded-xl p-4 md:p-10 shadow-lg relative overflow-hidden">
              <div className="absolute inset-0 technical-grid opacity-[0.03] pointer-events-none" />

              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6 pb-4 border-b border-white/10">
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 bg-[var(--brass)]/10 text-[var(--brass-text)] rounded-xl flex items-center justify-center border border-[var(--brass)]/30">
                    <Sliders aria-hidden="true" size={24} className="text-[var(--brass-text)]" />
                  </div>
                  <div>
                    <h2 className="text-xl font-black uppercase tracking-tight italic">{t('systemTelemetryPanel.globalBaselineBillingMultiplierRegistry')}</h2>
                    <p className="text-xs text-[var(--contrast-fg)]/40 font-bold tracking-widest uppercase mt-1">{t('systemTelemetryPanel.configureStandardFallbackCoefficientsApplied')}</p>
                  </div>
                </div>

                {/* Bulk Synchronization Trigger (Sync all users at once) */}
                <button
                  type="button"
                  disabled={!workspacePolicyWritesAvailable || bulkSyncing || telemetry.tenants.length === 0}
                  onClick={handleBulkApplyBaseline}
                  className="px-4 py-2 bg-[var(--brass)] hover:bg-[var(--brass)] text-[var(--on-brass)] font-black text-xs uppercase tracking-widest rounded-xl shadow-md transition-all flex items-center gap-2 border border-[var(--brass-line)]/30 disabled:opacity-40"
                 aria-label={t('systemTelemetryPanel.syncAllWorkspaces')}>
                  <RefreshCw aria-hidden="true" size={11} className={cn(bulkSyncing && "animate-spin")} />
                  {t('systemTelemetryPanel.syncAllWorkspaces')}
                </button>
              </div>

              {/* Bulk Alignment Progress Indicator */}
              <AnimatePresence>
                {bulkSyncing && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    className="mb-6 p-4 bg-[var(--brass)]/40 border border-[var(--brass)]/30 rounded-xl space-y-3"
                  >
                    <div className="flex justify-between items-center text-xs font-mono">
                      <span className="text-[var(--brass-text)] uppercase font-black tracking-widest text-xs flex items-center gap-2">
                        <Loader2 aria-hidden="true" size={12} className="animate-spin" />
                        {bulkSyncStatusText}
                      </span>
                      <span className="text-[var(--brass-text)] font-bold text-xs">
                        {bulkSyncProgress} / {bulkSyncTotal} ({bulkSyncTotal > 0 ? Math.round((bulkSyncProgress / bulkSyncTotal) * 100) : 0}%)
                      </span>
                    </div>
                    <div className="w-full bg-[var(--surface)] rounded-full h-1.5 overflow-hidden">
                      <div
                        className="bg-[var(--brass)] h-1.5 rounded-full transition-all duration-300"
                        style={percentWidthStyle(bulkSyncTotal > 0 ? (bulkSyncProgress / bulkSyncTotal) * 100 : 0)}
                      />
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {!globalConfigLoaded && <p role="alert" className="text-sm text-[var(--contrast-fg)]">{t('systemTelemetryPanel.globalConfigurationWasNotLoaded')}</p>}
              <form onSubmit={handleSaveGlobalConfig} className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-7 gap-6 items-end">
                {/* Multiplier 1 */}
                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <label htmlFor={`${formId}-credit-multiplier`} className="block text-xs font-bold text-[var(--contrast-fg)]/50 uppercase tracking-widest ml-0.5">
                      {t('systemTelemetryPanel.creditCostMultiplier')}
                    </label>
                    <span className="text-xs font-mono text-[var(--brass-text)] font-bold">{globalConfig.creditCostMultiplier}x</span>
                  </div>
                  <input
                    id={`${formId}-credit-multiplier`}
                    type="range"
                    min="0"
                    max="5"
                    step="0.05"
                    value={globalConfig.creditCostMultiplier}
                    onChange={(e) => setGlobalConfig(prev => ({ ...prev, creditCostMultiplier: Number(e.target.value) }))}
                    className="w-full h-1.5 bg-[var(--surface)]/10 rounded-lg appearance-none cursor-pointer accent-indigo-500 focus:outline-none focus:ring-1 focus:ring-[var(--focus)]"
                  />
                  <div className="flex justify-between text-xs text-[var(--contrast-fg)]/30 font-bold uppercase">
                    <span>{t('systemTelemetryPanel.free')}</span>
                    <span>{t('systemTelemetryPanel.standard10')}</span>
                    <span>{t('systemTelemetryPanel.high50')}</span>
                  </div>
                </div>

                {/* Multiplier 2 */}
                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <label htmlFor={`${formId}-spend-multiplier`} className="block text-xs font-bold text-[var(--contrast-fg)]/50 uppercase tracking-widest ml-0.5">
                      {t('systemTelemetryPanel.platformSpendMultiplier')}
                    </label>
                    <span className="text-xs font-mono text-[var(--brass-text)] font-bold">{globalConfig.quotaCentsMultiplier}x</span>
                  </div>
                  <input
                    id={`${formId}-spend-multiplier`}
                    type="range"
                    min="0"
                    max="5"
                    step="0.05"
                    value={globalConfig.quotaCentsMultiplier}
                    onChange={(e) => setGlobalConfig(prev => ({ ...prev, quotaCentsMultiplier: Number(e.target.value) }))}
                    className="w-full h-1.5 bg-[var(--surface)]/10 rounded-lg appearance-none cursor-pointer accent-indigo-500 focus:outline-none focus:ring-1 focus:ring-[var(--focus)]"
                  />
                  <div className="flex justify-between text-xs text-[var(--contrast-fg)]/30 font-bold uppercase">
                    <span>{t('systemTelemetryPanel.freeSpend')}</span>
                    <span>1.0x</span>
                    <span>{t('systemTelemetryPanel.premium50')}</span>
                  </div>
                </div>

                {/* Self API key credits */}
                <div className="space-y-2">
                  <Labelled labelClassName="block text-xs font-bold text-[var(--contrast-fg)]/50 uppercase tracking-widest ml-0.5" label={t('systemTelemetryPanel.keyOverheadCredits')}>
                    <input
                      type="number"
                      min="0"
                      max="1000"
                      value={globalConfig.customKeyCreditCharge}
                      onChange={(e) => setGlobalConfig(prev => ({ ...prev, customKeyCreditCharge: Number(e.target.value || 0) }))}
                      className="input-field w-full h-11 bg-[var(--surface)]/5 border border-white/10 rounded-xl px-4 text-xs font-mono font-bold text-[var(--contrast-fg)] focus:border-[var(--focus)] outline-none transition-all"
                    />
                  </Labelled>
                  <p className="text-xs text-[var(--contrast-fg)]/30 uppercase font-black">{t('systemTelemetryPanel.standard10PerCall')}</p>
                </div>

                {/* Self API key cents */}
                <div className="space-y-2">
                  <Labelled labelClassName="block text-xs font-bold text-[var(--contrast-fg)]/50 uppercase tracking-widest ml-0.5" label={t('systemTelemetryPanel.keyOverheadCents')}>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      // currency-fixed: USD (platform quotas are billed in US dollars)
                      value={globalConfig.customKeyCentsCharge}
                      onChange={(e) => setGlobalConfig(prev => ({ ...prev, customKeyCentsCharge: Number(e.target.value || 0) }))}
                      className="input-field w-full h-11 bg-[var(--surface)]/5 border border-white/10 rounded-xl px-4 text-xs font-mono font-bold text-[var(--contrast-fg)] focus:border-[var(--focus)] outline-none transition-all"
                    />
                  </Labelled>
                  <p className="text-xs text-[var(--contrast-fg)]/30 uppercase font-black">{t('systemTelemetryPanel.standard0Cents')}</p>
                </div>

                {/* User Limit Cap */}
                <div className="space-y-2">
                  <Labelled labelClassName="block text-xs font-bold text-[var(--contrast-fg)]/50 uppercase tracking-widest ml-0.5" label={t('systemTelemetryPanel.userRegistrationLimit')}>
                    <input
                      type="number"
                      min="1"
                      max="10000"
                      value={globalConfig.maxRegistrationLimit ?? 100}
                      onChange={(e) => setGlobalConfig(prev => ({ ...prev, maxRegistrationLimit: Number(e.target.value || 0) }))}
                      className="input-field w-full h-11 bg-[var(--surface)]/5 border border-white/10 rounded-xl px-4 text-xs font-mono font-bold text-[var(--contrast-fg)] focus:border-[var(--focus)] outline-none transition-all"
                    />
                  </Labelled>
                  <p className="text-xs text-[var(--contrast-fg)]/30 uppercase font-black">{t('systemTelemetryPanel.limitTotalUsers')}</p>
                </div>

                {/* Free Tx Cap */}
                <div className="space-y-2">
                  <Labelled labelClassName="block text-xs font-bold text-[var(--contrast-fg)]/50 uppercase tracking-widest ml-0.5" label={t('systemTelemetryPanel.freeTierTxCap')}>
                    <input
                      type="number"
                      min="1"
                      max="100000"
                      value={globalConfig.freeWorkspaceTxCap ?? 100}
                      onChange={(e) => setGlobalConfig(prev => ({ ...prev, freeWorkspaceTxCap: Number(e.target.value || 0) }))}
                      className="input-field w-full h-11 bg-[var(--surface)]/5 border border-white/10 rounded-xl px-4 text-xs font-mono font-bold text-[var(--contrast-fg)] focus:border-[var(--focus)] outline-none transition-all"
                    />
                  </Labelled>
                  <p className="text-xs text-[var(--contrast-fg)]/30 uppercase font-black">{t('systemTelemetryPanel.capPerFreeWorkspace')}</p>
                </div>

                {/* Submit button */}
                <div className="space-y-2">
                  <button
                    type="submit"
                    disabled={updatingGlobal || !globalConfigLoaded}
                    className="w-full h-11 bg-[var(--brass)] hover:bg-[var(--brass)]/90 text-[var(--on-brass)] rounded-xl font-black text-xs uppercase tracking-widest transition-all shadow-md flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55"
                   aria-label={t('systemTelemetryPanel.saveBaselinePricing')}>
                    {updatingGlobal ? (
                      <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    ) : (
                      t('systemTelemetryPanel.saveBaselinePricing2')
                    )}
                  </button>
                  <div className="flex items-center gap-1.5 justify-center">
                    <input
                      type="checkbox"
                      id={`${formId}-global-bypass`}
                      checked={globalConfig.bypassBilling}
                      onChange={(e) => setGlobalConfig(prev => ({ ...prev, bypassBilling: e.target.checked }))}
                      className="cursor-pointer"
                    />
                    <label htmlFor={`${formId}-global-bypass`} className="text-xs font-black uppercase tracking-wider text-[var(--neg)] cursor-pointer select-none">
                      {t('systemTelemetryPanel.masterBypassFree')}
                    </label>
                  </div>
                </div>
              </form>
            </div>

            {/* Interactive Billing & Profit Simulator Modeler */}
            <div className="bg-[var(--surface)] border border-[var(--line)] rounded-xl p-4 md:p-10 shadow-3xs relative overflow-hidden">
              <div className="absolute inset-0 technical-grid opacity-[0.01] pointer-events-none" />

              <div className="flex items-center gap-3 pb-6 border-b border-[var(--line)] mb-6">
                <div className="w-10 h-10 bg-[var(--brass)]/5 text-[var(--brass-text)] rounded-xl flex items-center justify-center">
                  <Calculator aria-hidden="true" size={18} />
                </div>
                <div>
                  <h2 className="text-lg font-black uppercase tracking-tight italic">{t('systemTelemetryPanel.platformRevenueSurchargeModelerSimulation')}</h2>
                  <p className="text-xs text-[var(--muted)] font-bold tracking-wide uppercase mt-0.5">
                    {t('systemTelemetryPanel.modelMonetizationYieldBasedQuery')}
                  </p>
                </div>
              </div>

              {/* Sliders Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8 mb-8">
                <div className="space-y-4">
                  <div className="flex justify-between items-center">
                    <span className="text-xs font-black uppercase tracking-wider text-[var(--muted)]">{t('systemTelemetryPanel.loadTestQueriesPerMonth')}</span>
                    <span className="text-xs font-mono font-black text-[var(--brass-text)]">{simulatedQueries.toLocaleString(screenLocale())} / mo</span>
                  </div>
                  <input
                    aria-label={t('systemTelemetryPanel.loadTestQueriesPerMonth2')}
                    type="range"
                    min="10000"
                    max="5000000"
                    step="10000"
                    value={simulatedQueries}
                    onChange={(e) => setSimulatedQueries(Number(e.target.value))}
                    className="w-full h-2 bg-[var(--elevated)] rounded-lg appearance-none cursor-pointer accent-[var(--brass)]"
                  />
                  <div className="flex justify-between text-xs text-[var(--muted)] font-bold uppercase">
                    <span>{t('systemTelemetryPanel.10kLow')}</span>
                    <span>{t('systemTelemetryPanel.1mMid')}</span>
                    <span>{t('systemTelemetryPanel.5mHighVolume')}</span>
                  </div>
                </div>

                <div className="space-y-4">
                  <div className="flex justify-between items-center">
                    <span className="text-xs font-black uppercase tracking-wider text-[var(--muted)]">{t('systemTelemetryPanel.proportionCustomKeyUsers')}</span>
                    <span className="text-xs font-mono font-black text-[var(--brass-text)]">{t('systemTelemetryPanel.tenants', { customKeyRatio })}</span>
                  </div>
                  <input
                    aria-label={t('systemTelemetryPanel.proportionCustomKeyUsers2')}
                    type="range"
                    min="0"
                    max="100"
                    step="5"
                    value={customKeyRatio}
                    onChange={(e) => setCustomKeyRatio(Number(e.target.value))}
                    className="w-full h-2 bg-[var(--elevated)] rounded-lg appearance-none cursor-pointer accent-[var(--brass)]"
                  />
                  <div className="flex justify-between text-xs text-[var(--muted)] font-bold uppercase">
                    <span>{t('systemTelemetryPanel.0AllSystemPaid')}</span>
                    <span>{t('systemTelemetryPanel.50SurchargeHybrid')}</span>
                    <span>{t('systemTelemetryPanel.100PureKeySurcharge')}</span>
                  </div>
                </div>
              </div>

              {/* Calculations Matrix results */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 p-6 bg-[var(--ink)] rounded-xl border border-[var(--line)]">
                {/* 1 */}
                <div className="space-y-1">
                  <span className="text-xs font-black text-[var(--muted)] uppercase tracking-widest block">{t('systemTelemetryPanel.estComputeCreditsBurnRate')}</span>
                  <div className="text-xl font-mono font-black text-[var(--text)]">
                    {Math.round(simulatedQueries * (customKeyRatio / 100 * (globalConfig.customKeyCreditCharge) + (1 - customKeyRatio / 100) * 100) * (globalConfig.creditCostMultiplier || 1)).toLocaleString(screenLocale())}
                  </div>
                  <span className="text-xs font-bold text-[var(--muted)] leading-none">{t('systemTelemetryPanel.computeCreditsAllocatedMonthly')}</span>
                </div>

                {/* 2 */}
                <div className="space-y-1 border-[var(--line)] sm:border-l sm:pl-6">
                  <span className="text-xs font-black text-[var(--muted)] uppercase tracking-widest block">{t('systemTelemetryPanel.grossPlatformCentRevenue')}</span>
                  <div className="text-xl font-mono font-black text-[var(--pos)]">
                    {/* currency-fixed: USD (platform quotas are billed in US dollars) */}
                    ${((simulatedQueries * (1 - customKeyRatio / 100) * 0.01 * (globalConfig.quotaCentsMultiplier || 1)) + (simulatedQueries * (customKeyRatio / 100) * (globalConfig.customKeyCentsCharge / 100))).toFixed(2)}
                  </div>
                  <span className="text-xs font-bold text-[var(--muted)] leading-none">{t('systemTelemetryPanel.estimatedRevenuePoolPerMonth')}</span>
                </div>

                {/* 3 */}
                <div className="space-y-1 border-[var(--line)] sm:border-l sm:pl-6">
                  <span className="text-xs font-black text-[var(--muted)] uppercase tracking-widest block">{t('systemTelemetryPanel.systemKeyRoyaltiyYield')}</span>
                  <div className="text-xl font-mono font-black text-[var(--brass-text)]">
                    {t('systemTelemetryPanel.cr', { value: Math.round(simulatedQueries * (customKeyRatio / 100) * globalConfig.customKeyCreditCharge).toLocaleString(screenLocale()) })}
                  </div>
                  <span className="text-xs font-bold text-[var(--muted)] leading-none">{t('systemTelemetryPanel.royaltyFeeExtractedFromBypass')}</span>
                </div>
              </div>
            </div>

            {/* Tenant Registry */}
            <div className="bg-[var(--surface)] border border-[var(--line)] rounded-xl p-4 md:p-8 shadow-3xs relative overflow-hidden">
              <div className="absolute inset-0 technical-grid opacity-[0.01] pointer-events-none" />
              <div className="flex items-center justify-between pb-6 border-b border-[var(--line)] mb-6 flex-wrap gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-2.5 h-6 bg-[var(--surface)] rounded-full" />
                  <div>
                    <h2 className="text-lg font-black uppercase tracking-tight italic">{t('systemTelemetryPanel.multiTenantLedgerMatrix')}</h2>
                    <p className="text-xs text-[var(--muted)] font-bold tracking-wide uppercase mt-0.5">{t('systemTelemetryPanel.openToSee')}</p>
                  </div>
                </div>
                <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); showWorkspaces({ search: (e.currentTarget.elements.namedItem('search') as HTMLInputElement).value.trim(), startAfter: '' }); }}>
                  <Labelled labelClassName="block text-xs font-bold text-[var(--muted)]" label={t('systemTelemetryPanel.findWorkspace')}>
                    <input name="search" type="search" defaultValue={workspacesQuery.search} placeholder={t('systemTelemetryPanel.nameOrId')} className="input-field h-11 w-44 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm" />
                  </Labelled>
                  <button type="submit" className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-xs font-bold">{t('systemTelemetryPanel.find')}</button>
                </form>
              </div>

              <div role="region" aria-label={t('systemTelemetryPanel.scrollableWorkspaceLedgerMatrix')} tabIndex={0} className="overflow-x-auto custom-scrollbar">{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
                <RowTable
caption={t('systemTelemetryPanel.workspaces')}
captionClassName={"sr-only"}
tableClassName={"w-full text-left text-xs"}
headRowClassName={''}
headerRowClassName={"border-b border-[var(--line)] text-[var(--muted)] text-xs font-medium uppercase tracking-wider bg-[var(--ink)]/50"}
bodyClassName={"divide-y divide-ledger-line font-medium text-[var(--text)]"}
rows={telemetry.tenants.map(tenant => ({ tenant,
                        // currency-fixed: USD (platform quotas are billed in US dollars)
                        usedDollars: ((tenant.apiQuotaTotalCentsUsed || 0) / 100).toFixed(2) }))}
rowKey={({ tenant }) => tenant.id}
rowHeaderClassName={'font-normal text-start'}
rowClassName={workspacePolicyWritesAvailable ? "hover:bg-[var(--brass)]/5 cursor-pointer transition-colors group" : "group"}
rowProps={({ tenant }) => workspacePolicyWritesAvailable ? ({ "onClick": () => startEditing(tenant), "title": t('systemTelemetryPanel.clickViewEditLimitsAs') }) : ({})}
emptyRow={<tr>
                        <td colSpan={9} className="py-8 text-center text-[var(--muted)] font-bold uppercase tracking-widest text-xs">
                          {workspacesQuery.search ? t('systemTelemetryPanel.noMatch') : t('systemTelemetryPanel.noWorkspacesDetectedServer')}
                        </td>
                      </tr>}
columns={[
{ header: t('systemTelemetryPanel.workspaceIdentityName'), headClassName: "py-4 px-4", className: "py-4 px-4", cell: ({ tenant }) => (<><div className="font-mono text-xs text-[var(--muted)] font-bold tracking-tight group-hover:text-[var(--brass-text)]">
                                {tenant.id}
                              </div>
                              <div dir="auto" className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mt-0.5 truncate max-w-[200px]">
                                {tenant.deleted ? t('systemTelemetryPanel.beingDeleted', { name: tenant.name || t('systemTelemetryPanel.unnamedWorkspace') }) : tenant.name || t('systemTelemetryPanel.unnamedWorkspace')}
                              </div>
                              <button type="button" aria-label={t('systemTelemetryPanel.openWorkspace', { name: tenant.name || tenant.id })} className="mt-1 min-h-11 text-xs font-bold text-[var(--brass-text)] underline"
                                onClick={e => { e.stopPropagation(); setOpenWorkspaceId(tenant.id); document.getElementById('workspace-detail')?.scrollIntoView?.({ block: 'start' }); }}>
                                {t('systemTelemetryPanel.open')}
                              </button></>) },
{ header: t('grantManagementPanel.plan'), headClassName: "py-4 px-4 text-center", className: "py-4 px-4 text-center", cell: ({ tenant }) => (<><span className={cn(
                                "text-xs px-2 py-0.5 rounded-md font-medium uppercase tracking-wider border",
                                planOf(tenant) === 'enterprise' ? "bg-[var(--brass-soft)] text-[var(--brass-text)] border-[var(--brass-line)]" :
                                planOf(tenant) === 'growth' ? "bg-[var(--pos)]/10 text-[var(--pos)] border-[var(--pos)]/30" :
                                "bg-[var(--ink)] text-[var(--muted)] border-[var(--line)]"
                              )}>
                                {planFor(planOf(tenant)).name}
                              </span>{tenant.planSource && <div className="mt-1 text-xs text-[var(--muted)]">{tenant.stillBilled ? t('systemTelemetryPanel.billedByStripe', { source: planSourceText(tenant.planSource) }) : planSourceText(tenant.planSource)}</div>}</>) },
{ header: t('systemTelemetryPanel.seats'), headClassName: "py-4 px-4 text-right", className: "py-4 px-4 text-right font-mono text-xs font-bold", cell: ({ tenant }) => (tenant.billingBypassed ? t('systemTelemetryPanel.seatsNoLimit', { count: tenant.seatCount ?? 0 }) : tenant.seatLimit == null ? t('systemTelemetryPanel.seatsNotRecorded', { count: tenant.seatCount ?? 0 }) : <bdi dir="ltr">{tenant.seatCount ?? 0} / {tenant.seatLimit}</bdi>) },
{ header: t('systemTelemetryPanel.computeBal'), headClassName: "py-4 px-4 text-right", className: "py-4 px-4 text-right font-mono text-xs text-[var(--brass-text)] font-bold", cell: ({ tenant }) => (tenant.computeCreditBalance?.toLocaleString(screenLocale()) ?? t('systemTelemetryPanel.notSet')) },
{ header: t('systemTelemetryPanel.quota'), headClassName: "py-4 px-4 text-right", className: "py-4 px-4 text-right font-mono text-xs text-[var(--pos)] font-bold", cell: ({ tenant }) => (tenant.apiQuotaMonthlyLimitCents ? formatPlatformUsdQuota(tenant.apiQuotaMonthlyLimitCents) : t('systemTelemetryPanel.notSet')) },
{ header: t('systemTelemetryPanel.used'), headClassName: "py-4 px-4 text-right", className: "py-4 px-4 text-right font-mono text-xs text-[var(--neg)] font-bold", cell: ({ usedDollars }) => (<>${usedDollars}</>) },
{ header: t('systemTelemetryPanel.ledgerEntries'), headClassName: "py-4 px-4 text-right", className: "py-4 px-4 text-right font-mono text-xs text-[var(--muted)]", cell: ({ tenant }) => ((tenant.txCount ?? 0).toLocaleString(screenLocale())) },
{ header: t('systemTelemetryPanel.recentRequests'), headClassName: "py-4 px-4 text-right", className: "py-4 px-4 text-right font-mono text-xs text-[var(--brass-text)]", cell: ({ tenant }) => ((tenant.requestCount || 0).toLocaleString(screenLocale())) },
{ header: t('systemTelemetryPanel.status'), headClassName: "py-4 px-4 text-center", className: "py-4 px-4 text-center", cell: ({ tenant }) => (tenant.errorCount > 0 ? (
                                <span className="bg-amber-5 border border-[var(--warn-line)] text-[var(--warn)] px-2 py-0.5 rounded-lg text-xs font-medium uppercase tracking-wider">
                                  {t('systemTelemetryPanel.warning')}
                                </span>
                              ) : (
                                <span className="bg-[var(--pos)]/10 border border-[var(--pos)]/30 text-[var(--pos)] px-2 py-0.5 rounded-lg text-xs font-medium uppercase tracking-wider group-hover:bg-[var(--brass)] group-hover:text-[var(--on-brass)] group-hover:border-[var(--brass)] transition-all">
                                  {t('systemTelemetryPanel.noRecorded5xx')}
                                </span>
                              )) }
]}
/>
              </div>
              {(workspacesQuery.startAfter || telemetry.nextStartAfter) && (
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <button type="button" disabled={!workspacesQuery.startAfter} onClick={() => showWorkspaces({ ...workspacesQuery, startAfter: '' })} className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-xs font-bold disabled:opacity-40">{t('systemTelemetryPanel.firstPage')}</button>
                  <button type="button" disabled={!telemetry.nextStartAfter} onClick={() => showWorkspaces({ ...workspacesQuery, startAfter: telemetry.nextStartAfter ?? '' })} className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-xs font-bold disabled:opacity-40">{t('systemTelemetryPanel.nextPage')}</button>
                </div>
              )}
            </div>
          </div>);
}
