import React from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import {
  AlertTriangle, Crown, Edit2, History, Info, ShieldCheck, ShoppingCart, SlidersHorizontal, Trash2, TrendingDown, TrendingUp,
} from 'lucide-react';
import type { InventoryItem } from '../../../types';
import type { StrategicEngine } from '../../../services/strategicEngine';
import { cn, formatCurrency } from '../../../lib/utils';
import { ConfirmButton } from '../../../components/ui/ConfirmButton';
import InlineEdit from '../../../components/ui/InlineEdit';
import { formatVariancePct, standardCostReport, validStandardCost } from '../../../lib/standardCost';
import { isBundle, bundleSummary } from '../../../lib/itemBundles';
import { kitBuildableSummary } from '../../../lib/kitAssembly';
import { ItemImageThumb } from './ItemImagePanel';
import { percentWidthStyle } from '../../../lib/percentBar';
import { inventoryWords } from '../../../locales/areas/inventory';

export type EconomicInventoryItem = ReturnType<typeof StrategicEngine.analyzeUnitEconomics>[number];
export type InventoryRowItem = InventoryItem & Partial<EconomicInventoryItem>;

export interface InventoryColumnDeps {
  /** the books' currency: stock is kept in it */
  currency: string;
  workspaceId: string | null;
  items: InventoryItem[];
  categories: string[];
  imageRefresh: Record<string, number>;
  showRuleIntel: boolean;
  canChangeStock: boolean;
  standardCostingEnabled?: boolean;
  canPostStock: boolean;
  canRevalue: boolean;
  onSaveField: (item: InventoryItem, field: 'name' | 'sku' | 'category' | 'unitPriceCents' | 'unitCostCents' | 'standardCostCents', value: string | number) => Promise<void>;
  onCountItem: (item: InventoryItem, counted: number) => Promise<void>;
  onRevalueItem: (item: InventoryItem) => void;
  onCogsItem: (item: InventoryItem) => void;
  onAdjustItem: (item: InventoryItem) => void;
  onHistoryItem: (item: InventoryItem) => void;
  onEditItem: (item: InventoryItem) => void;
  onDeleteItem: (id: string) => Promise<void>;
}

export function buildInventoryColumns(deps: InventoryColumnDeps): ColumnDef<InventoryRowItem, unknown>[] {
  const {
    currency, workspaceId, items, categories, imageRefresh, showRuleIntel, canChangeStock, standardCostingEnabled, canPostStock, canRevalue,
    onSaveField, onCountItem, onRevalueItem, onCogsItem, onAdjustItem, onHistoryItem, onEditItem, onDeleteItem,
  } = deps;

  return [
    {
      accessorKey: 'name',
      header: inventoryWords.t('inventory.itemSku'),
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div className="flex min-w-0 items-center gap-3">
            <ItemImageThumb itemId={item.id} itemName={item.name} workspaceId={item.workspaceId || workspaceId || ''} refreshKey={imageRefresh[item.id] || 0} />
            <div className="min-w-0">
              <InlineEdit
                value={item.name}
                label={inventoryWords.t('inventory.name', { name: item.name })}
                canEdit={canChangeStock}
                validate={v => (String(v) ? null : inventoryWords.t('inventory.itemNeedsName'))}
                onSave={v => onSaveField(item, 'name', v)}
                className="text-sm font-black text-[var(--text)] block"
              />
              {isBundle(item) && (
                <p className="text-xs text-[var(--muted)] font-semibold" title={bundleSummary(item, items)}>
                  {inventoryWords.t('inventory.bundle', { bundleSummary: bundleSummary(item, items), value: item.assembleOnDemand ? ` · ${kitBuildableSummary(item, items)}` : '' })}
                </p>
              )}
              <InlineEdit
                value={item.sku}
                label={inventoryWords.t('inventoryColumns.sku', { name: item.name })}
                placeholder={inventoryWords.t('inventoryColumns.addSku')}
                canEdit={canChangeStock}
                onSave={v => onSaveField(item, 'sku', v)}
                className="text-xs text-[var(--muted)] font-bold uppercase tracking-widest block"
              />
            </div>
          </div>
        );
      },
    },
    {
      accessorKey: 'category',
      header: inventoryWords.t('inventory.category'),
      cell: ({ row }) => {
        const item = row.original;
        return (
          <InlineEdit
            value={item.category}
            label={inventoryWords.t('inventoryColumns.category', { name: item.name })}
            placeholder={inventoryWords.t('inventory.general')}
            canEdit={canChangeStock}
            suggestions={categories}
            onSave={v => onSaveField(item, 'category', v)}
            className="px-2 py-1 bg-[var(--surface)] dark:bg-[var(--surface)] rounded text-xs font-medium uppercase tracking-wider text-[var(--muted)] dark:text-[var(--faint)]"
          />
        );
      },
    },
    {
      accessorKey: 'quantityAtHand',
      header: inventoryWords.t('inventory.stockLevel'),
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div className="flex items-center justify-end gap-2">
            <InlineEdit
              kind="number"
              value={item.quantityAtHand}
              label={inventoryWords.t('inventoryColumns.quantityRecordedAsStockCount', { name: item.name })}
              canEdit={canPostStock}
              validate={v => (Number(v) >= 0 ? null : inventoryWords.t('inventoryColumns.stockCannotBeBelowZero'))}
              onSave={v => onCountItem(item, Number(v))}
              className={cn('text-sm font-black font-mono tabular-nums', item.quantityAtHand <= item.reorderPoint ? 'text-[var(--neg)] dark:text-[var(--neg)]' : 'text-[var(--text)]')}
            />
            {item.quantityAtHand <= item.reorderPoint && (
              <AlertTriangle aria-hidden="true" size={14} className="text-[var(--neg)] animate-pulse" />
            )}
          </div>
        );
      },
    },
    {
      accessorKey: 'unitCostCents',
      header: showRuleIntel ? inventoryWords.t('inventoryColumns.ruleTrueCost') : inventoryWords.t('inventory.unitCost'),
      cell: ({ row }) => {
        const item = row.original;
        if (showRuleIntel && item.landedCostStructure) {
          const trueCost = item.trueCostCents ?? item.unitCostCents;
          const integrity = item.integrityScore ?? 0;
          return (
            <div className={cn(!item.isAnalysisAccurate && 'opacity-30 grayscale')}>
              <div className="mb-1 flex items-center justify-end gap-1.5">
                <span className={cn('text-sm font-black font-mono tabular-nums', item.anomaly ? 'text-[var(--neg)] dark:text-[var(--neg)]' : 'text-[var(--text)]')}>
                  {formatCurrency(trueCost, currency)}
                </span>
                {integrity > 75 && <ShieldCheck aria-hidden="true" size={12} className="text-[var(--pos)]" />}
                {item.anomaly && <AlertTriangle aria-hidden="true" size={10} className="text-[var(--neg)]" />}
                {!item.isAnalysisAccurate && <Info aria-hidden="true" size={10} className="text-[var(--muted)]" />}
              </div>
              <div className="flex flex-col gap-0.5">
                <p className="text-xs text-[var(--muted)] font-bold uppercase tracking-tighter tabular-nums">
                  {inventoryWords.t('inventoryColumns.basePack', { amount: formatCurrency(item.landedCostStructure.base, currency) })}
                </p>
                {item.unitsPerPackage && item.unitsPerPackage > 1 && (
                  <p className="text-xs font-black text-[var(--pos)] dark:text-[var(--pos)] uppercase tracking-tighter tabular-nums">
                    {formatCurrency(Math.round(trueCost / item.unitsPerPackage), currency)} / {item.measurementUnit || inventoryWords.t('inventoryColumns.unit')}
                  </p>
                )}
                <p className={cn('text-xs font-bold uppercase tracking-tighter tabular-nums', item.landedCostStructure.direct > 0 ? 'text-[var(--brass-text)] dark:text-[var(--brass-text)]' : 'text-[var(--muted)]')}>
                  {inventoryWords.t('inventoryColumns.direct', { amount: formatCurrency(item.landedCostStructure.direct, currency) })}
                </p>
                <p className="text-xs text-[var(--muted)] font-bold uppercase tracking-tighter tabular-nums">
                  {inventoryWords.t('inventoryColumns.indirect', { amount: formatCurrency(item.landedCostStructure.indirect, currency) })}
                </p>
              </div>
            </div>
          );
        }
        return (
          <div className="flex flex-col items-end">
            <InlineEdit
              kind="money"
              value={item.unitCostCents}
              display={formatCurrency(item.unitCostCents, currency)}
              label={inventoryWords.t('inventoryColumns.unitCost', { name: item.name })}
              canEdit={canChangeStock && !(item.quantityAtHand > 0)}
              validate={v => (Number(v) >= 0 ? null : inventoryWords.t('inventoryColumns.costZeroMore'))}
              onSave={v => onSaveField(item, 'unitCostCents', v)}
              className="text-sm font-bold text-[var(--muted)] font-mono tabular-nums"
            />
            {item.itemType !== 'service' && !item.bundleParts?.length && (
              <span className="flex flex-wrap items-center justify-end gap-1 text-xs text-[var(--muted)]" title={standardCostingEnabled && item.quantityAtHand > 0 ? inventoryWords.t('inventoryColumns.standardCostLockedWhileStandard') : undefined}>
                <span>{inventoryWords.t('inventoryColumns.standard')}</span>
                <InlineEdit
                  kind="money"
                  value={item.standardCostCents}
                  display={item.standardCostCents === undefined ? undefined : formatCurrency(item.standardCostCents, currency)}
                  placeholder={inventoryWords.t('inventoryColumns.setStandard')}
                  label={inventoryWords.t('inventoryColumns.standardCost', { name: item.name })}
                  canEdit={canChangeStock && !(standardCostingEnabled && item.quantityAtHand > 0)}
                  validate={v => (validStandardCost(v) === null ? inventoryWords.t('inventoryColumns.standardCostZeroMore') : null)}
                  onSave={v => onSaveField(item, 'standardCostCents', v)}
                  className="font-mono tabular-nums"
                />
                {validStandardCost(item.standardCostCents) !== null && (() => {
                  const sRow = standardCostReport([item]).rows[0];
                  return sRow ? (
                    <span
                      className={cn('tabular-nums', sRow.varianceUnitCents > 0 ? 'text-[var(--neg)] dark:text-[var(--neg)]' : sRow.varianceUnitCents < 0 ? 'text-[var(--pos)] dark:text-[var(--pos)]' : '')}
                      title={inventoryWords.t('inventoryColumns.actualCostAgainstStandardAbove')}
                    >
                      {formatVariancePct(sRow.variancePct)}
                    </span>
                  ) : null;
                })()}
              </span>
            )}
            {item.quantityAtHand > 0 && canRevalue && (
              <button type="button" onClick={() => onRevalueItem(item)} className="min-h-11 self-start text-xs font-semibold text-[var(--pos)] dark:text-[var(--pos)] hover:underline">
                {inventoryWords.t('inventoryColumns.revalue', { name: item.name })}
              </button>
            )}
            {item.unitsPerPackage && item.unitsPerPackage > 1 && (
              <span className="text-xs font-black text-[var(--pos)] dark:text-[var(--pos)] tracking-widest mt-0.5 uppercase tabular-nums">
                {formatCurrency(Math.round(item.unitCostCents / item.unitsPerPackage), currency)} / {item.measurementUnit || inventoryWords.t('inventoryColumns.unit')}
              </span>
            )}
          </div>
        );
      },
    },
    {
      accessorKey: 'unitPriceCents',
      header: showRuleIntel ? inventoryWords.t('inventoryColumns.netMargin') : inventoryWords.t('inventory.unitPrice'),
      cell: ({ row }) => {
        const item = row.original;
        if (showRuleIntel && item.arbitrage) {
          const integrity = item.integrityScore ?? 0;
          const trajectory = item.trajectory ?? 0;
          return (
            <div className={cn('flex flex-col gap-1.5', !item.isAnalysisAccurate && 'opacity-30')}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1">
                  <span className="text-xs font-black text-[var(--muted)] uppercase tracking-widest">{inventoryWords.t('inventoryColumns.efficiency')}</span>
                  {item.isCoreDriver && <Crown aria-hidden="true" size={8} className="text-[var(--warn)]" />}
                  {item.anomaly && <AlertTriangle aria-hidden="true" size={8} className="text-[var(--neg)] animate-pulse" />}
                  {trajectory > 0 && <TrendingUp aria-hidden="true" size={8} className="text-[var(--neg)]" />}
                  {trajectory < 0 && <TrendingDown aria-hidden="true" size={8} className="text-[var(--pos)]" />}
                </div>
                {item.arbitrage.saving > 0 && item.isAnalysisAccurate && (
                  <span className="text-xs font-black text-[var(--pos)] animate-pulse bg-[var(--pos)]/10 px-1 rounded tabular-nums">
                    -{formatCurrency(item.arbitrage.saving, currency)} {inventoryWords.t('inventoryColumns.saving')}
                  </span>
                )}
              </div>
              <div className={cn(
                'p-2 rounded-lg border transition-all',
                item.arbitrage.saving > 0 ? 'bg-[var(--pos)]/10 border-[var(--pos)]/30 dark:border-[var(--pos)]/30' : item.anomaly ? 'bg-[var(--neg)]/10 border-[var(--neg)]/30 dark:border-[var(--neg)]/30' : 'bg-[var(--surface)]/50 dark:bg-[var(--surface)]/50 border-[var(--line)]/50',
              )}>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-xs font-bold text-[var(--muted)] truncate max-w-[80px]">{item.arbitrage.bestVendor}</span>
                  <span className="text-xs font-black text-[var(--text)] font-mono italic tabular-nums">
                    {item.arbitrage.bestPrice > 0 ? formatCurrency(item.arbitrage.bestPrice, currency) : '---'}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <div className="h-1 flex-1 bg-[var(--surface)] dark:bg-[var(--surface)] rounded-full overflow-hidden">
                  <div
                    className={cn('h-full transition-all duration-1000', integrity > 75 ? 'bg-[var(--pos)]' : integrity > 40 ? 'bg-[var(--warn)]' : 'bg-[var(--elevated)]')}
                    style={percentWidthStyle(integrity)}
                  />
                </div>
                <span className="text-xs font-black text-[var(--muted)] uppercase">{item.confidence}</span>
              </div>
              <div className="flex items-center justify-between mt-1 pt-1 border-t border-[var(--line)]">
                <div className="flex flex-col items-end">
                  <span className="text-xs font-bold text-[var(--muted)] uppercase">{inventoryWords.t('inventoryColumns.strategicValue')}</span>
                  <span className="text-xs font-black text-[var(--text)] font-mono">{(item.strategicValue ?? 0).toFixed(1)}</span>
                </div>
                <div className="flex flex-col items-center">
                  <span className="text-xs font-bold text-[var(--muted)] uppercase">{inventoryWords.t('inventoryColumns.eoq')}</span>
                  <span className="text-xs font-black text-[var(--brass-text)] dark:text-[var(--brass-text)] font-mono">{inventoryWords.t('inventoryColumns.units', { eoq: ((item.eoq ?? 0) > 0 ? item.eoq : '---') ?? '' })}</span>
                </div>
                <div className="text-right">
                  <span className="text-xs font-bold text-[var(--muted)] uppercase">{inventoryWords.t('inventoryColumns.maturity')}</span>
                  <div className="flex items-center gap-1">
                    <div className="w-12 h-1 bg-[var(--surface)] dark:bg-[var(--surface)] rounded-full overflow-hidden">
                      <div className="h-full bg-[var(--brass)] transition-all duration-1000" style={percentWidthStyle(item.maturityIndex ?? 0)} />
                    </div>
                    <span className="text-xs font-black font-mono">{item.maturityIndex ?? 0}</span>
                  </div>
                </div>
              </div>
            </div>
          );
        }
        return (
          <div className="flex flex-col items-end">
            <InlineEdit
              kind="money"
              value={item.unitPriceCents}
              display={formatCurrency(item.unitPriceCents, currency)}
              label={inventoryWords.t('inventoryColumns.price', { name: item.name })}
              canEdit={canChangeStock}
              validate={v => (Number(v) >= 0 ? null : inventoryWords.t('inventoryColumns.priceZeroMore'))}
              onSave={v => onSaveField(item, 'unitPriceCents', v)}
              className="text-sm font-black text-[var(--pos)] dark:text-[var(--pos)] font-mono tabular-nums"
            />
            {item.unitsPerPackage && item.unitsPerPackage > 1 && (
              <span className="text-xs font-bold text-[var(--warn)] dark:text-[var(--warn)] tracking-widest mt-0.5 uppercase tabular-nums">
                {formatCurrency(Math.round(item.unitPriceCents / item.unitsPerPackage), currency)} / {item.measurementUnit || inventoryWords.t('inventoryColumns.unit')}
              </span>
            )}
          </div>
        );
      },
    },
    {
      id: 'actions',
      enableSorting: false,
      header: () => <span className="sr-only">{inventoryWords.t('inventory.actions')}</span>,
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div className="flex items-center justify-end gap-2 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity">
            {canChangeStock && item.quantityAtHand > 0 && (
              <button
                type="button"
                onClick={() => onCogsItem(item)}
                title={inventoryWords.t('cogsDialog.recognizeCogsRecordSale')}
                className="px-2.5 py-1 bg-[var(--pos)]/10 hover:bg-[var(--pos)]/10 text-[var(--pos)] rounded-lg border border-[var(--pos)]/30 text-xs font-semibold flex items-center gap-1.5 transition-all"
              >
                <ShoppingCart aria-hidden="true" size={12} />
                <span className="hidden lg:inline">{inventoryWords.t('inventory.cogs')}</span>
              </button>
            )}
            {canChangeStock && (
              <button
                type="button"
                aria-label={inventoryWords.t('inventory.adjustStock', { name: item.name })}
                title={inventoryWords.t('inventoryItemDialog.adjustStock')}
                disabled={!canPostStock}
                onClick={() => { if (canPostStock) onAdjustItem(item); }}
                className="p-2 hover:bg-[var(--surface)] rounded-xl border border-transparent hover:border-[var(--line)] transition-all"
              >
                <SlidersHorizontal aria-hidden="true" size={14} className="text-[var(--muted)]" />
              </button>
            )}
            <button
              type="button"
              aria-label={inventoryWords.t('inventory.stockHistory', { name: item.name })}
              title={inventoryWords.t('inventoryColumns.stockHistory')}
              onClick={() => onHistoryItem(item)}
              className="p-2 hover:bg-[var(--surface)] rounded-xl border border-transparent hover:border-[var(--line)] transition-all"
            >
              <History aria-hidden="true" size={14} className="text-[var(--muted)]" />
            </button>
            {canChangeStock && (
              <button
                type="button"
                aria-label={inventoryWords.t('inventory.editItem', { name: item.name })}
                onClick={() => onEditItem(item)}
                className="p-2 hover:bg-[var(--surface)] rounded-xl border border-transparent hover:border-[var(--line)] transition-all"
              >
                <Edit2 aria-hidden="true" size={14} className="text-[var(--faint)]" />
              </button>
            )}
            {canChangeStock && (
              <ConfirmButton
                aria-label={inventoryWords.t('inventory.delete', { name: item.name })}
                onConfirm={async () => onDeleteItem(item.id)}
                confirmMessage={inventoryWords.t('inventory.youSureYouWantDelete')}
                className="p-2 hover:bg-[var(--neg)]/10 rounded-xl border border-transparent hover:border-[var(--neg)]/30 transition-all text-[var(--neg)]"
              >
                <Trash2 aria-hidden="true" size={14} />
              </ConfirmButton>
            )}
          </div>
        );
      },
    },
  ];
}
