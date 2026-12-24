import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import React, { useState, useMemo, useId } from 'react';
import { useSavedViewsStore, SavedView, SavedViewFilter } from '../../stores/useSavedViewsStore';
import { computeSavedViewMetrics } from '../../lib/savedViewMetrics';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { formatCurrency, parseAmountToCents, cn } from '../../lib/utils';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import { 
  X, Plus, Star, Check, Trash2, Edit3, Copy, Search, Filter, Eye,
  Wallet, TrendingUp, TrendingDown, Tag, Clock, ShieldAlert, Building, FolderKanban, DollarSign, Sparkles, AlertCircle
} from 'lucide-react';
import { toast } from 'sonner';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { Labelled } from './Labelled';
import { viewAbout, viewName } from '../../lib/savedViewWords';
import { uiWords } from '../../locales/areas/ui';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { useLabelCatalog } from '../../hooks/useLabelCatalog';
import { labelValueNodes, reportFilterLabels } from '../../lib/dimensionUtils';
import { filterOfText, rowsOfFilter, type LabelFilterRow } from '../../lib/labelFilterRows';
import { resolveSavedLabels, savedLabelsText } from '../../lib/labelSearch';
import { useAuthStore } from '../../stores/useAuthStore';
import { LabelFilterRows } from '../common/LabelFilterRows';
import { useLabelFilterTexts } from '../common/useLabelFilterTexts';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { stateWord } from '../../lib/stateWord';

const AVAILABLE_ICONS = [
  { name: 'Wallet', icon: Wallet, get label() { return uiWords.t('savedViewsManagerModal.walletCash'); } },
  { name: 'TrendingUp', icon: TrendingUp, get label() { return uiWords.t('savedViewsManagerModal.revenueInflow'); } },
  { name: 'TrendingDown', icon: TrendingDown, get label() { return uiWords.t('savedViewsManagerModal.expenseOutflow'); } },
  { name: 'Tag', icon: Tag, get label() { return uiWords.t('savedViewsManagerModal.taxCategories'); } },
  { name: 'Clock', icon: Clock, get label() { return uiWords.t('savedViewsManagerModal.pendingTime'); } },
  { name: 'ShieldAlert', icon: ShieldAlert, get label() { return uiWords.t('savedViewsManagerModal.criticalAudit'); } },
  { name: 'Building', icon: Building, get label() { return uiWords.t('savedViewsManagerModal.bankEntity'); } },
  { name: 'FolderKanban', icon: FolderKanban, get label() { return uiWords.t('savedViewsManagerModal.projects'); } },
  { name: 'DollarSign', icon: DollarSign, get label() { return uiWords.t('savedViewsManagerModal.moneyCashflow'); } },
  { name: 'Sparkles', icon: Sparkles, get label() { return uiWords.t('savedViewsManagerModal.smartLens'); } },
  { name: 'Filter', icon: Filter, get label() { return uiWords.t('savedViewsManagerModal.customFilter'); } }
];

// User-chosen saved-view badge colours are preference data, not theme tokens (DESIGN_SYSTEM §12.3).
const DEFAULT_VIEW_COLOR = '#3b82f6';
const PRESET_COLORS = [
  '#10b981',
  '#3b82f6',
  '#ef4444',
  '#8b5cf6',
  '#f59e0b',
  '#ec4899',
  '#06b6d4',
  '#6366f1',
  '#64748b'
];

interface SavedViewsManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function SavedViewsManagerModal({ isOpen, onClose }: SavedViewsManagerModalProps) {
  const t = useArea(uiWords);
  const labelTexts = useLabelFilterTexts();
  const formId = useId();
  const views = useSavedViewsStore(s => s.views);
  const activeViewId = useSavedViewsStore(s => s.activeViewId);
  const setActiveView = useSavedViewsStore(s => s.setActiveView);
  const addSavedView = useSavedViewsStore(s => s.addSavedView);
  const updateSavedView = useSavedViewsStore(s => s.updateSavedView);
  const deleteSavedView = useSavedViewsStore(s => s.deleteSavedView);
  const toggleDefaultView = useSavedViewsStore(s => s.toggleDefaultView);
  const togglePinView = useSavedViewsStore(s => s.togglePinView);
  const resetToDefaultViews = useSavedViewsStore(s => s.resetToDefaultViews);

  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  useLedgerCollections('bills', 'invoices');

  const [searchQuery, setSearchQuery] = useState('');
  const [editingView, setEditingView] = useState<SavedView | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [baselineJson, setBaselineJson] = useState('');

  // MU-01: the bounds are compared with an entry's size in the books' currency, so they are typed in its minor units
  const bookCurrency = useBookCurrency();
  // #1319 LAB-4: a view's labels, picked by name and kept by value id
  const labelCatalog = useLabelCatalog();
  const ownLabels = useAuthStore(s => s.getCurrentWorkspace()?.dimensions);
  const [labelRows, setLabelRows] = useState<LabelFilterRow[]>([]);
  /** its name, or its code when another value has that name too, so saving again keeps the same one */
  const nameOf = (row: LabelFilterRow) => {
    const name = labelCatalog.nodes.find(n => n.dimensionId === row.dimensionId && n.id === row.value)?.description;
    return name && labelValueNodes(name, row.dimensionId, labelCatalog.nodes).byName.length <= 1 ? name : row.value;
  };
  const [formData, setFormData] = useState<{
    name: string;
    description: string;
    icon: string;
    color: string;
    isDefault: boolean;
    isPinned: boolean;
    targetTab: 'transactions' | 'ledger' | 'sales' | 'purchases' | 'reports' | 'all';
    filter: SavedViewFilter;
  }>({
    name: '',
    description: '',
    icon: 'Wallet',
    color: DEFAULT_VIEW_COLOR,
    isDefault: false,
    isPinned: true,
    targetTab: 'all',
    filter: {
      searchTerm: '',
      minAmountCents: undefined,
      maxAmountCents: undefined,
      status: 'all',
      type: 'all',
      isTaxDeductibleOnly: false,
    }
  });

  const filteredViews = useMemo(() => {
    if (!searchQuery.trim()) return views;
    const q = searchQuery.toLowerCase();
    return views.filter(v => 
      `${v.name} ${viewName(v)} ${viewAbout(v)}`.toLowerCase().includes(q) ||
      (v.filter.searchTerm || '').toLowerCase().includes(q)
    );
  }, [views, searchQuery]);

  const handleStartCreate = () => {
    setEditingView(null);
    const next = {
      name: 'New Custom View',
      description: 'Filter rule set tracking specific cash or ledger criteria',
      icon: 'Filter',
      color: DEFAULT_VIEW_COLOR,
      isDefault: false,
      isPinned: true,
      targetTab: 'all' as const,
      filter: {
        searchTerm: '',
        status: 'all' as const,
        type: 'all' as const
      }
    };
    setFormData(next);
    setLabelRows([]);
    setBaselineJson(JSON.stringify(next));
    setIsCreating(true);
  };

  const handleStartEdit = (view: SavedView) => {
    setEditingView(view);
    const next = {
      name: view.name,
      description: view.description || '',
      icon: view.icon || 'Filter',
      color: view.color || DEFAULT_VIEW_COLOR,
      isDefault: !!view.isDefault,
      isPinned: !!view.isPinned,
      targetTab: view.targetTab || 'all',
      filter: { ...view.filter }
    };
    setFormData(next);
    setLabelRows(rowsOfFilter(filterOfText(view.filter.labels)).map(row => ({ ...row, value: nameOf(row), beneath: Boolean(row.beneath) })));
    setBaselineJson(JSON.stringify(next));
    setIsCreating(true);
  };

  const dirty = isCreating && JSON.stringify(formData) !== baselineJson;
  const requestClose = useGuardedClose(dirty, t('savedViewsManagerModal.savedView'), onClose, isOpen);
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(requestClose, isOpen);
  const cancelEditingView = useGuardedClose(dirty, t('savedViewsManagerModal.savedView'), () => setIsCreating(false), false);

  const handleSaveForm = () => {
    if (!formData.name.trim()) {
      toast.error(t('savedViewsManagerModal.pleaseEnterViewName'));
      return;
    }

    const { problem } = resolveSavedLabels(formData.filter.labels, labelCatalog);
    if (problem) {
      toast.error(problem);
      return;
    }

    if (editingView) {
      updateSavedView(editingView.id, {
        name: formData.name.trim(),
        description: formData.description.trim(),
        icon: formData.icon,
        color: formData.color,
        isDefault: formData.isDefault,
        isPinned: formData.isPinned,
        targetTab: formData.targetTab,
        filter: formData.filter
      });
      toast.success(t('savedViewsManagerModal.updatedView', { name: formData.name }));
    } else {
      addSavedView({
        name: formData.name.trim(),
        description: formData.description.trim(),
        icon: formData.icon,
        color: formData.color,
        isDefault: formData.isDefault,
        isPinned: formData.isPinned,
        targetTab: formData.targetTab,
        filter: formData.filter
      });
      toast.success(t('savedViewsManagerModal.createdView', { name: formData.name }));
    }

    setIsCreating(false);
    setEditingView(null);
  };

  const handleDuplicate = (view: SavedView) => {
    addSavedView({
      name: `${view.name} (Copy)`,
      description: view.description,
      icon: view.icon,
      color: view.color,
      isDefault: false,
      isPinned: true,
      targetTab: view.targetTab,
      filter: { ...view.filter }
    });
    toast.success(t('savedViewsManagerModal.duplicated', { name: viewName(view) }));
  };

  if (!isOpen) return null;

  return (
    <div {...overlayDialogProps} className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
      <div className="relative w-full max-w-4xl max-h-[90vh] bg-[var(--panel)] border border-[var(--line)] rounded-2xl shadow-2xl flex flex-col overflow-hidden text-[var(--text)]">
        
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)] bg-[var(--elevated)]/50">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-[var(--brass)]/15 border border-[var(--brass)]/30 text-[var(--brass-text)]">
              <Filter aria-hidden="true" size={20} />
            </div>
            <div>
              <h2 id={overlayTitleId} className="text-lg font-bold">{t('savedViewsManagerModal.savedViewsDefaultLenses')}</h2>
              <p className="text-xs text-[var(--muted)]">
                {t('savedViewsManagerModal.configureMultipleDefaultViewsCustomized')}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={requestClose}
            className="p-2 text-[var(--muted)] hover:text-[var(--text)] rounded-lg hover:bg-[var(--line)] transition-colors cursor-pointer"
           aria-label={t('savedViewsManagerModal.closeSavedViewsDialog')}>
            <X aria-hidden="true" size={18} />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-6 space-y-6">
          
          {!isCreating && (
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
              <div className="relative flex-1">
                <Search aria-hidden="true" size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
                <input
                  aria-label={t('savedViewsManagerModal.searchSavedViews')}
                  type="text"
                  placeholder={t('savedViewsManagerModal.searchSavedViews2')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="input-field w-full pl-9 pr-4 py-2 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-xl text-[var(--text)] focus:outline-none focus:border-[var(--focus)]"
                />
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={resetToDefaultViews}
                  className="px-3 py-2 text-xs font-medium text-[var(--muted)] hover:text-[var(--text)] border border-[var(--line)] rounded-xl hover:bg-[var(--line)]/50 transition-all cursor-pointer"
                 aria-label={t('savedViewsManagerModal.resetPresets')}>
                  {t('savedViewsManagerModal.resetPresets')}
                </button>
                
                <button
                  onClick={handleStartCreate}
                  className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[var(--brass)] text-[var(--ink)] rounded-xl hover:opacity-90 shadow-xs transition-all cursor-pointer"
                 aria-label={t('savedViewsManagerModal.createCustomView')}>
                  <Plus aria-hidden="true" size={15} />
                  <span>{t('savedViewsManagerModal.createCustomView')}</span>
                </button>
              </div>
            </div>
          )}

          {isCreating && (
            <div className="bg-[var(--elevated)] p-5 rounded-2xl border border-[var(--brass)]/40 shadow-xs space-y-5 animate-in fade-in duration-150">
              <div className="flex items-center justify-between border-b border-[var(--line)] pb-3">
                <h3 className="text-sm font-bold text-[var(--brass-text)]">
                  {editingView ? t('savedViewsManagerModal.editView', { name: viewName(editingView) }) : t('savedViewsManagerModal.createNewSavedView')}
                </h3>
                <button
                  type="button"
                  onClick={cancelEditingView}
                  className="text-xs text-[var(--muted)] hover:text-[var(--text)]"
                >
                  {t('bulkPaymentDialog.cancel')}
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                
                <div className="space-y-3">
                  <div>
                    <Labelled labelClassName="block text-xs font-semibold text-[var(--muted)] uppercase tracking-wider mb-1" label={t('savedViewsManagerModal.viewName')}>
                      <input
                        type="text"
                        value={formData.name}
                        onChange={(e) => setFormData(prev => ({ ...prev, name: e.target.value }))}
                        placeholder={t('savedViewsManagerModal.eGOperatingLiquidity')}
                        className="input-field w-full px-3 py-2 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)] focus:border-[var(--focus)] outline-none"
                      />
                    </Labelled>
                  </div>

                  <div>
                    <Labelled labelClassName="block text-xs font-semibold text-[var(--muted)] uppercase tracking-wider mb-1" label={t('savedViewsManagerModal.description')}>
                      <input
                        type="text"
                        value={formData.description}
                        onChange={(e) => setFormData(prev => ({ ...prev, description: e.target.value }))}
                        placeholder={t('savedViewsManagerModal.shortSummaryFilterLens')}
                        className="input-field w-full px-3 py-2 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)] focus:border-[var(--focus)] outline-none"
                      />
                    </Labelled>
                  </div>

                  <div>
                    <div id={`${formId}-icon-color`} className="block text-xs font-semibold text-[var(--muted)] uppercase tracking-wider mb-1">
                      {t('savedViewsManagerModal.iconBadgeColor')}
                    </div>
                    <div role="group" aria-label={t('savedViewsManagerModal.viewIcon')} className="flex flex-wrap gap-2 mb-2">
                      {AVAILABLE_ICONS.map(item => {
                        const IconComp = item.icon;
                        const isSelected = formData.icon === item.name;
                        return (
                          <button
                            key={item.name}
                            type="button"
                            onClick={() => setFormData(prev => ({ ...prev, icon: item.name }))}
                            title={item.label}
                            aria-label={item.label}
                            aria-pressed={isSelected}
                            className={cn(
                              "option-state min-h-11 min-w-11 flex items-center justify-center rounded-lg border transition-colors cursor-pointer",
                              "bg-[var(--surface)] border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
                            )}
                          >
                            <IconComp size={16} />
                          </button>
                        );
                      })}
                    </div>

                    <div role="group" aria-label={t('savedViewsManagerModal.badgeColor')} className="flex items-center gap-2">
                      {PRESET_COLORS.map(c => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setFormData(prev => ({ ...prev, color: c }))}
                          aria-label={t('savedViewsManagerModal.colour', { c })}
                          aria-pressed={formData.color === c}
                                                      className={cn(
                              "option-state h-11 w-11 rounded-full border-2 transition-colors cursor-pointer",
                              formData.color === c ? "" : "border-transparent opacity-80 hover:opacity-100"
                            )}
                          style={{ backgroundColor: c }}
                        />
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center gap-6 pt-2">
                    <label htmlFor={`${formId}-default`} className="flex items-center gap-2 cursor-pointer text-xs font-semibold">
                      <input
                        id={`${formId}-default`}
                        type="checkbox"
                        checked={formData.isDefault}
                        onChange={(e) => setFormData(prev => ({ ...prev, isDefault: e.target.checked }))}
                        className="rounded border-[var(--line)] text-[var(--brass-text)] focus:ring-0"
                      />
                      <span>{t('savedViewsManagerModal.defaultViewAllowedMultiple')}</span>
                    </label>

                    <label htmlFor={`${formId}-pinned`} className="flex items-center gap-2 cursor-pointer text-xs font-semibold">
                      <input
                        id={`${formId}-pinned`}
                        type="checkbox"
                        checked={formData.isPinned}
                        onChange={(e) => setFormData(prev => ({ ...prev, isPinned: e.target.checked }))}
                        className="rounded border-[var(--line)] text-[var(--brass-text)] focus:ring-0"
                      />
                      <span>{t('savedViewsManagerModal.pinTopViewBar')}</span>
                    </label>
                  </div>
                </div>

                <div className="space-y-3 bg-[var(--surface)] p-4 rounded-xl border border-[var(--line)]">
                  <h4 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider mb-2 flex items-center gap-1.5">
                    <Filter aria-hidden="true" size={13} className="text-[var(--brass-text)]" />
                    <span>{t('savedViewsManagerModal.filterRules')}</span>
                  </h4>

                  <div>
                    <Labelled labelClassName="block text-xs font-semibold text-[var(--muted)] uppercase mb-1" label={t('savedViewsManagerModal.searchKeywordsTerm')}>
                      <input
                        type="text"
                        value={formData.filter.searchTerm || ''}
                        onChange={(e) => setFormData(prev => ({
                          ...prev,
                          filter: { ...prev.filter, searchTerm: e.target.value }
                        }))}
                        placeholder={t('savedViewsManagerModal.eGCashAppleTax')}
                        className="input-field w-full px-3 py-1.5 text-xs bg-[var(--panel)] border border-[var(--line)] rounded-lg text-[var(--text)] outline-none"
                      />
                    </Labelled>
                  </div>

                  {formData.filter.labels && !filterOfText(formData.filter.labels) ? (
                    // a filter saved from a typed search that the picker cannot show (a label left out, or several values)
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span>{resolveSavedLabels(formData.filter.labels, labelCatalog).expr?.description || formData.filter.labels}</span>
                      <button type="button" onClick={() => setFormData(prev => ({ ...prev, filter: { ...prev.filter, labels: undefined } }))} className="min-h-11 px-2 font-semibold text-[var(--muted)] hover:text-[var(--text)]">{t('savedViewsManagerModal.removeLabels')}</button>
                    </div>
                  ) : (
                    <LabelFilterRows rows={labelRows} labels={reportFilterLabels(ownLabels)} nodes={labelCatalog.nodes} several beneathByDefault texts={labelTexts} onChange={rows => {
                      setLabelRows(rows);
                      setFormData(prev => ({ ...prev, filter: { ...prev.filter, labels: savedLabelsText(rows, labelCatalog.nodes) } }));
                    }} />
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <Labelled labelClassName="block text-xs font-semibold text-[var(--muted)] uppercase mb-1" label={t('savedViewsManagerModal.minAmount', { bookCurrency: String(bookCurrency) })}>
                        <input
                          type="number"
                          value={formData.filter.minAmountCents !== undefined ? minorToMajor(formData.filter.minAmountCents, bookCurrency) : ''}
                          onChange={(e) => setFormData(prev => ({
                            ...prev,
                            filter: { 
                              ...prev.filter, 
                              minAmountCents: e.target.value ? parseAmountToCents(e.target.value, { currency: bookCurrency }) : undefined 
                            }
                          }))}
                          placeholder="0.00"
                          className="input-field w-full px-3 py-1.5 text-xs bg-[var(--panel)] border border-[var(--line)] rounded-lg text-[var(--text)] outline-none"
                        />
                      </Labelled>
                    </div>

                    <div>
                      <Labelled labelClassName="block text-xs font-semibold text-[var(--muted)] uppercase mb-1" label={t('savedViewsManagerModal.maxAmount', { bookCurrency: String(bookCurrency) })}>
                        <input
                          type="number"
                          value={formData.filter.maxAmountCents !== undefined ? minorToMajor(formData.filter.maxAmountCents, bookCurrency) : ''}
                          onChange={(e) => setFormData(prev => ({
                            ...prev,
                            filter: { 
                              ...prev.filter, 
                              maxAmountCents: e.target.value ? parseAmountToCents(e.target.value, { currency: bookCurrency }) : undefined 
                            }
                          }))}
                          placeholder={t('savedViewsManagerModal.unlimited')}
                          className="input-field w-full px-3 py-1.5 text-xs bg-[var(--panel)] border border-[var(--line)] rounded-lg text-[var(--text)] outline-none"
                        />
                      </Labelled>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <Labelled labelClassName="block text-xs font-semibold text-[var(--muted)] uppercase mb-1" label={t('savedViewsManagerModal.transactionType')}>
                        <select
                          value={formData.filter.type || 'all'}
                          onChange={(e) => setFormData(prev => ({
                            ...prev,
                            filter: { ...prev.filter, type: e.target.value }
                          }))}
                          className="input-field w-full px-3 py-1.5 text-xs bg-[var(--panel)] border border-[var(--line)] rounded-lg text-[var(--text)] outline-none"
                        >
                          <option value="all">{t('savedViewsManagerModal.allTypes')}</option>
                          <option value="income">{t('savedViewsManagerModal.incomeRevenue')}</option>
                          <option value="expense">{t('savedViewsManagerModal.expenseOutflow2')}</option>
                        </select>
                      </Labelled>
                    </div>

                    <div>
                      <Labelled labelClassName="block text-xs font-semibold text-[var(--muted)] uppercase mb-1" label={t('savedViewsManagerModal.status')}>
                        <select
                          value={formData.filter.status || 'all'}
                          onChange={(e) => setFormData(prev => ({
                            ...prev,
                            filter: { ...prev.filter, status: e.target.value }
                          }))}
                          className="input-field w-full px-3 py-1.5 text-xs bg-[var(--panel)] border border-[var(--line)] rounded-lg text-[var(--text)] outline-none"
                        >
                          <option value="all">{t('savedViewsManagerModal.allStatuses')}</option>
                          <option value="posted">{t('savedViewsManagerModal.posted')}</option>
                          <option value="pending">{t('savedViewsManagerModal.pending')}</option>
                        </select>
                      </Labelled>
                    </div>
                  </div>

                  <div className="pt-2">
                    <label htmlFor={`${formId}-deductible`} className="flex items-center gap-2 cursor-pointer text-xs font-semibold text-[var(--text)]">
                      <input
                        id={`${formId}-deductible`}
                        type="checkbox"
                        checked={!!formData.filter.isTaxDeductibleOnly}
                        onChange={(e) => setFormData(prev => ({
                          ...prev,
                          filter: { ...prev.filter, isTaxDeductibleOnly: e.target.checked }
                        }))}
                        className="rounded border-[var(--line)] text-[var(--brass-text)] focus:ring-0"
                      />
                      <span>{t('savedViewsManagerModal.onlyTaxDeductibleItems')}</span>
                    </label>
                  </div>
                </div>

              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[var(--line)]">
                <button
                  type="button"
                  onClick={() => setIsCreating(false)}
                  className="px-4 py-2 text-xs font-semibold text-[var(--muted)] hover:text-[var(--text)]"
                >
                  {t('bulkPaymentDialog.cancel')}
                </button>
                <button
                  type="button"
                  onClick={handleSaveForm}
                  className="px-5 py-2 text-xs font-semibold bg-[var(--brass)] text-[var(--ink)] rounded-xl hover:opacity-90 shadow-xs"
                 aria-label={t('savedViewsManagerModal.saveViewConfig')}>
                  {t('savedViewsManagerModal.saveViewConfig')}
                </button>
              </div>
            </div>
          )}

          {!isCreating && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs font-bold text-[var(--muted)] uppercase tracking-wider px-1">
                <span>{t('savedViewsManagerModal.configuredViews', { count: filteredViews.length })}</span>
                <span>{t('savedViewsManagerModal.liveMoneyMetrics')}</span>
              </div>

              {filteredViews.length === 0 ? (
                <div className="p-8 text-center bg-[var(--surface)] rounded-2xl border border-[var(--line)] text-[var(--muted)]">
                  <AlertCircle aria-hidden="true" size={24} className="mx-auto mb-2 opacity-50" />
                  <p className="text-xs">{t('savedViewsManagerModal.noSavedViewsMatchYour')}</p>
                </div>
              ) : (
                filteredViews.map((view) => {
                  const IconComp = AVAILABLE_ICONS.find(i => i.name === view.icon)?.icon || Filter;
                  const metrics = computeSavedViewMetrics(view, transactions, accounts, invoices, bills, bookCurrency, labelCatalog);
                  const isActive = activeViewId === view.id;

                  return (
                    <div
                      key={view.id}
                      className={cn(
                        "group flex flex-col md:flex-row items-start md:items-center justify-between gap-4 p-4 rounded-xl border transition-all",
                        isActive
                          ? "bg-[var(--brass)]/10 border-[var(--brass)] shadow-xs"
                          : "bg-[var(--elevated)] border-[var(--line)] hover:border-[var(--brass-line)]"
                      )}
                    >
                      <div className="flex items-start gap-3.5 flex-1 min-w-0">
                        <div
                          className="p-2.5 rounded-xl text-[var(--contrast-fg)] flex items-center justify-center shrink-0 shadow-xs"
                          style={{ backgroundColor: view.color || DEFAULT_VIEW_COLOR }}
                        >
                          <IconComp size={18} />
                        </div>

                        <div className="flex flex-col min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-sm text-[var(--text)] truncate">{viewName(view)}</span>

                            {view.isDefault && (
                              <span className="text-xs px-1.5 py-0.5 bg-[var(--brass)]/20 text-[var(--brass-text)] rounded font-semibold uppercase tracking-wider">
                                {t('savedViewsManagerModal.defaultView')}
                              </span>
                            )}

                            {view.isPinned && (
                              <span className="text-xs px-1.5 py-0.5 bg-[var(--warn-soft)] text-[var(--warn)] rounded font-semibold uppercase tracking-wider flex items-center gap-0.5">
                                <Star aria-hidden="true" size={9} className="border-[var(--warn-line)]" />
                                {t('savedViewsManagerModal.pinned')}
                              </span>
                            )}
                          </div>

                          <p className="text-xs text-[var(--muted)] truncate mt-0.5">
                            {viewAbout(view) || t('savedViewsManagerModal.customLedgerView')}
                          </p>

                          <div className="flex items-center gap-3 mt-2 text-xs text-[var(--muted)] font-mono">
                            {view.filter.searchTerm && (
                              <span>{fillNodes(t('savedViewsManagerModal.query'), { part: <strong className="text-[var(--text)]">"{view.filter.searchTerm}"</strong> })}</span>
                            )}
                            {view.filter.minAmountCents !== undefined && (
                              <span>{fillNodes(t('savedViewsManagerModal.min'), { amount: <strong className="text-[var(--text)]">{formatCurrency(view.filter.minAmountCents, bookCurrency)}</strong> })}</span>
                            )}
                            {view.filter.type && view.filter.type !== 'all' && (
                              <span>{fillNodes(t('savedViewsManagerModal.type'), { type: <strong className="text-[var(--text)] uppercase">{stateWord(view.filter.type)}</strong> })}</span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between md:justify-end gap-5 w-full md:w-auto border-t md:border-t-0 pt-3 md:pt-0 border-[var(--line)]">
                        <div className="text-right">
                          <div className="text-base font-bold text-[var(--text)] tracking-tight tabular-nums">
                            {formatCurrency(metrics.totalMoneyCents, bookCurrency)}
                          </div>
                          <div className="text-xs text-[var(--muted)] flex items-center justify-end gap-2 mt-0.5">
                            <span>{t('savedViewsManagerModal.entries', { matchingCount: metrics.matchingCount })}</span>
                            <span>•</span>
                            <span className="text-[var(--pos)] font-medium tabular-nums">+{formatCurrency(metrics.moneyInCents, bookCurrency)}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            onClick={() => {
                              setActiveView(view.id);
                              onClose();
                            }}
                            aria-pressed={isActive}
                            className={cn(
                              "option-state min-h-11 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer flex items-center gap-1 border",
                              "bg-[var(--surface)] border-[var(--line)] text-[var(--text)] hover:bg-[var(--line)]/50"
                            )}
                          >
                            <Eye aria-hidden="true" size={12} />
                            <span>{isActive ? t('savedViewsManagerModal.active') : t('savedViewsManagerModal.apply')}</span>
                          </button>

                          <button
                            onClick={() => toggleDefaultView(view.id)}
                            aria-label={view.isDefault ? t('savedViewsManagerModal.unsetAsDefaultView', { name: viewName(view) }) : t('savedViewsManagerModal.setAsDefaultView', { name: viewName(view) })}
                            aria-pressed={view.isDefault}
                            title={view.isDefault ? t('savedViewsManagerModal.unsetAsDefault') : t('savedViewsManagerModal.setAsDefaultView2')}
                            className={cn(
                              "option-state min-h-11 min-w-11 flex items-center justify-center rounded-lg border text-xs transition-colors cursor-pointer",
                              "bg-[var(--surface)] border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
                            )}
                          >
                            <Check aria-hidden="true" size={14} />
                          </button>

                          <button
                            onClick={() => togglePinView(view.id)}
                            aria-label={t(view.isPinned ? 'savedViewsManagerModal.unpinNamed' : 'savedViewsManagerModal.pinNamed', { name: viewName(view) })}
                            aria-pressed={view.isPinned}
                            title={view.isPinned ? t('savedViewsManagerModal.unpinFromHeaderBar') : t('savedViewsManagerModal.pinHeaderBar')}
                            className={cn(
                              "option-state min-h-11 min-w-11 flex items-center justify-center rounded-lg border text-xs transition-colors cursor-pointer",
                              "bg-[var(--surface)] border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
                            )}
                          >
                            <Star aria-hidden="true" size={14} className={cn(view.isPinned && "border-[var(--warn-line)]")} />
                          </button>

                          <button
                            onClick={() => handleDuplicate(view)}
                            aria-label={t('savedViewsManagerModal.duplicateView', { name: viewName(view) })}
                            title={t('savedViewsManagerModal.duplicateView2')}
                            className="p-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
                          >
                            <Copy aria-hidden="true" size={14} />
                          </button>

                          <button
                            onClick={() => handleStartEdit(view)}
                            aria-label={t('savedViewsManagerModal.editRulesView', { name: viewName(view) })}
                            title={t('savedViewsManagerModal.editViewRules')}
                            className="p-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
                          >
                            <Edit3 aria-hidden="true" size={14} />
                          </button>

                          <button
                            onClick={() => {
                              if (confirm(t('savedViewsManagerModal.deleteSavedView', { name: viewName(view) }))) {
                                deleteSavedView(view.id);
                              }
                            }}
                            title={t('savedViewsManagerModal.deleteView')}
                            aria-label={t('savedViewsManagerModal.deleteView2', { name: viewName(view) })}
                            className="p-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--neg)] transition-colors cursor-pointer"
                          >
                            <Trash2 aria-hidden="true" size={14} />
                          </button>
                        </div>

                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

        </div>

        <div className="p-4 border-t border-[var(--line)] bg-[var(--elevated)]/50 flex items-center justify-between text-xs text-[var(--muted)]">
          <div className="flex items-center gap-2">
            <span className="inline-block w-2 h-2 rounded-full bg-[var(--pos)] animate-pulse" />
            <span>{t('savedViewsManagerModal.multipleDefaultViewsEnabled')}</span>
          </div>

          <button
            type="button"
            onClick={requestClose}
            className="px-4 py-1.5 font-semibold bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] rounded-xl hover:bg-[var(--line)]/50 transition-all cursor-pointer"
           aria-label={t('deepSearchBar.close')}>
            {t('deepSearchBar.close')}
          </button>
        </div>

      </div>
    </div>
  );
}
