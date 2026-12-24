import React, { useState, useId } from 'react';
import { useUIStore } from '../../../stores/useUIStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useTransactionActions } from '../../../hooks/useTransactionActions';
import { saveWorkspaceSettings } from '../../../lib/workspaceSettingsSave';
import { APP_TABS, SYSTEM_GLOSSARY } from '../../../config/registry';
import { Sliders, Eye, EyeOff, Search, Save, Calendar, Globe, Check, SlidersHorizontal, FolderLock, Plus, Trash2, AlertTriangle, Zap } from 'lucide-react';
import { toast } from 'sonner';
import AsyncButton from '../../ui/AsyncButton';
import { useTimeout } from '../../../hooks/useTimeout';
import { Labelled } from '../../ui/Labelled';
import { settingsRulesWords } from '../../../locales/areas/settings-rules';
import { useArea } from '../../../locales/useArea';

export default function BlueprintSettings() {
  const t = useArea(settingsRulesWords);
  const settingsId = useId();
  const language = useUIStore(state => state.language);
  const hiddenTabs = useUIStore(state => state.hiddenTabs);
  const toggleTabVisibility = useUIStore(state => state.toggleTabVisibility);
  const lexiconOverrides = useUIStore(state => state.lexiconOverrides);
  const setLexiconOverride = useUIStore(state => state.setLexiconOverride);
  useUIStore(state => state.resetLexiconOverrides);

  const currentWorkspaceId = useAuthStore(state => state.currentWorkspaceId);
  const txActions = useTransactionActions();

  // Read lockDate and actions from ledger store
  const lockDate = useLedgerStore(state => state.lockDate);
  const baseCurrency = useLedgerStore(state => state.baseCurrency);
  const setBaseCurrency = useLedgerStore(state => state.setBaseCurrency);

  // Local state for customized inputs
  const [lexiconSearch, setLexiconSearch] = useState('');
  const [selectedLockDate, setSelectedLockDate] = useState(lockDate || '');
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editValEn, setEditValEn] = useState('');
  const [editValHe, setEditValHe] = useState('');

  // Active workspace & ledger accounts mapping state
  const workspaces = useAuthStore(state => state.workspaces);
  const currentWorkspace = workspaces.find(w => w.id === currentWorkspaceId);
  const accounts = useLedgerStore(state => state.accounts);

  const [mappings, setMappings] = useState<Record<string, string>>({});
  const [newCatName, setNewCatName] = useState('');
  const [newCatAccountId, setNewCatAccountId] = useState('');
  const [, setIsSavingMappings] = useState(false);
  useState(false);
  const { setSafeTimeout } = useTimeout();

  // Sync mappings with workspace document
  React.useEffect(() => {
    if (currentWorkspace) {
      setSafeTimeout(() => setMappings(currentWorkspace.defaultAccountMappings || {}), 0);
    }
  }, [currentWorkspaceId, currentWorkspace, setSafeTimeout]);

  const handleUpdateMappingField = (key: string, value: string) => {
    setMappings(prev => ({ ...prev, [key]: value }));
  };

  const handleRemoveCategoryMapping = (key: string) => {
    setMappings(prev => {
      const updated = { ...prev };
      delete updated[key];
      return updated;
    });
  };

  const handleAddCategoryMapping = () => {
    if (!newCatName.trim()) {
      toast.error(t('blueprintSettings.categoryTitleRequired'), { description: t('blueprintSettings.pleaseSpecifyCategoryName') });
      return;
    }
    if (!newCatAccountId) {
      toast.error(t('blueprintSettings.accountRequired'), { description: t('blueprintSettings.pleaseSelectLedgerAccount') });
      return;
    }
    const cleanKey = newCatName.trim().toLowerCase();
    setMappings(prev => ({ ...prev, [cleanKey]: newCatAccountId }));
    setNewCatName('');
    setNewCatAccountId('');
    toast.success(t('blueprintSettings.categoryMappingStaged'), {
      description: t('blueprintSettings.ruleCategoryStagedClickSave', { cleanKey })
    });
  };

  const handleSaveMappings = async () => {
    if (!currentWorkspaceId) return;
    setIsSavingMappings(true);
    try {
      await saveWorkspaceSettings(currentWorkspaceId, { defaultAccountMappings: mappings });
      toast.success(t('blueprintSettings.ingestionMappingsActive'), {
        description: t('blueprintSettings.defaultTransactionSplitFallbackRouting')
      });
    } catch (err) {
      console.error("Failed to commit default account mappings:", err);
      toast.error(t('blueprintSettings.savingFailed'), { description: (err as Error).message || String(err) });
    } finally {
      setIsSavingMappings(false);
    }
  };

  const renderAccountOptions = () => {
    const groups: Record<string, typeof accounts> = {};
    accounts.forEach(acc => {
      const type = acc.type || 'other';
      if (!groups[type]) groups[type] = [];
      groups[type].push(acc);
    });

    return (
      <>
        <option value="">{t('blueprintSettings.chooseAccount')}</option>
        {Object.keys(groups).map(type => (
          <optgroup key={type} label={type.substring(0, 1).toUpperCase() + type.substring(1) + 's'} className="font-bold text-xs">
            {groups[type].map(acc => (
              <option key={acc.id} value={acc.id}>
                {acc.code ? `${acc.code} — ` : ''}{acc.name}
              </option>
            ))}
          </optgroup>
        ))}
      </>
    );
  };

  // Save the custom lock date
  const handleSaveLockDate = async () => {
    if (selectedLockDate) {
      await txActions.handleCloseMonth(selectedLockDate);
    } else {
      // Reopening needs a reason and the right role: it is done in Month-End Close.
      toast.info(t('blueprintSettings.reopenClosedPeriodUseMonth'));
      useUIStore.getState().setActiveTab('month-end-close');
    }
  };

  // Switch workspace currency. `workspace.settings` decides whether it may change at all: before a document exists
  // it is a setting, afterwards it is a migration of every stored amount, and the command refuses it.
  const handleSaveCurrency = async (curr: string) => {
    if (currentWorkspaceId) {
       try {
         await saveWorkspaceSettings(currentWorkspaceId, { currency: curr });
       } catch (err) {
         console.error("Failed to persist currency:", err);
         toast.error(t('blueprintSettings.currencyNotChanged', { reason: err instanceof Error ? err.message : String(err) }));
         return;
       }
    }
    setBaseCurrency(curr);

    // Custom label trick: override the DollarSign default or app symbols
    setLexiconOverride('currencySymbol', 'en', curr === 'ILS' ? '₪' : curr === 'EUR' ? '€' : curr === 'GBP' ? '£' : '$');
    toast.success(t('blueprintSettings.coreCurrencyRecalibrated'), {
      description: t('blueprintSettings.unifiedLedgerValuesMappedUnder', { curr })
    });
  };

  // Glossary keys search
  const filteredGlossary = Object.keys(SYSTEM_GLOSSARY).filter(key => 
    key.toLowerCase().includes(lexiconSearch.toLowerCase()) || 
    SYSTEM_GLOSSARY[key].en.toLowerCase().includes(lexiconSearch.toLowerCase()) || 
    (SYSTEM_GLOSSARY[key].he && SYSTEM_GLOSSARY[key].he.toLowerCase().includes(lexiconSearch.toLowerCase()))
  );

  const startEditingGlossary = (key: string) => {
    const enVal = lexiconOverrides[key]?.en || SYSTEM_GLOSSARY[key].en;
    const heVal = lexiconOverrides[key]?.he || SYSTEM_GLOSSARY[key].he || '';
    setEditingKey(key);
    setEditValEn(enVal);
    setEditValHe(heVal);
  };

  const saveGlossaryOverride = (key: string) => {
    setLexiconOverride(key, 'en', editValEn);
    if (SYSTEM_GLOSSARY[key].he) {
      setLexiconOverride(key, 'he', editValHe);
    }
    setEditingKey(null);
    toast.success(t('blueprintSettings.glossaryWordOverestimated'), {
      description: t('blueprintSettings.updatedReflectCustomizedVisualTerminology', { key })
    });
  };

  return (
    <div className="space-y-12">
      {/* 1. Global Accounting Controls */}
      <div className="ledger-card p-4 md:p-10 bg-[var(--surface)] border border-[var(--line)] shadow-sm space-y-10">
        <div className="flex items-center gap-4 mb-6">
          <div className="w-12 h-12 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl flex items-center justify-center">
            <SlidersHorizontal aria-hidden="true" size={22} />
          </div>
          <div>
            <h2 className="text-xl font-bold text-[var(--text)] tracking-tight uppercase tracking-widest">{t('blueprintSettings.baseLedgerVariables')}</h2>
            <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-[0.2em] mt-0.5">{t('blueprintSettings.coreAccountingConfigurations')}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-10">
          {/* Base Currency Selector */}
          <div role="group" aria-labelledby={`${settingsId}-base-currency`} className="space-y-4">
            <span id={`${settingsId}-base-currency`} className="text-xs font-black uppercase text-[var(--text)] tracking-widest flex items-center gap-2">
              <Globe aria-hidden="true" size={13} className="text-[var(--muted)]" />
              {t('blueprintSettings.institutionalBaseCurrency')}
            </span>
            <p className="text-xs text-[var(--muted)] leading-relaxed">
              {t('blueprintSettings.standardizeLedgerCurrencyCodesAcross')}
            </p>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 bg-[var(--surface)] p-1.5 rounded-xl border border-[var(--line)]">
              {['USD', 'EUR', 'GBP', 'ILS', 'JPY', 'CAD'].map(curr => (
                <button
                  key={curr}
                  aria-pressed={baseCurrency === curr}
                  type="button"
                  onClick={() => handleSaveCurrency(curr)}
                  className="option-state min-h-11 py-2 text-xs font-medium rounded-lg border border-transparent text-[var(--muted)] hover:bg-[var(--elevated)] hover:text-[var(--text)]"
                >
                  {curr}
                </button>
              ))}
            </div>
          </div>

          {/* Ledger Hard Period Lock */}
          <div className="space-y-4">
            <label htmlFor={`${settingsId}-closing-date`} className="text-xs font-black uppercase text-[var(--text)] tracking-widest flex items-center gap-2">
              <FolderLock aria-hidden="true" size={13} className="text-[var(--muted)]" />
              {t('blueprintSettings.accountingClosingDate')}
            </label>
            <p className="text-xs text-[var(--muted)] leading-relaxed">
              {t('blueprintSettings.restrictMutationsPreDatingItems')}
            </p>
            <div className="flex gap-3">
              <div className="relative flex-1">
                <input
                  id={`${settingsId}-closing-date`}
                  type="date"
                  value={selectedLockDate}
                  onChange={(e) => setSelectedLockDate(e.target.value)}
                  className="input-field w-full bg-[var(--surface)] hover:bg-[var(--ink)] border border-[var(--line)] focus:border-[var(--line)] focus:outline-none p-3 ps-10 rounded-xl text-xs font-bold tracking-wider"
                />
                <Calendar aria-hidden="true" size={13} className="absolute start-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
              </div>
              <AsyncButton
                type="button"
                onClick={handleSaveLockDate}
                loadingText={t('blueprintSettings.applying')}
                className="px-6 bg-[var(--contrast-bg)] hover:brightness-95 text-[var(--contrast-fg)] rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-2 transition-all self-stretch"
              >
                <Check aria-hidden="true" size={13} />
                {t('blueprintSettings.apply')}
              </AsyncButton>
            </div>
          </div>
        </div>
      </div>

      {/* Ingestion Pipeline Mappings */}
      <div className="ledger-card p-4 md:p-10 bg-[var(--surface)] border border-[var(--line)] shadow-sm space-y-10 animate-fade-in">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--line)] pb-6">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl flex items-center justify-center shadow-lg shadow-zinc-900/10">
              <Zap aria-hidden="true" size={20} className="text-[var(--warn)]" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-[var(--text)] tracking-tight uppercase tracking-widest font-display">{t('blueprintSettings.ruleIngestionArchitecture')}</h2>
              <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-[0.2em] mt-0.5">{t('blueprintSettings.automatedAccountsFallbackMappings')}</p>
            </div>
          </div>
          
          <AsyncButton
            type="button"
            onClick={handleSaveMappings}
            loadingText={t('blueprintSettings.syncing')}
            className="px-6 py-3 bg-[var(--contrast-bg)] hover:brightness-95 disabled:bg-[var(--muted)] text-[var(--contrast-fg)] rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-2 transition-all self-stretch sm:self-auto justify-center"
          >
            <Save aria-hidden="true" size={12} />
            {t('blueprintSettings.saveMappings')}
          </AsyncButton>
        </div>

        {/* Global Warnings if fallbacks are missing */}
        {(!mappings['expense'] || !mappings['asset']) && (
          <div className="p-5 bg-[var(--warn-soft)] rounded-xl border border-[var(--warn-line)] flex items-start gap-3.5">
            <AlertTriangle aria-hidden="true" className="text-[var(--warn)] shrink-0 mt-0.5" size={16} />
            <div className="space-y-1">
              <h3 className="text-xs font-bold text-[var(--warn)] uppercase tracking-wider">{t('blueprintSettings.unmappedFallbackWarnings')}</h3>
              <p className="text-xs text-[var(--warn)] leading-relaxed font-semibold uppercase tracking-wide">
                {t('blueprintSettings.transactionsUploadedViaApiScanned')}
              </p>
            </div>
          </div>
        )}

        {/* Fallback Inputs */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
          {/* Debit Fallback (Expense) */}
          <div className="space-y-3 p-6 bg-[var(--ink)]/50 rounded-xl border border-[var(--line)]">
            <label htmlFor={`${settingsId}-debit-fallback`} className="text-xs font-black uppercase text-[var(--text)] tracking-widest flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-[var(--neg)] animate-pulse" />
              {t('blueprintSettings.debitFallbackAccountExpense')}
            </label>
            <p className="text-xs text-[var(--muted)] font-bold uppercase tracking-wide">
              {t('blueprintSettings.defaultLedgerSubaccountSelectedTransaction')}
            </p>
            <select
              id={`${settingsId}-debit-fallback`}
              value={mappings['expense'] || ''}
              onChange={(e) => handleUpdateMappingField('expense', e.target.value)}
              className="input-field w-full bg-[var(--surface)] border border-[var(--line)] focus:border-[var(--line)] focus:outline-none p-3.5 rounded-xl text-xs font-bold tracking-wider cursor-pointer"
            >
              {renderAccountOptions()}
            </select>
          </div>

          {/* Credit Fallback (Asset) */}
          <div className="space-y-3 p-6 bg-[var(--ink)]/50 rounded-xl border border-[var(--line)]">
            <label htmlFor={`${settingsId}-credit-fallback`} className="text-xs font-black uppercase text-[var(--text)] tracking-widest flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-[var(--pos)] animate-pulse" />
              {t('blueprintSettings.creditFallbackAccountAsset')}
            </label>
            <p className="text-xs text-[var(--muted)] font-bold uppercase tracking-wide">
              {t('blueprintSettings.defaultLedgerAssetCashSubaccount')}
            </p>
            <select
              id={`${settingsId}-credit-fallback`}
              value={mappings['asset'] || ''}
              onChange={(e) => handleUpdateMappingField('asset', e.target.value)}
              className="input-field w-full bg-[var(--surface)] border border-[var(--line)] focus:border-[var(--line)] focus:outline-none p-3.5 rounded-xl text-xs font-bold tracking-wider cursor-pointer"
            >
              {renderAccountOptions()}
            </select>
          </div>
        </div>

        {/* Category Specific Overrides */}
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[var(--line)] pb-4">
            <h3 className="text-xs font-black text-[var(--text)] uppercase tracking-widest">{t('blueprintSettings.categorySpecificRoutingExclusions')}</h3>
            <span className="text-xs font-mono font-bold uppercase tracking-wider text-[var(--muted)]">
              {t('blueprintSettings.rulesRegistered', { count: Object.keys(mappings).filter(k => k !== 'expense' && k !== 'asset').length })}
            </span>
          </div>

          <div className="space-y-4 max-h-64 overflow-y-auto custom-scrollbar p-1">
            {Object.keys(mappings)
              .filter(k => k !== 'expense' && k !== 'asset')
              .map(categoryKey => {
                const mappedAccountId = mappings[categoryKey];
                const matchingAccount = accounts.find(a => a.id === mappedAccountId);
                return (
                  <div key={categoryKey} className="flex items-center justify-between gap-4 p-4 hover:bg-[var(--ink)] border border-[var(--line)] rounded-xl transition-all">
                    <div className="flex items-center gap-3">
                      <div className="px-3 py-1.5 bg-[var(--surface)] text-[var(--text)] rounded-xl text-xs font-bold uppercase tracking-wider font-mono">
                        {categoryKey}
                      </div>
                      <div className="flex items-center gap-2 text-xs font-bold text-[var(--muted)]">
                        <span>→</span>
                        <span className="text-[var(--text)] font-display">
                          {matchingAccount ? `${matchingAccount.name} (${matchingAccount.type.toUpperCase()})` : t('blueprintSettings.unknownAccount')}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      aria-label={t('blueprintSettings.deleteCategoryMappingRule', { categoryKey })}
                      onClick={() => handleRemoveCategoryMapping(categoryKey)}
                      className="p-2 text-[var(--muted)] hover:text-[var(--neg)] hover:bg-[var(--neg)]/10 rounded-xl transition-all cursor-pointer"
                      title={t('blueprintSettings.deleteCategoryMappingRule2')}
                    >
                      <Trash2 aria-hidden="true" size={14} />
                    </button>
                  </div>
                );
              })}

            {Object.keys(mappings).filter(k => k !== 'expense' && k !== 'asset').length === 0 && (
              <div className="py-6 text-center text-xs font-bold text-[var(--muted)] uppercase tracking-widest leading-relaxed">
                {t('blueprintSettings.noCategorySpecificOverridesConfigured')}
              </div>
            )}
          </div>

          {/* Add Option Form */}
          <div className="pt-4 border-t border-[var(--line)] grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
            <div className="space-y-2">
              <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-wider" label={t('blueprintSettings.categoryNameLowerCaseMatch')}>
                <input
                  type="text"
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  placeholder={t('blueprintSettings.eGSoftwareRentUtilities')}
                  className="input-field w-full bg-[var(--surface)] hover:bg-[var(--ink)] border border-[var(--line)] focus:border-[var(--line)] focus:outline-none p-3 rounded-xl text-xs font-bold tracking-wider"
                />
              </Labelled>
            </div>
            <div className="space-y-2">
              <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-wider" label={t('blueprintSettings.debitOverrideAccount')}>
                <select
                  value={newCatAccountId}
                  onChange={(e) => setNewCatAccountId(e.target.value)}
                  className="input-field w-full bg-[var(--surface)] hover:bg-[var(--ink)] border border-[var(--line)] focus:border-[var(--line)] focus:outline-none p-3 rounded-xl text-xs font-bold tracking-wider cursor-pointer"
                >
                  {renderAccountOptions()}
                </select>
              </Labelled>
            </div>
            <button
              type="button"
              onClick={handleAddCategoryMapping}
              className="py-3 bg-[var(--contrast-bg)] hover:brightness-95 text-[var(--contrast-fg)] rounded-xl text-xs font-medium uppercase tracking-wider flex items-center justify-center gap-2 transition-all cursor-pointer shadow-md"
             aria-label={t('blueprintSettings.addOverrideRule')}>
              <Plus aria-hidden="true" size={14} strokeWidth={3} />
              {t('blueprintSettings.addOverrideRule')}
            </button>
          </div>
        </div>
      </div>

      {/* 2. Visual Tab Visibility Controller */}
      <div className="ledger-card p-4 md:p-10 bg-[var(--surface)] border border-[var(--line)] shadow-sm space-y-8">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 bg-[var(--brass)] text-[var(--on-brass)] rounded-xl flex items-center justify-center shadow-lg shadow-indigo-600/15">
            <Eye aria-hidden="true" size={22} />
          </div>
          <div>
            <h2 className="text-xl font-bold text-[var(--text)] tracking-tight uppercase tracking-widest font-display">{t('blueprintSettings.workflowTabArchitect')}</h2>
            <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-[0.2em] mt-0.5">{t('blueprintSettings.workspaceNavigationElasticity')}</p>
          </div>
        </div>

        <p className="text-xs text-[var(--muted)] leading-relaxed max-w-2xl">
          {t('blueprintSettings.toggleSidebarLayoutItemsFly')}
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 h-[350px] overflow-y-auto custom-scrollbar p-1">
          {APP_TABS.map(tab => {
            const isHidden = hiddenTabs.includes(tab.id);
            return (
              <button type="button"
                key={tab.id}
                aria-pressed={!isHidden}
                onClick={() => toggleTabVisibility(tab.id)}
                className="option-state w-full text-start p-4 rounded-xl border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--brass-line)] transition-all flex items-center justify-between cursor-pointer group"
              >
                <div className="flex items-center gap-3.5">
                  <div className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors ${
                    isHidden 
                      ? 'bg-[var(--surface)] text-[var(--faint)]' 
                      : 'bg-[var(--brass-soft)] text-[var(--brass-text)] group-hover:bg-[var(--brass-soft)]'
                  }`}>
                    {React.createElement(tab.icon, { size: 16, 'aria-hidden': true })}
                  </div>
                  <div className="text-start">
                    <p className={`text-xs font-black uppercase tracking-wider ${isHidden ? 'line-through text-[var(--faint)]' : 'text-[var(--text)]'}`}>
                      {((tab as typeof tab & { name?: string }).label?.[language] || (tab as typeof tab & { name?: string }).label?.['en']) || (tab as typeof tab & { name?: string }).name || tab.id}
                    </p>
                    <p className="text-xs text-[var(--faint)] font-mono tracking-tight capitalize mt-0.5">{t('blueprintSettings.module', { groupId: tab.groupId ?? '' })}</p>
                  </div>
                </div>

                <div className="flex items-center">
                  {isHidden ? (
                    <div className="p-1.5 rounded-lg bg-[var(--surface)] text-[var(--faint)]" title={t('blueprintSettings.hiddenTab')}>
                      <EyeOff aria-hidden="true" size={13} />
                    </div>
                  ) : (
                    <div className="p-1.5 rounded-lg bg-[var(--pos)]/10 text-[var(--pos)]" title={t('blueprintSettings.activeTab')}>
                      <Eye aria-hidden="true" size={13} />
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. Text Glossary Customizer */}
      <div className="ledger-card p-4 md:p-10 bg-[var(--surface)] border border-[var(--line)] shadow-sm space-y-8">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-[var(--warn)] text-[var(--on-warn)] rounded-xl flex items-center justify-center shadow-lg shadow-amber-600/15">
              <Sliders aria-hidden="true" size={22} />
            </div>
            <div>
              <h2 className="text-xl font-bold text-[var(--text)] tracking-tight uppercase tracking-widest">{t('blueprintSettings.aestheticNomenclatureRegistry')}</h2>
              <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-[0.2em] mt-0.5 font-display">{t('blueprintSettings.systemWideGlossaryPatchEngine')}</p>
            </div>
          </div>

          <div className="relative">
            <input
              type="text"
              aria-label={t('blueprintSettings.searchGlossaryLabels')}
              placeholder={t('blueprintSettings.searchLabels')}
              value={lexiconSearch}
              onChange={(e) => setLexiconSearch(e.target.value)}
              className="input-field bg-[var(--surface)] p-2.5 ps-9 pe-4 text-xs font-bold hover:bg-[var(--ink)] border border-[var(--line)] focus:border-[var(--line)] focus:outline-none rounded-xl w-60 tracking-wider"
            />
            <Search aria-hidden="true" size={14} className="absolute start-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
          </div>
        </div>

        <p className="text-xs text-[var(--muted)] leading-relaxed max-w-2xl">
          {t('blueprintSettings.quicklyEditTitlesDescriptiveTerminology')}
        </p>

        <div className="max-h-96 overflow-y-auto custom-scrollbar border border-[var(--line)] rounded-xl bg-[var(--surface)] divide-y divide-ledger-line">
          {filteredGlossary.map(key => {
            const hasOverride = !!lexiconOverrides[key];
            const isEditing = editingKey === key;
            const originalVal = SYSTEM_GLOSSARY[key];

            return (
              <div key={key} className="p-6 flex flex-col md:flex-row md:items-center justify-between gap-6 hover:bg-[var(--ink)]/50 transition-colors">
                <div className="space-y-1.5 md:max-w-md">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-[var(--brass-text)] tracking-tight">{key}</span>
                    {hasOverride && (
                      <span className="text-xs bg-[var(--brass-soft)] text-[var(--brass-text)] px-1.5 py-0.5 rounded-full font-bold uppercase tracking-wider">{t('blueprintSettings.overridden')}</span>
                    )}
                  </div>
                  {!isEditing && (
                    <div className="text-xs space-y-1 text-[var(--text)]">
                      <p><span className="text-[var(--faint)] font-bold me-1">{t('blueprintSettings.en')}</span> {lexiconOverrides[key]?.en || originalVal.en}</p>
                      {originalVal.he && (
                        <p><span className="text-[var(--faint)] font-bold me-1">{t('blueprintSettings.he')}</span> {lexiconOverrides[key]?.he || originalVal.he}</p>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-3 self-end md:self-auto">
                  {isEditing ? (
                    <div className="flex flex-col sm:flex-row gap-3">
                      <input
                        type="text"
                        aria-label={t('blueprintSettings.englishOverride', { key })}
                        value={editValEn}
                        onChange={(e) => setEditValEn(e.target.value)}
                        placeholder={t('blueprintSettings.englishOverride2')}
                        className="input-field p-2 border border-[var(--line)] rounded-xl text-xs font-bold bg-[var(--surface)] focus:outline-none min-w-[150px]"
                      />
                      {originalVal.he && (
                        <input
                          type="text"
                          aria-label={t('blueprintSettings.hebrewOverride', { key })}
                          value={editValHe}
                          onChange={(e) => setEditValHe(e.target.value)}
                          placeholder={t('blueprintSettings.hebrewOverride2')}
                          className="input-field p-2 border border-[var(--line)] rounded-xl text-xs font-bold bg-[var(--surface)] focus:outline-none min-w-[150px]"
                        />
                      )}
                      <button
                        onClick={() => saveGlossaryOverride(key)}
                        className="px-3 py-1.5 bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] text-xs font-medium uppercase tracking-wider rounded-xl transition-all"
                      >
                        {t('blueprintSettings.save')}
                      </button>
                      <button
                        onClick={() => setEditingKey(null)}
                        className="px-3 py-1.5 border border-[var(--line)] hover:bg-[var(--surface)] text-[var(--muted)] text-xs font-medium uppercase tracking-wider rounded-xl transition-all"
                      >
                        {t('allocationRulesSettings.cancel')}
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => startEditingGlossary(key)}
                      className="px-4 py-2 border border-[var(--line)] hover:border-[var(--line)] bg-[var(--surface)] rounded-xl text-xs font-medium uppercase tracking-wider text-[var(--muted)] transition-all"
                    >
                      {t('blueprintSettings.customizeOverride')}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
