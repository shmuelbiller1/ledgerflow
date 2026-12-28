import DocumentDefaultsEditor from '../../../components/common/DocumentDefaultsEditor';
import { itemDocumentDefaultsOf } from '../../../lib/documentDefaults';
import { amountStep, minorToMajor } from '../../../lib/utils';
import { useNativeFormErrors } from '../../../hooks/useNativeFormErrors';
import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { X } from 'lucide-react';
import AsyncButton from '../../../components/ui/AsyncButton';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import { TAX_CATEGORIES } from '../../../lib/tax/taxCategories';
import { useState, useMemo } from 'react';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { bundlePartChoices, bundleProblem, type BundlePart } from '../../../lib/itemBundles';
import { levelProblem } from '../../../lib/locationLevels';
import { UNITS } from '../../../lib/units';
import { CONSIGNMENT_OPTIONS } from '../../../lib/consignmentStock';
import { itemTradeOf } from '../../../lib/itemTrade';
import RecordNotesPanel from '../../../components/common/RecordNotesPanel';
import type { InventoryItem } from '../../../types';

import ItemImagePanel from './ItemImagePanel';
import { inventoryWords } from '../../../locales/areas/inventory';
import { useArea } from '../../../locales/useArea';
import { openBooksCurrency } from '../../../lib/currencyMinorUnits';

interface InventoryItemDialogProps {
  open: boolean;
  editingItem: InventoryItem | null;
  categories: string[];
  /** A-7: the sales tax codes an item may default to (Settings → Taxes) */
  taxCodes?: Array<{ id: string; name: string }>;
  /** A-19: every item, so a bundle can pick its parts */
  allItems?: InventoryItem[];
  canChangeStock: boolean;
  stockActionsAvailable?: boolean;
  onClose: () => void;
  saving?: boolean;
  onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
  onItemImageChange?: (itemId: string) => void;
  /** Opens Adjust stock for the item being edited (its quantity changes only through the books). */
  onAdjust: (item: InventoryItem) => void;
  /** ISS-130: the cost of stock on hand changes only by a revaluation (owners and accountants) */
  onRevalue?: (item: InventoryItem) => void;
  /** MU-01: the books' currency, whose minor units the cost and price are typed in */
  currency?: string;
}

/** The add / edit item form of the Inventory screen (F-16: moved out of Inventory.tsx). */
export default function InventoryItemDialog({ open, editingItem, categories, taxCodes = [], allItems = [], canChangeStock, stockActionsAvailable = true, currency = openBooksCurrency(), onClose, saving = false, onSubmit, onItemImageChange, onAdjust, onRevalue }: InventoryItemDialogProps) {
  const t = useArea(inventoryWords);
  const { formRef, clearFieldError } = useNativeFormErrors(open);
  // ISS-130: with stock on hand the cost is on the books; it changes by a revaluation, never by this form
  // ISS-130: stock above zero has a value on the books; its cost changes only through a revaluation
  const costLocked = (Number(editingItem?.quantityAtHand) || 0) > 0;
  // A-19: the bundle's parts, held here and written into the form as JSON. The parent keys this
  // dialog by item id, so switching items gives fresh state without an effect.
  const itemDefaults = () => {
    const { taxCodeId: _tax, ...hints } = itemDocumentDefaultsOf(editingItem);
    return hints; // Tax has its own existing form field; never retain a hidden duplicate.
  };
  const [documentDefaults, setDocumentDefaults] = useState(itemDefaults);
  const [formEdited, setFormEdited] = useState(false);
  const [defaultsSource, setDefaultsSource] = useState({ open, item: editingItem });
  if (open !== defaultsSource.open || editingItem !== defaultsSource.item) {
    setDefaultsSource({ open, item: editingItem });
    setDocumentDefaults(itemDefaults());
    setFormEdited(false);
  }
  const [parts, setParts] = useState<BundlePart[]>(editingItem?.bundleParts || []);
  const [partToAdd, setPartToAdd] = useState('');
  const [partQuantity, setPartQuantity] = useState('1');
  const dirty = formEdited
    || partToAdd !== ''
    || JSON.stringify(parts) !== JSON.stringify(editingItem?.bundleParts || [])
    || JSON.stringify(documentDefaults) !== JSON.stringify(itemDefaults());
  const guardedClose = useGuardedClose(dirty, t('inventoryItemDialog.item'), onClose, open);
  const requestClose = () => { if (saving) return; guardedClose(); };
  const { dialogProps: itemDialogProps, titleId: itemTitleId } = useDialog(requestClose, open);
  const choices = useMemo(() => bundlePartChoices(editingItem?.id || '', allItems), [allItems, editingItem?.id]);
  const partsProblem = parts.length ? bundleProblem({ id: editingItem?.id || '', name: '' }, parts, allItems) : undefined;
  const candidateParts = partToAdd
    ? parts.some(part => part.itemId === partToAdd)
      ? parts.map(part => part.itemId === partToAdd ? { ...part, quantity: Number(partQuantity) } : part)
      : [...parts, { itemId: partToAdd, quantity: Number(partQuantity) }]
    : parts;
  const candidateProblem = partToAdd ? bundleProblem({ id: editingItem?.id || '', name: '' }, candidateParts, allItems) : undefined;
  const addPart = () => {
    if (!partToAdd || candidateProblem) return;
    setParts(candidateParts);
    setPartToAdd(''); setPartQuantity('1');
  };
  // A-115: minimum/maximum per location, held here and written into the form as JSON. The parent
  // keys this dialog by item id, so switching items gives fresh state without an effect.
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes || []);
  const [levelDrafts, setLevelDrafts] = useState<Record<string, { min: string; max: string }>>(() =>
    Object.fromEntries(Object.entries(editingItem?.locationLevels || {}).map(([id, l]) => [id, { min: String(l.min), max: String(l.max) }])) as Record<string, { min: string; max: string }>);
  const locationNodes = useMemo(() => {
    const byId = new Map((dimensionNodes || []).filter(n => n.dimensionId === 'location').map(n => [n.id, n]));
    const rows = [...byId.values()].filter(n => n.status !== 'archived');
    for (const id of Object.keys(levelDrafts)) {
      if (!rows.some(n => n.id === id) && (levelDrafts[id].min.trim() || levelDrafts[id].max.trim())) {
        rows.push(byId.get(id) || { id, dimensionId: 'location', description: id });
      }
    }
    return rows.sort((a, b) => a.description.localeCompare(b.description, undefined, { sensitivity: 'base' }));
  }, [dimensionNodes, levelDrafts]);
  const levelsJson = JSON.stringify(Object.fromEntries(locationNodes.flatMap(n => {
    const draft = levelDrafts[n.id] || { min: '', max: '' };
    if ((!draft.min.trim() && !draft.max.trim()) || levelProblem(draft.min, draft.max)) return [];
    return [[n.id, { min: Number(draft.min), max: Number(draft.max) }]];
  })));
  return (
    <AnimatePresence>
        {open && (
          <section className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.button
              type="button"
              role="button"
              aria-label={t('inventoryItemDialog.closeItemDialog')}
              aria-hidden="true"
              tabIndex={-1}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={requestClose}
              className="absolute inset-0 bg-[var(--surface)]/60 backdrop-blur-md"
            />
            <motion.div
              {...itemDialogProps}
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              tabIndex={0}
              className="relative w-full max-w-2xl bg-[var(--surface)] rounded-[40px] shadow-2xl border border-[var(--line)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain"
            >
              <div className="p-4 md:p-8 border-b border-[var(--line)] flex items-center justify-between">
                <h2 id={itemTitleId} className="text-xl font-black text-[var(--text)] tracking-tighter">
                  {editingItem ? t('inventoryItemDialog.editInventoryItem') : t('inventoryItemDialog.newInventoryItem')}
                </h2>
                <button type="button" aria-label={t('inventoryItemDialog.closeItemDialog')}
                  onClick={requestClose} disabled={saving} aria-busy={saving}
                  className="btn-quiet btn-icon min-h-11 min-w-11 rounded-full p-2"
                >
                  <X aria-hidden="true" size={20} className="text-[var(--faint)]" />
                </button>
              </div>
              <form ref={formRef} onInput={() => setFormEdited(true)} onChange={() => setFormEdited(true)} onSubmit={event => { if (saving) { event.preventDefault(); return; } if (partsProblem) { event.preventDefault(); formRef.current?.querySelector<HTMLSelectElement>('#inv-bundle-part')?.focus(); return; } onSubmit(event); }} className="p-4 md:p-8 grid grid-cols-1 sm:grid-cols-2 gap-6">
                <div className="sm:col-span-2 space-y-2">
                  <label htmlFor="inv-item-name" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.itemName')}</label>
                  <input 
                    id="inv-item-name" dir="auto"
                    name="name" 
                    defaultValue={editingItem?.name}
                    required 
                    className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold" 
                  />
                </div>
                <div className="space-y-2">
                  <label htmlFor="inv-sku" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.sku')}</label>
                  <input 
                    id="inv-sku"
                    name="sku" 
                    defaultValue={editingItem?.sku}
                    required 
                    className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold" 
                  />
                </div>
                <div className="space-y-2">
                  <label htmlFor="inv-category" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventory.category')}</label>
                  <input 
                    id="inv-category"
                    name="category" 
                    list="inv-category-options"
                    defaultValue={editingItem?.category}
                    className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold" 
                  />
                </div>
                <div className="space-y-2">
                  <label htmlFor="inv-item-type" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.kind')}</label>
                  <select id="inv-item-type" name="itemType" defaultValue={editingItem?.itemType || 'stock'} disabled={Boolean(editingItem?.quantityAtHand)}
                    className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold">
                    <option value="stock">{t('inventoryItemDialog.stockItemCountedCostedWhen')}</option>
                    <option value="service">{t('inventoryItemDialog.serviceNoStockFillsPrice')}</option>
                  </select>
                  {Boolean(editingItem?.quantityAtHand) && <p className="text-xs text-[var(--muted)]">{t('inventoryItemDialog.hasStockHandSoStays')}</p>}
                </div>
                <datalist id="inv-category-options">
                  {categories.map(c => <option key={c} value={c} />)}
                </datalist>
                <div className="space-y-2">
                  <label htmlFor="inv-unit-cost" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.unitCost', { currency })}</label>
                  <input 
                    id="inv-unit-cost"
                    name="unitCost" 
                    type="number" 
                    step={amountStep(currency)}
                    defaultValue={editingItem ? minorToMajor(editingItem.unitCostCents, currency) : undefined}
                    required 
                    readOnly={costLocked}
                    aria-describedby={costLocked ? 'inv-unit-cost-locked' : undefined}
                    className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold read-only:opacity-70" 
                  />
                  {costLocked && editingItem && <p id="inv-unit-cost-locked" className="text-xs text-[var(--muted)]">
                    {t('inventoryItemDialog.hasStockHandSoIts')}
                    {onRevalue && <> <button type="button" onClick={() => onRevalue(editingItem)} className="btn-quiet min-h-11 px-1 font-semibold text-[var(--pos)] link-affordance">{t('inventoryItemDialog.revalueCost')}</button></>}
                  </p>}
                </div>
                <div className="space-y-2">
                  <label htmlFor="inv-unit-price" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.unitPrice', { currency })}</label>
                  <input 
                    id="inv-unit-price"
                    name="unitPrice" 
                    type="number" 
                    step={amountStep(currency)}
                    defaultValue={editingItem ? minorToMajor(editingItem.unitPriceCents, currency) : undefined}
                    required 
                    className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold" 
                  />
                </div>
                {editingItem ? (
                  <div className="space-y-2">
                    <p className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.quantityHand')}</p>
                    <div className="flex items-center justify-between px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl font-bold">
                      <span className="tabular-nums">{editingItem.quantityAtHand}{editingItem.measurementUnit ? ` ${editingItem.measurementUnit}` : ''}</span>
                      {canChangeStock && (
                        <button type="button" disabled={!stockActionsAvailable} onClick={() => { if (stockActionsAvailable) onAdjust(editingItem); }} className="inline-flex items-center min-h-11 btn-quiet px-1 text-xs font-semibold text-[var(--pos)] link-affordance">
                          {t('inventoryItemDialog.adjustStock')}
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label htmlFor="inv-quantity" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.openingStock')}</label>
                    <input
                      id="inv-quantity"
                      name="quantity"
                      disabled={!stockActionsAvailable}
                      type="number"
                      min="0"
                      step="any"
                      defaultValue={0}
                      aria-describedby="inv-quantity-help"
                      className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold"
                    />
                    <p id="inv-quantity-help" className="text-xs text-[var(--muted)]">{stockActionsAvailable ? t('inventoryItemDialog.recordedUnitCostAgainstOpening') : t('inventoryItemDialog.openingStockNeedsSignedWorkspace')}</p>
                  </div>
                )}
                <div className="space-y-2">
                  <label htmlFor="inv-default-tax" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.defaultTaxCode')}</label>
                  <select id="inv-default-tax" name="defaultTaxCodeId" defaultValue={editingItem?.defaultTaxCodeId || ''}
                    className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold">
                    <option value="">{t('inventoryItemDialog.noDefaultInvoicesTaxChoice')}</option>
                    {taxCodes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  <p className="text-xs text-[var(--muted)]">{t('inventoryItemDialog.choosingItemInvoiceFillsTax')}</p>
                </div>
                <div className="space-y-2">
                  <label htmlFor="inv-tax-category" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.taxCategory')}</label>
                  <select id="inv-tax-category" name="productTaxCategory" defaultValue={editingItem?.productTaxCategory || ''}
                    className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold">
                    <option value="">{t('inventoryItemDialog.generalGoodsDefault')}</option>
                    {TAX_CATEGORIES.filter(c => c.id !== 'general').map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                  <p className="text-xs text-[var(--muted)]">{t('inventoryItemDialog.whichKindThingSoStates')}</p>
                </div>
                <div className="md:col-span-2">
                  <DocumentDefaultsEditor side="item" value={documentDefaults} onChange={setDocumentDefaults} showTax={false} />
                  <input type="hidden" name="documentDefaults" value={JSON.stringify(documentDefaults)} />
                </div>
                <div className="space-y-2 md:col-span-2">
                  <span id="inv-bundle-label" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.bundleParts')}</span>
                  <input type="hidden" name="bundleParts" value={JSON.stringify(parts)} />
                  <div className="flex flex-wrap items-center gap-2" role="group" aria-labelledby="inv-bundle-label">
                    <label htmlFor="inv-bundle-part" className="sr-only">{t('inventoryItemDialog.itemAddAsBundlePart')}</label>
                    <select aria-invalid={Boolean(candidateProblem || partsProblem)} aria-describedby={[candidateProblem && 'inv-bundle-candidate-error', partsProblem && 'inv-bundle-parts-error'].filter(Boolean).join(' ') || undefined} id="inv-bundle-part" value={partToAdd} onChange={e => { clearFieldError('inv-bundle-qty'); setPartToAdd(e.target.value); }}
                      className="input-field max-w-full min-w-0 px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-2xl font-bold text-sm">
                      <option value="">{t('inventoryItemDialog.chooseItem')}</option>
                      {choices.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
                    </select>
                    <label htmlFor="inv-bundle-qty" className="sr-only">{t('inventoryItemDialog.howManyPartOneBundle')}</label>
                    <input id="inv-bundle-qty" aria-invalid={Boolean(candidateProblem)} aria-describedby={candidateProblem ? 'inv-bundle-candidate-error' : undefined} type="number" min={1} step={1} value={partQuantity} onChange={e => setPartQuantity(e.target.value)}
                      className="input-field w-24 px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-2xl font-bold text-sm" />
                    <button type="button" disabled={!partToAdd || Boolean(candidateProblem)} onClick={addPart} className="min-h-11 btn-tonal px-4 py-3 rounded-2xl text-xs font-black uppercase tracking-widest">{t('inventoryItemDialog.addPart')}</button>
                  </div>
                  {candidateProblem && <p id="inv-bundle-candidate-error" role="alert" className="text-xs text-[var(--muted)]">{candidateProblem}</p>}
                  {parts.length > 0 && (
                    <ul className="flex flex-wrap gap-2" aria-label={t('inventoryItemDialog.bundlePartsChosen')}>
                      {parts.map(part => (
                        <li key={part.itemId} className="flex items-center gap-2 px-3 py-1.5 rounded-full border border-[var(--line)] text-xs font-semibold">
                          <span>{part.quantity} × {allItems.find(i => i.id === part.itemId)?.name || t('inventoryItemDialog.removedItem')}</span>
                          <button type="button" aria-label={t('inventoryItemDialog.remove', { name: allItems.find(i => i.id === part.itemId)?.name || t('inventoryItemDialog.removedPart') })}
                            onClick={() => setParts(prev => prev.filter(p => p.itemId !== part.itemId))} className="btn-quiet btn-icon min-h-11 min-w-11">×</button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {partsProblem && <p id="inv-bundle-parts-error" role="alert" className="text-xs text-[var(--warn)]">{partsProblem}</p>}
                  <p className="text-xs text-[var(--muted)]">{t('inventoryItemDialog.recordPartsQuantitiesDefineBundle')}</p>
                  <label className="flex items-center gap-2 text-xs text-[var(--muted)]">
                    <input type="checkbox" name="assembleOnDemand" defaultChecked={Boolean(editingItem?.assembleOnDemand)} />
                    {t('inventoryItemDialog.assembleDemandKitBuiltFrom')}
                  </label>
                </div>
                <div className="space-y-2">
                  <label htmlFor="inv-commodity-code" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.commodityCode')}</label>
                  <input id="inv-commodity-code" name="commodityCode" inputMode="numeric" pattern="[0-9]{4} ?[0-9]{2} ?[0-9]{2}" maxLength={11} defaultValue={itemTradeOf(editingItem).commodityCode}
                    aria-describedby="inv-trade-help" placeholder={t('inventoryItemDialog.8DigitsEG8471')}
                    className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold" />
                </div>
                <div className="space-y-2">
                  <label htmlFor="inv-net-mass" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.netMassPerUnitKg')}</label>
                  <input id="inv-net-mass" name="netMassKg" type="number" min={0} step="any" defaultValue={itemTradeOf(editingItem).netMassKg}
                    aria-describedby="inv-trade-help"
                    className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold" />
                </div>
                <p id="inv-trade-help" className="md:col-span-2 text-xs text-[var(--muted)]">{t('inventoryItemDialog.goodsSoldBoughtFromOther')}</p>
                {editingItem?.consignment ? (
                  <div className="space-y-2 md:col-span-2">
                    <label htmlFor="inv-consignment" className="text-xs font-bold text-[var(--warn)] uppercase tracking-widest">{t('inventoryItemDialog.legacyConsignmentMarkRetired')}</label>
                    <select id="inv-consignment" name="consignment" defaultValue={editingItem.consignment}
                      className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold">
                      {CONSIGNMENT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                    <p className="text-xs text-[var(--muted)]">{t('inventoryItemDialog.consignmentNowTrackedPerLocation')}</p>
                  </div>
                ) : null}
                <div className="space-y-2">
                  <label htmlFor="inv-reorder-point" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.reorderPoint')}</label>
                  <input 
                    id="inv-reorder-point"
                    name="reorderPoint" 
                    type="number" 
                    defaultValue={editingItem?.reorderPoint}
                    placeholder="0"
                    className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold" 
                  />
                </div>
                <fieldset className="space-y-2 md:col-span-2">
                  <legend className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.stockLevelsPerLocation')}</legend>
                  <input type="hidden" name="locationLevels" value={levelsJson} />
                  {locationNodes.length === 0 && (
                    <p className="text-xs text-[var(--muted)]">{t('inventoryItemDialog.noLocationsYetAddLocation')}</p>
                  )}
                  {locationNodes.map(node => {
                    const problem = levelProblem(levelDrafts[node.id]?.min || '', levelDrafts[node.id]?.max || '');
                    const errorId = `inv-level-error-${node.id}`;
                    return <div key={node.id} className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold min-w-28 flex-1">{node.description}</span>
                      <label htmlFor={`inv-level-min-${node.id}`} className="sr-only">{t('inventoryItemDialog.minimum', { description: node.description })}</label>
                      <input id={`inv-level-min-${node.id}`} type="number" min="0" step="1" placeholder={t('inventoryItemDialog.min')}
                        aria-label={t('inventoryItemDialog.minimum', { description: node.description })} aria-invalid={Boolean(problem)} aria-describedby={problem ? errorId : undefined}
                        value={levelDrafts[node.id]?.min || ''}
                        onChange={e => setLevelDrafts(prev => ({ ...prev, [node.id]: { min: e.target.value, max: prev[node.id]?.max || '' } }))}
                        className="input-field w-24 px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-2xl font-bold text-sm" />
                      <label htmlFor={`inv-level-max-${node.id}`} className="sr-only">{t('inventoryItemDialog.maximum', { description: node.description })}</label>
                      <input id={`inv-level-max-${node.id}`} type="number" min="0" step="1" placeholder={t('inventoryItemDialog.max')}
                        aria-label={t('inventoryItemDialog.maximum', { description: node.description })} aria-invalid={Boolean(problem)} aria-describedby={problem ? errorId : undefined}
                        value={levelDrafts[node.id]?.max || ''}
                        onChange={e => setLevelDrafts(prev => ({ ...prev, [node.id]: { min: prev[node.id]?.min || '', max: e.target.value } }))}
                        className="input-field w-24 px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-2xl font-bold text-sm" />
                      {problem && <p id={errorId} role="alert" className="text-xs text-[var(--warn)]">{problem}</p>}
                    </div>;
                  })}
                  <p className="text-xs text-[var(--muted)]">{t('inventoryItemDialog.whenLocationFallsBelowIts')}</p>
                </fieldset>
                <div className="space-y-2">
                  <label htmlFor="inv-uom" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.uomEGPackKg')}</label>
                  <input 
                    id="inv-uom" dir="auto"
                    name="measurementUnit" 
                    type="text" 
                    list="inv-uom-options"
                    defaultValue={editingItem?.measurementUnit}
                    placeholder={t('consignorSupplierSection.optional')}
                    className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold" 
                  />
                  <p className="text-xs text-[var(--muted)]">{t('inventoryItemDialog.chooseSuggestedUnitKeepYour')}</p>
                  <datalist id="inv-uom-options">
                    {UNITS.map(u => <option key={u.id} value={u.id}>{u.label}</option>)}
                  </datalist>
                </div>
                <div className="space-y-2">
                  <label htmlFor="inv-units-per-pkg" className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('inventoryItemDialog.unitsPerPackage')}</label>
                  <input 
                    id="inv-units-per-pkg"
                    name="unitsPerPackage" 
                    type="number" 
                    defaultValue={editingItem?.unitsPerPackage}
                    placeholder="1"
                    min="1"
                    className="input-field w-full px-6 py-4 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] transition-all font-bold" 
                  />
                </div>
                <div className="sm:col-span-2 pt-4">
                  <AsyncButton
                    type="submit" variant="primary" disabled={saving || Boolean(partsProblem)} aria-busy={saving} loading={saving}
                    aria-label={editingItem ? t('inventoryItemDialog.updateItem') : t('inventoryItemDialog.addInventory')}
                    loadingText={editingItem ? t('inventoryItemDialog.updating') : t('inventoryItemDialog.adding')}
                    className="btn-primary w-full py-5 rounded-xl font-black"
                  >
                    {editingItem ? t('inventoryItemDialog.updateItem') : t('inventoryItemDialog.addInventory')}
                  </AsyncButton>
                </div>
              </form>
              {editingItem?.id && (
                <div className="space-y-6 p-4 md:p-8 border-t border-[var(--line)]">
                  <ItemImagePanel itemId={editingItem.id} itemName={editingItem.name || t('inventoryItemDialog.item2')} workspaceId={editingItem.workspaceId || ''}
                    onChange={() => onItemImageChange?.(editingItem.id)} />
                  <RecordNotesPanel entityType="item" entityId={editingItem.id} entityName={editingItem.name || t('inventoryItemDialog.item2')}
                    metadata={(editingItem as { metadata?: Record<string, unknown> }).metadata}
                    canEdit={canChangeStock} />
                </div>
              )}
            </motion.div>
          </section>
        )}

    </AnimatePresence>
  );
}
