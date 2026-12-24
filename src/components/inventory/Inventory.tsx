import { LinkedRecordBoundary } from '../common/LinkedRecordPage';
import { useKeptState } from '../../hooks/useKeptState';
import { workspaceActor } from '../../lib/guestActor';
import { defaultsMetadata, cleanDocumentDefaults } from '../../lib/documentDefaults';
import { itemTradeFromForm } from '../../lib/itemTrade';
import { currentIdentity, useAuthStore } from '../../stores/useAuthStore';
import { formatCurrency, safeConfirm } from '../../lib/utils';
import { itemListExport } from '../../lib/listCsvExports';
import { ConfirmButton } from '../ui/ConfirmButton';
import { toast } from 'sonner';
import { StrategicEngine } from '../../services/strategicEngine';
import { TruthEngine } from '../../modules/integrity/TruthEngine';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Package, Plus, Trash2, Edit2, BarChart3, Database, Zap,
  ShieldAlert, ShoppingCart, SlidersHorizontal, ClipboardList, History } from 'lucide-react';
import { cn } from '../../lib/utils';
import { useGuestReady, useGuestSessionKey, useGuestSetupError } from '../../hooks/useGuestSessionKey';
import { clearGuestSetupError, notifyGuestSetupError } from '../../lib/guestSessionLifecycle';
import { useRecordFocus, recordElementId } from '../../hooks/useRecordFocus';
import {
  collection, query, where, onSnapshot } from '../../lib/db/firestore';
import { db } from '../../firebase';
import { InventoryItem } from '../../types';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { isPostable } from '../../lib/txFilters';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { defaultOffsetAccount, inventoryAccountsOf } from '../../lib/inventoryAccounts';
import { adjustStockRequest, countStockRequest } from '../../services/stockRequests';
import InlineEdit from '../ui/InlineEdit';
import InlineAdd from '../ui/InlineAdd';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import CogsDialog from './CogsDialog';
import StockPolicySwitch from './StockPolicySwitch';
import StockHistoryDialog from './StockHistoryDialog';
import InventoryItemDialog from './InventoryItemDialog';
import { ItemImageThumb } from './ItemImagePanel';
import StockAdjustDialog from './StockAdjustDialog';
import StockRevalueDialog from './StockRevalueDialog';
import StockCountDialog from './StockCountDialog';
import CategoryManagerDialog from './CategoryManagerDialog';
import { categoryCounts } from '../../lib/itemCategories';
import { TAX_CATEGORIES, taxCategoryLabel, effectiveTaxCategory } from '../../lib/tax/taxCategories';
import { isBundle, bundleSummary, type BundlePart } from '../../lib/itemBundles';
import { kitBuildableSummary } from '../../lib/kitAssembly';
import { parseLocationLevelsJson } from '../../lib/locationLevels';
import ConsignmentStockPanel from './ConsignmentStockPanel';
import { isConsigneeLocationNode, isConsignorLocationNode, isConsignment } from '../../lib/consignmentStock';
import { deleteWithUndo, isDeletePending } from '../../lib/undoableDelete';
import { BRAND_NAME } from '../../config/brand';
import { buildInventoryColumns, type InventoryRowItem } from './inventoryColumns';
import { removeInventoryItem, saveInventoryItem, saveInventoryItemField } from '../../lib/recordWrites';
import { percentWidthStyle } from '../../lib/percentBar';
import { inventoryWords } from '../../locales/areas/inventory';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

/** A-19: the bundle parts the item dialog wrote into the form (a bad value means no parts, never a crash). */
const parseBundleParts = (raw: FormDataEntryValue | null): BundlePart[] | undefined => {
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    const parts = parsed
      .filter((p): p is { itemId: string; quantity: number } => typeof p === 'object' && p !== null
        && typeof (p as { itemId?: unknown }).itemId === 'string' && Number.isInteger((p as { quantity?: unknown }).quantity))
      .map(p => ({ itemId: p.itemId, quantity: p.quantity }));
    return parts.length ? parts : undefined;
  } catch { return undefined; }
};

// A book or identity change remounts all local dialogs, undo state, and subscriptions. An old
// item's dialog must never be submitted using the newly selected workspace.
export default function Inventory() {
  return <LinkedRecordBoundary types={['stockMove']}><InventorySessionBoundary /></LinkedRecordBoundary>;
}

function InventorySessionBoundary() {
  const t = useArea(inventoryWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const uid = useAuthStore(s => workspaceActor(s)?.uid);
  const guest = useAuthStore(s => s.isGuest && !s.user);
  const identity = useAuthStore(s => s.user ? currentIdentity() : null);
  const guestKey = useGuestSessionKey();
  const guestReady = useGuestReady();
  const guestError = useGuestSetupError();
  const guestSubscription = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => guestSubscription.current?.(), []);
  if (guest && (!guestKey || !guestReady)) {
    if (guestError) return <div role="alert" className="space-y-3 p-4"><p>{t('inventory.sampleCompanyCouldNotBe', { guestError })}</p><button type="button" className="min-h-11 underline" onClick={() => {
      clearGuestSetupError();
      guestSubscription.current?.();
      guestSubscription.current = undefined;
      void import('../../lib/guestCompany').then(({ loadGuestCompany, subscribeGuestCompany }) => {
        guestSubscription.current = subscribeGuestCompany();
        loadGuestCompany();
      }).catch(notifyGuestSetupError);
    }}>{t('inventory.retryLoadingSampleCompany')}</button></div>;
    return <p role="status">{t('inventory.loadingSampleCompany')}</p>;
  }
  return <InventoryForSession key={JSON.stringify([workspaceId, uid, identity, guest ? guestKey : null])} />;
}

function InventoryForSession() {
  const t = useArea(inventoryWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const isGuest = useAuthStore(s => s.isGuest);
  const standardCostingEnabled = useAuthStore(s => s.getCurrentWorkspace()?.standardCosting?.enabled === true);
  const uid = useAuthStore(s => workspaceActor(s)?.uid);
  const storeTransactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [loading, setLoading] = useState(Boolean(workspaceId && uid));
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [isAdding, setIsAdding] = useState(false);
  const [searchTerm, setSearchTerm] = useKeptState('inventory.search', '');
  const [showRuleIntel, setShowRuleIntel] = useState(false);
  const [cogsItem, setCogsItem] = useState<InventoryItem | null>(null);
  const [adjustItem, setAdjustItem] = useState<InventoryItem | null>(null);
  const [historyItem, setHistoryItem] = useState<InventoryItem | null>(null);
  const [isCounting, setIsCounting] = useState(false);
  const [categoryFilter, setCategoryFilter] = useKeptState('inventory.category', '');
  const [taxCategoryFilter, setTaxCategoryFilter] = useKeptState('inventory.taxCategory', '');
  const focusedItem = useRecordFocus('item', { ready: false, onFocus: () => { setSearchTerm(''); setCategoryFilter(''); setTaxCategoryFilter(''); } });
  const [isManagingCategories, setIsManagingCategories] = useState(false);
  const baseCurrency = useLedgerStore(s => s.baseCurrency);
  // J-15: "Export CSV" writes the shown rows in the shown order, hidden columns left out, prices in the books' decimals
  const itemExport = useMemo(() => itemListExport(baseCurrency, t('inventory.exportCsv')), [baseCurrency, t]);
  const role = useCurrentRole();
  const canChangeStock = role !== 'viewer';
  const canPostStock = canChangeStock && !isGuest;
  const canRevalue = !isGuest && (role === 'owner' || role === 'accountant');
  const [revalueDraft, setRevalueDraft] = useState<{ item: InventoryItem; workspaceId: string | null } | null>(null);
  const revalueItem = revalueDraft && revalueDraft.workspaceId === workspaceId ? revalueDraft.item : null;
  const setRevalueItem = useCallback((item: InventoryItem | null) => setRevalueDraft(item ? { item, workspaceId } : null), [workspaceId]);
  useEffect(() => {
    if (!workspaceId || !uid) return;
    let active = true;
    const q = query(
      collection(db, 'inventory'),
      where('workspaceId', '==', workspaceId),
    );

    const unsubInventory = onSnapshot(q, (snapshot) => {
      if (!active) return;
      const data = snapshot.docs.map(d => ({ ...d.data(), id: d.id } as InventoryItem));
      setItems(data.filter(i => i.workspaceId === workspaceId && !isDeletePending(`inventory/${i.id}`)));
      setLoadFailed(false);
      setLoading(false);
    }, () => { if (active) { setLoadFailed(true); setLoading(false); } });

    return () => {
      active = false;
      unsubInventory();
    };
  }, [workspaceId, uid, loadAttempt]);

  const activeTransactions = useMemo(() => storeTransactions.filter(isPostable), [storeTransactions]);
  const economicItems = useMemo(() => StrategicEngine.analyzeUnitEconomics(items, activeTransactions, accounts, baseCurrency), [items, activeTransactions, accounts, baseCurrency]);

  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [imageRefresh, setImageRefresh] = useState<Record<string, number>>({});
  const taxRatesForItems = useLedgerStore(s => s.taxRates || []);
  const salesTaxCodes = useMemo(() => taxRatesForItems.filter(r => r.type === 'Sales' && r.appliesTo !== 'purchases').map(r => ({ id: r.id, name: r.name })), [taxRatesForItems]);

  const handleUpdate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editingItem) return;

    const formData = new FormData(e.currentTarget);
    const updates: Partial<InventoryItem> = {
      name: formData.get('name') as string,
      sku: formData.get('sku') as string,
      description: formData.get('description') as string,
      unitPriceCents: TruthEngine.parseAmountToCents(formData.get('unitPrice') as string, baseCurrency),
      ...((Number(editingItem.quantityAtHand) || 0) > 0 ? {} : { unitCostCents: TruthEngine.parseAmountToCents(formData.get('unitCost') as string, baseCurrency) }),
      reorderPoint: Number.parseInt(formData.get('reorderPoint') as string, 10) || 0,
      measurementUnit: formData.get('measurementUnit') as string || undefined,
      unitsPerPackage: formData.get('unitsPerPackage') ? Number.parseInt(formData.get('unitsPerPackage') as string, 10) || 1 : undefined,
      category: formData.get('category') as string,
      itemType: formData.get('itemType') === 'service' && !editingItem.quantityAtHand ? 'service' : (editingItem.quantityAtHand ? editingItem.itemType || 'stock' : 'stock'),
      productTaxCategory: (formData.get('productTaxCategory') as string) || undefined,
      bundleParts: parseBundleParts(formData.get('bundleParts')),
      assembleOnDemand: formData.get('assembleOnDemand') === 'on',
      consignment: (formData.get('consignment') as string) || undefined,
      locationLevels: parseLocationLevelsJson(formData.get('locationLevels')) };

    try {
      const defaults = cleanDocumentDefaults(JSON.parse(String(formData.get('documentDefaults') || '{}')));
      await saveInventoryItem(workspaceId || '', {
        id: editingItem.id,
        ...updates,
        documentDefaults: Object.keys(defaults).length ? defaults : null,
        trade: itemTradeFromForm(formData.get('commodityCode'), formData.get('netMassKg')),
        defaultTaxCodeId: String(formData.get('defaultTaxCodeId') || '') || null });
      setEditingItem(null);
      toast.success(t('inventory.inventoryItemUpdated'));
    } catch {
      toast.error(t('inventory.failedUpdateItem'));
    }
  };

  const recordOpeningStock = async (itemId: string, name: string, quantity: number) => {
    if (isGuest) throw new Error(t('inventory.openingStockNeedsSignedWorkspace'));
    const inventoryAcc = inventoryAccountsOf(accounts)[0];
    const equityAcc = defaultOffsetAccount(accounts, 'opening');
    if (!workspaceId || !inventoryAcc || !equityAcc) {
      toast.warning(t('inventory.addedNoStock', { name }), { description: t('inventory.recordOpeningStockAddInventory') });
      return;
    }
    try {
      await adjustStockRequest({ workspaceId, itemId, quantityChange: quantity, type: 'opening', inventoryAccountId: inventoryAcc.id, offsetAccountId: equityAcc.id });
      toast.success(t('inventory.addedStock', { name, quantity }));
    } catch (err) {
      toast.warning(t('inventory.addedNoStock', { name }), { description: t('inventory.openingStockNotRecordedUse', { message: (err as Error).message }) });
    }
  };

  const handleAdd = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);

    const newItem: Omit<InventoryItem, 'id'> = {
      metadata: (() => {
        const metadata = defaultsMetadata(undefined, cleanDocumentDefaults(JSON.parse(String(formData.get('documentDefaults') || '{}'))));
        const trade = itemTradeFromForm(formData.get('commodityCode'), formData.get('netMassKg'));
        return trade ? { ...metadata, trade } : metadata;
      })(),
      uid: uid || '',
      workspaceId: workspaceId || '',
      name: formData.get('name') as string,
      sku: formData.get('sku') as string,
      description: formData.get('description') as string,
      unitPriceCents: TruthEngine.parseAmountToCents(formData.get('unitPrice') as string, baseCurrency),
      unitCostCents: TruthEngine.parseAmountToCents(formData.get('unitCost') as string, baseCurrency),
      quantityAtHand: 0,
      reorderPoint: Number.parseInt(formData.get('reorderPoint') as string, 10) || 0,
      measurementUnit: formData.get('measurementUnit') as string || undefined,
      unitsPerPackage: formData.get('unitsPerPackage') ? Number.parseInt(formData.get('unitsPerPackage') as string, 10) || 1 : undefined,
      category: formData.get('category') as string,
      itemType: formData.get('itemType') === 'service' ? 'service' : 'stock',
      defaultTaxCodeId: (formData.get('defaultTaxCodeId') as string) || undefined,
      productTaxCategory: (formData.get('productTaxCategory') as string) || undefined,
      bundleParts: parseBundleParts(formData.get('bundleParts')),
      assembleOnDemand: formData.get('assembleOnDemand') === 'on',
      consignment: (formData.get('consignment') as string) || undefined,
      locationLevels: parseLocationLevelsJson(formData.get('locationLevels')),
      createdAt: new Date().toISOString() };

    const openingQty = newItem.itemType === 'service' ? 0 : Number(formData.get('quantity')) || 0;
    if (isGuest && openingQty !== 0) { toast.error(t('inventory.openingStockNeedsSignedWorkspace2')); return; }
    try {
      const saved = await saveInventoryItem(workspaceId || '', newItem as unknown as Record<string, unknown>) as { id?: string } | undefined;
      setIsAdding(false);
      if (openingQty > 0 && saved?.id) await recordOpeningStock(saved.id, newItem.name, openingQty);
      else toast.success(t('inventory.inventoryItemAdded'));
    } catch {
      toast.error(t('inventory.failedAddItem'));
    }
  };

  const quickAddItem = async (name: string) => {
    await saveInventoryItem(workspaceId || '', {
      name, sku: '', description: '', unitPriceCents: 0, unitCostCents: 0, reorderPoint: 0,
      category: categoryFilter || '' });
    toast.success(t('inventory.added', { name }));
  };

  const saveItemField = useCallback(async (item: InventoryItem, field: 'name' | 'sku' | 'category' | 'unitPriceCents' | 'unitCostCents' | 'standardCostCents', value: string | number) => {
    await saveInventoryItemField(workspaceId || '', item.id, field, value);
    toast.success(inventoryWords.t('inventory.saved'));
  }, [workspaceId]);

  const countItem = useCallback(async (item: InventoryItem, counted: number) => {
    if (isGuest) throw new Error(inventoryWords.t('inventory.stockCountsNeedSignedWorkspace'));
    const inventoryAcc = inventoryAccountsOf(accounts)[0];
    const varianceAcc = defaultOffsetAccount(accounts, 'count');
    if (!workspaceId || !inventoryAcc || !varianceAcc) throw new Error(inventoryWords.t('inventory.addInventoryAccountVarianceCost'));
    const result = await countStockRequest({ workspaceId, inventoryAccountId: inventoryAcc.id, offsetAccountId: varianceAcc.id, reason: 'Corrected in the inventory list', counts: [{ itemId: item.id, counted }] });
    toast.success(inventoryWords.t('inventory.stock', { name: item.name, counted }), { description: inventoryWords.t('inventory.differenceRecorded', { amount: formatCurrency(result.valueCents, baseCurrency), name: varianceAcc.name }) });
  }, [isGuest, accounts, workspaceId, baseCurrency]);

  const handleDelete = useCallback(async (id: string) => {
    const item = items.find(i => i.id === id);
    if (!item) return;
    if (item.quantityAtHand > 0 && !safeConfirm(inventoryWords.t('inventory.hasUnitsHandRepresentingAsset', { name: item.name, quantityAtHand: item.quantityAtHand }))) return;
    const at = items.findIndex(i => i.id === id);
    deleteWithUndo({
      key: `inventory/${id}`,
      label: inventoryWords.t('inventory.item', { name: item.name }),
      hide: () => setItems(prev => prev.filter(i => i.id !== id)),
      restore: () => setItems(prev => {
        const rows = prev.filter(i => i.id !== id);
        rows.splice(at < 0 ? rows.length : Math.min(at, rows.length), 0, item);
        return rows;
      }),
      commit: () => removeInventoryItem(workspaceId || '', id) });
  }, [items, workspaceId]);

  const categories = useMemo(() => categoryCounts(items).map(c => c.name), [items]);
  const displayItems = useMemo<InventoryRowItem[]>(() => {
    const matches = (item: InventoryItem) =>
      (!categoryFilter || (item.category || '').trim() === categoryFilter) &&
      (!taxCategoryFilter || effectiveTaxCategory(item.productTaxCategory) === taxCategoryFilter) &&
      (item.name.toLowerCase().includes(searchTerm.toLowerCase()) || (item.sku || '').toLowerCase().includes(searchTerm.toLowerCase()));
    return (showRuleIntel ? economicItems : items).filter(matches);
  }, [showRuleIntel, economicItems, items, categoryFilter, taxCategoryFilter, searchTerm]);

  const atRiskCount = useMemo(() => economicItems.filter(i => i.anomaly || i.resilience === 'Critical').length, [economicItems]);
  const avgIntegrity = useMemo(
    () => (economicItems.length > 0 ? Math.round(economicItems.reduce((acc, i) => acc + i.integrityScore, 0) / economicItems.length) : 0),
    [economicItems],
  );

  const inventoryColumns = useMemo(() => buildInventoryColumns({
    currency: baseCurrency,
    workspaceId,
    items,
    categories,
    imageRefresh,
    showRuleIntel,
    canChangeStock,
    standardCostingEnabled,
    canPostStock,
    canRevalue,
    onSaveField: saveItemField,
    onCountItem: countItem,
    onRevalueItem: setRevalueItem,
    onCogsItem: setCogsItem,
    onAdjustItem: setAdjustItem,
    onHistoryItem: setHistoryItem,
    onEditItem: setEditingItem,
    onDeleteItem: handleDelete }), [baseCurrency, workspaceId, items, categories, imageRefresh, showRuleIntel, canChangeStock, standardCostingEnabled, canPostStock, canRevalue, saveItemField, countItem, setRevalueItem, handleDelete]);

  const closeItemDialog = () => { setIsAdding(false); setEditingItem(null); };

  return (
    <div className="space-y-8 p-4 sm:p-6 lg:p-8">
      {loadFailed && <div role="status">{t('inventory.inventoryCouldNotBeLoaded')} <button type="button" onClick={() => { setLoading(true); setLoadFailed(false); setLoadAttempt(n => n + 1); }}>{t('inventory.tryAgain')}</button></div>}
      {focusedItem && loading && <p role="status">{t('inventory.loadingLinkedItem')}</p>}
      {focusedItem && !loading && !loadFailed && workspaceId && uid && !items.some(item => item.id === focusedItem) && <p role="status">{t('inventory.itemWasNotFoundThese')}</p>}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 py-6 px-2 border-b border-[var(--line)]/30">
        <div className="space-y-4">
          <div className="flex items-center gap-5">
            <div className="w-14 h-14 rounded-[28px] bg-[var(--surface)] flex items-center justify-center text-[var(--pos)] shadow-[0_0_30px_rgba(16,185,129,0.2)] border border-white/5 shrink-0">
              <Package aria-hidden="true" size={28} />
            </div>
            <div>
              <h1 className="text-3xl md:text-5xl font-display font-black text-[var(--text)] tracking-tight">
                {t('inventory.inventory')}
              </h1>
              <p className="text-xs font-black text-[var(--muted)] uppercase tracking-[0.35em] font-mono">
                {t('inventory.realTimeStockManagement')}
              </p>
            </div>
          </div>
          {!isGuest && <StockPolicySwitch />}
          {isGuest && <p className="text-sm text-[var(--muted)]">{t('inventory.itemsSaveLocallyOpeningStock')}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setShowRuleIntel(!showRuleIntel)}
            className={cn(
              'min-h-11 px-5 py-2.5 rounded-2xl font-bold text-xs uppercase tracking-wider transition-all border flex items-center gap-2',
              showRuleIntel
                ? 'bg-[var(--elevated)] text-[var(--text)] border-[var(--brass)] shadow-sm'
                : 'bg-[var(--surface)] text-[var(--muted)] border-[var(--line)] hover:text-[var(--text)]',
            )}
          >
            <BarChart3 aria-hidden="true" size={16} />
            {showRuleIntel ? t('inventory.aiActive', { product: BRAND_NAME }) : t('inventory.ruleIntel')}
          </button>

          {canChangeStock && items.length > 0 && (
            <button
              type="button"
              disabled={!canPostStock}
              onClick={() => { if (canPostStock) setIsCounting(true); }}
              className="min-h-11 px-5 py-2.5 rounded-2xl font-bold text-xs uppercase tracking-wider border bg-[var(--surface)] text-[var(--text)] border-[var(--line)] hover:bg-[var(--elevated)] disabled:opacity-50 flex items-center gap-2"
            >
              <ClipboardList aria-hidden="true" size={16} />
              {t('inventory.stockCount')}
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsAdding(true)}
            className="min-h-11 px-6 py-2.5 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-2xl text-xs font-bold uppercase tracking-wider shadow-md hover:opacity-95 transition-all flex items-center gap-2 border border-white/10 active:scale-95"
          >
            <Plus aria-hidden="true" size={18} />
            {t('inventory.enlistAsset')}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-4 gap-6">
        <div className="xl:col-span-3 bg-[var(--contrast-bg)] p-6 sm:p-10 rounded-xl text-[var(--contrast-fg)] flex flex-col md:flex-row items-center justify-between gap-8 border border-white/5 relative overflow-hidden">
          <div className="absolute top-0 right-0 p-10 opacity-[0.03] pointer-events-none">
            <Database aria-hidden="true" size={200} />
          </div>
          <div className="relative z-10 w-full md:w-2/3">
            <div className="flex items-center gap-5 mb-4">
              <div className="w-12 h-12 bg-[var(--surface)]/10 rounded-2xl flex items-center justify-center text-[var(--contrast-fg)] border border-white/5">
                <Zap aria-hidden="true" size={24} />
              </div>
              <div>
                <h2 className="text-2xl font-black uppercase tracking-tighter">{t('inventory.ruleInventoryCore')}</h2>
                <p className="text-xs font-bold text-[var(--contrast-fg)]/75 uppercase tracking-widest truncate italic font-mono">{t('inventory.realTimeDataChainSynthesis')}</p>
              </div>
            </div>
            <p className="text-sm text-[var(--contrast-fg)]/80 leading-relaxed font-medium">
              {fillNodes(t('inventory.synthesizingTransactionNodesSkusCore'), { count: <span className="text-[var(--contrast-fg)] font-black">{activeTransactions.length}</span>, count2: <span className="text-[var(--contrast-fg)] font-black">{items.length}</span> })}
            </p>
          </div>
          <div className="relative z-10 flex flex-col items-center md:items-end w-full md:w-1/3">
            <div className="flex flex-col items-center">
              <div className="flex items-baseline gap-3">
                <span className="text-6xl font-black tracking-tighter text-[var(--contrast-fg)]">{avgIntegrity}</span>
                <div className="flex flex-col">
                  <span className="text-xs font-black text-[var(--brass-text)] uppercase tracking-widest">{t('inventory.avgIntegrity')}</span>
                  <span className="text-xs font-bold text-[var(--contrast-fg)]/75 uppercase tracking-tighter">{t('inventory.confidenceIndex')}</span>
                </div>
              </div>
              <div className="w-48 h-1.5 bg-[var(--surface)]/10 rounded-full mt-4 overflow-hidden">
                <motion.div
                  initial={{ width: 0 }}
                  animate={percentWidthStyle(avgIntegrity)}
                  className="h-full bg-[var(--brass)]"
                  transition={{ duration: 1.5, ease: 'easeOut' }}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="bg-[var(--surface)] p-6 sm:p-8 rounded-xl border border-[var(--line)] flex flex-col justify-between shadow-sm">
          <div>
            <div className="flex items-center gap-4 mb-4">
              <div className={cn('w-11 h-11 rounded-2xl flex items-center justify-center border', atRiskCount > 0 ? 'bg-[var(--neg)]/10 text-[var(--neg)] border-[var(--neg)]/30' : 'bg-[var(--ink)] text-[var(--muted)] border-[var(--line)]')}>
                <ShieldAlert aria-hidden="true" size={22} />
              </div>
              <span className="text-xs font-black text-[var(--muted)] uppercase tracking-[0.2em]">{t('inventory.assetRisk')}</span>
            </div>
            <div className="flex items-baseline gap-3">
              <span className="text-3xl md:text-5xl font-black text-[var(--text)]">{atRiskCount}</span>
              <span className={cn('text-xs font-black uppercase tracking-widest', atRiskCount > 0 ? 'text-[var(--neg)] dark:text-[var(--neg)]' : 'text-[var(--muted)]')}>{t('inventory.risk')}</span>
            </div>
          </div>
          <div className="pt-4 border-t border-[var(--line)]/50">
            <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest mb-2">{t('inventory.primaryRiskVector')}</p>
            <div className="flex items-center gap-2">
              <div className={cn('w-2 h-2 rounded-full', economicItems.some(i => i.anomaly) ? 'bg-[var(--neg)] animate-pulse' : 'bg-[var(--pos)]')} />
              <span className="text-xs font-black text-[var(--text)] uppercase">
                {economicItems.some(i => i.anomaly) ? t('inventory.anomalousPriceDrift') : t('inventory.optimalSourcing')}
              </span>
            </div>
          </div>
        </div>
      </div>

      {items.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('inventory.filterTaxCategory')}>
            {(['', ...TAX_CATEGORIES.map(c => c.id)] as const).map(id => (
              <button
                key={id || 'all-tax-categories'}
                type="button"
                aria-pressed={taxCategoryFilter === id}
                onClick={() => setTaxCategoryFilter(id)}
                className="option-state min-h-11 px-3 py-1.5 rounded-full text-xs font-semibold border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] transition-colors"
              >
                {id ? taxCategoryLabel(id) : t('inventory.allTaxCategories')}
              </button>
            ))}
          </div>

          {categories.length > 0 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label={t('inventory.filterCategory')}>
              {['', ...categories].map(c => (
                <button
                  key={c || 'all'}
                  type="button"
                  aria-pressed={categoryFilter === c}
                  onClick={() => setCategoryFilter(c)}
                  className="option-state min-h-11 px-3 py-1.5 rounded-full text-xs font-semibold border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] transition-colors"
                >
                  {c || t('inventory.allCategories')}
                </button>
              ))}
              {canChangeStock && (
                <button type="button" onClick={() => setIsManagingCategories(true)} className="px-3 py-1.5 rounded-full text-xs font-semibold text-[var(--pos)] hover:underline">
                  {t('inventory.manageCategories')}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {canChangeStock && (
        <InlineAdd
          label={t('inventory.newItemName')}
          placeholder={t('inventory.addItemTypeNamePress')}
          existing={items.map(i => i.name)}
          onAdd={quickAddItem}
        />
      )}

      <div className="bg-[var(--surface)] rounded-xl border border-[var(--line)] p-3 sm:p-4 overflow-hidden shadow-sm">
        <TanStackDataGrid
          caption={t('inventory.inventoryItems')}
          data={displayItems}
          columns={inventoryColumns}
          totalCount={items.length}
          loading={loading}
          loadingWhat={t('inventory.inventoryItems2')}
          loadingState={<LoadingState what={t('inventory.inventoryItems2')} />}
          searchValue={searchTerm}
          onSearchChange={setSearchTerm}
          manualFilter
          searchLabel={t('inventory.searchInventorySkuItem')}
          searchPlaceholder={t('inventory.scanSkuEntityDna')}
          pageSize={50}
          hidePaginationOnSinglePage
          columnScope="inventory-items"
          columnLabel={t('inventory.inventory')}
          columnNames={[t('inventory.itemSku'), t('inventory.category'), t('inventory.stockLevel'), t('inventory.unitCost'), t('inventory.unitPrice'), t('inventory.actions')]}
          exportConfig={itemExport}
          mobileLayout="cards"
          renderCard={item => (
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <ItemImageThumb itemId={item.id} itemName={item.name} workspaceId={item.workspaceId || workspaceId || ''} refreshKey={imageRefresh[item.id] || 0} />
                  <div className="min-w-0">
                    <InlineEdit
                      value={item.name}
                      label={t('inventory.name', { name: item.name })}
                      canEdit={canChangeStock}
                      validate={v => (String(v) ? null : t('inventory.itemNeedsName'))}
                      onSave={v => saveItemField(item, 'name', v)}
                      className="text-sm font-black text-[var(--text)] block"
                    />
                    <span className="text-xs text-[var(--muted)]">{item.sku || item.category || t('inventory.general')}</span>
                    {isBundle(item) && (
                      <p className="text-xs text-[var(--muted)] font-semibold">
                        {t('inventory.bundle', { bundleSummary: bundleSummary(item, items), value: item.assembleOnDemand ? ` · ${kitBuildableSummary(item, items)}` : '' })}
                      </p>
                    )}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-sm font-black text-[var(--pos)] dark:text-[var(--pos)] font-mono tabular-nums">{formatCurrency(item.unitPriceCents, baseCurrency)}</div>
                  <div className={cn('text-xs font-mono font-bold', item.quantityAtHand <= item.reorderPoint ? 'text-[var(--neg)] dark:text-[var(--neg)]' : 'text-[var(--muted)]')}>
                    {t('inventory.qty', { quantityAtHand: item.quantityAtHand })}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1.5 pt-2 border-t border-[var(--line)]">
                {item.quantityAtHand > 0 && (
                  <button
                    type="button"
                    onClick={() => setCogsItem(item)}
                    className="min-h-11 px-3 py-1.5 bg-[var(--pos)]/10 hover:bg-[var(--pos)]/10 text-[var(--pos)] rounded-lg border border-[var(--pos)]/30 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <ShoppingCart aria-hidden="true" size={14} />
                    {t('inventory.cogs')}
                  </button>
                )}
                {canChangeStock && (
                  <button
                    type="button"
                    aria-label={t('inventory.adjustStock', { name: item.name })}
                    disabled={!canPostStock}
                    onClick={() => { if (canPostStock) setAdjustItem(item); }}
                    className="min-h-11 min-w-11 p-2 hover:bg-[var(--elevated)] rounded-xl border border-[var(--line)] inline-flex items-center justify-center"
                  >
                    <SlidersHorizontal aria-hidden="true" size={16} className="text-[var(--muted)]" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={t('inventory.stockHistory', { name: item.name })}
                  onClick={() => setHistoryItem(item)}
                  className="min-h-11 min-w-11 p-2 hover:bg-[var(--elevated)] rounded-xl border border-[var(--line)] inline-flex items-center justify-center"
                >
                  <History aria-hidden="true" size={16} className="text-[var(--muted)]" />
                </button>
                <button
                  type="button"
                  aria-label={t('inventory.editItem', { name: item.name })}
                  onClick={() => setEditingItem(item)}
                  className="min-h-11 min-w-11 p-2 hover:bg-[var(--elevated)] rounded-xl border border-[var(--line)] inline-flex items-center justify-center"
                >
                  <Edit2 aria-hidden="true" size={16} className="text-[var(--muted)]" />
                </button>
                <ConfirmButton
                  aria-label={t('inventory.delete', { name: item.name })}
                  onConfirm={async () => handleDelete(item.id)}
                  confirmMessage={t('inventory.youSureYouWantDelete')}
                  className="min-h-11 min-w-11 p-2 hover:bg-[var(--neg)]/10 rounded-xl border border-[var(--line)] text-[var(--neg)] inline-flex items-center justify-center"
                >
                  <Trash2 aria-hidden="true" size={16} />
                </ConfirmButton>
              </div>
            </div>
          )}
          focusRowId={focusedItem}
          getRowProps={item => ({ id: recordElementId('item', item.id), className: cn('group', focusedItem === item.id && 'ring-2 ring-inset ring-[var(--focus)]') })}
          emptyState={!loadFailed && !focusedItem ? (
            <EmptyState
              title={t('inventory.noItemsYet')}
              description={t('inventory.itemsWhatYouSellBuy')}
              actionLabel={canChangeStock ? t('inventory.addYourFirstItem') : undefined}
              onAction={canChangeStock ? () => setIsAdding(true) : undefined}
            />
          ) : null}
          filteredEmptyState={!loadFailed && !focusedItem ? (
            <EmptyState
              title={t('inventory.noItemsMatchTheseFilters')}
              description={t('inventory.chooseAnotherSearchCategoryTax')}
            />
          ) : null}
        />
      </div>

      {(items.some(isConsignment) ||
        (dimensionNodes || []).some(
          n => isConsigneeLocationNode(n) || isConsignorLocationNode(n) || (canChangeStock && n.dimensionId === 'location' && n.status !== 'archived'),
        )) && (
        <div className="mt-10">
          <ConsignmentStockPanel items={items} currency={baseCurrency} />
        </div>
      )}

      <InventoryItemDialog key={editingItem?.id || 'new-item'} open={isAdding || !!editingItem} editingItem={editingItem} categories={categories} canChangeStock={canChangeStock} currency={baseCurrency} taxCodes={salesTaxCodes} allItems={items} stockActionsAvailable={!isGuest}
        onClose={closeItemDialog} onSubmit={editingItem ? handleUpdate : handleAdd}
        onItemImageChange={itemId => setImageRefresh(current => ({ ...current, [itemId]: (current[itemId] || 0) + 1 }))}
        onAdjust={it => { if (canPostStock) { setEditingItem(null); setAdjustItem(it); } }}
        onRevalue={canRevalue ? it => setRevalueItem(it) : undefined} />

      {cogsItem && workspaceId && (
        <CogsDialog item={cogsItem} workspaceId={workspaceId} accounts={accounts} currency={baseCurrency} onClose={() => setCogsItem(null)} />
      )}
      {canPostStock && adjustItem && workspaceId && (
        <StockAdjustDialog item={adjustItem} workspaceId={workspaceId} accounts={accounts} currency={baseCurrency} onClose={() => setAdjustItem(null)} />
      )}
      {revalueItem && workspaceId && (
        <StockRevalueDialog item={revalueItem} workspaceId={workspaceId} accounts={accounts} currency={baseCurrency} onClose={() => setRevalueItem(null)} />
      )}
      {historyItem && workspaceId && (
        <StockHistoryDialog item={historyItem} workspaceId={workspaceId} currency={baseCurrency} onClose={() => setHistoryItem(null)} />
      )}
      {isManagingCategories && (
        <CategoryManagerDialog items={items} onClose={() => setIsManagingCategories(false)} />
      )}
      {canPostStock && isCounting && workspaceId && (
        <StockCountDialog items={items} workspaceId={workspaceId} accounts={accounts} currency={baseCurrency} onClose={() => setIsCounting(false)} />
      )}
    </div>
  );
}
